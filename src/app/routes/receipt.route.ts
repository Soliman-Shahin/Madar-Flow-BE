import { Router, Request, Response } from 'express';
import { z } from 'zod';
import {
  verifyAccessToken,
  AuthenticatedRequest,
} from '../middleware/access.middleware';
import { attachPlanContext } from '../middleware/plan.middleware';
import { PlanRequest } from '../middleware/permission.middleware';
import { validateRequestWithZod } from '../middleware';
import { createRateLimiter } from '../middleware/rate-limit.middleware';
import { sendError, sendSuccess } from '../shared/helper';
import {
  receiptScanService,
  scanLimitFor,
} from '../services/receipt-extract.service';
import logger from '../utils/logger';
import { StoredReceipt } from '../models/stored-receipt.model';

const router = Router();

// The cost of a scan is real even on a free model: one photo every few seconds
// is plenty for a person at a till.
const scanRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 6,
  message: 'Too many receipt scans, please wait a moment',
});

const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

const extractSchema = z.object({
  image: z
    .string()
    .regex(
      /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/,
      'Invalid image'
    )
    .max(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64),
  locale: z.enum(['en', 'ar']).optional(),
});

router.use(verifyAccessToken, attachPlanContext);

// POST /v1/receipts/extract  { image: "data:image/jpeg;base64,..." }
// 501 when no reader is configured, 429 when the plan's monthly allowance is
// used up. In both cases the app reads the receipt on the device instead.
router.post(
  '/extract',
  scanRateLimiter,
  validateRequestWithZod(extractSchema),
  async (req: Request, res: Response) => {
    const userId = (req as AuthenticatedRequest).user_id as string;
    const ctx = (req as PlanRequest).planContext;
    if (!receiptScanService.available) {
      return sendError(
        res,
        'Online receipt reading is not available',
        501,
        'RECEIPT_AI_UNAVAILABLE'
      );
    }
    const limit = scanLimitFor(ctx?.limits, ctx?.planSlug ?? 'free');
    if (!(await receiptScanService.reserve(userId, limit))) {
      return sendError(
        res,
        'Monthly receipt scan allowance used up',
        429,
        'RECEIPT_SCAN_LIMIT'
      );
    }
    try {
      const { image, locale } = req.body as z.infer<typeof extractSchema>;
      const [, mime, base64] = /^data:(image\/[a-z]+);base64,(.*)$/.exec(
        image
      )!;
      const data = await receiptScanService.extract(
        { mime, base64 },
        locale ?? 'en'
      );
      return sendSuccess(res, data, 'Receipt read');
    } catch (err) {
      await receiptScanService.release(userId).catch(() => undefined);
      // the image is never logged; only that a read failed
      logger.warn('receipt extraction failed', {
        message: (err as Error)?.message,
      });
      return sendError(
        res,
        'Could not read the receipt',
        502,
        'RECEIPT_AI_FAILED'
      );
    }
  }
);

// GET /v1/receipts/usage -> { used, limit }
router.get('/usage', async (req: Request, res: Response) => {
  const userId = (req as AuthenticatedRequest).user_id as string;
  const ctx = (req as PlanRequest).planContext;
  const limit = scanLimitFor(ctx?.limits, ctx?.planSlug ?? 'free');
  return sendSuccess(
    res,
    {
      used: await receiptScanService.used(userId),
      limit,
      available: receiptScanService.available,
    },
    'Receipt usage'
  );
});

// ---- Receipts kept with their transaction, so they follow the person to any
// device. Private to the account; the picture itself is never logged. ----

const KEY_RE = /^[A-Za-z0-9_-]{4,80}$/;
const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

const storedSchema = z.object({
  merchant: z.string().max(120).optional(),
  total: z.number().finite().optional(),
  currency: z.string().max(8).optional(),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        amount: z.number().finite(),
      })
    )
    .max(80),
  source: z.enum(['offline', 'online']),
  reviewed: z.boolean().optional(),
  scannedAt: z.string().datetime(),
  thumb: z.string().regex(DATA_URL_RE, 'Invalid thumbnail').max(150_000),
  image: z.string().regex(DATA_URL_RE, 'Invalid image').max(700_000).optional(),
});

