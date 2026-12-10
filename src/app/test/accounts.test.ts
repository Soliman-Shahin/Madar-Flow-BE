import request from 'supertest';
import { configureExpressApp } from '../app';
import { Account, Category, Expense, Plan, User } from '../models';
import { planService } from '../services/plan.service';
import { PlanSlug } from '../types/plan.types';
import {
  accountLimitFor,
  autoCaptureLimitFor,
  isAutoCaptureSource,
} from '../services/capture-limits';

const app = configureExpressApp();
let n = 0;

async function actor(tag: string) {
  const user = await User.create({
    email: `acct-${tag}-${++n}-${Date.now()}@example.test`,
    password: 'not-used',
  });
  await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  const category = await Category.create({
    user: user._id,
    _clientId: `acct-cat-${tag}-${n}-${Date.now()}`,
    title: `${tag} category`,
    icon: 'folder',
    color: '#123456',
    _version: 1,
  });
  return { user, token, category };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

const account = (over: Record<string, unknown> = {}) => ({
  name: 'CIB current',
  kind: 'bank',
  currency: 'EGP',
  openingBalance: 1500,
  updatedAt: '2026-05-01T10:00:00.000Z',
  ...over,
});

const expenseBody = (categoryId: unknown, over: Record<string, unknown> = {}) => ({
  description: 'Coffee',
  amount: 35,
  category: String(categoryId),
  date: new Date().toISOString(),
  ...over,
});

const setLimits = (limits: Record<string, number | null>) =>
  Plan.updateOne(
    { slug: PlanSlug.Free },
    {
      $set: Object.fromEntries(
        Object.entries(limits).map(([k, v]) => [`limits.${k}`, v])
      ),
    }
  );

beforeEach(async () => {
  await planService.seedDefaultPlans();
});

afterEach(async () => {
  await setLimits({
    maxAccounts: 3,
    maxAutoCapturedPerMonth: 200,
    maxTransactionsPerMonth: 50,
  });
});

describe('accounts', () => {
  it('saves, lists, updates and removes; a retry does not duplicate', async () => {
    const { token } = await actor('crud');
    const id = 'acct-aaaa-0001';

    const put = await request(app)
      .put(`/v1/accounts/${id}`)
      .set(auth(token))
      .send(account());
    expect(put.status).toBe(200);
    expect(put.body.data.currency).toBe('EGP');
    expect(put.body.data.openingBalance).toBe(1500);

    await request(app).put(`/v1/accounts/${id}`).set(auth(token)).send(account());
    let list = await request(app).get('/v1/accounts').set(auth(token));
    expect(list.body.data).toHaveLength(1);

    const edit = await request(app)
      .put(`/v1/accounts/${id}`)
      .set(auth(token))
      .send(account({ name: 'CIB', updatedAt: '2026-06-01T10:00:00.000Z' }));
    expect(edit.body.data.name).toBe('CIB');

    // an older edit never overwrites a newer one
    const stale = await request(app)
      .put(`/v1/accounts/${id}`)
      .set(auth(token))
      .send(account({ name: 'Old', updatedAt: '2026-05-15T10:00:00.000Z' }));
    expect(stale.body.data.name).toBe('CIB');

    await request(app).delete(`/v1/accounts/${id}`).set(auth(token)).expect(200);
    list = await request(app).get('/v1/accounts').set(auth(token));
    expect(list.body.data[0].isDeleted).toBe(true);
    const usage = await request(app).get('/v1/accounts/usage').set(auth(token));
    expect(usage.body.data).toEqual({ used: 0, limit: 3 });
  });

  it('allows a negative opening balance and keeps balance hints', async () => {
    const { token } = await actor('neg');
    const res = await request(app)
      .put('/v1/accounts/acct-neg-00001')
      .set(auth(token))
      .send(
        account({
          kind: 'card',
          openingBalance: -2500,
          matchHints: { senderIds: ['CIB'], last4: ['1234'] },
          reportedBalance: {
            amount: 900,
            at: '2026-05-02T08:00:00.000Z',
            source: 'sms',
          },
        })
      );
    expect(res.status).toBe(200);
    expect(res.body.data.openingBalance).toBe(-2500);
    expect(res.body.data.matchHints.last4).toEqual(['1234']);
    expect(res.body.data.reportedBalance.amount).toBe(900);
  });

  it('keeps each person’s accounts private', async () => {
    const a = await actor('priv-a');
    const b = await actor('priv-b');
    await request(app)
      .put('/v1/accounts/acct-priv-0001')
      .set(auth(a.token))
      .send(account())
      .expect(200);
    const list = await request(app).get('/v1/accounts').set(auth(b.token));
    expect(list.body.data).toHaveLength(0);
    // the same client id in another account is a different account
    await request(app)
      .put('/v1/accounts/acct-priv-0001')
      .set(auth(b.token))
      .send(account({ name: 'Mine' }))
      .expect(200);
    expect(await Account.countDocuments({ clientId: 'acct-priv-0001' })).toBe(2);
    await request(app).delete('/v1/accounts/acct-priv-0001').set(auth(b.token));
    const mine = await Account.findOne({
      user: a.user._id,
      clientId: 'acct-priv-0001',
    });
    expect(mine?.isDeleted).toBe(false);
  });

  it('rejects bad input and needs a login', async () => {
    const { token } = await actor('bad');
    for (const bad of [
      account({ currency: 'egp' }),
      account({ kind: 'crypto' }),
      account({ name: '' }),
      account({ openingBalance: 'lots' }),
    ]) {
      const res = await request(app)
        .put('/v1/accounts/acct-bad-00001')
        .set(auth(token))
        .send(bad);
      expect(res.status).toBe(400);
    }
    const shortId = await request(app)
      .put('/v1/accounts/x')
      .set(auth(token))
      .send(account());
    expect(shortId.status).toBe(400);
    await request(app).get('/v1/accounts').expect(401);
  });

  it('stops at the plan limit, lets existing accounts be edited, and counts a restored one', async () => {
    const { token } = await actor('lim');
    await setLimits({ maxAccounts: 1 });
    await request(app)
      .put('/v1/accounts/acct-lim-00001')
      .set(auth(token))
      .send(account())
      .expect(200);

    const over = await request(app)
      .put('/v1/accounts/acct-lim-00002')
      .set(auth(token))
      .send(account());
    expect(over.status).toBe(403);
    expect(over.body.error?.code ?? over.body.code).toBe('PLAN_LIMIT_EXCEEDED');

    await request(app)
      .put('/v1/accounts/acct-lim-00001')
      .set(auth(token))
      .send(account({ name: 'Edited', updatedAt: '2026-07-01T00:00:00.000Z' }))
      .expect(200);

    // removing one frees the place; bringing it back needs a place again
    await request(app).delete('/v1/accounts/acct-lim-00001').set(auth(token));
    await request(app)
      .put('/v1/accounts/acct-lim-00002')
      .set(auth(token))
      .send(account())
      .expect(200);
    const restore = await request(app)
      .put('/v1/accounts/acct-lim-00001')
      .set(auth(token))
      .send(account({ updatedAt: '2026-08-01T00:00:00.000Z' }));
    expect(restore.status).toBe(403);
  });
});

describe('accounts under concurrent saves', () => {
  it('never ends up above the plan limit when several are created at once', async () => {
    const { user, token } = await actor('race');
    await setLimits({ maxAccounts: 2 });

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(app)
          .put(`/v1/accounts/acct-race-000${i}`)
          .set(auth(token))
          .send(account({ name: `Race ${i}` }))
      )
    );

    const live = await Account.countDocuments({
      user: user._id,
      isDeleted: { $ne: true },
    });
    expect(live).toBeLessThanOrEqual(2);
    // every request got a clear answer, and the accepted ones are the stored ones
    const accepted = results.filter((r) => r.status === 200).length;
    expect(accepted).toBeGreaterThanOrEqual(live);
    for (const r of results.filter((r) => r.status !== 200)) {
      expect(r.status).toBe(403);
      expect(r.body.error?.code ?? r.body.code).toBe('PLAN_LIMIT_EXCEEDED');
    }
    // a refused account left nothing behind
    expect(await Account.countDocuments({ user: user._id })).toBe(live);
  });

  it('puts a refused restore back to removed', async () => {
    const { user, token } = await actor('restore');
    await setLimits({ maxAccounts: 1 });
    await request(app)
      .put('/v1/accounts/acct-rest-0001')
      .set(auth(token))
      .send(account())
      .expect(200);
    await request(app).delete('/v1/accounts/acct-rest-0001').set(auth(token));
    await request(app)
      .put('/v1/accounts/acct-rest-0002')
      .set(auth(token))
      .send(account())
      .expect(200);

    const restore = await request(app)
      .put('/v1/accounts/acct-rest-0001')
      .set(auth(token))
      .send(account({ updatedAt: '2026-09-01T00:00:00.000Z' }));
    expect(restore.status).toBe(403);
    const back = await Account.findOne({
      user: user._id,
      clientId: 'acct-rest-0001',
    });
    expect(back?.isDeleted).toBe(true);
  });
});

