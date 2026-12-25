import request from 'supertest';
import { configureExpressApp } from '../app';

const app = configureExpressApp();

/**
 * A header the apps send must be in the CORS allow-list, or the browser/WebView
 * blocks every request that carries it (the preflight fails with no response).
 */
describe('CORS allow-list covers the headers the apps send', () => {
  const sent = [
    'authorization',
    'content-type',
    'x-client-platform',
    'x-client-device',
    'x-auth-transport',
    'x-csrf-token',
  ];
  it.each(sent)('allows %s in a preflight', async (header) => {
    const res = await request(app)
      .options('/v1/user/sessions')
      .set('Origin', 'https://localhost')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', header);
    expect(res.status).toBe(204);
    expect(
      String(res.headers['access-control-allow-headers']).toLowerCase()
    ).toContain(header);
  });
});

describe('CORS origins', () => {
  const preflight = (origin: string) =>
    request(app)
      .options('/v1/user/refresh-token')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST');
  const allowed = async (origin: string) =>
    (await preflight(origin)).headers['access-control-allow-origin'] === origin;

  const env = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = env;
  });

  it('in production allows the app origins only, not other local ports or old hosts', async () => {
    process.env.NODE_ENV = 'production';
    for (const origin of [
      'https://localhost',
      'http://localhost',
      'capacitor://localhost',
    ])
      expect(await allowed(origin)).toBe(true);
    for (const origin of [
      'http://localhost:4200',
      'http://127.0.0.1:51802',
      'https://expenses-wallet.up.railway.app',
      'https://expenses-wallet-admin.up.railway.app',
    ])
      expect(await allowed(origin)).toBe(false);
  });

  it('outside production allows dev servers on any port', async () => {
    expect(await allowed('http://localhost:4200')).toBe(true);
    expect(await allowed('http://127.0.0.1:51802')).toBe(true);
  });
});

it('rate limits native Google sign-in', async () => {
  const res = await request(app).post('/v1/user/auth/google/native').send({});
  expect(res.status).toBe(400);
  expect(res.headers['x-ratelimit-limit']).toBeDefined();
});
