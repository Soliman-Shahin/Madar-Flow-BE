import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import {
  Account,
  Asset,
  Budget,
  AuditLog,
  Category,
  DevicePushToken,
  Expense,
  User,
  UserRole,
} from '../models';
import { AuditAction } from '../models/audit-log.model';
import { ReceiptScanUsage } from '../models/receipt-scan-usage.model';
import { UserService } from '../services/user.service';
import userRoutes from '../routes/user.route';
import { advancedEncryptionMiddleware } from '../middleware/encryption-advanced.middleware';
import { encryptCryptoJS } from '../shared/encryption-cryptojs-compat';
import { verifyAccessToken } from '../middleware/access.middleware';

const app = express();
app.use(express.json());
app.use(advancedEncryptionMiddleware);
app.use('/v1/user', userRoutes);
app.get('/v1/protected', verifyAccessToken, (_req, res) => res.json({}));

const PASSWORD = 'Testing-Password-42!';

async function signedIn(extra: Record<string, unknown> = {}) {
  const user = await User.create({
    email: `delete-${new Types.ObjectId()}@example.test`,
    password: await bcrypt.hash(PASSWORD, 4),
    ...extra,
  });
  const refreshToken = await user.createSession();
  const fresh = (await User.findById(user._id))!;
  const accessToken = await fresh.generateAccessAuthToken();
  return { user: fresh, accessToken, refreshToken };
}

function deleteRequest(accessToken: string, body: Record<string, unknown>) {
  return request(app)
    .post('/v1/user/me/delete')
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ data: encryptCryptoJS(body) });
}

async function seedOwnedData(userId: Types.ObjectId) {
  const category = await Category.create({
    user: userId,
    title: 'Food',
    icon: 'fast-food',
    color: '#FF0000',
    type: 'outcome',
  } as any);
  await Expense.create({
    user: userId,
    description: 'Lunch',
    amount: 10,
    category: category._id,
    date: new Date(),
  } as any);
  await Account.create({
    user: userId,
    clientId: `account-${userId}`,
    name: 'Cash',
    kind: 'cash',
    currency: 'EGP',
    clientUpdatedAt: new Date(),
  });
  await Budget.create({
    user: userId,
    clientId: 'b_overall',
    scope: 'overall',
    amount: 1000,
    currency: 'EGP',
    clientUpdatedAt: new Date(),
  });
  await Asset.create({
    user: userId,
    clientId: `asset-${userId}`,
    type: 'other',
    name: 'Savings',
    purchasedAt: new Date(),
    costAmount: 100,
    costCurrency: 'EGP',
    details: { currentValue: 100 },
    clientUpdatedAt: new Date(),
  });
  await ReceiptScanUsage.create({ user: userId, month: '2026-12', count: 3 });
  await DevicePushToken.create({
    userId,
    deviceId: 'device-1',
    platform: 'android',
    token: `synthetic-push-token-${userId}`,
  } as any);
  await AuditLog.create({
    actorId: userId.toString(),
    actorEmail: 'owner@example.test',
    action: AuditAction.USER_LOGIN,
    changes: { description: 'typed by the owner' },
    timestamp: new Date(),
  } as any);
}

