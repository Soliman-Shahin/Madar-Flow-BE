import { Router, Request, Response } from 'express';
import { verifyAccessToken, AuthenticatedRequest } from '../middleware/access.middleware';
import { validateRequestWithZod } from '../middleware';
import { Budget } from '../models/budget.model';
import { sendError, sendSuccess } from '../shared/helper';
import { budgetSchema, budgetClientIdParam } from '../validations/budget.validation';
import { editTime, softDelete } from '../shared/edit-time';
import logger from '../utils/logger';

const router = Router();
router.use(verifyAccessToken);

/** One overall budget and one per category: this only stops runaway clients. */
const MAX_LIVE_BUDGETS = 500;
/** Deleted ones are kept so other phones learn of the deletion; this bounds them. */
const MAX_TOTAL_BUDGETS = 1500;

const userOf = (req: Request) => (req as AuthenticatedRequest).user_id as string;

const dto = (b: any) => ({
  clientId: b.clientId,
  scope: b.scope,
  categoryId: b.categoryId ?? null,
  amount: b.amount,
  currency: b.currency,
  isDeleted: !!b.isDeleted,
  updatedAt: b.clientUpdatedAt,
});

// GET /v1/budgets — everything, deletions included so other devices can drop them.
router.get('/', async (req: Request, res: Response) => {
  const rows = await Budget.find({ user: userOf(req) }).limit(MAX_TOTAL_BUDGETS).lean();
  return sendSuccess(res, rows.map(dto), 'Budgets');
});

// PUT /v1/budgets/:clientId — create or update (safe to retry).
router.put(
  '/:clientId',
  validateRequestWithZod(budgetSchema),
  async (req: Request, res: Response) => {
    const id = budgetClientIdParam.safeParse(req.params.clientId);
    if (!id.success) return sendError(res, 'Invalid id', 400, 'VALIDATION_ERROR');
    const parsed = budgetSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'Invalid budget', 400, 'VALIDATION_ERROR');
    const body = parsed.data;
    // the id must say what the body says, so one record can never mean two things
    const expected = body.scope === 'overall' ? 'b_overall' : `b_cat_${body.categoryId}`;
    if (id.data !== expected) return sendError(res, 'Id does not match the budget', 400, 'VALIDATION_ERROR');
    const user = userOf(req);
    const existing = await Budget.findOne({ user, clientId: id.data });

    if (existing && existing.clientUpdatedAt > body.updatedAt) {
      // newer, or deleted after this edit: a save sent again must not bring it back
      return sendSuccess(res, dto(existing), 'Server copy is newer');
    }

    const takesAPlace = !existing || existing.isDeleted;
    const tooMany = () => sendError(res, 'Too many budgets', 403, 'BUDGET_LIMIT_REACHED');
    if (takesAPlace) {
      const [live, total] = await Promise.all([
        Budget.countDocuments({ user, isDeleted: { $ne: true } }),
        existing ? Promise.resolve(0) : Budget.countDocuments({ user }),
      ]);
      if (live >= MAX_LIVE_BUDGETS || total >= MAX_TOTAL_BUDGETS) return tooMany();
    }

    try {
      const saved = await Budget.findOneAndUpdate(
        { user, clientId: id.data },
        {
          $set: {
            amount: body.amount,
            currency: body.currency,
            isDeleted: false,
            clientUpdatedAt: editTime(body.updatedAt),
          },
          // what a budget is for never changes after it exists
          $setOnInsert: {
            user,
            clientId: id.data,
            scope: body.scope,
            ...(body.categoryId ? { categoryId: body.categoryId } : {}),
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true }
      ).lean();

      if (takesAPlace) {
        const liveNow = await Budget.countDocuments({ user, isDeleted: { $ne: true } });
        if (liveNow > MAX_LIVE_BUDGETS) {
          if (existing) await Budget.updateOne({ _id: saved!._id }, { $set: { isDeleted: true, clientUpdatedAt: existing.clientUpdatedAt } });
          else await Budget.deleteOne({ _id: saved!._id });
          return tooMany();
        }
      }
      return sendSuccess(res, dto(saved), 'Saved');
    } catch (e) {
      logger.warn('budget save failed', { message: (e as Error)?.message });
      return sendError(res, 'Could not save', 500, 'BUDGET_SAVE_FAILED');
    }
  }
);

// DELETE /v1/budgets/:clientId — soft delete.
router.delete('/:clientId', async (req: Request, res: Response) => {
  const id = budgetClientIdParam.safeParse(req.params.clientId);
  if (!id.success) return sendError(res, 'Invalid id', 400, 'VALIDATION_ERROR');
  await Budget.updateOne(
    { user: userOf(req), clientId: id.data, isDeleted: { $ne: true } },
    softDelete(),
    { updatePipeline: true }
  );
  return sendSuccess(res, {}, 'Removed');
});

export default router;
