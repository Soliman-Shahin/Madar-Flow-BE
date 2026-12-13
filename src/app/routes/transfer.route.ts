import { Router, Request, Response } from 'express';
import { verifyAccessToken, AuthenticatedRequest } from '../middleware/access.middleware';
import { validateRequestWithZod } from '../middleware';
import { Transfer } from '../models/transfer.model';
import { sendError, sendSuccess } from '../shared/helper';
import { transferSchema, transferClientIdParam } from '../validations/transfer.validation';
import logger from '../utils/logger';

const router = Router();
router.use(verifyAccessToken);

/** A generous ceiling that only stops runaway clients. */
const MAX_LIVE_TRANSFERS = 20000;
/** Deleted ones are kept so other phones learn of the deletion; this bounds them. */
const MAX_TOTAL_TRANSFERS = 50000;

const userOf = (req: Request) => (req as AuthenticatedRequest).user_id as string;

const dto = (t: any) => ({
  clientId: t.clientId,
  fromAccountId: t.fromAccountId,
  toAccountId: t.toAccountId,
  amount: t.amount,
  currency: t.currency,
  date: t.date,
  note: t.note ?? null,
  source: t.source,
  captureRef: t.captureRef ?? null,
  isDeleted: !!t.isDeleted,
  updatedAt: t.clientUpdatedAt,
});

// GET /v1/transfers — everything, deletions included so other devices can drop them.
router.get('/', async (req: Request, res: Response) => {
  const rows = await Transfer.find({ user: userOf(req) })
    .sort({ date: -1 })
    .limit(5000)
    .lean();
  return sendSuccess(res, rows.map(dto), 'Transfers');
});

// PUT /v1/transfers/:clientId — create or update (safe to retry).
router.put(
  '/:clientId',
  validateRequestWithZod(transferSchema),
  async (req: Request, res: Response) => {
    const id = transferClientIdParam.safeParse(req.params.clientId);
    if (!id.success) return sendError(res, 'Invalid id', 400, 'VALIDATION_ERROR');
    const parsed = transferSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'Invalid transfer', 400, 'VALIDATION_ERROR');
    const body = parsed.data;
    const user = userOf(req);
    const existing = await Transfer.findOne({ user, clientId: id.data });

    // a new transfer, or a deleted one being brought back, takes up a place
    const takesAPlace = !existing || existing.isDeleted;
    const tooMany = () =>
      sendError(res, 'Too many transfers', 403, 'TRANSFER_LIMIT_REACHED');
    if (takesAPlace) {
      const [live, total] = await Promise.all([
        Transfer.countDocuments({ user, isDeleted: { $ne: true } }),
        existing ? Promise.resolve(0) : Transfer.countDocuments({ user }),
      ]);
      if (live >= MAX_LIVE_TRANSFERS || total >= MAX_TOTAL_TRANSFERS) return tooMany();
      // one detected message never makes two transfers, even from two phones
      if (!existing && body.captureRef) {
        const dup = await Transfer.findOne({ user, captureRef: body.captureRef });
        if (dup) return sendSuccess(res, dto(dup), 'Already recorded');
      }
    } else if (existing.clientUpdatedAt > body.updatedAt) {
      return sendSuccess(res, dto(existing), 'Server copy is newer');
    }

    try {
      const saved = await Transfer.findOneAndUpdate(
        { user, clientId: id.data },
        {
          $set: {
            fromAccountId: body.fromAccountId,
            toAccountId: body.toAccountId,
            amount: body.amount,
            currency: body.currency,
            date: body.date,
            note: body.note,
            isDeleted: false,
            clientUpdatedAt: body.updatedAt,
          },
          // source and captureRef never change after the transfer exists
          $setOnInsert: {
            user,
            clientId: id.data,
            source: body.source,
            ...(body.captureRef ? { captureRef: body.captureRef } : {}),
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true }
      ).lean();

      // the check and the write are separate steps, so requests made at the
      // same moment could all pass it: count again and undo this one if over
      if (takesAPlace) {
        const liveNow = await Transfer.countDocuments({ user, isDeleted: { $ne: true } });
        if (liveNow > MAX_LIVE_TRANSFERS) {
          if (existing) await Transfer.updateOne({ _id: saved!._id }, { $set: { isDeleted: true, clientUpdatedAt: existing.clientUpdatedAt } });
          else await Transfer.deleteOne({ _id: saved!._id });
          return tooMany();
        }
      }
      return sendSuccess(res, dto(saved), 'Saved');
    } catch (e) {
      logger.warn('transfer save failed', { message: (e as Error)?.message });
      return sendError(res, 'Could not save', 500, 'TRANSFER_SAVE_FAILED');
    }
  }
);

// DELETE /v1/transfers/:clientId — soft delete.
router.delete('/:clientId', async (req: Request, res: Response) => {
  const id = transferClientIdParam.safeParse(req.params.clientId);
  if (!id.success) return sendError(res, 'Invalid id', 400, 'VALIDATION_ERROR');
  await Transfer.updateOne(
    { user: userOf(req), clientId: id.data },
    { $set: { isDeleted: true, clientUpdatedAt: new Date() } }
  );
  return sendSuccess(res, {}, 'Removed');
});

export default router;
