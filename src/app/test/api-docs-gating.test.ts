import request from 'supertest';
import { configureExpressApp } from '../app';

describe('API docs exposure', () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  it('is served outside production', async () => {
    process.env.NODE_ENV = 'development';
    const res = await request(configureExpressApp()).get('/api-docs/');
    expect(res.status).toBe(200);
  });

  it('is not served in production', async () => {
    process.env.NODE_ENV = 'production';
    const res = await request(configureExpressApp()).get('/api-docs/');
    expect(res.status).toBe(404);
  });
});
