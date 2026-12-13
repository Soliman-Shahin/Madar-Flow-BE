import { Schema, model, Types } from 'mongoose';

/**
 * Money moved from one of the person's accounts to another (a cash withdrawal
 * is bank -> cash). It is not income and not spending, so it lives apart from
 * transactions: reports, categories and plan limits never see it. Only account
 * balances do: the phone takes `amount` off the source and adds it to the target.
 *
 * Accounts are referenced by their clientId, as on transactions.
 */
export const TRANSFER_SOURCES = ['manual', 'atm'] as const;
export type TransferSource = (typeof TRANSFER_SOURCES)[number];

export interface ITransfer {
  user: Types.ObjectId;
  clientId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  currency: string;
  date: Date;
  note?: string;
  source: TransferSource;
  /** Fingerprint of the detected message this came from; keeps one message from making two. */
  captureRef?: string;
  isDeleted: boolean;
  clientUpdatedAt: Date;
}

const transferSchema = new Schema<ITransfer>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true, maxlength: 64 },
    fromAccountId: { type: String, required: true, maxlength: 64 },
    toAccountId: { type: String, required: true, maxlength: 64 },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    date: { type: Date, required: true },
    note: { type: String, maxlength: 200 },
    source: { type: String, enum: TRANSFER_SOURCES, default: 'manual', immutable: true },
    captureRef: { type: String, maxlength: 64, immutable: true },
    isDeleted: { type: Boolean, default: false },
    clientUpdatedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

transferSchema.index({ user: 1, clientId: 1 }, { unique: true });
transferSchema.index({ user: 1, isDeleted: 1, date: -1 });
transferSchema.index(
  { user: 1, captureRef: 1 },
  { partialFilterExpression: { captureRef: { $type: 'string' } } }
);

export const Transfer = model<ITransfer>('Transfer', transferSchema);