describe('transactions with an account and a source', () => {
  it('stores the account and source, and an update cannot change the source', async () => {
    const { token, category } = await actor('exp');
    const created = await request(app)
      .post('/v1/expenses')
      .set(auth(token))
      .send(
        expenseBody(category._id, {
          accountId: 'acct-aaaa-0001',
          source: 'notification',
          captureRef: 'abc123',
        })
      );
    expect(created.status).toBe(201);
    expect(created.body.data.accountId).toBe('acct-aaaa-0001');
    expect(created.body.data.source).toBe('notification');
    expect(created.body.data.captureRef).toBe('abc123');

    const id = created.body.data._id;
    const edited = await request(app)
      .put(`/v1/expenses/${id}`)
      .set(auth(token))
      .send(
        expenseBody(category._id, {
          amount: 40,
          accountId: 'acct-bbbb-0002',
          source: 'manual',
          captureRef: 'other',
        })
      );
    expect(edited.status).toBe(200);
    const saved = await Expense.findById(id).lean();
    expect(saved?.amount).toBe(40);
    expect(saved?.accountId).toBe('acct-bbbb-0002');
    expect(saved?.source).toBe('notification');
    expect(saved?.captureRef).toBe('abc123');
  });

  it('rejects an unknown source or a malformed account id', async () => {
    const { token, category } = await actor('badexp');
    for (const bad of [{ source: 'telepathy' }, { accountId: 'no spaces!' }]) {
      const res = await request(app)
        .post('/v1/expenses')
        .set(auth(token))
        .send(expenseBody(category._id, bad));
      expect(res.status).toBe(400);
    }
  });

  it('keeps working for a transaction with no account and no source', async () => {
    const { token, category } = await actor('plain');
    const res = await request(app)
      .post('/v1/expenses')
      .set(auth(token))
      .send(expenseBody(category._id));
    expect(res.status).toBe(201);
    expect(res.body.data.source).toBeUndefined();
    expect(res.body.data.accountId).toBeUndefined();
  });

  it('counts manual and automatic transactions against separate allowances', async () => {
    const { user, token, category } = await actor('limits');
    await setLimits({ maxTransactionsPerMonth: 2, maxAutoCapturedPerMonth: 1 });
    const seed = (source?: 'receipt' | 'notification' | 'sms') =>
      Expense.create({
        user: user._id,
        description: 'x',
        amount: 1,
        category: category._id,
        date: new Date(),
        ...(source ? { source } : {}),
      });

    // a row saved before `source` existed is manual and counts
    await seed();
    await seed('receipt');
    const manualFull = await request(app)
      .post('/v1/expenses')
      .set(auth(token))
      .send(expenseBody(category._id));
    expect(manualFull.status).toBe(403);
    expect(manualFull.body.error?.details?.limitType).toBe('transactions');

    // automatic ones do not use the manual allowance...
    const auto1 = await request(app)
      .post('/v1/expenses')
      .set(auth(token))
      .send(expenseBody(category._id, { source: 'notification' }));
    expect(auto1.status).toBe(201);

    // ...but have their own
    const auto2 = await request(app)
      .post('/v1/expenses')
      .set(auth(token))
      .send(expenseBody(category._id, { source: 'sms' }));
    expect(auto2.status).toBe(403);
    expect(auto2.body.error?.details?.limitType).toBe('autoCaptured');

    // the automatic one did not take a manual place
    const plan = await planService.getMyPlan(String(user._id));
    expect(plan.usage.transactionsThisMonth.used).toBe(2);
    expect(plan.usage.autoCapturedThisMonth).toMatchObject({
      used: 1,
      limit: 1,
    });
  });

  it('applies the same allowances to a create arriving through sync', async () => {
    const { user, token, category } = await actor('sync');
    await setLimits({ maxAutoCapturedPerMonth: 1 });
    await Expense.create({
      user: user._id,
      description: 'x',
      amount: 1,
      category: category._id,
      date: new Date(),
      source: 'notification',
    });
    const item = (id: string, source: string) => ({
      _id: id,
      _clientId: id,
      _entityType: 'expense',
      description: 'Sync coffee',
      amount: 12,
      category: String(category._id),
      date: new Date().toISOString(),
      accountId: 'acct-sync-0001',
      source,
      captureRef: `ref-${id}`,
    });

    const res = await request(app)
      .post('/v1/sync/push')
      .set(auth(token))
      .send({
        entities: [
          item('offline_sync_auto', 'notification'),
          item('offline_sync_manual', 'manual'),
        ],
      });
    expect(res.status).toBe(200);

    expect(
      await Expense.exists({ user: user._id, _clientId: 'offline_sync_auto' })
    ).toBeNull();
    const manual = await Expense.findOne({
      user: user._id,
      _clientId: 'offline_sync_manual',
    }).lean();
    expect(manual?.accountId).toBe('acct-sync-0001');
    expect(manual?.source).toBe('manual');
    expect(manual?.captureRef).toBe('ref-offline_sync_manual');
  });
});

