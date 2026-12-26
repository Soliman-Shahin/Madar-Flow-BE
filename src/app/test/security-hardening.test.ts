import request from 'supertest';
import { configureExpressApp } from '../app';
import { DevicePushToken } from '../models/device-push-token.model';
import { User, UserRole } from '../models/user.model';
import { planService } from '../services/plan.service';
import { PushDeviceService } from '../services/push-device.service';
import { looksLikeImage } from '../utils/avatar.util';

const app = configureExpressApp();

async function person(role: UserRole, email: string) {
  const user = await User.create({
    email,
    password: '$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234',
    role,
  });
  await user.createSession();
  const fresh = (await User.findById(user._id))!;
  return {
    id: String(user._id),
    sid: fresh.sessions[0].sessionId!,
    auth: { Authorization: `Bearer ${await fresh.generateAccessAuthToken()}` },
  };
}

beforeEach(async () => {
  await planService.seedDefaultPlans();
});

describe('what an admin may change', () => {
  it('rejects a made-up role, custom permissions and a superadmin plan', async () => {
    const admin = await person(UserRole.Admin, 'sec-admin@example.test');
    const boss = await person(UserRole.SuperAdmin, 'sec-boss@example.test');
    const user = await person(UserRole.User, 'sec-user@example.test');
    const put = (id: string, body: object, as = admin) =>
      request(app).put(`/v1/admin/users/${id}`).set(as.auth).send(body);

    expect((await put(user.id, { role: 'root' })).status).toBe(400);
    expect((await put(user.id, { customPermissions: ['admin:users'] })).status).toBe(403);
    expect((await put(user.id, { role: 'moderator', customPermissions: [] })).status).toBe(200);
    expect((await put(user.id, { customPermissions: ['admin:users'] }, boss)).status).toBe(200);

    const plan = await request(app)
      .put(`/v1/admin/users/${boss.id}/plan`)
      .set(admin.auth)
      .send({ planSlug: 'free' });
    expect(plan.status).toBe(403);
  });

  it('tells every cache to keep nothing', async () => {
    const user = await person(UserRole.User, 'sec-cache@example.test');
    const me = await request(app).get('/v1/user/me').set(user.auth);
    expect(me.headers['cache-control']).toBe('no-store');
  });
});

describe('signing another device out', () => {
  it('stops its push notifications and keeps the current one', async () => {
    const user = await person(UserRole.User, 'sec-push@example.test');
    const register = (deviceId: string, sessionId: string) =>
      PushDeviceService.register({
        userId: user.id,
        deviceId,
        token: `token-${deviceId}-${'x'.repeat(40)}`,
        platform: 'android',
        sessionId,
      });
    await register('mine', user.sid);
    await register('lost', 'another-session');

    const res = await request(app).delete('/v1/user/sessions/others').set(user.auth);
    expect(res.status).toBe(200);
    const active = await DevicePushToken.find({ userId: user.id, active: true });
    expect(active.map((d) => d.deviceId)).toEqual(['mine']);
  });
});

describe('avatar bytes', () => {
  it('must be the picture they claim to be', () => {
    const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
    const webp = Buffer.from('RIFF0000WEBP');
    expect(looksLikeImage(png, 'image/png')).toBe(true);
    expect(looksLikeImage(webp, 'image/webp')).toBe(true);
    expect(looksLikeImage(Buffer.from('<svg></svg>'), 'image/jpeg')).toBe(false);
    expect(looksLikeImage(png, 'image/jpeg')).toBe(false);
  });
});
