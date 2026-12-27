import request from 'supertest';
import { configureExpressApp } from '../app';
import { Subscription } from '../models/subscription.model';
import { User, UserRole } from '../models/user.model';
import { permissionCacheService } from '../services/permission-cache.service';
import { planService } from '../services/plan.service';
import { UserService } from '../services/user.service';
import { Permission } from '../types/permissions.types';
import { PlanSlug } from '../types/plan.types';

const app = configureExpressApp();
const DAY = 24 * 60 * 60 * 1000;
let n = 0;

async function account(over: Record<string, unknown> = {}) {
  const user = await User.create({
    email: `plan-expiry-${++n}@example.test`,
    password: 'unused-in-this-test',
    ...over,
  });
  await user.createSession();
  const fresh = (await User.findById(user._id))!;
  return { id: String(user._id), token: await fresh.generateAccessAuthToken() };
}
const premium = (days: number) => ({
  plan: PlanSlug.Premium,
  planExpiresAt: new Date(Date.now() + days * DAY),
});

beforeEach(() => planService.seedDefaultPlans());

describe('a paid period that ended', () => {
  it('gives the Free limits and features until it is renewed', async () => {
    const free = await planService.getPlanBySlug(PlanSlug.Free);
    const { id } = await account(premium(-1));

    const context = await planService.getUserPlanContext(id);
    expect(context).toMatchObject({ planSlug: 'free', isExpired: true });
    expect(context.limits.maxTransactionsPerMonth).toBe(
      free.limits.maxTransactionsPerMonth
    );
    expect(context.permissions).not.toContain(Permission.BACKUP_GDRIVE);
    expect((await planService.getMyPlan(id)).plan.slug).toBe('free');
  });

  it('keeps the plan while the period runs, and with no end date', async () => {
    for (const over of [premium(1), { plan: PlanSlug.Premium }]) {
      const { id } = await account(over);
      const context = await planService.getUserPlanContext(id);
      expect(context).toMatchObject({ planSlug: 'premium', isExpired: false });
    }
  });

  it('allows the Free number of devices only', async () => {
    const { id } = await account(premium(-1));
    const user = (await User.findById(id))!;
    await UserService.createAuthenticatedSession(user, 'password', 'web', 'A');
    await UserService.createAuthenticatedSession(user, 'password', 'web', 'B');
    const free = await planService.getPlanBySlug(PlanSlug.Free);
    expect((await User.findById(id).select('sessions'))!.sessions).toHaveLength(
      free.limits.maxDevices!
    );
  });
});

describe('PUT /v1/admin/users/:id/plan with the plan the user already has', () => {
  it('renews it, at once', async () => {
    const admin = await account({ role: UserRole.SuperAdmin });
    const { id } = await account(premium(-1));
    // the expired context is cached, the renewal must not wait for it
    expect((await permissionCacheService.getUserPlanContext(id)).planSlug).toBe(
      'free'
    );

    await request(app)
      .put(`/v1/admin/users/${id}/plan`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ planSlug: PlanSlug.Premium, durationDays: 365 })
      .expect(200);

    const left =
      (await User.findById(id))!.planExpiresAt!.getTime() - Date.now();
    expect(Math.round(left / DAY)).toBe(365);
    expect((await permissionCacheService.getUserPlanContext(id)).planSlug).toBe(
      'premium'
    );
    expect(
      await Subscription.countDocuments({ user: id, status: 'active' })
    ).toBe(1);
  });

  it('refuses days that would give a plan already over', async () => {
    const admin = await account({ role: UserRole.SuperAdmin });
    const { id } = await account();
    for (const durationDays of [0, -30, 1.5, 100000, '30']) {
      await request(app)
        .put(`/v1/admin/users/${id}/plan`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ planSlug: PlanSlug.Premium, durationDays })
        .expect(400);
    }
    expect((await User.findById(id))!.plan).not.toBe(PlanSlug.Premium);
  });

  it('changes nothing for Free on Free', async () => {
    const { id } = await account();
    await planService.assignPlan(id, PlanSlug.Free, null);
    expect(await Subscription.countDocuments({ user: id })).toBe(0);
  });
});
