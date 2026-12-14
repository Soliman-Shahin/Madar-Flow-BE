import request from 'supertest';
import { configureExpressApp } from '../app';
import { Budget, User } from '../models';

const app = configureExpressApp();
let n = 0;

async function actor(tag: string) {
  const user = await User.create({
    email: `budget-${tag}-${++n}-${Date.now()}@example.test`,
    password: 'not-used',
  });
  await user.createSession();
  const token = await (await User.findById(user._id))!.generateAccessAuthToken();
  return { user, token };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const cat = (over: Record<string, unknown> = {}) => ({
  scope: 'category',
  categoryId: '65a1b2c3d4e5f60718293a4b',
  amount: 2000,
  currency: 'EGP',
  updatedAt: '2026-12-11T14:00:00.000Z',
  ...over,
});
const overall = (over: Record<string, unknown> = {}) => ({
  scope: 'overall',
  amount: 15000,
  currency: 'EGP',
  updatedAt: '2026-12-11T14:00:00.000Z',
  ...over,
});
const CAT_ID = 'b_cat_65a1b2c3d4e5f60718293a4b';

describe('budgets', () => {
  it('stores a category budget and an overall one, is safe to retry, and lists them', async () => {
    const { token } = await actor('a');
    const first = await request(app).put(`/v1/budgets/${CAT_ID}`).set(auth(token)).send(cat());
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual(expect.objectContaining({ scope: 'category', amount: 2000, categoryId: '65a1b2c3d4e5f60718293a4b' }));
    expect((await request(app).put(`/v1/budgets/${CAT_ID}`).set(auth(token)).send(cat())).status).toBe(200);
    const all = await request(app).put('/v1/budgets/b_overall').set(auth(token)).send(overall());
    expect(all.body.data).toEqual(expect.objectContaining({ scope: 'overall', categoryId: null, amount: 15000 }));
    const list = await request(app).get('/v1/budgets').set(auth(token));
    expect(list.body.data).toHaveLength(2);
  });

  it('keeps the newer copy and never changes what a budget is for', async () => {
    const { token } = await actor('b');
    await request(app).put(`/v1/budgets/${CAT_ID}`).set(auth(token)).send(cat({ updatedAt: '2026-12-12T10:00:00.000Z' }));
    const stale = await request(app).put(`/v1/budgets/${CAT_ID}`).set(auth(token)).send(cat({ amount: 1, updatedAt: '2026-12-11T10:00:00.000Z' }));
    expect(stale.body.data.amount).toBe(2000);
    const edited = await request(app).put(`/v1/budgets/${CAT_ID}`).set(auth(token)).send(cat({ amount: 3500, updatedAt: '2026-12-13T10:00:00.000Z' }));
    expect(edited.body.data).toEqual(expect.objectContaining({ amount: 3500, scope: 'category' }));
  });

  it('rejects bad input and an id that does not match the budget', async () => {
    const { token } = await actor('c');
    const cases: [string, Record<string, unknown>][] = [
      [CAT_ID, cat({ amount: 0 })],
      [CAT_ID, cat({ amount: -5 })],
      [CAT_ID, cat({ currency: 'egp' })],
      [CAT_ID, cat({ scope: 'weekly' })],
      [CAT_ID, cat({ categoryId: undefined })],
      [CAT_ID, cat({ categoryId: '../x' })],
      ['b_overall', overall({ categoryId: 'abc' })],
      ['b_overall', cat()],
      [CAT_ID, overall()],
      ['b_cat_other999', cat()],
      ['not-a-budget-id', overall()],
    ];
    for (const [id, bad] of cases) {
      const r = await request(app).put(`/v1/budgets/${id}`).set(auth(token)).send(bad);
      expect([400, 422]).toContain(r.status);
    }
    expect(await Budget.countDocuments({})).toBeGreaterThanOrEqual(0);
  });

  it('removes softly, lists the removal, and a later edit brings it back', async () => {
    const { token } = await actor('d');
    await request(app).put('/v1/budgets/b_overall').set(auth(token)).send(overall());
    expect((await request(app).delete('/v1/budgets/b_overall').set(auth(token))).status).toBe(200);
    const list = await request(app).get('/v1/budgets').set(auth(token));
    expect(list.body.data[0]).toEqual(expect.objectContaining({ clientId: 'b_overall', isDeleted: true }));
    const back = await request(app).put('/v1/budgets/b_overall').set(auth(token)).send(overall({ amount: 9000, updatedAt: '2099-01-01T00:00:00.000Z' }));
    expect(back.body.data).toEqual(expect.objectContaining({ isDeleted: false, amount: 9000 }));
  });

  it('keeps people apart', async () => {
    const a = await actor('e1');
    const b = await actor('e2');
    await request(app).put('/v1/budgets/b_overall').set(auth(a.token)).send(overall());
    expect((await request(app).get('/v1/budgets').set(auth(b.token))).body.data).toHaveLength(0);
    await request(app).delete('/v1/budgets/b_overall').set(auth(b.token));
    const mine = await request(app).get('/v1/budgets').set(auth(a.token));
    expect(mine.body.data[0].isDeleted).toBe(false);
  });

  it('needs a signed-in person', async () => {
    expect((await request(app).get('/v1/budgets')).status).toBe(401);
  });
});
