import request from 'supertest';
import { configureExpressApp } from '../app';
import { AuditLogRetentionJob } from '../jobs/audit-log-retention.job';
import bruteForce from '../middleware/brute-force.middleware';
import { AuditLog, Category, Expense, StoredReceipt, User } from '../models';
import { AuditAction } from '../models/audit-log.model';
import { UserRole } from '../models/user.model';
import {
  MAX_STORED_PICTURES,
  MAX_STORED_RECEIPTS,
} from '../routes/receipt.route';
import { planService } from '../services/plan.service';

const app = configureExpressApp();
const PICTURE = 'data:image/jpeg;base64,/9j/4AAQ';
let n = 0;

async function account() {
  const user = await User.create({
    email: `data-limits-${++n}@example.test`,
    password: 'unused-in-this-test',
  });
  await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  const category = await Category.create({
    user: user._id,
    title: 'Food',
    icon: 'cart',
    color: '#123456',
  });
  return {
    id: String(user._id),
    category: String(category._id),
    auth: { Authorization: `Bearer ${token}` },
  };
}

beforeEach(() => planService.seedDefaultPlans());

describe('audit log and what people type', () => {
  it('records that a transaction or category changed, not what it says', async () => {
    const a = await account();
    const sent = {
      description: 'private words',
      amount: 70,
      category: a.category,
      date: new Date().toISOString(),
    };
    const made = await request(app).post('/v1/expenses').set(a.auth).send(sent);
    await request(app)
      .put(`/v1/expenses/${made.body.data._id}`)
      .set(a.auth)
      .send(sent)
      .expect(200);
    await request(app)
      .put(`/v1/categories/update/${a.category}`)
      .set(a.auth)
      .send({ title: 'private words' })
      .expect(200);

    const logs = await AuditLog.find({ actorId: a.id }).lean();
    expect(logs.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        AuditAction.EXPENSE_CREATED,
        AuditAction.EXPENSE_UPDATED,
        AuditAction.CATEGORY_UPDATED,
      ])
    );
    expect(JSON.stringify(logs)).not.toContain('private words');
  });

  it('cleans older entries in the daily job, and leaves staff actions alone', async () => {
    await AuditLog.create([
      { action: AuditAction.EXPENSE_CREATED, changes: { amount: 5 } },
      {
        action: AuditAction.CATEGORY_UPDATED,
        actorRole: UserRole.Admin,
        changes: { title: 'x' },
      },
    ] as any);
    await new AuditLogRetentionJob().execute();
    const left = await AuditLog.find({ changes: { $exists: true } }).lean();
    expect(left.map((l) => l.actorRole)).toEqual([UserRole.Admin]);
    expect(await AuditLog.countDocuments()).toBe(2);
  });
});

describe('pictures kept in the database', () => {
  const put = (a: { auth: object }, key: string) =>
    request(app)
      .put(`/v1/receipts/stored/${key}`)
      .set(a.auth as Record<string, string>)
      .send({
        items: [],
        source: 'offline',
        scannedAt: new Date().toISOString(),
        thumb: PICTURE,
        image: PICTURE,
      });
  const fill = (user: string, from: number, to: number) =>
    StoredReceipt.insertMany(
      Array.from({ length: to - from }, (_, i) => ({
        user,
        key: `kept-${from + i}`,
        items: [],
        source: 'offline',
        scannedAt: new Date(),
        thumb: PICTURE,
      }))
    );

  it('drops the large picture past the first limit and refuses past the second', async () => {
    const a = await account();
    await fill(a.id, 0, MAX_STORED_PICTURES - 1);
    await put(a, 'last-with-picture').expect(200);
    await put(a, 'thumbnail-only').expect(200);
    const image = async (key: string) =>
      (await StoredReceipt.findOne({ user: a.id, key }))!.image;
    expect(await image('last-with-picture')).toBe(PICTURE);
    expect(await image('thumbnail-only')).toBeUndefined();

    await fill(a.id, MAX_STORED_PICTURES + 1, MAX_STORED_RECEIPTS);
    const full = await put(a, 'one-too-many');
    expect(full.status).toBe(403);
    // correcting one that is already kept still works, and keeps its picture
    await put(a, 'last-with-picture').expect(200);
    expect(await image('last-with-picture')).toBe(PICTURE);
    // the limit is per account
    await put(await account(), 'one-too-many').expect(200);
  });

  it('takes a small picture as avatar, not a large file or another type', async () => {
    const a = await account();
    const jpeg = (size: number) => {
      const bytes = Buffer.alloc(size);
      bytes.set([0xff, 0xd8, 0xff]);
      return bytes;
    };
    const send = (size: number, contentType: string) =>
      request(app)
        .post('/v1/user/me/avatar')
        .set(a.auth)
        .attach('avatar', jpeg(size), { filename: 'a', contentType });
    expect((await send(2 * 1024 * 1024, 'image/jpeg')).status).toBe(413);
    expect((await send(10, 'image/svg+xml')).status).toBe(400);
    expect((await User.findById(a.id))!.image ?? '').not.toContain('data:');
    expect((await send(10, 'image/jpeg')).status).toBe(200);
  });
});

describe('amounts arriving through sync', () => {
  it('refuses zero and negative ones, for a new transaction and an edit', async () => {
    const a = await account();
    const push = (over: object) =>
      request(app)
        .post('/v1/sync/push')
        .set(a.auth)
        .send({
          entities: [
            {
              _entityType: 'expense',
              description: 'x',
              category: a.category,
              date: new Date().toISOString(),
              ...over,
            },
          ],
        });
    const create = (id: string, amount: number) =>
      push({
        _id: `offline_${id}`,
        _clientId: `offline_${id}`,
        _operationType: 'CREATE',
        _operationId: `op-${id}`,
        amount,
      });
    for (const amount of [0, -5]) {
      const res = await create(`bad${amount}`, amount);
      expect(res.body.data.errors).toHaveLength(1);
    }
    expect(await Expense.countDocuments({ user: a.id })).toBe(0);

    await create('good', 5);
    const row = (await Expense.findOne({ user: a.id }))!;
    const edit = await push({
      _id: String(row._id),
      _operationType: 'UPDATE',
      _operationId: 'op-edit',
      _baseVersion: 1,
      amount: -5,
    });
    expect(edit.body.data.errors[0].reason).toBe('INVALID_AMOUNT');
    expect((await Expense.findById(row._id))!.amount).toBe(5);
  });
});

describe('login lock', () => {
  it('lasts its full time when the last wrong try came late in the window', async () => {
    const clock = jest.spyOn(Date, 'now');
    const at = (minute: number) =>
      clock.mockReturnValue(1e12 + minute * 60_000);
    const blocked = async () => {
      const next = jest.fn();
      const res: any = { status: () => res, json: () => res, once: () => res };
      await bruteForce.checkBeforeAuth()(
        { ip: '10.9.9.9', body: { email: 'late@example.test' } } as any,
        res,
        next
      );
      return next.mock.calls.length === 0;
    };
    try {
      at(0);
      bruteForce.recordFailedAttempt('late@example.test', '10.9.9.9');
      at(14);
      for (let i = 0; i < 4; i++)
        bruteForce.recordFailedAttempt('late@example.test', '10.9.9.9');
      at(28);
      expect(await blocked()).toBe(true);
      at(30);
      expect(await blocked()).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });
});
