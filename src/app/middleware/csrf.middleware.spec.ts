import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { conditionalCsrfProtection, issueCsrfToken } from './csrf.middleware';

/**
 * Minimal app: cookie parsing + the real CSRF middleware in front of stub
 * handlers, so each test exercises only the exemption rules.
 */
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(conditionalCsrfProtection);
  const ok = (_req: Request, res: Response) =>
    res.status(200).json({ ok: true });
  app.post('/v1/user/signup', ok);
  app.post('/v1/user/login', ok);
  app.get('/v1/user/csrf-token', issueCsrfToken);
  app.post('/v1/user/refresh-token', ok);
  app.post('/v1/user/logout', ok);
  app.post('/v1/categories', ok);
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err?.status || 500).json({ code: err?.code });
  });
  return app;
}

describe('conditionalCsrfProtection', () => {
  const app = buildApp();

  it('lets email sign-up through without a CSRF token (token-based client)', async () => {
    const res = await request(app).post('/v1/user/signup').send({});
    expect(res.status).toBe(200);
  });

  it('lets password sign-in through without a CSRF token', async () => {
    const res = await request(app).post('/v1/user/login').send({});
    expect(res.status).toBe(200);
  });

  it('still rejects a cookie-style mutation without a CSRF token', async () => {
    const res = await request(app).post('/v1/categories').send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EBADCSRFTOKEN');
  });

  it('skips CSRF for Bearer-authenticated requests', async () => {
    const res = await request(app)
      .post('/v1/categories')
      .set('Authorization', 'Bearer synthetic-token')
      .send({});
    expect(res.status).toBe(200);
  });

  it('requires CSRF proof before rotating a browser refresh cookie', async () => {
    const res = await request(app)
      .post('/v1/user/refresh-token')
      .set('X-Auth-Transport', 'cookie')
      .set('Cookie', 'mf_refresh=synthetic-refresh-credential')
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EBADCSRFTOKEN');
  });

  it('issues and accepts a CSRF token for cookie-backed logout', async () => {
    const tokenResponse = await request(app)
      .get('/v1/user/csrf-token')
      .set('X-Auth-Cookie-Path', '/v1/user');
    const setCookieHeaders = tokenResponse.headers['set-cookie'];
    const cookies = (
      Array.isArray(setCookieHeaders)
        ? setCookieHeaders
        : setCookieHeaders
          ? [setCookieHeaders]
          : []
    ).map((cookie: string) => cookie.split(';')[0]);
    const refreshSecret = cookies.find((cookie: string) =>
      cookie.startsWith('_csrf=')
    );
    const res = await request(app)
      .post('/v1/user/logout')
      .set('X-Auth-Transport', 'cookie')
      .set('X-CSRF-Token', tokenResponse.body.csrfToken)
      .set(
        'Cookie',
        [...cookies, 'mf_refresh=synthetic-refresh-credential'].join('; ')
      )
      .send({});
    expect(tokenResponse.status).toBe(200);
    expect(refreshSecret).toBeDefined();
    expect(res.status).toBe(200);
  });

  it('accepts a mutation with a fresh token and its cookie', async () => {
    const tokenResponse = await request(app).get('/v1/user/csrf-token');
    const cookie = tokenResponse.headers['set-cookie'][0].split(';')[0];
    const res = await request(app)
      .post('/v1/categories')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', tokenResponse.body.csrfToken)
      .send({});
    expect(res.status).toBe(200);
  });

  it('rejects a tampered token and a token paired with another secret', async () => {
    const a = await request(app).get('/v1/user/csrf-token');
    const b = await request(app).get('/v1/user/csrf-token');
    const cookieA = a.headers['set-cookie'][0].split(';')[0];
    const tampered = `${a.body.csrfToken}x`;
    const first = await request(app)
      .post('/v1/categories')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', tampered)
      .send({});
    const second = await request(app)
      .post('/v1/categories')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', b.body.csrfToken)
      .send({});
    expect(first.status).toBe(403);
    expect(second.status).toBe(403);
  });

  it('does not exempt a path that merely contains an exempt path', async () => {
    const res = await request(app)
      .post('/v1/categories/v1/user/login')
      .send({});
    expect(res.status).toBe(403);
  });

  it('treats a trailing slash on an exempt path as the same path', async () => {
    const res = await request(app).post('/v1/user/login/').send({});
    expect(res.status).toBe(200);
  });

  it('lets password sign-in through even when a stale refresh cookie is present', async () => {
    const res = await request(app)
      .post('/v1/user/login')
      .set('Cookie', 'mf_refresh=stale-refresh-credential')
      .send({});
    expect(res.status).toBe(200);
  });

  it('still requires a token to refresh with a refresh cookie', async () => {
    const res = await request(app)
      .post('/v1/user/refresh-token')
      .set('Cookie', 'mf_refresh=synthetic-refresh-credential')
      .send({});
    expect(res.status).toBe(403);
  });

  it('still requires a token on refresh with a trailing slash and a refresh cookie', async () => {
    const res = await request(app)
      .post('/v1/user/refresh-token/')
      .set('Cookie', 'mf_refresh=synthetic-refresh-credential')
      .send({});
    expect(res.status).toBe(403);
  });
});
