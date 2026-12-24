import request from 'supertest';
import { configureExpressApp } from '../app';
import { User, UserRole } from '../models/user.model';
import { Category } from '../models/category.model';
import { planService } from '../services/plan.service';

const app = configureExpressApp();

async function as(role: UserRole, email: string) {
  const user = await User.create({ email, password: 'not-used', role });
  await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  return { id: user._id, auth: { Authorization: `Bearer ${token}` } };
}

beforeEach(() => planService.seedDefaultPlans());

describe('sync payloads', () => {
  it('checks the token before the payload', async () => {
    const res = await request(app)
      .post('/v1/sync/push')
      .set('Authorization', 'Bearer invalid')
      .send({ entities: 'nope' });
    expect(res.status).toBe(401);
  });

  it.each(['push', 'bulk'])('%s answers 400 to a null entity', async (op) => {
    const { auth } = await as(UserRole.User, 'sync@example.test');
    const res = await request(app)
      .post(`/v1/sync/${op}`)
      .set(auth)
      .send({ entities: [null] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('SYNC_INVALID_DATA');
  });
});

describe('category order', () => {
  it('rejects a malformed list and saves a valid one', async () => {
    const { id, auth } = await as(UserRole.User, 'order@example.test');
    const category = await Category.create({
      title: 'Food',
      icon: 'fast-food',
      color: '#ffffff',
      user: id,
    });
    const put = (categories: unknown) =>
      request(app)
        .put('/v1/categories/update-order')
        .set(auth)
        .send({ categories });

    expect((await put([{ categoryId: 'bad', order: 1 }])).status).toBe(400);
    const item = { categoryId: String(category._id), order: 7 };
    expect((await put([item])).status).toBe(200);
    expect((await Category.findById(category._id).lean())!.order).toBe(7);
  });
});

describe('admin user management', () => {
  it('needs a valid email and password to create a user', async () => {
    const { auth } = await as(UserRole.Admin, 'admin@example.test');
    const post = (body: object) =>
      request(app).post('/v1/admin/users').set(auth).send(body);

    expect((await post({ email: 'new@example.test' })).status).toBe(400);
    expect((await post({ email: 'x', password: 'secret1' })).status).toBe(400);
    const ok = await post({
      email: 'new@example.test',
      password: 'secret1',
      fullName: 'New',
      role: 'user',
      plan: 'free',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.data.fullName).toBe('New');
  });

  it('answers 403 when an admin touches a superadmin or grants that role', async () => {
    const { auth } = await as(UserRole.Admin, 'admin2@example.test');
    const boss = await as(UserRole.SuperAdmin, 'boss@example.test');
    const url = `/v1/admin/users/${boss.id}`;

    const update = await request(app)
      .put(url)
      .set(auth)
      .send({ isActive: false });
    expect(update.status).toBe(403);
    expect((await request(app).delete(url).set(auth)).status).toBe(403);
    const grant = await request(app).post('/v1/admin/users').set(auth).send({
      email: 'boss2@example.test',
      password: 'secret1',
      role: UserRole.SuperAdmin,
    });
    expect(grant.status).toBe(403);
    expect((await User.findById(boss.id).lean())!.isActive).not.toBe(false);
    expect(await User.countDocuments({ role: UserRole.SuperAdmin })).toBe(1);
  });
});
