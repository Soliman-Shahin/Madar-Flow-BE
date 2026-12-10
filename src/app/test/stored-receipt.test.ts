import request from 'supertest';
import { configureExpressApp } from '../app';
import { CONSENT_VERSIONS } from '../config/consent.config';
import { encryptCryptoJS } from '../shared/encryption-cryptojs-compat';
import { planService } from '../services/plan.service';
import { StoredReceipt } from '../models';

const app = configureExpressApp();
const PASSWORD = 'Testing-Password-42!';
let ip = 0;
const freshIp = () => `10.98.0.${++ip}`;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD';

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

const body = (over: Record<string, unknown> = {}) => ({
  merchant: 'بيت الجملة',
  total: 991.35,
  currency: 'EGP',
  items: [{ name: 'لبن', amount: 20 }],
  source: 'offline',
  reviewed: false,
  scannedAt: '2026-12-08T15:49:03.000Z',
  thumb: THUMB,
  image: THUMB,
  ...over,
});

beforeEach(async () => {
  await planService.seedDefaultPlans();
  await StoredReceipt.deleteMany({});
});

describe('stored receipts follow the account', () => {
  it('saves, lists without the big picture, fetches one with it, and removes', async () => {
    const t = await signup('rcpt-a@example.com');
    const put = await request(app)
      .put('/v1/receipts/stored/client-abc123')
      .set(auth(t))
      .send(body());
    expect(put.status).toBe(200);

    const list = await request(app).get('/v1/receipts/stored').set(auth(t));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].image).toBeUndefined();
    expect(list.body.data[0].items[0].name).toBe('لبن');

    const one = await request(app)
      .get('/v1/receipts/stored/client-abc123')
      .set(auth(t));
    expect(one.body.data.image).toBe(THUMB);

    // an update replaces the items and keeps the picture it already had
    await request(app)
      .put('/v1/receipts/stored/client-abc123')
      .set(auth(t))
      .send(body({ items: [{ name: 'جبنة', amount: 55 }], reviewed: true, image: undefined }))
      .expect(200);
    const again = await request(app)
      .get('/v1/receipts/stored/client-abc123')
      .set(auth(t));
    expect(again.body.data.items[0].name).toBe('جبنة');
    expect(again.body.data.reviewed).toBe(true);
    expect(again.body.data.image).toBe(THUMB);

    await request(app)
      .delete('/v1/receipts/stored/client-abc123')
      .set(auth(t))
      .expect(200);
    const gone = await request(app)
      .get('/v1/receipts/stored/client-abc123')
      .set(auth(t));
    expect(gone.status).toBe(404);
  });

  it('keeps one account from seeing or changing another account receipts', async () => {
    const a = await signup('rcpt-b1@example.com');
    const b = await signup('rcpt-b2@example.com');
    await request(app)
      .put('/v1/receipts/stored/client-private')
      .set(auth(a))
      .send(body())
      .expect(200);
    const list = await request(app).get('/v1/receipts/stored').set(auth(b));
    expect(list.body.data).toHaveLength(0);
    const one = await request(app)
      .get('/v1/receipts/stored/client-private')
      .set(auth(b));
    expect(one.status).toBe(404);
  });

  it('rejects bad keys and malformed bodies', async () => {
    const t = await signup('rcpt-c@example.com');
    await request(app)
      .put('/v1/receipts/stored/bad key!')
      .set(auth(t))
      .send(body())
      .expect(400);
    await request(app)
      .put('/v1/receipts/stored/client-ok123')
      .set(auth(t))
      .send(body({ thumb: 'not-an-image' }))
      .expect(400);
    await request(app)
      .put('/v1/receipts/stored/client-ok123')
      .set(auth(t))
      .send(body({ items: Array.from({ length: 81 }, () => ({ name: 'x', amount: 1 })) }))
      .expect(400);
    await request(app).get('/v1/receipts/stored').expect(401);
  });
});

describe('receipts go with their transaction', () => {
  it('removes the receipt under either id of a deleted transaction, only for that account', async () => {
    const { removeReceiptsOfExpense } = await import('../services/stored-receipt.service');
    const mongoose = await import('mongoose');
    const mine = new mongoose.Types.ObjectId();
    const other = new mongoose.Types.ObjectId();
    const mk = (user: import('mongoose').Types.ObjectId, key: string) =>
      StoredReceipt.create({
        user,
        key,
        items: [],
        source: 'offline',
        scannedAt: new Date(),
        thumb: THUMB,
      });
    await mk(mine, 'client-gone1');
    await mk(mine, 'server-gone2');
    await mk(mine, 'client-stays');
    await mk(other, 'client-gone1');
    await removeReceiptsOfExpense(String(mine), ['server-gone2', 'client-gone1', undefined]);
    const left = await StoredReceipt.find({}).lean();
    expect(left.map((r) => `${r.user}:${r.key}`).sort()).toEqual(
      [`${mine}:client-stays`, `${other}:client-gone1`].sort()
    );
  });
});
