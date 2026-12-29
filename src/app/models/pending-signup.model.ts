import { Schema, model, Document } from 'mongoose';

/** A sign-up waiting for the code sent to its e-mail. No account exists until then. */
export interface PendingSignupDocument extends Document {
  tokenHash: string;
  email: string;
  passwordHash: string;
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
