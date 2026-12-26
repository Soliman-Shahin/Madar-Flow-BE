import request from 'supertest';
import { configureExpressApp } from '../app';
import { Category, Expense, User } from '../models';
import { NotificationService } from '../services/notification.service';
import { planService } from '../services/plan.service';

const app = configureExpressApp();
let n = 0;

beforeEach(async () => {
  jest
    .spyOn(NotificationService, 'dispatchUserEvent')
    .mockResolvedValue(undefined as never);
  await planService.seedDefaultPlans();
});

async function account() {
  const user = await User.create({
    email: `bypass-${++n}@example.test`,
    password: 'unused-in-this-test',
  });
  await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  return { id: String(user._id), auth: { Authorization: `Bearer ${token}` } };
}

const category = (extra = {}) => ({
  title: 'Food',
  icon: 'cart',
  color: '#123456',
  ...extra,
});
const flags = { isStarter: true, isDefault: true };

it('ignores starter and default flags from the app', async () => {
  const a = await account();
  const made = await request(app)
    .post('/v1/categories/create')
    .set(a.auth)
    .send(category(flags))
    .expect(201);
  await request(app)
    .put(`/v1/categories/update/${made.body.data._id}`)
    .set(a.auth)
    .send(flags)
    .expect(200);
  await request(app)
    .post('/v1/sync/push')
    .set(a.auth)
    .send({
      entities: [
        {
          _entityType: 'category',
          _id: 'offline_flags',
          _operationType: 'CREATE',
          ...category(flags),
        },
      ],
    })
    .expect(200);

  const rows = await Category.find({ user: a.id }).lean();
  expect(rows).toHaveLength(2);
  expect(rows.filter((c) => c.isStarter || c.isDefault)).toHaveLength(0);
});

it('counts back-dated transactions in the month they are recorded', async () => {
  const a = await account();
  const c = await Category.create({ user: a.id, ...category() });
  const old = new Date(Date.now() - 70 * 86400000);
  const body = {
    description: 'x',
    amount: 1,
    category: String(c._id),
    date: old.toISOString(),
  };
  const max = (await planService.getPlanBySlug('free' as never)).limits
    .maxTransactionsPerMonth!;
  await Expense.create(
    Array.from({ length: max - 1 }, () => ({ ...body, user: a.id }))
  );
  await request(app).post('/v1/expenses').set(a.auth).send(body).expect(201);
  const refused = await request(app)
    .post('/v1/expenses')
    .set(a.auth)
    .send(body)
    .expect(403);
  expect(refused.body.code ?? refused.body.error?.code).toBe(
    'PLAN_LIMIT_EXCEEDED'
  );
});

it('refuses a merged amount that is not above zero', async () => {
  const a = await account();
  const c = await Category.create({ user: a.id, ...category() });
  const row = await Expense.create({
    user: a.id,
    description: 'y',
    amount: 5,
    category: c._id,
    date: new Date(),
    _version: 2,
  });
  const push = await request(app)
    .post('/v1/sync/push')
    .set(a.auth)
    .send({
      entities: [
        {
          _entityType: 'expense',
          _id: String(row._id),
          _operationType: 'UPDATE',
          _baseVersion: 1,
          amount: 9,
          category: String(c._id),
        },
      ],
    })
    .expect(200);
  await request(app)
    .post('/v1/sync/conflicts/resolve')
    .set(a.auth)
    .send({
      conflictId: push.body.data.conflicts[0].conflictId,
      entityId: String(row._id),
      entityType: 'expense',
      resolution: 'merge',
      mergedData: { amount: -500, category: String(c._id) },
    })
    .expect(400);
  expect((await Expense.findById(row._id))!.amount).toBe(5);
});

it('does not bring a deleted category back over the limit', async () => {
  const a = await account();
  const max = (await planService.getPlanBySlug('free' as never)).limits
    .maxCategories!;
  const gone = await Category.create({
    user: a.id,
    ...category(),
    _isDeleted: true,
    _version: 2,
  });
  await Category.create(
    Array.from({ length: max }, () => ({ user: a.id, ...category() }))
  );
  const push = await request(app)
    .post('/v1/sync/push')
    .set(a.auth)
    .send({
      entities: [
        {
          _entityType: 'category',
          _id: String(gone._id),
          _operationType: 'UPDATE',
          _baseVersion: 1,
          title: 'back',
        },
      ],
    })
    .expect(200);
  await request(app)
    .post('/v1/sync/conflicts/resolve')
    .set(a.auth)
    .send({
      conflictId: push.body.data.conflicts[0].conflictId,
      entityId: String(gone._id),
      entityType: 'category',
      resolution: 'merge',
      mergedData: { _isDeleted: false },
    })
    .expect(403);
  expect((await Category.findById(gone._id))!._isDeleted).toBe(true);
});
