import { Schema, model, Types, Document } from 'mongoose';

/** A sign-in that passed its first factor and waits for the code. No session exists yet. */
export interface TwoFactorChallengeDocument extends Document {
  tokenHash: string;
  userId: Types.ObjectId;
  method: 'password' | 'google_web' | 'google_native';
  attempts: number;
  expiresAt: Date;
}

const schema = new Schema<TwoFactorChallengeDocument>(
  {
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    method: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'two_factor_challenges' }
);

schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ userId: 1 });

export const TwoFactorChallenge = model<TwoFactorChallengeDocument>(
  'TwoFactorChallenge',
  schema
);
