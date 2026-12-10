import { z } from 'zod';
import { TRANSACTION_SOURCES } from '../services/capture-limits';

/** Same shape as the id the phone generates for its own records. */
export const accountRefSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid account id');

export const expenseSchema = z.object({
  description: z.string(),
  amount: z.number().positive(),
  category: z.string(), // Assuming category is an ID
  date: z.coerce.date(),
  /**
   * The account (cash, bank, wallet) this belongs to: the account's own
   * client id. Only ever resolved among the owner's accounts, so it is not
   * checked against the server: a phone may sync the transaction first.
   */
  accountId: accountRefSchema.nullable().optional(),
  /** Where it came from. Fixed when the transaction is created. */
  source: z.enum(TRANSACTION_SOURCES).optional(),
  /** Fingerprint of the captured notification, to avoid saving it twice. */
  captureRef: z.string().trim().min(1).max(64).optional(),
});
