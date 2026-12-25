import { Category, Expense, User, UserRole } from '../models';
import { AdminCategoriesService } from '../services/admin/admin-categories.service';
import { AdminExpensesService } from '../services/admin/admin-expenses.service';
import { AdminUsersService } from '../services/admin/admin-users.service';
import { ExpenseService } from '../services/expense.service';
import { SyncService } from '../services/sync.service';

/** Staff bringing back a category or a user must not bring back what the person had deleted. */
const categories = new AdminCategoriesService();
const expenses = new AdminExpensesService();
const users = new AdminUsersService();

async function setup() {
  const user = await User.create({
    email: 'owner@restore.test',
    username: 'owner',
    password: 'not-used',
  });
  const category = (title: string, extra = {}): Promise<any> =>
    Category.create({
      user: user._id,
      title,
      type: 'outcome' as const,
      icon: 'cash',
      color: '#111111',
      ...extra,
    });
  const food = await category('Food');
  const expense = (description: string, extra = {}) =>
    Expense.create({
      user: user._id,
      category: food._id,
      amount: 5,
      date: new Date(),
      description,
      ...extra,
    });
  const kept = await expense('kept');
  await expense('deleted by the person', { _isDeleted: true });
  return { id: String(user._id), food, category, expense, kept };
}
const live = async (model: any, field: string) =>
  (await model.find({ _isDeleted: { $ne: true } }).lean())
    .map((row: any) => row[field])
    .sort();

it('restores with a category only what was deleted with it', async () => {
  const { food } = await setup();
  await categories.deleteCategory(String(food._id));
  expect(await live(Expense, 'description')).toEqual([]);
  await categories.restoreCategory(String(food._id));
  expect(await live(Expense, 'description')).toEqual(['kept']);
  expect(await live(Category, 'title')).toEqual(['Food']);
});

it('restores with a user only what was deleted with them', async () => {
  const { id, category, expense } = await setup();
  await category('Old', { _isDeleted: true });
  const gym = await category('Gym');
  await expense('gym', { category: gym._id });
  await categories.deleteCategory(String(gym._id));
  await users.deleteUser(UserRole.SuperAdmin, id);
  expect(await live(Category, 'title')).toEqual([]);

  await users.restoreUser(UserRole.SuperAdmin, id);
  expect(await live(Expense, 'description')).toEqual(['kept']);
  expect(await live(Category, 'title')).toEqual(['Food']);
  // the category staff had deleted on its own still comes back with its transactions
  await categories.restoreCategory(String(gym._id));
  expect(await live(Expense, 'description')).toEqual(['gym', 'kept']);
});

it('leaves out a transaction the person deleted after it was restored on its own', async () => {
  const { food, kept } = await setup();
  await categories.deleteCategory(String(food._id));
  await expenses.restoreExpense(String(kept._id));
  await Expense.updateOne({ _id: kept._id }, { $set: { _isDeleted: true } });
  await categories.restoreCategory(String(food._id));
  expect(await live(Expense, 'description')).toEqual([]);
});

it('leaves out transactions the person deletes themselves in the meantime', async () => {
  const { id, food, kept, expense } = await setup();
  const online = await expense('online');
  await categories.deleteCategory(String(food._id));
  const sync = new SyncService() as any;
  expect(await sync.handleDelete(Expense, String(kept._id), id, 1)).toBe(true);
  await ExpenseService.deleteExpense(String(online._id), id);
  await categories.restoreCategory(String(food._id));
  expect(await live(Expense, 'description')).toEqual([]);
});

it('does not send the mark to the phones', async () => {
  const { id, food } = await setup();
  await categories.deleteCategory(String(food._id));
  const { entities } = await new SyncService().pullData(id, {
    lastSyncTime: new Date(0),
    entityType: 'expense',
  } as any);
  expect(entities).toHaveLength(2);
  expect(JSON.stringify(entities)).not.toContain('_deletedWith');
});
