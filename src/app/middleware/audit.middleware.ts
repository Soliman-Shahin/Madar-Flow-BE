import { errorMessage, asError } from '../shared/errors';
import { Request, Response, NextFunction } from 'express';
import { auditLogService } from '../services/audit-log.service';
import { AuditAction } from '../models/audit-log.model';
import { AuthenticatedRequest } from './access.middleware';
import logger from '../services/logger.service';

/**
 * Audit Middleware
 *
 * Automatically logs requests to sensitive endpoints
 */

/**
 * Log the current request to audit log
 */
export const auditRequest = (action: AuditAction) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authReq = req as AuthenticatedRequest;

    try {
      // Capture the original res.json to log after response
      const originalJson = res.json.bind(res);

      res.json = function (body: any) {
        const success = res.statusCode >= 200 && res.statusCode < 400;

        // Log asynchronously to not block the response
        setImmediate(() => {
          auditLogService
            .log({
              actorId: authReq.user_id,
              actorRole: authReq.user?.role,
              actorEmail: authReq.user?.email,
              action,
              success,
              errorMessage: success ? undefined : body?.message,
              req,
            })
            .catch((err: any) => {
              logger.error('Failed to log audit entry:', err.message);
            });
        });

        return originalJson(body);
      };

      next();
    } catch (error: unknown) {
      logger.error('Error in audit middleware:', asError(error));
      next();
    }
  };
};
