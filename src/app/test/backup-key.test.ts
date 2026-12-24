import request from 'supertest';
import { configureExpressApp } from '../app';
import { CONSENT_VERSIONS } from '../config/consent.config';
import { User } from '../models/user.model';
import { planService } from '../services/plan.service';
import { encryptCryptoJS } from '../shared/encryption-cryptojs-compat';

const app = configureExpressApp();

async function signup(email: string) {
  const res = await request(app)
    .post('/v1/user/signup')
    .send({
      data: encryptCryptoJS({
        email,
        password: 'Testing-Password-42!',
        termsAccepted: true,
        privacyAccepted: true,
        termsVersion: CONSENT_VERSIONS.terms,
        privacyVersion: CONSENT_VERSIONS.privacy,
      }),
    });
  expect(res.status).toBe(200);
  const auth = { Authorization: `Bearer ${res.body.data.accessToken}` };
  return (path: string) => request(app).get(`/v1/user${path}`).set(auth);
}

beforeEach(async () => {
  await planService.seedDefaultPlans();
});

describe('GET /v1/user/backup-key', () => {
  it('gives each account one key that never changes, even when asked twice at once', async () => {
    const one = await signup('key-one@example.com');
    const two = await signup('key-two@example.com');
    const asked = await Promise.all([one('/backup-key'), one('/backup-key')]);
    const keys = [...asked, await one('/backup-key')].map(
      (r) => r.body.data.key
    );
    expect(keys[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set(keys).size).toBe(1);
    expect(asked[0].headers['cache-control']).toBe('no-store');
    expect((await two('/backup-key')).body.data.key).not.toBe(keys[0]);
  });

  it('stays out of the profile and of ordinary reads', async () => {
    const me = await signup('key-three@example.com');
    const { key } = (await me('/backup-key')).body.data;
    expect(JSON.stringify((await me('/me')).body)).not.toContain(key);
    const read = await User.findOne({ email: 'key-three@example.com' });
    expect(JSON.stringify(read)).not.toContain(key);
  });
});
