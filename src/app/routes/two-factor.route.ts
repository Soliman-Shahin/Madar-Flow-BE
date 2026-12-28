import { Request, Response, Router, RequestHandler } from 'express';
import {
  AuthenticatedRequest,
  verifyAccessToken,
} from '../middleware/access.middleware';
import {
  loginRateLimiter,
  strictAuthRateLimiter,
} from '../middleware/rate-limit.middleware';
import { User } from '../models';
import { AuditAction } from '../models/audit-log.model';
import { auditLogService } from '../services/audit-log.service';
import { BiometricCredentialService } from '../services/biometric-credential.service';
import {
  asksForCookieTransport,
  setRefreshCookie,
} from '../services/refresh-cookie.service';
import { TwoFactorService } from '../services/two-factor.service';
import { UserService } from '../services/user.service';
import { sendError, sendSuccess } from '../shared/helper';
import {
  GOOGLE_METHODS,
  passwordMatches,
  signedInRecently,
} from '../shared/reauth';
import { staffTwoFactorRequired } from '../shared/two-factor-policy';
import { clientPlatform, describeDevice } from '../utils/device.util';

const router = Router();

const otpOf = (req: Request) =>
  typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';

const wrongCode = (res: Response, result: 'wrong' | 'locked') =>
  result === 'locked'
    ? sendError(res, 'Too many wrong codes. Try again later', 429, 'TWO_FACTOR_LOCKED')
    : sendError(res, 'Wrong code', 422, 'TWO_FACTOR_INVALID_CODE');

const account = async (req: Request) => {
  const auth = req as AuthenticatedRequest;
  return (await User.findById(auth.user_id).select('-image'))!;
};

/** Signed-in routes; their failures are reported, never thrown to the client raw. */
const signedIn = (
  handler: (req: Request, res: Response) => Promise<unknown>
): RequestHandler[] => [
  verifyAccessToken,
  async (req, res) => {
    try {
      await handler(req, res);
    } catch {
      sendError(res, 'Two-factor request failed', 500, 'TWO_FACTOR_FAILED');
    }
  },
];

/** Changing the second factor asks for the password too, when there is one. */
const wrongPassword = async (user: { password?: string }, req: Request) =>
  !!user.password &&
  !(await passwordMatches(user.password, req.body?.password));

const invalidPassword = (res: Response) =>
  sendError(res, 'Wrong password', 422, 'INVALID_PASSWORD');

const audit = (req: Request, action: AuditAction) =>
  auditLogService
    .log({ req: req as AuthenticatedRequest, action, success: true })
    .catch(() => undefined);

// Second step of a sign-in: the challenge plus a code opens the session.
router.post('/verify', loginRateLimiter, async (req: Request, res: Response) => {
  const expired = () =>
    sendError(res, 'Sign in again', 401, 'TWO_FACTOR_CHALLENGE_EXPIRED');
  try {
    const token =
      typeof req.body?.challengeToken === 'string'
        ? req.body.challengeToken
        : '';
    const challenge = await TwoFactorService.attemptChallenge(token);
    if (!challenge) return expired();
    const user = await User.findOne({
      _id: challenge.userId,
      _isDeleted: { $ne: true },
      isActive: { $ne: false },
    }).select('-image');
    if (!user) return expired();

    const result = await TwoFactorService.check(user._id, otpOf(req));
    if (result !== 'ok') return wrongCode(res, result);
    if (!(await TwoFactorService.consumeChallenge(challenge._id)))
      return expired();

    const { accessToken, refreshToken } =
      await UserService.createAuthenticatedSession(
        user,
        challenge.method,
        clientPlatform(req),
        describeDevice(req),
        undefined,
        req.body?.installId
      );
    const cookieAuth = asksForCookieTransport(req);
    if (cookieAuth) setRefreshCookie(req, res, refreshToken);
    // Phones only, and never staff: a browser keeps asking.
    const trustToken =
      !cookieAuth && req.body?.rememberDevice === true && user.role === 'user'
        ? await TwoFactorService.trustDevice(user._id, describeDevice(req))
        : undefined;
    res.setHeader('access-token', accessToken);
    if (!cookieAuth) res.setHeader('refresh-token', refreshToken);
    const full = await User.findById(user._id);
    const { __v, _isDeleted, ...publicUser } = full!.toJSON() as any;
    return sendSuccess(
      res,
      {
        user: publicUser,
        accessToken,
        ...(!cookieAuth ? { refreshToken } : {}),
        ...(trustToken ? { trustToken } : {}),
      },
      'Authentication successful'
    );
  } catch {
    return sendError(res, 'Two-factor request failed', 500, 'TWO_FACTOR_FAILED');
  }
});

