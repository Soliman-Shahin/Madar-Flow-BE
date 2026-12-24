import mongoose from 'mongoose';
import { Category, Expense } from '../models';
import { CategoryService } from '../services/category.service';
import { ExpenseService } from '../services/expense.service';

/** Rows that sort equal (same date, same order) must each be on exactly one page. */
const user = new mongoose.Types.ObjectId();
const ROWS = 60;
const LIMIT = 7;

async function readAll(page: (n: number) => Promise<{ data: any[] }>) {
  const ids: string[] = [];
  for (let n = 0; n * LIMIT < ROWS; n++)
    ids.push(...(await page(n)).data.map((row) => String(row._id)));
  return ids;
}

const once = (ids: string[]) => {
  expect(ids).toHaveLength(ROWS);
  expect(new Set(ids).size).toBe(ROWS);
};

it.each([{}, { type: 'outcome' as const }])(
  'transactions of the same date are on one page each (%j)',
  async (filter) => {
    const category = await Category.create({
      title: 'Food',
      icon: 'cart',
      color: '#111111',
      type: 'outcome',
      user,
    });
    const date = new Date('2026-05-01');
    await Expense.insertMany(
      Array.from({ length: ROWS }, (_, i) => ({
        user,
        category: category._id,
        description: `Row ${i}`,
        amount: 1,
        date,
      }))
    );
    once(
      await readAll((n) =>
        ExpenseService.getExpenses(String(user), {
          ...filter,
          skip: n * LIMIT,
          limit: LIMIT,
        })
      )
    );
  }
);

it.each([
  ['page', (n: number) => ({ page: n + 1 })],
  ['skip', (n: number) => ({ skip: String(n * LIMIT) })], // what the app sends
])('categories of the same order are on one page each (%s)', async (_, at) => {
  await Category.insertMany(
    Array.from({ length: ROWS }, (_, i) => ({
      title: `Category ${i}`,
      icon: 'cart',
      color: '#111111',
      type: 'outcome',
      user,
    }))
  );
  once(
    await readAll((n) =>
      CategoryService.getCategories({ ...at(n), limit: LIMIT }, String(user))
    )
  );
});
