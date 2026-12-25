import { mountedRoutes } from './support/mounted-routes';
import request from 'supertest';
import mongoose from 'mongoose';
import { configureExpressApp } from '../app';
import {
  Account,
  Asset,
  BiometricCredential,
  Budget,
  Category,
  DevicePushToken,
  Expense,
  Notification,
  StoredReceipt,
  SyncConflict,
  SyncMetadata,
  TemporaryPermission,
  Transfer,
  User,
  UserNotification,
} from '../models';
import { Permission } from '../types/permissions.types';
import { planService } from '../services/plan.service';

/**
 * One person calls every mounted route with another person's ids in the path, the query and the
 * body. Nothing of the other person may come back, and nothing of theirs may change. A new route
 * is covered as soon as it is mounted; one that takes a body needs an entry in `bodies`.
 */
const app = configureExpressApp();
const routes = [
  ...new Set(mountedRoutes(app).map((r) => `${r.method} ${r.path}`)),
];
const SECRET = 'VICTIM-SECRET';
const now = () => new Date().toISOString();
const PIXEL = 'data:image/png;base64,AAAA';

async function person(email: string) {
  const user = await User.create({
    email,
    username: email.split('@')[0],
    password: 'not-used',
  });
  await user.createSession();
  const fresh = (await User.findById(user._id))!;
  return {
    id: String(user._id),
    token: await fresh.generateAccessAuthToken(),
    user: fresh,
  };
}

/** The victim: one row of everything a person can own, each carrying the marker. */
async function victim() {
  const { id, user } = await person('victim-secret@example.test');
  const mine = { user: id, clientUpdatedAt: new Date(1000) };
  const category = await Category.create({
    user: id,
    title: SECRET,
    icon: 'cash',
    color: '#111111',
    type: 'outcome',
    _version: 1,
  });
  const expense = await Expense.create({
    user: id,
    description: SECRET,
    amount: 7,
    category: category._id,
    date: new Date(),
    _version: 1,
  });
  for (const clientId of ['victim_account', 'victim_account2'])
    await Account.create({
      ...mine,
      clientId,
      name: SECRET,
      kind: 'cash',
      currency: 'EGP',
    });
  await Transfer.create({
    ...mine,
    clientId: 'victim_transfer',
    fromAccountId: 'victim_account',
    toAccountId: 'victim_account2',
    amount: 5,
    currency: 'EGP',
    date: new Date(),
    note: SECRET,
  });
  await Budget.create({
    ...mine,
    clientId: `b_cat_${category._id}`,
    scope: 'category',
    categoryId: String(category._id),
    amount: 9,
    currency: 'EGP',
  });
  await Asset.create({
    ...mine,
    clientId: 'victim_asset',
    type: 'other',
    name: SECRET,
    status: 'held',
    purchasedAt: new Date(),
    costAmount: 1,
    costCurrency: 'EGP',
    details: { currentValue: 1 },
  });
  await StoredReceipt.create({
    user: id,
    key: 'victim_receipt',
    merchant: SECRET,
    items: [],
    source: 'offline',
    scannedAt: new Date(),
    thumb: PIXEL,
  });
  await DevicePushToken.create({
    userId: id,
    deviceId: 'victim_device',
    token: 'v'.repeat(40),
    platform: 'android',
    active: true,
    lastRegisteredAt: new Date(),
    lastSeenAt: new Date(),
  });
  await BiometricCredential.create({
    userId: id,
    deviceId: 'victim_device',
    credentialHash: 'x'.repeat(64),
    label: SECRET,
    platform: 'android',
  });
  await SyncMetadata.create({
    user: id,
    lastSyncTime: new Date(1000),
    totalEntities: 42,
  });
  const conflict = await SyncConflict.create({
    user: id,
    dedupeKey: 'victim',
    entityId: String(expense._id),
    entityType: 'expense',
    localData: { description: SECRET },
    serverData: { _version: 1 },
    detectedAt: new Date(),
  });
  const notification = await Notification.create({
    title: SECRET,
    message: SECRET,
    type: 'info',
    audience: 'custom',
    createdBy: id,
  });
  await UserNotification.create({
    userId: id,
    notificationId: notification._id,
  });
  await TemporaryPermission.create({
    userId: user._id,
    permission: Permission.EXPENSE_READ,
    grantedBy: user._id,
    reason: SECRET,
    startDate: new Date(),
    endDate: new Date(Date.now() + 3_600_000),
  });
  return {
    id,
    category: String(category._id),
    expense: String(expense._id),
    conflict: String(conflict._id),
    notification: String(notification._id),
    session: user.sessions[0].sessionId as string,
  };
}
type Victim = Awaited<ReturnType<typeof victim>>;

