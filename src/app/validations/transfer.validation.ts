import { z } from 'zod';
import { TRANSFER_SOURCES } from '../models/transfer.model';

const accountRef = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const transferSchema = z
  .object({
    fromAccountId: accountRef,
    toAccountId: accountRef,
    amount: z.number().finite().positive().max(1_000_000_000),
    currency: z.string().regex(/^[A-Z]{3}$/),
    date: z.coerce.date(),
    note: z.string().trim().max(200).optional(),
    source: z.enum(TRANSFER_SOURCES).default('manual'),
    captureRef: z.string().trim().min(1).max(64).optional(),
    /** When the person last edited it on their phone: the newer copy wins. */
    updatedAt: z.coerce.date(),
  })
  .refine((t) => t.fromAccountId !== t.toAccountId, {
    message: 'A transfer needs two different accounts',
    path: ['toAccountId'],
  });

export const transferClientIdParam = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid id');
