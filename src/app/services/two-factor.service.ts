import crypto from 'crypto';
import { Types } from 'mongoose';
import { User, UserDocument } from '../models/user.model';
import {
  TwoFactorChallenge,
  TwoFactorChallengeDocument,
} from '../models/two-factor-challenge.model';
import { base32Encode, matchTotp } from '../shared/totp';
import { BRAND } from '../config/brand.config';
import { MailService, SecurityEvent } from './mail.service';
import logger from './logger.service';

type UserId = Types.ObjectId | string;

const CHALLENGE_SECONDS = 5 * 60;
const CHALLENGE_ATTEMPTS = 5;
const ACCOUNT_FAILURES = 10;
const LOCK_MS = 15 * 60 * 1000;
const RECOVERY_CODES = 8;
const TRUST_DAYS = 30;
const TRUSTED_DEVICES = 10;

const sha256 = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');
const bytes = (buffer: Buffer) => new Uint8Array(buffer);

/** Null when the server has no key: two-factor setup is then unavailable. */
function encryptionKey(): Uint8Array | null {
  const raw = process.env.TWO_FACTOR_ENCRYPTION_KEY?.trim() ?? '';
  if (raw.length < 32) return null;
  return bytes(crypto.createHash('sha256').update(raw).digest());
}

function seal(secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey()!, bytes(iv));
  const data = Buffer.concat([
    bytes(cipher.update(secret, 'utf8')),
    bytes(cipher.final()),
  ]);
  return [iv, cipher.getAuthTag(), data]
    .map((part) => part.toString('base64'))
    .join('.');
}

function open(sealed: string): string {
  const [iv, tag, data] = sealed
    .split('.')
    .map((part) => bytes(Buffer.from(part, 'base64')));
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey()!, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    bytes(decipher.update(data)),
    bytes(decipher.final()),
  ]).toString('utf8');
}

const normalizeRecovery = (code: string) =>
  code.toLowerCase().replace(/[^0-9a-f]/g, '');

function newRecoveryCodes() {
  const codes = Array.from({ length: RECOVERY_CODES }, () => {
    const hex = crypto.randomBytes(5).toString('hex');
    return `${hex.slice(0, 5)}-${hex.slice(5)}`;
  });
  return { codes, hashes: codes.map((c) => sha256(normalizeRecovery(c))) };
}

/** Tells the account owner by e-mail. A mail failure never undoes the change. */
async function alert(userId: UserId, event: SecurityEvent, detail?: string) {
  try {
    const user = await User.findById(userId).select('email').lean();
    if (user?.email)
      await MailService.sendSecurityAlert(user.email, event, detail);
  } catch {
    logger.warn('Security alert e-mail failed', { event });
  }
}

export class TwoFactorService {
  static available(): boolean {
    return encryptionKey() !== null;
  }

  static async recoveryCodesLeft(userId: string): Promise<number> {
    const user = await User.findById(userId).select('+twoFactor').lean();
    return user?.twoFactor?.recoveryHashes?.length ?? 0;
  }

  /** A new secret that counts only once a code from it is confirmed. */
  static async beginSetup(user: UserDocument) {
    const secret = base32Encode(crypto.randomBytes(20));
    await User.updateOne(
      { _id: user._id },
      { $set: { 'twoFactor.pendingSecret': seal(secret) } }
    );
    const issuer = encodeURIComponent(BRAND.productName);
    const account = encodeURIComponent(user.email);
    return {
      secret,
      otpauthUrl: `otpauth://totp/${issuer}:${account}?secret=${secret}&issuer=${issuer}`,
    };
  }

  /** Turns two-factor on and returns the recovery codes, or null for a wrong code. */
  static async enable(userId: string, otp: string): Promise<string[] | null> {
    const user = await User.findById(userId).select('+twoFactor');
    const pending = user?.twoFactor?.pendingSecret;
    if (!pending) return null;
    const step = matchTotp(open(pending), otp);
    if (step === null) return null;
    const { codes, hashes } = newRecoveryCodes();
    const result = await User.updateOne(
      { _id: userId, 'twoFactor.pendingSecret': pending },
      {
        $set: {
          twoFactorEnabled: true,
          twoFactor: { secret: pending, recoveryHashes: hashes, lastStep: step },
        },
      }
    );
    if (!result.modifiedCount) return null;
    await alert(userId, 'two_factor_enabled');
    return codes;
  }

  static async disable(userId: UserId): Promise<void> {
    const result = await User.updateOne(
      { _id: userId, twoFactorEnabled: true },
      { $set: { twoFactorEnabled: false }, $unset: { twoFactor: 1 } }
    );
    await TwoFactorChallenge.deleteMany({ userId });
    if (result.modifiedCount) await alert(userId, 'two_factor_disabled');
  }

