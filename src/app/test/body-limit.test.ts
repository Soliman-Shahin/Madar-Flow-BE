import request from 'supertest';
import { configureExpressApp } from '../app';

const app = configureExpressApp();
const body = (bytes: number) => JSON.stringify({ x: 'a'.repeat(bytes) });

describe('request body size limits', () => {
  it('rejects a 1.5 MB body on a public route', async () => {
    const res = await request(app)
      .post('/v1/user/login')
      .set('Content-Type', 'application/json')
      .send(body(1_500_000));
    expect(res.status).toBe(413);
  });

  it('lets receipt scans send a 3 MB body past the size check', async () => {
    const res = await request(app)
      .post('/v1/receipts/extract')
      .set('Content-Type', 'application/json')
      .send(body(3_000_000));
    expect(res.status).not.toBe(413);
  });

  it('rejects a 6 MB body even on a large-body route', async () => {
    const res = await request(app)
      .post('/v1/receipts/extract')
      .set('Content-Type', 'application/json')
      .send(body(6_000_000));
    expect(res.status).toBe(413);
  });

  it('does not give lookalike paths the larger limit', async () => {
    const res = await request(app)
      .post('/v1/syncing-status')
      .set('Content-Type', 'application/json')
      .send(body(1_500_000));
    expect(res.status).toBe(413);
  });
});
