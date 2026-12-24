import request from 'supertest';
import { configureExpressApp } from '../app';
import { Account, Transfer, User } from '../models';
import { planService } from '../services/plan.service';

/**
 * Accounts and transfers of one person on two phones. A row that comes back after it was
 * deleted, or stays on one phone only, makes the two phones show different balances.
 */
const app = configureExpressApp();
let n = 0;
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const kinds = {
  accounts: (over: object = {}) => ({
    name: 'Bank',
    kind: 'bank',
    currency: 'EGP',
    openingBalance: 100,
    updatedAt: ago(60),
    ...over,
  }),
  transfers: (over: object = {}) => ({
    fromAccountId: 'bank-account-1',
    toAccountId: 'cash-account-1',
    amount: 40,
    currency: 'EGP',
    date: ago(60),
    updatedAt: ago(60),
    ...over,
  }),
};

async function person() {
  const user = await User.create({
    email: `money-${++n}-${Date.now()}@example.test`,
    password: 'not-used',
  });
  await user.createSession();
  const token = await (await User.findById(
    user._id
  ))!.generateAccessAuthToken();
  const call = (method: 'get' | 'put' | 'delete', path: string) =>
    request(app)
      [method](`/v1/${path}`)
      .set({ Authorization: `Bearer ${token}` });
  return { user, call };
}

beforeEach(() => planService.seedDefaultPlans());

describe.each(['accounts', 'transfers'] as const)(
  '%s on two phones',
  (kind) => {
    const body = kinds[kind];
    const path = `${kind}/shared-row-01`;

    it('a create sent again after the other phone deleted it stays deleted', async () => {
      const { call } = await person();
      await call('put', path).send(body()).expect(200);
      await call('delete', path).expect(200);
      const again = await call('put', path).send(body()).expect(200);
      expect(again.body.data.isDeleted).toBe(true);
      expect((await call('get', kind)).body.data[0].isDeleted).toBe(true);
    });

    it('can still be brought back on purpose, later', async () => {
      const { call } = await person();
      await call('put', path).send(body()).expect(200);
      await call('delete', path).expect(200);
      const later = new Date(Date.now() + 5).toISOString();
      await new Promise((r) => setTimeout(r, 20));
      const back = await call('put', path).send(body({ updatedAt: later }));
      expect(back.body.data.isDeleted).toBe(false);
    });

    it('a phone whose clock is ahead does not block the other phone', async () => {
      const { call } = await person();
      const saved = await call('put', path).send(
        body({ updatedAt: ago(-120) })
      );
      expect(Date.parse(saved.body.data.updatedAt)).toBeLessThanOrEqual(
        Date.now()
      );
      await call('delete', path).expect(200);
      const row = (await call('get', kind)).body.data[0];
      expect(row.isDeleted).toBe(true);
      expect(row.updatedAt > saved.body.data.updatedAt).toBe(true);
    });

    it('a row stored earlier with a future time can still be edited', async () => {
      const { user, call } = await person();
      await call('put', path).send(body()).expect(200);
      const Model: any = kind === 'accounts' ? Account : Transfer;
      const future = Date.now() + 7_200_000;
      await Model.updateOne(
        { user: user._id },
        { $set: { clientUpdatedAt: new Date(future) } }
      );
      // the phone stamps an edit just after the copy it was made on
      const edit = body({ updatedAt: new Date(future + 1).toISOString() });
      const saved = await call('put', path).send(edit).expect(200);
      expect(saved.body.message).toBe('Saved');
    });

    it('a deletion sent twice keeps its first time', async () => {
      const { call } = await person();
      await call('put', path).send(body()).expect(200);
      await call('delete', path).expect(200);
      const first = (await call('get', kind)).body.data[0].updatedAt;
      await call('delete', path).expect(200);
      expect((await call('get', kind)).body.data[0].updatedAt).toBe(first);
    });
  }
);

describe('transfers', () => {
  it('a message whose transfer was deleted can be recorded again', async () => {
    const { call } = await person();
    const captured = kinds.transfers({ captureRef: 'message-1' });
    await call('put', 'transfers/captured-01').send(captured).expect(200);
    await call('delete', 'transfers/captured-01').expect(200);
    const again = await call('put', 'transfers/captured-02').send(captured);
    expect(again.body.data).toMatchObject({
      clientId: 'captured-02',
      isDeleted: false,
    });
  });

  it('lists every transfer: a missing one would change a balance', async () => {
    const { user, call } = await person();
    await Transfer.insertMany(
      Array.from({ length: 5001 }, (_, i) => ({
        ...kinds.transfers(),
        user: user._id,
        clientId: `many-transfer-${i}`,
        clientUpdatedAt: new Date(),
      }))
    );
    expect((await call('get', 'transfers')).body.data).toHaveLength(5001);
  });
});
