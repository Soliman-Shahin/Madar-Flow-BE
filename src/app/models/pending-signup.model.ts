import { Schema, model, Document } from 'mongoose';

/** A sign-up waiting for the code sent to its e-mail. No account exists until then. */
export interface PendingSignupDocument extends Document {
  tokenHash: string;
  email: string;
  passwordHash: string;
  requesterKey: string;
  profile: Record<string, unknown>;
  codeHash: string;
  codeExpiresAt: Date;
  attempts: number;
  sends: number;
  sentAt: Date;
  expiresAt: Date;
}

const schema = new Schema<PendingSignupDocument>(
  {
    tokenHash: { type: String, required: true, unique: true },
    email: { type: String, required: true, index: true },
    passwordHash: { type: String, required: true },
    requesterKey: { type: String, required: true },
    profile: { type: Schema.Types.Mixed, default: {} },
    codeHash: { type: String, required: true },
    codeExpiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    sends: { type: Number, default: 1 },
    sentAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'pending_signups' }
);

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const PendingSignup = model<PendingSignupDocument>(
  'PendingSignup',
  schema
);

/** Mails asked for in the last hour; `_id` is a hash of the address, alone or with the requester. */
const quota = new Schema<{ _id: string; count: number; expiresAt: Date }>(
  {
    _id: { type: String, required: true },
    count: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'signup_quotas' }
);
quota.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const SignupQuota = model('SignupQuota', quota);
