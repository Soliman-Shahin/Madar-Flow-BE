import { z } from 'zod';
import { BUDGET_SCOPES } from '../models/budget.model';

const categoryRef = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const budgetSchema = z
  .object({
    scope: z.enum(BUDGET_SCOPES),
    /** Required for a category budget, absent for the overall one. */
    categoryId: categoryRef.optional(),
    amount: z.number().finite().positive().max(1_000_000_000),
    currency: z.string().regex(/^[A-Z]{3}$/),
    /** When the person last edited it on their phone: the newer copy wins. */
    updatedAt: z.coerce.date(),
  })
  .refine((b) => (b.scope === 'category' ? !!b.categoryId : !b.categoryId), {
    message: 'A category budget needs a category, an overall one must not have one',
    path: ['categoryId'],
  });

/** `b_overall` or `b_cat_<category>`: the id says what the budget is for. */
export const budgetClientIdParam = z
  .string()
  .regex(/^b_(overall|cat_[A-Za-z0-9_-]{1,64})$/, 'Invalid id');
