import { Request, Response, NextFunction } from 'express';
import logger from '../services/logger.service';

/**
 * Request Logger Middleware
 *
 * Features:
 * - Log all incoming requests
 * - Track request duration
 * - Include request/response details
 * - Color-coded console output (development)
 */

interface RequestLogData {
  method: string;
  path: string;
  statusCode?: number;
  duration?: number;
  ip?: string;
  userAgent?: string;
  userId?: string;
  errorMessage?: string;
}

/**
 * Main request logger middleware
 */
export const requestLogger = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const startTime = Date.now();

  // Generate unique request ID
  const requestId = Math.random().toString(36).substr(2, 9);
  req.id = requestId;
  res.setHeader('X-Request-ID', requestId);

  // Log request start
  const context = {
    requestId,
    userId: req.user_id,
    ip: req.ip || req.socket.remoteAddress,
    method: req.method,
    path: req.path,
    userAgent: req.get('user-agent'),
  };
  logger.debug(`→ Incoming ${req.method} ${req.path}`, context);

  // Capture original end function
  const originalEnd = res.end;

  // Override end function to log response
  res.end = function (this: Response, ...endArgs: any[]): Response {
    // Calculate duration
    const duration = Date.now() - startTime;

    // Extract user ID if available
    const userId = req.user_id;

    // Prepare log data
    const logData: RequestLogData = {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration,
      ip: req.ip || req.socket.remoteAddress,
      userAgent: req.get('user-agent'),
      userId,
    };

    // Log based on status code
    const level =
      res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';

    const message = `← ${req.method} ${req.path} ${res.statusCode} ${duration}ms`;

    if (level === 'error') {
      logger.error(message, undefined, context, logData);
    } else if (level === 'warn') {
      logger.warn(message, context, logData);
    } else {
      logger.info(message, context, logData);
    }

    // Call original end function
    return originalEnd.apply(this, endArgs as any);
  };

  next();
};

export default requestLogger;