router.get(
  '/status',
  ...signedIn(async (req, res) => {
    const user = await account(req);
    return sendSuccess(res, {
      enabled: !!user.twoFactorEnabled,
      available: TwoFactorService.available(),
      required: user.role !== 'user' && staffTwoFactorRequired(),
      passwordRequired: !!user.password,
      recoveryCodesLeft: await TwoFactorService.recoveryCodesLeft(
        user._id.toString()
      ),
      trustedDevices: await TwoFactorService.trustedDevices(user._id),
    });
  })
);

// The password is asked again so a borrowed access token cannot lock the owner out.
router.post(
  '/setup',
  strictAuthRateLimiter,
  ...signedIn(async (req, res) => {
    if (!TwoFactorService.available())
      return sendError(res, 'Two-factor sign-in is not available', 503, 'TWO_FACTOR_UNAVAILABLE');
    const user = await account(req);
    if (user.twoFactorEnabled)
      return sendError(res, 'Already enabled', 409, 'TWO_FACTOR_ALREADY_ENABLED');
    if (await wrongPassword(user, req)) return invalidPassword(res);
    // With no password to ask for, only a sign-in made just now will do.
    const { sessionId } = req as AuthenticatedRequest;
    if (!user.password && !signedInRecently(user, sessionId, GOOGLE_METHODS))
      return sendError(res, 'Sign in again to turn this on', 403, 'REAUTH_REQUIRED');
    return sendSuccess(res, await TwoFactorService.beginSetup(user));
  })
);

router.post(
  '/enable',
  strictAuthRateLimiter,
  ...signedIn(async (req, res) => {
    const auth = req as AuthenticatedRequest;
    const recoveryCodes = await TwoFactorService.enable(auth.user_id!, otpOf(req));
    if (!recoveryCodes) return wrongCode(res, 'wrong');
    // Whatever signed in with one factor is signed out, fingerprints included.
    await User.updateOne(
      { _id: auth.user_id },
      { $pull: { sessions: { sessionId: { $ne: auth.sessionId } } } }
    );
    await BiometricCredentialService.revokeAllForUser(
      auth.user_id!,
      'two_factor_enabled'
    );
    await UserService.disconnectSignedOut(auth.user_id!, {
      except: auth.sessionId,
    });
    await audit(req, AuditAction.TWO_FACTOR_ENABLED);
    return sendSuccess(res, { recoveryCodes });
  })
);

router.post(
  '/disable',
  strictAuthRateLimiter,
  ...signedIn(async (req, res) => {
    const user = await account(req);
    if (user.role !== 'user' && staffTwoFactorRequired())
      return sendError(res, 'Staff accounts must keep two-factor sign-in', 403, 'TWO_FACTOR_REQUIRED');
    if (await wrongPassword(user, req)) return invalidPassword(res);
    const result = await TwoFactorService.check(user._id, otpOf(req));
    if (result !== 'ok') return wrongCode(res, result);
    await TwoFactorService.disable(user._id);
    await audit(req, AuditAction.TWO_FACTOR_DISABLED);
    return sendSuccess(res, { enabled: false });
  })
);

router.post(
  '/recovery-codes',
  strictAuthRateLimiter,
  ...signedIn(async (req, res) => {
    const auth = req as AuthenticatedRequest;
    if (await wrongPassword(await account(req), req)) return invalidPassword(res);
    const result = await TwoFactorService.check(auth.user_id!, otpOf(req));
    if (result !== 'ok') return wrongCode(res, result);
    return sendSuccess(res, {
      recoveryCodes: await TwoFactorService.regenerateRecoveryCodes(
        auth.user_id!
      ),
    });
  })
);

router.post(
  '/trusted-devices/forget',
  ...signedIn(async (req, res) => {
    const auth = req as AuthenticatedRequest;
    await TwoFactorService.forgetDevices(auth.user_id!);
    return sendSuccess(res, {});
  })
);

export default router;
