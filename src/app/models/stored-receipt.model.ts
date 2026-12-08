import { Schema, model, Types } from 'mongoose';

/**
 * A scanned receipt kept with its transaction so it follows the person to any
 * device: the items read (or corrected by them), the shop, the total, a small
 * thumbnail and, when it is small enough, the larger picture. Private to the
 * account and removed with it. `key` is the transaction's client id (or id).
 */
export interface IStoredReceipt {
  user: Types.ObjectId;
  key: string;
  merchant?: string;
  total?: number;
  currency?: string;
  items: Array<{ name: string; amount: number }>;
  source: 'offline' | 'online';
  reviewed: boolean;
  scannedAt: Date;
  thumb: string;
  image?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const storedReceiptSchema = new Schema<IStoredReceipt>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    key: { type: String, required: true },
    merchant: { type: String, maxlength: 120 },
    total: { type: Number },
    currency: { type: String, maxlength: 8 },
    items: [
      {
        _id: false,
        name: { type: String, required: true, maxlength: 120 },
        amount: { type: Number, required: true },
      },
    ],
    source: { type: String, enum: ['offline', 'online'], required: true },
    reviewed: { type: Boolean, default: false },
    scannedAt: { type: Date, required: true },
    thumb: { type: String, required: true },
    image: { type: String },
  },
  { timestamps: true }
);

storedReceiptSchema.index({ user: 1, key: 1 }, { unique: true });
storedReceiptSchema.index({ user: 1, updatedAt: 1 });

export const StoredReceipt = model<IStoredReceipt>(
  'StoredReceipt',
  storedReceiptSchema
);
