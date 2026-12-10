import { z } from 'zod';
import { ACCOUNT_KINDS } from '../models/account.model';

const code = z.string().regex(/^[A-Z]{3}$/);
const amount = z.number().finite().min(-1_000_000_000).max(1_000_000_000);

export const accountSchema = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(ACCOUNT_KINDS),
  currency: code,
  /** Negative is allowed: a credit card can start in debt. */
  openingBalance: amount.default(0),
  icon: z.string().trim().max(40).optional(),
  color: z.string().trim().max(20).optional(),
  isArchived: z.boolean().default(false),
  reportedBalance: z
    .object({
      amount,
      at: z.coerce.date(),
      source: z.enum(['sms', 'notification', 'manual']),
    })
    .optional(),
  matchHints: z
    .object({
      senderIds: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
      last4: z
        .array(z.string().regex(/^\d{4}$/))
        .max(10)
        .optional(),
    })
    .optional(),
  /** When the person last edited it on their phone: the newer copy wins. */
  updatedAt: z.coerce.date(),
});

export type AccountInput = z.infer<typeof accountSchema>;

export const accountClientIdParam = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid id');
