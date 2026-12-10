import { Schema, model, Types } from 'mongoose';

/**
 * A place a person keeps money: cash in the pocket, a bank account, a mobile
 * wallet, a card. Transactions point at it by `clientId` (the id the phone
 * generates), so a phone can create an account and its transactions offline
 * and sync them in any order.
 *
 * The balance is not stored: the phone works it out from `openingBalance` and
 * the transactions of the account. `reportedBalance` is the last balance a
 * bank message showed, kept to spot money that was never recorded.
 */
export const ACCOUNT_KINDS = ['cash', 'bank', 'wallet', 'card', 'other'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export interface IAccount {
  user: Types.ObjectId;
  clientId: string;
  name: string;
  kind: AccountKind;
  currency: string;
  openingBalance: number;
  icon?: string;
  color?: string;
  reportedBalance?: {
    amount: number;
    at: Date;
    source: 'sms' | 'notification' | 'manual';
  };
  /** Helps recognise this account in a bank message (sender names, card tail). */
  matchHints?: { senderIds?: string[]; last4?: string[] };
  isArchived: boolean;
  isDeleted: boolean;
  clientUpdatedAt: Date;
}

const accountSchema = new Schema<IAccount>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true, maxlength: 64 },
    name: { type: String, required: true, maxlength: 60 },
    kind: { type: String, enum: ACCOUNT_KINDS, required: true },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    openingBalance: { type: Number, default: 0 },
    icon: { type: String, maxlength: 40 },
    color: { type: String, maxlength: 20 },
    reportedBalance: {
      type: new Schema(
        {
          amount: { type: Number, required: true },
          at: { type: Date, required: true },
          source: {
            type: String,
            enum: ['sms', 'notification', 'manual'],
            required: true,
          },
        },
        { _id: false }
      ),
      default: undefined,
    },
    matchHints: {
      type: new Schema(
        {
          senderIds: { type: [String], default: undefined },
          last4: { type: [String], default: undefined },
        },
        { _id: false }
      ),
      default: undefined,
    },
    isArchived: { type: Boolean, default: false },
    isDeleted: { type: Boolean, default: false },
    clientUpdatedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

accountSchema.index({ user: 1, clientId: 1 }, { unique: true });
accountSchema.index({ user: 1, isDeleted: 1 });

export const Account = model<IAccount>('Account', accountSchema);
