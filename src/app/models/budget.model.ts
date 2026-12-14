import { Schema, model, Types } from 'mongoose';

/**
 * A monthly spending limit: one for a single category, or one for everything
 * the person spends in the month. The phone works the balance out from the
 * transactions it already has, so only the limit is stored here.
 *
 * `clientId` is fixed by the phone for the scope (`b_overall`, `b_cat_<id>`), so
 * setting the same budget twice, even from two phones, updates one record.
 * Categories are referenced by the id the phone knows them by, as on transactions.
 */
export const BUDGET_SCOPES = ['overall', 'category'] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

export interface IBudget {
  user: Types.ObjectId;
  clientId: string;
  scope: BudgetScope;
  categoryId?: string;
  amount: number;
  currency: string;
  isDeleted: boolean;
  clientUpdatedAt: Date;
}

const budgetSchema = new Schema<IBudget>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, required: true, maxlength: 80 },
    scope: { type: String, enum: BUDGET_SCOPES, required: true, immutable: true },
    categoryId: { type: String, maxlength: 64, immutable: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, match: /^[A-Z]{3}$/ },
    isDeleted: { type: Boolean, default: false },
    clientUpdatedAt: { type: Date, required: true },
  },
  { timestamps: true }
);

budgetSchema.index({ user: 1, clientId: 1 }, { unique: true });
budgetSchema.index({ user: 1, isDeleted: 1 });

export const Budget = model<IBudget>('Budget', budgetSchema);