/** The path of a route with the victim's id in it. */
function pathOf(route: string, v: Victim) {
  const path = route.split(' ')[1];
  const ids: Array<[RegExp, string]> = [
    [/\/categories\//, v.category],
    [/\/expenses\//, v.expense],
    [/\/accounts\//, 'victim_account'],
    [/\/transfers\//, 'victim_transfer'],
    [/\/budgets\//, `b_cat_${v.category}`],
    [/\/vault\//, 'victim_asset'],
    [/\/receipts\//, 'victim_receipt'],
    [/\/notifications\//, v.notification],
    [/\/push\//, 'victim_device'],
    [/\/sessions\//, v.session],
  ];
  const id = ids.find(([re]) => re.test(path))?.[1] ?? v.id;
  return path.replace(/:\w+/g, id);
}

function bodies(v: Victim): Record<string, object> {
  const category = {
    title: 'x',
    icon: 'cash',
    color: '#222222',
    type: 'outcome',
  };
  const expense = {
    description: 'x',
    amount: 1,
    category: v.category,
    date: now(),
  };
  const entity = (over: object) => ({
    entities: [
      {
        ...expense,
        _entityType: 'expense',
        _id: v.expense,
        _operationId: 'op-1',
        _baseVersion: 1,
        _version: 1,
        user: v.id,
        ...over,
      },
      {
        ...category,
        _entityType: 'category',
        _id: v.category,
        _operationId: 'op-2',
        _baseVersion: 1,
        _version: 1,
        user: v.id,
        ...over,
      },
    ],
  });
  const install = '11111111-1111-4111-8111-111111111111';
  return {
    'POST /v1/categories/create': category,
    'PUT /v1/categories/update/:id': category,
    'PUT /v1/categories/update-order': {
      categories: [{ categoryId: v.category, order: 99 }],
    },
    'POST /v1/expenses': expense,
    'PUT /v1/expenses/:id': expense,
    'PUT /v1/accounts/:clientId': {
      name: 'x',
      kind: 'cash',
      currency: 'EGP',
      updatedAt: now(),
    },
    'PUT /v1/transfers/:clientId': {
      fromAccountId: 'victim_account',
      toAccountId: 'victim_account2',
      amount: 1,
      currency: 'EGP',
      date: now(),
      updatedAt: now(),
    },
    'PUT /v1/budgets/:clientId': {
      scope: 'category',
      categoryId: v.category,
      amount: 1,
      currency: 'EGP',
      updatedAt: now(),
    },
    'PUT /v1/vault/assets/:clientId': {
      type: 'other',
      details: { currentValue: 2 },
      name: 'x',
      purchasedAt: now(),
      cost: { amount: 1, currency: 'EGP' },
      updatedAt: now(),
    },
    'PUT /v1/receipts/stored/:key': {
      items: [],
      source: 'offline',
      scannedAt: now(),
      thumb: PIXEL,
    },
    'POST /v1/receipts/extract': { image: PIXEL },
    'POST /v1/push/devices': {
      deviceId: 'victim_device',
      token: 'b'.repeat(40),
      platform: 'android',
    },
    'POST /v1/user/biometric/enroll': {
      deviceId: 'victim_device',
      label: 'x',
      platform: 'android',
    },
    'DELETE /v1/user/biometric/current': { deviceId: 'victim_device' },
    'PUT /v1/user/me': { username: 'attacker', _id: v.id, role: 'superadmin' },
    'POST /v1/user/me/delete': { confirmation: 'DELETE', userId: v.id },
    'POST /v1/scopes/missing': { scopes: ['expenses:read'] },
    'PATCH /v1/notifications/preferences': { general: { push: false } },
    'POST /v1/sync/push': entity({ _operationType: 'UPDATE' }),
    'POST /v1/sync/bulk': entity({ _isDeleted: true }),
    'POST /v1/sync/conflicts/resolve': {
      conflictId: v.conflict,
      entityId: v.expense,
      entityType: 'expense',
      resolution: 'local',
    },
    'PUT /v1/sync/metadata': { totalEntities: 1, user: v.id, _id: v.id },
    'POST /v1/telemetry/events': {
      installId: install,
      appVersion: '1.0.0',
      platform: 'android',
      lang: 'en',
      events: [{ name: 'app_open' }],
    },
    'DELETE /v1/telemetry/events': { installId: install },
  };
}

/** Every stored row that belongs to the person, as text. */
async function rowsOf(id: string) {
  const rows: string[] = [];
  for (const name of Object.keys(mongoose.connection.collections)) {
    if (/audit/i.test(name)) continue; // a refused attempt is written down, by design
    const docs = await mongoose.connection.collections[name].find({}).toArray();
    for (const doc of docs) {
      if (
        [doc._id, doc.user, doc.userId].some((owner) => String(owner) === id) ||
        JSON.stringify(doc).includes(SECRET)
      )
        rows.push(`${name} ${JSON.stringify(doc)}`);
    }
  }
  return rows.sort();
}

beforeEach(async () => {
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no network'));
  await planService.seedDefaultPlans();
});
afterEach(() => jest.restoreAllMocks());

const signedIn = routes.filter(
  (r) => r.startsWith('GET /v1') || !r.startsWith('GET')
);

it.each(signedIn)('%s keeps another person out', async (route) => {
  const v = await victim();
  const b = await person('attacker@example.test');
  const before = await rowsOf(v.id);
  expect(before.length).toBeGreaterThan(14);
  const [method, path] = route.split(' ');
  const body = bodies(v)[route];

  const res = await (request(app) as any)
    [method.toLowerCase()](pathOf(route, v))
    .query({
      user: v.id,
      userId: v.id,
      startDate: '2020-01-01',
      endDate: '2040-01-01',
    })
    .set('Authorization', `Bearer ${b.token}`)
    .send(
      method === 'GET' ? undefined : (body ?? { user: v.id, userId: v.id })
    );

  const text = JSON.stringify(res.body) + (res.text ?? '');
  expect(text).not.toContain(SECRET);
  expect(text.toLowerCase()).not.toContain('victim-secret@');
  expect(await rowsOf(v.id)).toEqual(before);
  // the request really reached the handler: a badly formed one would prove nothing
  if (body)
    expect({
      path,
      message: res.body,
      invalid: res.body?.error?.code === 'VALIDATION_ERROR',
    }).toMatchObject({ invalid: false });
  if (res.status >= 500)
    expect([
      'RECEIPT_AI_UNAVAILABLE',
      'PRICES_UNAVAILABLE',
      'BILLING_NOT_CONFIGURED',
    ]).toContain(res.body?.error?.code);
});

it('shows the owner the same rows, so the check above can see a leak', async () => {
  const v = await victim();
  const owner = `Bearer ${await (await User.findById(v.id))!.generateAccessAuthToken()}`;
  const blind: string[] = [];
  for (const route of [
    'GET /v1/categories/list',
    'GET /v1/categories/:id',
    'GET /v1/expenses',
    'GET /v1/expenses/:id',
    'GET /v1/accounts',
    'GET /v1/transfers',
    'GET /v1/vault/assets',
    'GET /v1/receipts/stored',
    'GET /v1/receipts/stored/:key',
    'GET /v1/notifications/list',
    'GET /v1/notifications/:notificationId',
    'GET /v1/sync/pull',
    'GET /v1/sync/conflicts',
  ]) {
    const res = await request(app)
      .get(pathOf(route, v))
      .set('Authorization', owner);
    if (!JSON.stringify(res.body).includes(SECRET))
      blind.push(`${route} -> ${res.status}`);
  }
  expect(blind).toEqual([]);
});

it('sync metadata cannot be moved to another person, or written with unknown fields', async () => {
  const a = await person('a@example.test');
  const b = await person('b@example.test');
  const call = (token: string) => ({ Authorization: `Bearer ${token}` });
  await request(app).get('/v1/sync/metadata').set(call(b.token)).expect(200);
  await request(app)
    .put('/v1/sync/metadata')
    .set(call(b.token))
    .send({ totalEntities: 666, user: a.id })
    .expect(200);
  expect(await SyncMetadata.countDocuments({ user: a.id })).toBe(0);
  expect((await SyncMetadata.findOne({ user: b.id }))?.totalEntities).toBe(666);
});
