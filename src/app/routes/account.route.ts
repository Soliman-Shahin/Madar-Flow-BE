import { Router, Request, Response } from 'express';
import { z } from 'zod';
import {
  verifyAccessToken,
  AuthenticatedRequest,
} from '../middleware/access.middleware';
import { attachPlanContext } from '../middleware/plan.middleware';
import { PlanRequest } from '../middleware/permission.middleware';
import { validateRequestWithZod } from '../middleware';
import { Account } from '../models/account.model';
import { sendError, sendSuccess } from '../shared/helper';
import {
  accountSchema,
  accountClientIdParam,
} from '../validations/account.validation';
import { accountLimitFor } from '../services/capture-limits';
import { editTime, softDelete } from '../shared/edit-time';
import logger from '../utils/logger';

const router = Router();
router.use(verifyAccessToken, attachPlanContext);

const userOf = (req: Request) =>
  (req as AuthenticatedRequest).user_id as string;

const dto = (a: any) => ({
  clientId: a.clientId,
  _id: String(a._id),
  name: a.name,
  kind: a.kind,
  currency: a.currency,
  openingBalance: a.openingBalance ?? 0,
  icon: a.icon ?? null,
  color: a.color ?? null,
  reportedBalance: a.reportedBalance ?? null,
  matchHints: a.matchHints ?? null,
  isArchived: !!a.isArchived,
  isDeleted: !!a.isDeleted,
  updatedAt: a.clientUpdatedAt,
});

const limitOf = (req: Request): number | null => {
  const ctx = (req as PlanRequest).planContext;
  return accountLimitFor(ctx?.limits, ctx?.planSlug ?? 'free');
};

const countLive = (user: string) =>
  Account.countDocuments({ user, isDeleted: { $ne: true } });

// GET /v1/accounts — everything this person keeps, deletions included so their
// other devices can remove them too.
router.get('/', async (req: Request, res: Response) => {
  const rows = await Account.find({ user: userOf(req) })
    .sort({ createdAt: 1 })
    .limit(500)
    .lean();
  return sendSuccess(res, rows.map(dto), 'Accounts');
});

// GET /v1/accounts/usage -> { used, limit }
router.get('/usage', async (req: Request, res: Response) => {
  const used = await countLive(userOf(req));
  return sendSuccess(res, { used, limit: limitOf(req) }, 'Account usage');
});

// PUT /v1/accounts/:clientId — create or update (safe to retry).
router.put(
  '/:clientId',
  validateRequestWithZod(accountSchema),
  async (req: Request, res: Response) => {
    const id = accountClientIdParam.safeParse(req.params.clientId);
    if (!id.success)
      return sendError(res, 'Invalid id', 400, 'VALIDATION_ERROR');
    const user = userOf(req);
    // the validator checks the request; parse again for the coerced dates
    const parsed = accountSchema.safeParse(req.body);
    if (!parsed.success)
      return sendError(res, 'Invalid account', 400, 'VALIDATION_ERROR');
    const body: z.infer<typeof accountSchema> = parsed.data;
    const existing = await Account.findOne({ user, clientId: id.data });
    if (existing && existing.clientUpdatedAt > body.updatedAt) {
      // The copy on the server is newer, or it was deleted after this edit (a create sent again
      // must not bring it back): keep it and tell the phone.
      return sendSuccess(res, dto(existing), 'Server copy is newer');
    }

    // A new account, or one that was removed and is being brought back, takes
    // up a place in the plan.
    const takesAPlace = !existing || existing.isDeleted;
    const limit = takesAPlace ? limitOf(req) : null;
    const limitError = (used: number) => {
      const ctx = (req as PlanRequest).planContext;
      return sendError(
        res,
        'Plan limit reached: accounts',
        403,
        'PLAN_LIMIT_EXCEEDED',
        {
          limitType: 'accounts',
          currentCount: used,
          maxAllowed: limit,
          planSlug: ctx?.planSlug ?? 'free',
        }
      );
    };
    if (takesAPlace) {
      if (limit !== null) {
        const used = await countLive(user);
        if (used >= limit) return limitError(used);
      }
    }

    const fields = {
      name: body.name,
      kind: body.kind,
      currency: body.currency,
      openingBalance: body.openingBalance,
      icon: body.icon,
      color: body.color,
      isArchived: body.isArchived,
      reportedBalance: body.reportedBalance,
      matchHints: body.matchHints,
      isDeleted: false,
      clientUpdatedAt: editTime(body.updatedAt),
    };
    try {
      const saved = await Account.findOneAndUpdate(
        { user, clientId: id.data },
        { $set: fields, $setOnInsert: { user, clientId: id.data } },
        { upsert: true, returnDocument: 'after', runValidators: true }
      ).lean();

      // The check above and the write are not one step, so two requests made
      // at the same moment could both pass it. Count again now that this one
      // is stored; if the plan is exceeded, undo it. When the requests race,
      // both may be refused, never both accepted: the phone simply retries.
      if (limit !== null) {
        const usedNow = await countLive(user);
        if (usedNow > limit) {
          if (existing) {
            await Account.updateOne(
              { _id: saved!._id },
              {
                $set: {
                  isDeleted: true,
                  clientUpdatedAt: existing.clientUpdatedAt,
                },
              }
            );
          } else {
            await Account.deleteOne({ _id: saved!._id });
          }
          return limitError(usedNow - 1);
        }
      }
      return sendSuccess(res, dto(saved), 'Saved');
    } catch (e) {
      logger.warn('account save failed', { message: (e as Error)?.message });
      return sendError(res, 'Could not save', 500, 'ACCOUNT_SAVE_FAILED');
    }
  }
);

// DELETE /v1/accounts/:clientId — soft delete. Transactions that pointed at it
// keep their data; the phone shows them as "no account".
router.delete('/:clientId', async (req: Request, res: Response) => {
  const id = accountClientIdParam.safeParse(req.params.clientId);
  if (!id.success) return sendError(res, 'Invalid id', 400, 'VALIDATION_ERROR');
  await Account.updateOne(
    { user: userOf(req), clientId: id.data, isDeleted: { $ne: true } },
    softDelete(),
    { updatePipeline: true }
  );
  return sendSuccess(res, {}, 'Removed');
});

export default router;