describe('plan allowances', () => {
  it('seeds the account and automatic-capture allowances without touching an admin value', async () => {
    await Plan.updateOne(
      { slug: PlanSlug.Free },
      { $unset: { 'limits.maxAccounts': 1 } }
    );
    await Plan.updateOne(
      { slug: PlanSlug.Pro },
      { $set: { 'limits.maxAccounts': 99 } }
    );
    await planService.seedDefaultPlans();
    const free = await Plan.findOne({ slug: PlanSlug.Free }).lean();
    const pro = await Plan.findOne({ slug: PlanSlug.Pro }).lean();
    const premium = await Plan.findOne({ slug: PlanSlug.Premium }).lean();
    expect(free?.limits.maxAccounts).toBe(3);
    expect(free?.limits.maxAutoCapturedPerMonth).toBe(200);
    expect(pro?.limits.maxAccounts).toBe(99);
    expect(pro?.limits.maxAutoCapturedPerMonth).toBe(1000);
    expect(premium?.limits.maxAccounts).toBeNull();
    expect(premium?.limits.maxAutoCapturedPerMonth).toBeNull();
    await Plan.updateOne(
      { slug: PlanSlug.Pro },
      { $set: { 'limits.maxAccounts': 10 } }
    );
  });

  it('falls back to safe values for a plan saved before the settings existed', () => {
    expect(accountLimitFor({}, 'free')).toBe(3);
    expect(accountLimitFor({}, 'premium')).toBeNull();
    expect(accountLimitFor({ maxAccounts: null }, 'free')).toBeNull();
    expect(accountLimitFor({ maxAccounts: 7 }, 'free')).toBe(7);
    expect(autoCaptureLimitFor({}, 'free')).toBe(200);
    expect(autoCaptureLimitFor({}, 'pro')).toBe(1000);
    expect(autoCaptureLimitFor({ maxAutoCapturedPerMonth: null }, 'free')).toBeNull();
    expect(isAutoCaptureSource('notification')).toBe(true);
    expect(isAutoCaptureSource('sms')).toBe(true);
    expect(isAutoCaptureSource('receipt')).toBe(false);
    expect(isAutoCaptureSource(undefined)).toBe(false);
    expect(isAutoCaptureSource({ $ne: 'sms' })).toBe(false);
  });
});
