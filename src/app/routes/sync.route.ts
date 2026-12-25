import { Router } from 'express';
import { syncController } from '../controllers/sync.controller';
import { verifyAccessToken } from '../middleware/access.middleware';
import { rateLimitSync, validateSyncData } from '../middleware/sync.middleware';
import { validateRequest } from '../middleware/validation.middleware';
import { body, query } from 'express-validator';

const router = Router();

// Apply JWT auth middleware to all sync routes
router.use(verifyAccessToken);

// Per-user limit; it has to sit after authentication to know who is calling.
router.use(rateLimitSync(100, 15 * 60 * 1000));
router.use(validateSyncData);

// ==================== SYNC DATA ROUTES ====================

/**
 * @route GET /sync/pull
 * @desc Pull sync data from server
 * @access Private
 */
router.get(
  '/pull',
  [
    query('lastSyncTime')
      .optional()
      .isISO8601()
      .withMessage('Invalid lastSyncTime format'),
    query('entityType')
      .optional()
      .isIn(['expense', 'category', 'user'])
      .withMessage('Invalid entityType'),
    query('limit')
      .optional()
      .isInt({ min: 1, max: 100 })
      .withMessage('Limit must be between 1 and 100'),
    query('offset')
      .optional()
      .isInt({ min: 0 })
      .withMessage('Offset must be non-negative'),
    validateRequest,
  ],
  (req: any, res: any, next: any) => {
    syncController.pullData(req, res, next);
  }
);

/**
 * @route POST /sync/push
 * @desc Push sync data to server
 * @access Private
 */
router.post(
  '/push',
  [
    body('entities').isArray().withMessage('Entities must be an array'),
    body('entities.*._entityType')
      .isIn(['expense', 'category', 'user'])
      .withMessage('Invalid entity type'),
    body('entities.*._id').notEmpty().withMessage('Entity ID is required'),
    validateRequest,
  ],
  (req: any, res: any, next: any) => {
    syncController.pushData(req, res, next);
  }
);

// ==================== CONFLICT RESOLUTION ROUTES ====================

/**
 * @route GET /sync/conflicts
 * @desc Get user conflicts
 * @access Private
 */
router.get('/conflicts', (req: any, res: any, next: any) => {
  syncController.getConflicts(req, res, next);
});

/**
 * @route POST /sync/conflicts/resolve
 * @desc Resolve a conflict
 * @access Private
 */
router.post(
  '/conflicts/resolve',
  [
    body('entityId').notEmpty().withMessage('Entity ID is required'),
    body('entityType')
      .isIn(['expense', 'category', 'user'])
      .withMessage('Invalid entity type'),
    body('resolution')
      .isIn(['local', 'server', 'merge'])
      .withMessage('Invalid resolution type'),
    body('mergedData')
      .optional()
      .isObject()
      .withMessage('Merged data must be an object'),
    validateRequest,
  ],
  (req: any, res: any, next: any) => {
    syncController.resolveConflict(req, res, next);
  }
);

/**
 * @route GET /sync/status
 * @desc Get sync status
 * @access Private
 */
router.get('/status', (req: any, res: any, next: any) => {
  syncController.getSyncStatus(req, res, next);
});

export default router;
