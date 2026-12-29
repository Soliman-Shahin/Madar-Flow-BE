import { Request, Response, NextFunction } from 'express';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * CSRF Protection Middleware
 *
 * Protects against Cross-Site Request Forgery attacks for session-based routes.
 * API routes using Bearer tokens are exempt as they have built-in CSRF protection.
 *
 * IMPORTANT: This middleware should NOT be applied to:
 * - OAuth callback routes (/auth/google/callback)
 * - API routes using JWT Bearer tokens
 * - Mobile app endpoints
 */

const csrfCookiePath = (req: Request) =>
  req.get('x-auth-cookie-path') === '/api/v1/user' ? '/api/v1' : '/v1';

const CSRF_COOKIE = '_csrf';
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const TOKEN_HEADERS = [
  'x-csrf-token',
  'x-xsrf-token',
  'csrf-token',
  'xsrf-token',
];

// Double-submit tokens: the secret lives in an HttpOnly cookie, the client
// sends back a token derived from it in a header. A page on another site can
// neither read the cookie nor build a matching token.
const signToken = (secret: string, salt: string) =>
  `${salt}.${createHmac('sha256', secret).update(salt).digest('base64url')}`;

const isValidToken = (secret: string, token: unknown): boolean => {
  if (typeof token !== 'string') return false;
  const salt = token.split('.')[0];
  if (!salt) return false;
  const expected = Buffer.from(signToken(secret, salt));
  const given = Buffer.from(token);
  return (
    expected.length === given.length &&
    timingSafeEqual(new Uint8Array(expected), new Uint8Array(given))
  );
};

const runCsrfProtection = (req: Request, res: Response, next: NextFunction) => {
  let secret = req.cookies?.[CSRF_COOKIE];
  if (typeof secret !== 'string' || !secret) {
    secret = randomBytes(18).toString('base64url');
    res.cookie(CSRF_COOKIE, secret, {
      httpOnly: true,
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: csrfCookiePath(req),
    });
  }
  (req as any).csrfToken = () =>
    signToken(secret, randomBytes(8).toString('base64url'));

  if (SAFE_METHODS.includes(req.method)) return next();

  const given = TOKEN_HEADERS.map((h) => req.headers[h]).find(Boolean);
  if (isValidToken(secret, given)) return next();
  next(
    Object.assign(new Error('invalid csrf token'), {
      status: 403,
      code: 'EBADCSRFTOKEN',
    })
  );
};

/**
 * Conditional CSRF middleware
 * Only applies CSRF protection to routes that need it
 */
export const conditionalCsrfProtection = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  // Refresh cookies are ambient credentials, so their rotation and revocation
  // must use a CSRF token even though native clients keep the explicit-body flow.
  const path = req.path.replace(/\/+$/, '');
  const refreshPaths = ['/v1/user/refresh-token', '/v1/user/logout'];
  const usesRefreshCookie =
    typeof req.cookies?.mf_refresh === 'string' ||
    (req.get('x-auth-transport') === 'cookie' && refreshPaths.includes(path));
  if (usesRefreshCookie && refreshPaths.includes(path)) {
    return runCsrfProtection(req, res, next);
  }

  // Skip CSRF for API routes using explicit Bearer credentials.
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return next();
  }

  // Skip CSRF for OAuth callbacks
  const exemptPaths = [
    '/v1/user/auth/google/callback',
    '/v1/user/auth/google/native',
    '/v1/user/auth/google/exchange',
    '/v1/user/google',
    '/v1/user/login',
    // The second sign-in step, like login.
    '/v1/user/2fa/verify',
    // Email sign-up returns tokens in the body (no session cookie), like login.
    '/v1/user/signup',
    '/v1/user/signup/verify',
    '/v1/user/signup/resend',
    '/v1/user/verify-otp',
    '/v1/user/resend-otp',
    '/v1/user/password/forgot',
    '/v1/user/password/reset',
    '/v1/user/biometric/signin',
    '/v1/user/refresh-token',
  ];

  // A refresh cookie only matters on the refresh and logout paths, handled above. A stale one must
  // not block password sign-in, which sends no CSRF token.
  if (exemptPaths.includes(path)) {
    return next();
  }

  // Skip CSRF for GET, HEAD, OPTIONS (safe methods)
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  // Apply CSRF protection for other routes
  runCsrfProtection(req, res, next);
};

export const issueCsrfToken = (
  req: Request,
  res: Response,
  next: NextFunction
) =>
  runCsrfProtection(req, res, (error?: unknown) => {
    if (error) return next(error);
    return res.json({ csrfToken: (req as any).csrfToken() });
  });
