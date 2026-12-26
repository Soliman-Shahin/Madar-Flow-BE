import request from 'supertest';
import { configureExpressApp } from '../app';

const app = configureExpressApp();
const A = 'AB:'.repeat(31) + 'AB';
const B = '01:'.repeat(31) + '01';

describe('GET /.well-known/assetlinks.json', () => {
  afterEach(() => delete process.env.ANDROID_APP_LINK_SHA256);

  it('names our package with every well-formed fingerprint', async () => {
    process.env.ANDROID_APP_LINK_SHA256 = ` ${A.toLowerCase()} , junk,${B}`;
    const res = await request(app).get('/.well-known/assetlinks.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body[0].target.package_name).toBe('com.orbitmadar.madarflow');
    expect(res.body[0].target.sha256_cert_fingerprints).toEqual([A, B]);
  });

  it('is not there when no fingerprint is configured', async () => {
    const res = await request(app).get('/.well-known/assetlinks.json');
    expect(res.status).toBe(404);
  });
});
