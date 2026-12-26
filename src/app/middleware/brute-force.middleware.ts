import logger from '../services/logger.service';
import { Request, Response, NextFunction } from 'express';
import { sendError } from '../shared/helper';

/**
 * Brute Force Protection Middleware
 *
 * Features:
 * - Track failed login attempts
 * - Progressive delays (exponential backoff)
 * - Account lockout after threshold
 * - IP-based and account-based tracking
 * - Automatic unlock after cooldown period
 */

interface FailedAttempt {
  count: number;
  firstAttemptTime: number;
  lastAttemptTime: number;
  lockedUntil?: number;
  /** Requests still being checked. */
  pending?: number;
}

interface BruteForceConfig {
  maxFailedAttempts: number; // Max failed attempts before lockout
  lockoutDurationMs: number; // How long to lock the account
  windowMs: number; // Time window to track attempts
  progressiveDelay: boolean; // Enable progressive delays
}

const defaultConfig: BruteForceConfig = {
  maxFailedAttempts: 5,
  lockoutDurationMs: 15 * 60 * 1000, // 15 minutes
  windowMs: 15 * 60 * 1000, // 15 minutes
  // Disable artificial delays locally — they caused 15s+ waits and client timeouts
  progressiveDelay: process.env.NODE_ENV === 'production',
};

// shortcut: counters live in this process's memory. Fine for one server instance; with two or
// more, attackers get N times the attempts. Move to shared storage (e.g. Redis) before scaling out.
class BruteForceProtection {
  private ipAttempts: Map<string, FailedAttempt> = new Map();
  private emailAttempts: Map<string, FailedAttempt> = new Map();
  private config: BruteForceConfig;
  private cleanupInterval: NodeJS.Timeout;

  constructor(config?: Partial<BruteForceConfig>) {
    this.config = { ...defaultConfig, ...config };

    // Cleanup old entries every 5 minutes
    this.cleanupInterval = setInterval(() => this.cleanup(), 5 * 60 * 1000);
  }

  private cleanup() {
    const now = Date.now();
    const windowEnd = now - this.config.windowMs;

    // Cleanup IP attempts
    for (const [ip, attempt] of this.ipAttempts.entries()) {
      if (
        attempt.lastAttemptTime < windowEnd &&
        (!attempt.lockedUntil || attempt.lockedUntil < now)
      ) {
        this.ipAttempts.delete(ip);
      }
    }

    // Cleanup email attempts
    for (const [email, attempt] of this.emailAttempts.entries()) {
      if (
        attempt.lastAttemptTime < windowEnd &&
        (!attempt.lockedUntil || attempt.lockedUntil < now)
      ) {
        this.emailAttempts.delete(email);
      }
    }
  }

  private getIp(req: Request): string {
    return req.ip || req.socket.remoteAddress || 'unknown';
  }

  private getAttempt(
    key: string,
    store: Map<string, FailedAttempt>
  ): FailedAttempt {
    const now = Date.now();
    let attempt = store.get(key);

    // A running lock outlives the window it started in.
    const locked = (attempt?.lockedUntil ?? 0) > now;
    if (
      !attempt ||
      (!locked && now - attempt.firstAttemptTime > this.config.windowMs)
    ) {
      attempt = {
        count: 0,
        firstAttemptTime: now,
        lastAttemptTime: now,
      };
      store.set(key, attempt);
    }

    return attempt;
  }

  /**
   * Check if request should be blocked before authentication
   */
  public checkBeforeAuth() {
    return async (req: Request, res: Response, next: NextFunction) => {
      const ip = this.getIp(req);
      // Runs before schema validation, so the value may be an object or array (operator
      // injection attempt); only strings are tracked, the validator rejects the rest.
      const rawEmail = req.body?.email;
      const email =
        typeof rawEmail === 'string' ? rawEmail.toLowerCase() : undefined;
      const now = Date.now();

      // Check IP-based lockout
      const ipAttempt = this.getAttempt(ip, this.ipAttempts);
      if (ipAttempt.lockedUntil && ipAttempt.lockedUntil > now) {
        const remainingTime = Math.ceil((ipAttempt.lockedUntil - now) / 1000);
        return sendError(
          res,
          `Too many failed attempts. Account locked. Try again in ${remainingTime} seconds`,
          429,
          'ACCOUNT_LOCKED',
          { remainingTime, type: 'ip' }
        );
      }

      // Check email-based lockout
      if (email) {
        const emailAttempt = this.getAttempt(email, this.emailAttempts);
        if (emailAttempt.lockedUntil && emailAttempt.lockedUntil <= now) {
          emailAttempt.count = 0;
          delete emailAttempt.lockedUntil;
        }
        if (emailAttempt.lockedUntil && emailAttempt.lockedUntil > now) {
          const remainingTime = Math.ceil(
            (emailAttempt.lockedUntil - now) / 1000
          );
          return sendError(
            res,
            `Too many failed login attempts for this account. Try again in ${remainingTime} seconds`,
            429,
            'ACCOUNT_LOCKED',
            { remainingTime, type: 'email' }
          );
        }

        // Attempts still being checked count too: without this, a parallel burst
        // all passes before the first failure is recorded.
        const pending = emailAttempt.pending ?? 0;
        if (emailAttempt.count + pending >= this.config.maxFailedAttempts) {
          return sendError(
            res,
            'Too many login attempts for this account at once. Try again in 1 second',
            429,
            'ACCOUNT_LOCKED',
            { remainingTime: 1, type: 'email' }
          );
        }
        emailAttempt.pending = pending + 1;
        res.once('close', () => (emailAttempt.pending! -= 1));
      }

      next();
    };
  }

  /**
   * Record failed authentication attempt
   */
  public recordFailedAttempt(email: string, ip: string) {
    const now = Date.now();

    // Record IP attempt
    const ipAttempt = this.getAttempt(ip, this.ipAttempts);
    ipAttempt.count++;
    ipAttempt.lastAttemptTime = now;

    if (ipAttempt.count >= this.config.maxFailedAttempts) {
      ipAttempt.lockedUntil = now + this.config.lockoutDurationMs;
      logger.warn(
        `🔒 IP ${ip} locked due to ${ipAttempt.count} failed attempts`
      );
    }

    // Record email attempt
    if (email) {
      const emailNormalized = email.toLowerCase();
      const emailAttempt = this.getAttempt(emailNormalized, this.emailAttempts);
      emailAttempt.count++;
      emailAttempt.lastAttemptTime = now;

      if (emailAttempt.count >= this.config.maxFailedAttempts) {
        emailAttempt.lockedUntil = now + this.config.lockoutDurationMs;
        logger.warn(
          `🔒 Email ${emailNormalized} locked due to ${emailAttempt.count} failed attempts`
        );
      }
    }
  }

  /**
   * Reset attempts on successful login
   */
  public resetAttempts(email: string, ip: string) {
    if (email) {
      this.emailAttempts.delete(email.toLowerCase());
    }
    this.ipAttempts.delete(ip);
  }

  public destroy() {
    clearInterval(this.cleanupInterval);
  }
}

// Singleton instance
const bruteForceProtection = new BruteForceProtection();

/**
 * Middleware to check before authentication
 */
export const checkBruteForce = bruteForceProtection.checkBeforeAuth();

/**
 * Helper to record failed attempt (use in login controller)
 */
export function recordFailedLogin(email: string, ip: string) {
  bruteForceProtection.recordFailedAttempt(email, ip);
}

/**
 * Helper to reset attempts on successful login
 */
export function resetLoginAttempts(email: string, ip: string) {
  bruteForceProtection.resetAttempts(email, ip);
}

export default bruteForceProtection;