  static async regenerateRecoveryCodes(userId: string): Promise<string[]> {
    const { codes, hashes } = newRecoveryCodes();
    await User.updateOne(
      { _id: userId, twoFactorEnabled: true },
      { $set: { 'twoFactor.recoveryHashes': hashes } }
    );
    await alert(userId, 'recovery_codes_replaced');
    return codes;
  }

  /**
   * Accepts an authenticator code once, or spends a recovery code. Wrong codes
   * count against the account, so fresh sign-ins cannot buy more guesses.
   */
  static async check(
    userId: UserId,
    otp: string
  ): Promise<'ok' | 'wrong' | 'locked'> {
    const user = await User.findById(userId).select('+twoFactor');
    const state = user?.twoFactor;
    if (!user?.twoFactorEnabled || !state?.secret) return 'wrong';
    if (state.lockedUntil && state.lockedUntil.getTime() > Date.now())
      return 'locked';

    let accepted = false;
    if (/^\d{6}$/.test(otp)) {
      const step = matchTotp(open(state.secret), otp);
      if (step !== null) {
        const used = await User.updateOne(
          { _id: userId, 'twoFactor.lastStep': { $not: { $gte: step } } },
          { $set: { 'twoFactor.lastStep': step } }
        );
        accepted = used.modifiedCount > 0;
      }
    } else {
      const hash = sha256(normalizeRecovery(otp));
      const spent = await User.updateOne(
        { _id: userId, 'twoFactor.recoveryHashes': hash },
        { $pull: { 'twoFactor.recoveryHashes': hash } }
      );
      accepted = spent.modifiedCount > 0;
      if (accepted)
        void alert(userId, 'recovery_code_used', String(state.recoveryHashes!.length - 1));
    }

    if (accepted) {
      await User.updateOne(
        { _id: userId },
        { $unset: { 'twoFactor.failures': 1, 'twoFactor.lockedUntil': 1 } }
      );
      return 'ok';
    }

    const failed = await User.findOneAndUpdate(
      { _id: userId },
      { $inc: { 'twoFactor.failures': 1 } },
      { returnDocument: 'after' }
    ).select('+twoFactor');
    if ((failed?.twoFactor?.failures ?? 0) >= ACCOUNT_FAILURES) {
      await User.updateOne(
        { _id: userId },
        {
          $set: {
            'twoFactor.lockedUntil': new Date(Date.now() + LOCK_MS),
            'twoFactor.failures': 0,
          },
        }
      );
      void alert(userId, 'two_factor_locked');
    }
    return 'wrong';
  }

  /** Lets this phone skip the code for a while; returns the token it must keep. */
  static async trustDevice(userId: UserId, label?: string): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    await User.updateOne(
      { _id: userId, twoFactorEnabled: true },
      {
        $push: {
          'twoFactor.trustedDevices': {
            $each: [
              {
                hash: sha256(token),
                label,
                createdAt: new Date(now),
                expiresAt: new Date(now + TRUST_DAYS * 86_400_000),
              },
            ],
            $slice: -TRUSTED_DEVICES,
          },
        },
      }
    );
    await alert(userId, 'device_trusted', label);
    return token;
  }

  static async isTrusted(userId: UserId, token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
    return !!(await User.exists({
      _id: userId,
      // Staff always type the code.
      role: 'user',
      'twoFactor.trustedDevices': {
        $elemMatch: { hash: sha256(token), expiresAt: { $gt: new Date() } },
      },
    }));
  }

  static async trustedDevices(userId: UserId) {
    const user = await User.findById(userId).select('+twoFactor').lean();
    return (user?.twoFactor?.trustedDevices ?? [])
      .filter((d) => d.expiresAt.getTime() > Date.now())
      .map(({ label, createdAt, expiresAt }) => ({ label, createdAt, expiresAt }));
  }

  static async forgetDevices(userId: UserId): Promise<void> {
    await User.updateOne(
      { _id: userId },
      // signing other devices out also means announcing them when they return
      { $unset: { 'twoFactor.trustedDevices': 1, knownDevices: 1 } }
    );
  }

  static async createChallenge(
    userId: UserId,
    method: TwoFactorChallengeDocument['method']
  ): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    await TwoFactorChallenge.create({
      tokenHash: sha256(token),
      userId,
      method,
      expiresAt: new Date(Date.now() + CHALLENGE_SECONDS * 1000),
    });
    return token;
  }

  /** Takes one of the challenge's attempts; null when it is spent or expired. */
  static attemptChallenge(token: string) {
    return TwoFactorChallenge.findOneAndUpdate(
      {
        tokenHash: sha256(token),
        attempts: { $lt: CHALLENGE_ATTEMPTS },
        expiresAt: { $gt: new Date() },
      },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    );
  }

  /** True for the one request that gets to open the session. */
  static async consumeChallenge(id: UserId): Promise<boolean> {
    const result = await TwoFactorChallenge.deleteOne({ _id: id });
    return result.deletedCount === 1;
  }
}