// Receipts live in the database, which is small. Past the first number a receipt is
// kept with its thumbnail only (the phone still has the picture); past the second a
// new one is refused. GET /stored answers with at most this many as well.
export const MAX_STORED_PICTURES = 100;
export const MAX_STORED_RECEIPTS = 500;

const storedWriteLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
  message: 'Too many receipt updates, please wait a moment',
});

const keyOf = (req: Request): string | null => {
  const key = String(req.params.key ?? '');
  return KEY_RE.test(key) ? key : null;
};

const toDto = (doc: {
  key: string;
  merchant?: string;
  total?: number;
  currency?: string;
  items: Array<{ name: string; amount: number }>;
  source: string;
  reviewed?: boolean;
  scannedAt: Date;
  thumb: string;
  image?: string;
  updatedAt?: Date;
}) => ({
  key: doc.key,
  merchant: doc.merchant,
  total: doc.total,
  currency: doc.currency,
  items: doc.items,
  source: doc.source,
  reviewed: !!doc.reviewed,
  scannedAt: doc.scannedAt,
  thumb: doc.thumb,
  image: doc.image,
  updatedAt: doc.updatedAt,
});

// GET /v1/receipts/stored?since=ISO -> receipts without the large picture
router.get('/stored', async (req: Request, res: Response) => {
  const userId = (req as AuthenticatedRequest).user_id as string;
  const since = req.query.since ? new Date(String(req.query.since)) : null;
  const filter: Record<string, unknown> = { user: userId };
  if (since && !Number.isNaN(since.getTime())) {
    filter.updatedAt = { $gt: since };
  }
  const docs = await StoredReceipt.find(filter)
    .select('-image')
    .sort({ updatedAt: 1 })
    .limit(MAX_STORED_RECEIPTS)
    .lean();
  return sendSuccess(res, docs.map(toDto), 'Receipts');
});

// GET /v1/receipts/stored/:key -> one receipt with its larger picture
router.get('/stored/:key', async (req: Request, res: Response) => {
  const userId = (req as AuthenticatedRequest).user_id as string;
  const key = keyOf(req);
  if (!key) return sendError(res, 'Invalid receipt key', 400, 'INVALID_KEY');
  const doc = await StoredReceipt.findOne({ user: userId, key }).lean();
  if (!doc) return sendError(res, 'Receipt not found', 404, 'NOT_FOUND');
  return sendSuccess(res, toDto(doc), 'Receipt');
});

// PUT /v1/receipts/stored/:key -> create or replace
router.put(
  '/stored/:key',
  storedWriteLimiter,
  validateRequestWithZod(storedSchema),
  async (req: Request, res: Response) => {
    const userId = (req as AuthenticatedRequest).user_id as string;
    const key = keyOf(req);
    if (!key) return sendError(res, 'Invalid receipt key', 400, 'INVALID_KEY');
    const body = req.body as z.infer<typeof storedSchema>;
    const count = await StoredReceipt.countDocuments({ user: userId });
    if (
      count >= MAX_STORED_RECEIPTS &&
      !(await StoredReceipt.exists({ user: userId, key }))
    ) {
      return sendError(res, 'Receipt storage is full', 403, 'RECEIPTS_FULL');
    }
    const doc = await StoredReceipt.findOneAndUpdate(
      { user: userId, key },
      {
        $set: {
          merchant: body.merchant,
          total: body.total,
          currency: body.currency,
          items: body.items,
          source: body.source,
          reviewed: !!body.reviewed,
          scannedAt: new Date(body.scannedAt),
          thumb: body.thumb,
          ...(body.image && count < MAX_STORED_PICTURES
            ? { image: body.image }
            : {}),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return sendSuccess(
      res,
      { key, updatedAt: doc?.updatedAt },
      'Receipt saved'
    );
  }
);

// DELETE /v1/receipts/stored/:key
router.delete(
  '/stored/:key',
  storedWriteLimiter,
  async (req: Request, res: Response) => {
    const userId = (req as AuthenticatedRequest).user_id as string;
    const key = keyOf(req);
    if (!key) return sendError(res, 'Invalid receipt key', 400, 'INVALID_KEY');
    await StoredReceipt.deleteOne({ user: userId, key });
    return sendSuccess(res, { key }, 'Receipt removed');
  }
);

export default router;
