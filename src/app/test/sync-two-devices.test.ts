jest.mock('../services/socket.service', () => ({
  getSocketService: () => ({
    sendNotificationToUser: jest.fn(),
    broadcastNotification: jest.fn(),
  }),
}));

import request from 'supertest';
import { configureExpressApp } from '../app';
import { Category, Expense, SyncConflict, User } from '../models';
import { planService } from '../services/plan.service';
import { PlanSlug } from '../types/plan.types';

const app = configureExpressApp();

/** One account, used from two devices: A works offline and pushes later, B is online. */
async function setup() {
  await planService.seedDefaultPlans();
  const user = await User.create({
    email: `two-devices-${Date.now()}@example.test`,
    password: 'not-used',
    plan: PlanSlug.Pro,
  });
  await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  const call = (method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(app)[method](`/v1${path}`).set('Authorization', `Bearer ${token}`);
  const category = await Category.create({
    user: user._id,
    title: 'Food',
    icon: 'folder',
    color: '#123456',
  });
  const expense = await Expense.create({
    user: user._id,
    category: category._id,
    description: 'Lunch',
    amount: 100,
    date: new Date(),
  });
  const id = String(expense._id);

  let operations = 0;
  /** The body the Mobile app sends for one queued operation. */
  const operation = (
    type: 'CREATE' | 'UPDATE' | 'DELETE',
    data: Record<string, unknown> = {},
    base: number | undefined = type === 'CREATE' ? undefined : 1,
    entityId = id
  ) => ({
    description: 'Lunch',
    amount: 100,
    category: String(category._id),
    date: '2026-12-01T10:00:00.000Z',
    ...data,
    _id: entityId,
    _entityType: 'expense',
    _lastModified: '2026-12-01T10:00:00.000Z',
    _version: 1,
    _baseVersion: base,
    _isDeleted: type === 'DELETE',
    _operationId: `operation-${++operations}`,
    _operationType: type,
  });
  /** The body of the edit screen when the device is online. */
  const form = (amount: number) => ({
    description: 'Lunch',
    amount,
    category: String(category._id),
    date: '2026-12-01T10:00:00.000Z',
  });
  const push = async (entity: object) =>
    (await call('post', '/sync/push').send({ entities: [entity] })).body.data;
  const conflicts = async () =>
    (await call('get', '/sync/conflicts')).body.data as any[];
  const resolve = (conflict: any, resolution: string, mergedData?: object) =>
    call('post', '/sync/conflicts/resolve').send({
      conflictId: conflict.conflictId,
      entityId: conflict.entityId,
      entityType: conflict.entityType,
      resolution,
      mergedData,
    });
  const stored = async (key = id) => (await Expense.findById(key).lean())!;
  return {
    user,
    call,
    category,
    id,
    form,
    operation,
    push,
    conflicts,
    resolve,
    stored,
  };
}

describe('one account on two devices', () => {
  it('keeps the edit of A when B deleted the transaction meanwhile', async () => {
    const t = await setup();
    await t.call('delete', `/expenses/${t.id}`).expect(200);

    const pushed = await t.push(t.operation('UPDATE', { amount: 250 }));
    expect(pushed.conflicts).toHaveLength(1);

    const [conflict] = await t.conflicts();
    expect(conflict.serverData._isDeleted).toBe(true);
    expect((await t.resolve(conflict, 'local')).status).toBe(200);
    expect(await t.stored()).toMatchObject({ amount: 250, _isDeleted: false });
  });

  it('does the same for a category', async () => {
    const t = await setup();
    const id = String(t.category._id);
    await t.call('delete', `/categories/delete/${id}`).expect(200);
    const pushed = await t.push({
      ...t.operation('UPDATE', {}, 1, id),
      _entityType: 'category',
      title: 'Groceries',
    });
    expect(pushed.conflicts).toHaveLength(1);
  });

  it('refuses an online edit of a transaction that was already deleted', async () => {
    const t = await setup();
    await t.call('delete', `/expenses/${t.id}`).expect(200);
    const res = await t.call('put', `/expenses/${t.id}`).send(t.form(5));
    expect(res.status).toBe(404);
    expect((await t.stored()).amount).toBe(100);
  });

  it('counts both of two simultaneous online edits as revisions', async () => {
    const t = await setup();
    await Promise.all(
      [1, 2, 3].map((amount) =>
        t.call('put', `/expenses/${t.id}`).send(t.form(amount))
      )
    );
    expect((await t.stored())._version).toBe(4);
  });

  it.each(['CREATE', 'UPDATE', 'DELETE'] as const)(
    'accepts a repeated %s whose first answer was lost',
    async (type) => {
      const t = await setup();
      const key = type === 'CREATE' ? 'offline_1' : t.id;
      const operation = t.operation(type, { amount: 70 }, undefined, key);
      if (type !== 'CREATE') operation._baseVersion = 1;
      await t.push(operation);
      const before = await Expense.find({ user: t.user._id }).lean();

      const again = await t.push(operation);
      expect(again).toMatchObject({ conflicts: [], errors: [], processed: 0 });
      if (type === 'CREATE') {
        expect(again.idMap.offline_1).toEqual(expect.any(String));
      }
      expect(await Expense.find({ user: t.user._id }).lean()).toEqual(before);
    }
  );

  it('applies an edit made after a create whose answer was lost', async () => {
    const t = await setup();
    await t.push(t.operation('CREATE', {}, undefined, 'offline_1'));
    // the app merges the edit into the waiting create, under a new operation id
    const result = await t.push(
      t.operation('CREATE', { amount: 55 }, undefined, 'offline_1')
    );
    expect(result).toMatchObject({ conflicts: [], errors: [] });
    const rows = await Expense.find({ _clientId: 'offline_1' }).lean();
    expect(rows.map((row) => row.amount)).toEqual([55]);
  });

  it('can still be resolved after B edited the transaction again', async () => {
    const t = await setup();
    await t.call('put', `/expenses/${t.id}`).send(t.form(200)).expect(200);
    await t.push(t.operation('UPDATE', { amount: 300 }));
    const [first] = await t.conflicts();
    await t.call('put', `/expenses/${t.id}`).send(t.form(210)).expect(200);

    // the choice was made against values that are gone: ask again with the new ones
    expect((await t.resolve(first, 'local')).status).toBe(409);
    const [refreshed] = await t.conflicts();
    expect(refreshed.serverData.amount).toBe(210);
    expect((await t.resolve(refreshed, 'local')).status).toBe(200);
    expect((await t.stored()).amount).toBe(300);
    expect(await t.conflicts()).toEqual([]);
  });

  it('resolves with the last edit made on A, not the first one', async () => {
    const t = await setup();
    await t.call('put', `/expenses/${t.id}`).send(t.form(200)).expect(200);
    const first = await t.push(t.operation('UPDATE', { amount: 300 }));
    await t.push({
      ...t.operation('UPDATE', { amount: 350 }),
      _supersedesConflictId: first.conflicts[0].conflictId,
    });
    const open = await t.conflicts();
    expect(open).toHaveLength(1);
    await t.resolve(open[0], 'local');
    expect((await t.stored()).amount).toBe(350);
  });

  it('shows a late edit even when an equal conflict was resolved before', async () => {
    const t = await setup();
    await t.call('put', `/expenses/${t.id}`).send(t.form(200)).expect(200);
    await t.push(t.operation('UPDATE', { amount: 300 }));
    await t.resolve((await t.conflicts())[0], 'server');

    const late = await t.push(t.operation('UPDATE', { amount: 400 }));
    expect(late.conflicts).toHaveLength(1);
    const open = await t.conflicts();
    expect(open).toHaveLength(1);
    expect(open[0].localData.amount).toBe(400);
    expect(late.conflicts[0].conflictId).toBe(open[0].conflictId);
  });

  it('does not ask again about an operation the user already settled', async () => {
    const t = await setup();
    await t.call('put', `/expenses/${t.id}`).send(t.form(200)).expect(200);
    const operation = t.operation('UPDATE', { amount: 300 });
    await t.push(operation); // the answer never reaches A, B reviews it meanwhile
    await t.resolve((await t.conflicts())[0], 'server');
    expect(await t.push(operation)).toMatchObject({
      conflicts: [],
      errors: [],
      processed: 0,
    });
    expect((await t.stored()).amount).toBe(200);
  });

  it('finds an offline category that arrived in an earlier batch', async () => {
    const t = await setup();
    await t.push({
      ...t.operation('CREATE', {}, undefined, 'offline_category'),
      _entityType: 'category',
      title: 'Taxi',
      icon: 'car',
      color: '#123456',
    });
    const result = await t.push(
      t.operation(
        'CREATE',
        { category: 'offline_category' },
        undefined,
        'offline_ride'
      )
    );
    expect(result.errors).toEqual([]);

    // an edit that uses it can still be chosen after a conflict
    await t.call('put', `/expenses/${t.id}`).send(t.form(200)).expect(200);
    await t.push(t.operation('UPDATE', { category: 'offline_category' }));
    const [conflict] = await t.conflicts();
    expect((await t.resolve(conflict, 'local')).status).toBe(200);
    const taxi = await Category.findOne({ _clientId: 'offline_category' });
    expect(String((await t.stored()).category)).toBe(String(taxi!._id));
  });

  it('refuses a merge into a category of another account', async () => {
    const t = await setup();
    const foreign = await Category.create({
      user: '507f1f77bcf86cd799439099',
      title: 'Private',
      icon: 'folder',
      color: '#123456',
    });
    await t.call('put', `/expenses/${t.id}`).send(t.form(200)).expect(200);
    await t.push(t.operation('UPDATE', { amount: 300 }));
    const [conflict] = await t.conflicts();
    const res = await t.resolve(conflict, 'merge', {
      amount: 1,
      category: String(foreign._id),
    });
    expect(res.status).toBe(400);
    expect(String((await t.stored()).category)).toBe(String(t.category._id));
  });

  it('fails the pull instead of claiming that there are no conflicts', async () => {
    const t = await setup();
    const find = jest.spyOn(SyncConflict, 'find').mockImplementation(() => {
      throw new Error('database unavailable');
    });
    const res = await t.call('get', '/sync/pull');
    find.mockRestore();
    expect(res.status).toBe(500);
  });

  it('hands B every change of A, deletions included, across pages', async () => {
    const t = await setup();
    const since = new Date(Date.now() - 1).toISOString();
    await Expense.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        user: t.user._id,
        category: t.category._id,
        description: `row ${i}`,
        amount: 1,
        date: new Date(),
      }))
    );
    await t.call('delete', `/expenses/${t.id}`).expect(200);

    const seen = new Map<string, boolean>();
    let hasMore = true;
    for (let offset = 0; hasMore; offset += 2) {
      const res = await t.call(
        'get',
        `/sync/pull?limit=2&offset=${offset}&lastSyncTime=${since}`
      );
      hasMore = res.body.data.hasMore;
      for (const row of res.body.data.entities) {
        if (row._entityType === 'expense') seen.set(row._id, row._isDeleted);
      }
    }
    expect(seen.size).toBe(6);
    expect(seen.get(t.id)).toBe(true);
  });
});