describe('Self-service account deletion', () => {
  it('requires authentication', async () => {
    const res = await request(app)
      .post('/v1/user/me/delete')
      .send({ data: encryptCryptoJS({ confirmation: 'DELETE' }) });
    expect(res.status).toBe(401);
  });

  it('requires the DELETE confirmation', async () => {
    const { user, accessToken } = await signedIn();
    const res = await deleteRequest(accessToken, { password: PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(await User.exists({ _id: user._id })).toBeTruthy();
  });

  it('rejects a wrong password and keeps the account', async () => {
    const { user, accessToken } = await signedIn();
    const res = await deleteRequest(accessToken, {
      password: 'wrong-password',
      confirmation: 'DELETE',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INVALID_PASSWORD');
    const saved = await User.findById(user._id);
    expect(saved?._isDeleted).toBe(false);
    expect(saved?.sessions.length).toBe(1);
  });

  it('refuses staff accounts', async () => {
    const { user, accessToken } = await signedIn({ role: UserRole.Admin });
    const res = await deleteRequest(accessToken, {
      password: PASSWORD,
      confirmation: 'DELETE',
    });
    expect(res.status).toBe(403);
    expect(await User.exists({ _id: user._id })).toBeTruthy();
  });

  it('deletes the account, owned data, and sessions; anonymises audit logs', async () => {
    const { user, accessToken, refreshToken } = await signedIn();
    const other = await signedIn();
    await seedOwnedData(user._id as Types.ObjectId);
    await seedOwnedData(other.user._id as Types.ObjectId);

    const res = await deleteRequest(accessToken, {
      password: PASSWORD,
      confirmation: 'DELETE',
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    expect(await User.exists({ _id: user._id })).toBeNull();
    expect(await Expense.countDocuments({ user: user._id })).toBe(0);
    expect(await Category.countDocuments({ user: user._id })).toBe(0);
    expect(await Account.countDocuments({ user: user._id })).toBe(0);
    expect(await Asset.countDocuments({ user: user._id })).toBe(0);
    expect(await Budget.countDocuments({ user: user._id })).toBe(0);
    expect(await ReceiptScanUsage.countDocuments({ user: user._id })).toBe(0);
    expect(await DevicePushToken.countDocuments({ userId: user._id })).toBe(0);

    const logs = await AuditLog.find({ actorId: user._id.toString() }).lean();
    expect(logs.some((l) => l.action === AuditAction.USER_DELETED)).toBe(true);
    expect(logs.every((l) => !l.actorEmail)).toBe(true);
    expect(logs.every((l) => !l.changes)).toBe(true);

    // Other accounts are untouched.
    expect(await Expense.countDocuments({ user: other.user._id })).toBe(1);
    expect(await Account.countDocuments({ user: other.user._id })).toBe(1);
    expect(await Asset.countDocuments({ user: other.user._id })).toBe(1);
    expect(await Budget.countDocuments({ user: other.user._id })).toBe(1);
    expect(
      await ReceiptScanUsage.countDocuments({ user: other.user._id })
    ).toBe(1);
    expect(
      await DevicePushToken.countDocuments({ userId: other.user._id })
    ).toBe(1);

    // Old credentials no longer work.
    const protectedRes = await request(app)
      .get('/v1/protected')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(protectedRes.status).toBe(401);
    const refreshRes = await request(app)
      .post('/v1/user/refresh-token')
      .send({ data: encryptCryptoJS({ refreshToken }) });
    expect(refreshRes.status).not.toBe(200);
  });

  it('lets Google accounts without a password delete with confirmation only', async () => {
    const user = await User.create({
      email: 'google-delete@example.test',
      signupType: 'google',
      socialId: 'google-subject',
    } as any);
    await user.createSession();
    const fresh = (await User.findById(user._id))!;
    const accessToken = await fresh.generateAccessAuthToken();

    const res = await deleteRequest(accessToken, { confirmation: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await User.exists({ _id: user._id })).toBeNull();
  });

  it('tells the app to ask for the password a Google account got through a reset', async () => {
    const NEW_PASSWORD = 'Brand-New-Password-58!';
    const email = 'google-then-password@example.test';
    const user = await User.create({
      email,
      signupType: 'google',
      socialId: 'google-subject-2',
      passwordResetTokenHash: UserService.hashPasswordResetToken('reset-link'),
      passwordResetExpiresAt: new Date(Date.now() + 60_000),
    } as any);

    const reset = await request(app)
      .post('/v1/user/password/reset')
      .send({ token: 'reset-link', password: NEW_PASSWORD });
    expect(reset.status).toBe(200);

    // The app asks for the password only when the account type is "normal".
    const fresh = (await User.findById(user._id))!;
    expect(fresh.toJSON().signupType).toBe('normal');
    await fresh.createSession();
    const signedInAgain = (await User.findById(user._id))!;
    const accessToken = await signedInAgain.generateAccessAuthToken();

    const without = await deleteRequest(accessToken, {
      confirmation: 'DELETE',
    });
    expect(without.status).toBe(422);
    const res = await deleteRequest(accessToken, {
      password: NEW_PASSWORD,
      confirmation: 'DELETE',
    });
    expect(res.status).toBe(200);
    expect(await User.exists({ _id: user._id })).toBeNull();
  });
});
