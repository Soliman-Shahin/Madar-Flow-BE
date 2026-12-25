import request from 'supertest';
import { configureExpressApp } from '../app';
import { Category, Expense, User } from '../models';
import { AdminExpensesService } from '../services/admin/admin-expenses.service';
import { planService } from '../services/plan.service';
import { SyncService } from '../services/sync.service';

/** The figures a person sees come from these: totals, filtered lists, and what sync hands out. */
const app = configureExpressApp();
beforeEach(() => planService.seedDefaultPlans());

async function person(email: string) {
  const user = await User.create({
    email,
    username: email.split('@')[0],
    password: 'not-used',
  });
  const refreshToken = await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  const get = (path: string, query = {}) =>
    request(app)
      .get(`/v1${path}`)
      .query(query)
      .set('Authorization', `Bearer ${token}`);
  const category = (title: string, type: string): Promise<any> =>
    Category.create({
      user: user._id,
      title,
      type: type as 'income',
      icon: 'cash',
      color: '#111111',
    });
  const expense = (cat: any, amount: number, date: string, extra = {}) =>
    Expense.create({
      user: user._id,
      category: cat._id,
      amount,
      date,
      description: `${cat.title} ${amount}`,
      ...extra,
    });
  return { id: String(user._id), refreshToken, get, category, expense };
}

const may = { startDate: '2026-05-01', endDate: '2026-05-31T23:59:59.999Z' };

describe('totals and lists', () => {
  it('adds income and spending of the range apart, without deleted rows or other people', async () => {
    const me = await person('me@figures.test');
    const other = await person('other@figures.test');
    const [pay, food] = [
      await me.category('Pay', 'income'),
      await me.category('Food', 'outcome'),
    ];
    await me.expense(pay, 1000, '2026-05-01');
    await me.expense(food, 40.25, '2026-05-10');
    await me.expense(food, 9.75, '2026-05-31T22:00:00Z');
    await me.expense(food, 500, '2026-05-12', { _isDeleted: true });
    await me.expense(food, 500, '2026-06-01');
    await other.expense(
      await other.category('Food', 'outcome'),
      500,
      '2026-05-10'
    );

    const res = await me.get('/expenses/totals', may).expect(200);
    expect(res.body.data).toEqual({ income: 1000, expenses: 50 });
    const empty = await other.get('/expenses/totals', {
      startDate: '2020-01-01',
      endDate: '2020-02-01',
    });
    expect(empty.body.data).toEqual({ income: 0, expenses: 0 });
  });

  it.each([{}, { type: 'outcome' }])(
    'filters the list by date, words and category together (%j)',
    async (type) => {
      const me = await person('list@figures.test');
      const [food, taxi] = [
        await me.category('Food', 'outcome'),
        await me.category('Taxi', 'outcome'),
      ];
      await me.expense(food, 1, '2026-05-02');
      await me.expense(food, 2, '2026-06-02');
      await me.expense(taxi, 3, '2026-05-03');
      await me.expense(taxi, 4, '2026-05-04', { _isDeleted: true });
      const amounts = async (query: object) => {
        const { body } = await me
          .get('/expenses', { ...type, ...query })
          .expect(200);
        // a page (with `type` or a limit) or the bare list
        return (body.data.data ?? body.data).map((e: any) => e.amount);
      };

      expect(await amounts(may)).toEqual([3, 1]);
      expect(await amounts({ search: 'food' })).toEqual([2, 1]);
      expect(await amounts({ search: 'F.*' })).toEqual([]); // words, not a pattern
      expect(await amounts({ category: String(taxi._id) })).toEqual([3]);
      expect(
        await amounts({ ...may, categories: `${food._id},${taxi._id}` })
      ).toEqual([3, 1]);
    }
  );
});

it('a transaction removed or brought back by staff reaches the phones at their next sync', async () => {
  const me = await person('staff@figures.test');
  const row = await me.expense(
    await me.category('Food', 'outcome'),
    5,
    '2026-05-02'
  );
  const service = new AdminExpensesService();
  const since = async (lastSyncTime: Date) =>
    (
      await new SyncService().pullData(me.id, {
        lastSyncTime,
        entityType: 'expense',
      } as any)
    ).entities.map((e: any) => [String(e._id), !!e._isDeleted]);

  for (const [change, deleted] of [
    ['deleteExpense', true],
    ['restoreExpense', false],
  ] as const) {
    await new Promise((done) => setTimeout(done, 5));
    const before = new Date();
    expect(await since(before)).toEqual([]);
    await service[change](String(row._id));
    expect(await since(before)).toEqual([[String(row._id), deleted]]);
  }
  await expect(
    service.deleteExpense('507f1f77bcf86cd799439011')
  ).rejects.toMatchObject({ statusCode: 404 });
});

it('gives a new access token only for the session it belongs to', async () => {
  const me = await person('session@figures.test');
  const other = await person('else@figures.test');
  const ask = (id: string, refreshToken: string) =>
    request(app)
      .get('/v1/user/access-token')
      .set({ _id: id, 'refresh-token': refreshToken });
  const ok = await ask(me.id, me.refreshToken).expect(200);
  expect(JSON.stringify(ok.body)).toMatch(/eyJ/);
  await ask(other.id, me.refreshToken).expect(401);
  await User.updateOne(
    { _id: me.id },
    { $set: { 'sessions.0.expiresAt': 1000 } }
  );
  await ask(me.id, me.refreshToken).expect(401);
});
