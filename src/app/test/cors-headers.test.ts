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
    expect(String(res.headers['access-control-allow-headers']).toLowerCase()).toContain(header);
  });
});
