import express from 'express';
import request from 'supertest';
import { Category, Expense, User } from '../models';
import adminRoutes from '../routes/admin.route';

const app = express();
app.use('/v1/admin', adminRoutes);

async function token(role: string) {
  const user = await User.create({
    email: `${role}@privacy.test`,
    password: 'x'.repeat(60),
    role,
  });
  await user.createSession();
  return (await User.findById(user._id))!.generateAccessAuthToken();
}

it('keeps what people spend away from moderators, not from admins', async () => {
  const owner = await User.create({
    email: 'o@privacy.test',
    password: 'x'.repeat(60),
  });
  const category = await Category.create({
    title: 'Food',
    type: 'outcome',
    icon: 'cart',
    color: '#000000',
    user: owner._id,
  });
  await Expense.create({
    user: owner._id,
    category: category._id,
    amount: 77,
    description: 'private note',
    date: new Date(),
  });
  const [moderator, admin] = [await token('moderator'), await token('admin')];
  const get = (path: string, auth: string) =>
    request(app).get(`/v1/admin${path}`).auth(auth, { type: 'bearer' });

  expect((await get('/expenses', moderator)).status).toBe(403);
  expect((await get('/expenses', admin)).status).toBe(200);
  expect((await get('/stats', moderator)).body.data.recentExpenses).toEqual([]);
  expect((await get('/stats', admin)).body.data.recentExpenses).toHaveLength(1);
  const seen = (await get(`/users/${owner._id}`, moderator)).body.data.stats;
  expect(seen.expenseCount).toBe(1);
  expect(seen).not.toHaveProperty('totalSpent');
  const full = (await get(`/users/${owner._id}`, admin)).body.data.stats;
  expect(full.totalSpent).toBe(77);
  expect(
    (await get('/analytics/records?kind=expenses&days=7', moderator)).status
  ).toBe(403);
});
