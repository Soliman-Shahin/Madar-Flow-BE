import request from 'supertest';
import { configureExpressApp } from '../app';
import { Category, Expense, Transfer, User } from '../models';

const app = configureExpressApp();
let n = 0;

async function actor(tag: string) {
  const user = await User.create({
    email: `xfer-${tag}-${++n}-${Date.now()}@example.test`,
    password: 'not-used',
  });
  await user.createSession();
  const token = await (await User.findById(user._id))!.generateAccessAuthToken();
  return { user, token };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const body = (over: Record<string, unknown> = {}) => ({
  fromAccountId: 'bank-account-1',
  toAccountId: 'cash-account-1',
  amount: 4000,
  currency: 'EGP',
  date: '2026-12-11T13:57:00.000Z',
  source: 'atm',
  captureRef: 'fp-abc123',
  updatedAt: '2026-12-11T14:00:00.000Z',
  ...over,
});

describe('transfers between accounts', () => {
  it('stores a transfer, is safe to retry, and lists it', async () => {
    const { token } = await actor('a');
    const first = await request(app).put('/v1/transfers/xfer-0001').set(auth(token)).send(body());
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual(expect.objectContaining({ amount: 4000, source: 'atm', fromAccountId: 'bank-account-1' }));
    expect((await request(app).put('/v1/transfers/xfer-0001').set(auth(token)).send(body())).status).toBe(200);
    const list = await request(app).get('/v1/transfers').set(auth(token));
    expect(list.body.data).toHaveLength(1);
  });

  it('keeps the newer server copy and never changes source or captureRef', async () => {
    const { token } = await actor('b');
    await request(app).put('/v1/transfers/xfer-0002').set(auth(token)).send(body({ updatedAt: '2026-12-12T10:00:00.000Z' }));
    const stale = await request(app).put('/v1/transfers/xfer-0002').set(auth(token)).send(body({ amount: 1, updatedAt: '2026-12-11T10:00:00.000Z' }));
    expect(stale.body.data.amount).toBe(4000);
    const edited = await request(app)
      .put('/v1/transfers/xfer-0002')
      .set(auth(token))
      .send(body({ amount: 500, source: 'manual', captureRef: 'other', updatedAt: '2026-12-13T10:00:00.000Z' }));
    expect(edited.body.data).toEqual(expect.objectContaining({ amount: 500, source: 'atm', captureRef: 'fp-abc123' }));
  });

  it('one detected message makes one transfer, even under another id', async () => {
    const { token } = await actor('c');
    await request(app).put('/v1/transfers/xfer-0003').set(auth(token)).send(body());
    const again = await request(app).put('/v1/transfers/xfer-0004').set(auth(token)).send(body());
    expect(again.body.data.clientId).toBe('xfer-0003');
    expect(await Transfer.countDocuments({ captureRef: 'fp-abc123', user: (await User.findOne({ email: /xfer-c-/ }))!._id })).toBe(1);
  });

  it('rejects bad input', async () => {
    const { token } = await actor('d');
    for (const bad of [
      body({ toAccountId: 'bank-account-1' }),
      body({ amount: 0 }),
      body({ amount: -5 }),
      body({ currency: 'egp' }),
      body({ source: 'sms' }),
      body({ fromAccountId: '../x' }),
    ]) {
      const r = await request(app).put('/v1/transfers/xfer-0005').set(auth(token)).send(bad);
      expect(r.status).toBe(400);
    }
    expect((await request(app).put('/v1/transfers/..%2Fx').set(auth(token)).send(body())).status).toBeGreaterThanOrEqual(400);
  });

  it('soft-deletes, and keeps people apart', async () => {
    const a = await actor('e');
    const b = await actor('f');
    await request(app).put('/v1/transfers/xfer-0006').set(auth(a.token)).send(body({ captureRef: undefined }));
    expect((await request(app).get('/v1/transfers').set(auth(b.token))).body.data).toEqual([]);
    await request(app).delete('/v1/transfers/xfer-0006').set(auth(b.token));
    expect((await request(app).get('/v1/transfers').set(auth(a.token))).body.data[0].isDeleted).toBe(false);
    await request(app).delete('/v1/transfers/xfer-0006').set(auth(a.token));
    expect((await request(app).get('/v1/transfers').set(auth(a.token))).body.data[0].isDeleted).toBe(true);
  });

  it('does not touch transactions, reports or plan limits', async () => {
    const { user, token } = await actor('g');
    await request(app).put('/v1/transfers/xfer-0007').set(auth(token)).send(body({ captureRef: undefined }));
    expect(await Expense.countDocuments({ user: user._id })).toBe(0);
    expect(await Category.countDocuments({ user: user._id })).toBe(0);
  });

  it('requires a signed-in user', async () => {
    expect((await request(app).get('/v1/transfers')).status).toBe(401);
  });
});
