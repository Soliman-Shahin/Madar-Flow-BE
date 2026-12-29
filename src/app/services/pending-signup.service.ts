import crypto from 'crypto';
import { PendingSignup, SignupQuota } from '../models/pending-signup.model';
import { normalizeEmail } from '../shared/email';
import { MailService } from './mail.service';

/** Off until the app that can ask for the code is the one people have. */
export const emailCodeRequired = () =>
  process.env.EMAIL_VERIFICATION_REQUIRED === 'true';

export const RESEND_AFTER_SECONDS = 60;
const CODE_MINUTES = 15;
const KEPT_MINUTES = 60;
const MAX_ATTEMPTS = 5;
const MAX_SENDS = 3;
// per hour. One requester cannot use up the address owner's share; the second caps the mailbox.
const MAX_PER_REQUESTER = 5;
const MAX_PER_ADDRESS = 15;

const hash = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');
const newCode = () => String(crypto.randomInt(1_000_000)).padStart(6, '0');
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000);

export class SignupCodeError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code: string
  ) {
    super(message);
  }
}

const unavailable = () =>
  new SignupCodeError(
    'Could not send the code, try again later',
    503,
    'EMAIL_CODE_UNAVAILABLE'
  );
const tooMany = () =>
  new SignupCodeError(
    'Too many codes, try again later',
    429,
    'EMAIL_CODE_LIMIT'
  );
const expired = () =>
  new SignupCodeError(
    'This code has expired, sign up again',
    400,
    'EMAIL_CODE_EXPIRED'
  );

/** Takes one place atomically, so parallel requests cannot pass the cap together. */
async function take(key: string, max: number) {
  const row = await SignupQuota.findOneAndUpdate(
    { _id: hash(key) },
    {
      $inc: { count: 1 },
      $setOnInsert: { expiresAt: inMinutes(KEPT_MINUTES) },
    },
    { upsert: true, new: true }
  );
  if (row.count > max) throw tooMany();
}

export class PendingSignupService {
  /** Returns the secret that only the device which asked holds. */
  static async start(
    email: string,
    passwordHash: string,
    profile: Record<string, unknown>,
    requester: string
  ): Promise<string> {
    const address = normalizeEmail(email);
    await take(`${address}|${requester}`, MAX_PER_REQUESTER);
    await take(address, MAX_PER_ADDRESS);

    const token = crypto.randomBytes(32).toString('hex');
    const code = newCode();
    const pending = await PendingSignup.create({
      tokenHash: hash(token),
      email: address,
      passwordHash,
      profile,
      codeHash: hash(code),
      codeExpiresAt: inMinutes(CODE_MINUTES),
      sentAt: new Date(),
      expiresAt: inMinutes(KEPT_MINUTES),
    });
    try {
      await MailService.sendSignupCode(address, code);
    } catch {
      await pending.deleteOne();
      throw unavailable();
    }
    return token;
  }

  static async resend(token: string): Promise<void> {
    const code = newCode();
    const pending = await PendingSignup.findOneAndUpdate(
      {
        tokenHash: hash(token),
        expiresAt: { $gt: new Date() },
        sends: { $lt: MAX_SENDS },
        attempts: { $lt: MAX_ATTEMPTS },
        sentAt: { $lte: new Date(Date.now() - RESEND_AFTER_SECONDS * 1000) },
      },
      {
        $set: {
          codeHash: hash(code),
          codeExpiresAt: inMinutes(CODE_MINUTES),
          sentAt: new Date(),
        },
        $inc: { sends: 1 },
      },
      { new: true }
    );
    if (!pending) {
      if (!(await PendingSignup.exists({ tokenHash: hash(token) })))
        throw expired();
      throw tooMany();
    }
    await take(pending.email, MAX_PER_ADDRESS);
    try {
      await MailService.sendSignupCode(pending.email, code);
    } catch {
      throw unavailable();
    }
  }

  /** Uses up one attempt; the pending sign-up is returned once, to one caller. */
  static async confirm(token: string, code: string) {
    // counted before comparing, so parallel guesses cannot share an attempt
    const pending = await PendingSignup.findOneAndUpdate(
      {
        tokenHash: hash(token),
        attempts: { $lt: MAX_ATTEMPTS },
        codeExpiresAt: { $gt: new Date() },
      },
      { $inc: { attempts: 1 } },
      { new: true }
    );
    if (!pending) throw expired();
    if (hash(code) !== pending.codeHash)
      throw new SignupCodeError('Wrong code', 400, 'EMAIL_CODE_INVALID');
    const claimed = await PendingSignup.deleteOne({ _id: pending._id });
    if (!claimed.deletedCount) throw expired();
    await PendingSignup.deleteMany({ email: pending.email });
    return pending;
  }
}
