import request from 'supertest';
import { configureExpressApp } from '../app';
import { CONSENT_VERSIONS } from '../config/consent.config';
import { encryptCryptoJS } from '../shared/encryption-cryptojs-compat';
import { planService } from '../services/plan.service';

const app = configureExpressApp();
const PASSWORD = 'Testing-Password-42!';
let ip = 0;
const freshIp = () => `10.98.0.${++ip}`;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function signup(email: string) {
  const res = await request(app)
    .post('/v1/user/signup')
    .set('X-Forwarded-For', freshIp())
    .send({
      data: encryptCryptoJS({
        email,
        password: PASSWORD,
        termsAccepted: true,
        privacyAccepted: true,
        termsVersion: CONSENT_VERSIONS.terms,
        privacyVersion: CONSENT_VERSIONS.privacy,
      }),
    });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
}

beforeEach(async () => {
  await planService.seedDefaultPlans();
});

describe('PUT /v1/user/me validation', () => {
  it('accepts a valid profile update and trims the name', async () => {
    const t = await signup('profile-ok@example.test');
    const res = await request(app)
      .put('/v1/user/me')
      .set(auth(t))
      .send({
        username: '  Sara Ali  ',
        phone: '+20 100 123 4567',
        currency: 'egp',
        salary: [{ label: 'Salary', amount: 1200 }],
      });
    expect(res.status).toBe(200);
    expect(res.body.data.username).toBe('Sara Ali');
    expect(res.body.data.currency).toBe('EGP');
  });

  it('keeps the account an income lands in, and lets it be cleared', async () => {
    const t = await signup('profile-income-account@example.test');
    const set = await request(app)
      .put('/v1/user/me')
      .set(auth(t))
      .send({ salary: [{ label: 'Salary', amount: 9000, accountId: 'acct-cib-0001' }, { label: 'Freelance', amount: 2000 }] });
    expect(set.status).toBe(200);
    const me = await request(app).get('/v1/user/me').set(auth(t));
    expect(me.body.data.salary).toEqual([
      { label: 'Salary', amount: 9000, accountId: 'acct-cib-0001' },
      { label: 'Freelance', amount: 2000 },
    ]);
    const cleared = await request(app)
      .put('/v1/user/me')
      .set(auth(t))
      .send({ salary: [{ label: 'Salary', amount: 9000, accountId: null }] });
    expect(cleared.status).toBe(200);
    const again = await request(app).get('/v1/user/me').set(auth(t));
    expect(again.body.data.salary).toEqual([{ label: 'Salary', amount: 9000 }]);
  });

  it.each([
    ['blank name', { username: '   ' }],
    ['one-letter name', { username: 'A' }],
    ['letters in phone', { phone: 'abc12345' }],
    ['bad currency', { currency: 'DOLLARS' }],
    ['negative salary', { salary: [{ label: 'Salary', amount: -5 }] }],
    ['empty salary label', { salary: [{ label: ' ', amount: 5 }] }],
    ['non-array salary object', { salary: { label: 'x', amount: 1 } }],
    ['account that is not an id', { salary: [{ label: 'Salary', amount: 5, accountId: '../x' }] }],
    ['account that is a number', { salary: [{ label: 'Salary', amount: 5, accountId: 12345678 }] }],
    ['account id too long', { salary: [{ label: 'Salary', amount: 5, accountId: 'a'.repeat(65) }] }],
  ])('rejects %s with 400', async (_name, body) => {
    const t = await signup(`profile-bad-${++ip}@example.test`);
    const res = await request(app).put('/v1/user/me').set(auth(t)).send(body);
    expect(res.status).toBe(400);
  });
});
