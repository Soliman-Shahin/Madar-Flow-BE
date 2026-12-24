import { mountedRoutes } from './support/mounted-routes';
import request from 'supertest';
import { configureExpressApp } from '../app';
import { User, UserRole } from '../models/user.model';
import { Role } from '../models/role.model';
import { Permission } from '../types/permissions.types';
import { planService } from '../services/plan.service';

/**
 * Who may call every mounted route. A new, moved or re-protected route fails this suite until it
 * is listed here on purpose: put it under the LOWEST level that may call it.
 */
const ACCESS = {
  public: [
    'GET /account/reset-password',
    'GET /account/delete',
    'POST /account/delete',
    'GET /account/delete/confirm',
    'POST /account/delete/confirm',
    'GET /privacy',
    'GET /terms',
    'GET /health',
    'GET /health/detailed',
    'GET /health/ready',
    'GET /health/live',
    'GET /v1/health',
    'GET /v1/health/detailed',
    'GET /v1/health/ready',
    'GET /v1/health/live',
    'POST /v1/user/signup',
    'POST /v1/user/login',
    'POST /v1/user/refresh-token',
    'POST /v1/user/logout',
    'GET /v1/user/csrf-token',
    'POST /v1/user/auth/google/exchange',
    'POST /v1/user/password/forgot',
    'POST /v1/user/password/reset',
    'POST /v1/user/biometric/signin',
    'POST /v1/user/auth/google/native',
    'GET /v1/user/access-token',
    'GET /v1/user/google',
    'GET /v1/user/auth/google/callback',
    'GET /v1/plans',
    'GET /v1/app-settings',
    'POST /v1/billing/revenuecat/webhook',
  ],
  user: [
    'GET /v1/user/sessions',
    'DELETE /v1/user/sessions/others',
    'DELETE /v1/user/sessions/:sessionId',
    'POST /v1/user/biometric/enroll',
    'DELETE /v1/user/biometric/current',
    'GET /v1/user/me',
    'GET /v1/user/backup-key',
    'PUT /v1/user/me',
    'POST /v1/user/me/delete',
    'POST /v1/user/me/avatar',
    'POST /v1/categories/create',
    'GET /v1/categories/list',
    'GET /v1/categories/:id',
    'PUT /v1/categories/update/:id',
    'PUT /v1/categories/update-order',
    'DELETE /v1/categories/delete/:id',
    'POST /v1/expenses',
    'GET /v1/expenses/totals',
    'GET /v1/expenses',
    'GET /v1/expenses/:id',
    'PUT /v1/expenses/:id',
    'DELETE /v1/expenses/:id',
    'POST /v1/receipts/extract',
    'GET /v1/receipts/usage',
    'GET /v1/receipts/stored',
    'GET /v1/receipts/stored/:key',
    'PUT /v1/receipts/stored/:key',
    'DELETE /v1/receipts/stored/:key',
    'GET /v1/vault/assets',
    'PUT /v1/vault/assets/:clientId',
    'DELETE /v1/vault/assets/:clientId',
    'GET /v1/vault/usage',
    'GET /v1/vault/prices',
    'GET /v1/accounts',
    'GET /v1/accounts/usage',
    'PUT /v1/accounts/:clientId',
    'DELETE /v1/accounts/:clientId',
    'GET /v1/transfers',
    'PUT /v1/transfers/:clientId',
    'DELETE /v1/transfers/:clientId',
    'GET /v1/budgets',
    'PUT /v1/budgets/:clientId',
    'DELETE /v1/budgets/:clientId',
    'GET /v1/plans/me',
    'POST /v1/plans/upgrade',
    'POST /v1/telemetry/events',
    'DELETE /v1/telemetry/events',
    'POST /v1/billing/sync',
    'GET /v1/sync/pull',
    'POST /v1/sync/push',
    'POST /v1/sync/bulk',
    'GET /v1/sync/conflicts',
    'POST /v1/sync/conflicts/resolve',
    'GET /v1/sync/metadata',
    'PUT /v1/sync/metadata',
    'POST /v1/sync/force-sync',
    'GET /v1/sync/status',
    'DELETE /v1/sync/cleanup',
    'GET /v1/scopes/me',
    'GET /v1/scopes/check/:scope',
    'POST /v1/scopes/missing',
    'GET /v1/rate-limits/me',
    'GET /v1/rate-limits/status',
    'GET /v1/temporary-permissions/me',
    'GET /v1/notifications/list',
    'PATCH /v1/notifications/all/read',
    'GET /v1/notifications/preferences',
    'PATCH /v1/notifications/preferences',
    'GET /v1/notifications/:notificationId',
    'PATCH /v1/notifications/:notificationId/read',
    'POST /v1/push/devices',
    'DELETE /v1/push/devices/:deviceId',
  ],
  moderator: [
    'GET /health/diagnostics',
    'GET /v1/health/diagnostics',
    'GET /v1/admin/telemetry/summary',
    'GET /v1/admin/analytics/engagement',
    'GET /v1/admin/analytics/funnel',
    'GET /v1/admin/analytics',
    'GET /v1/admin/analytics/records',
    'GET /v1/admin/stats',
    'GET /v1/admin/health',
    'GET /v1/admin/health/jobs',
    'GET /v1/admin/expenses',
    'GET /v1/admin/expenses/:id',
    'GET /v1/admin/users',
    'GET /v1/admin/users/:id',
    'GET /v1/admin/categories',
    'GET /v1/admin/categories/:id',
    'GET /v1/admin/sync/operations',
    'GET /v1/admin/sync/trend',
    'GET /v1/admin/sync/conflicts',
    'GET /v1/roles',
    'GET /v1/roles/:id',
  ],
  admin: [
    'GET /v1/admin/app-settings',
    'GET /v1/admin/analytics/subscriptions',
    'GET /v1/admin/analytics/reports',
    'POST /v1/admin/analytics/reports',
    'PUT /v1/admin/analytics/reports/:id',
    'PATCH /v1/admin/analytics/reports/:id/status',
    'DELETE /v1/admin/analytics/reports/:id',
    'DELETE /v1/admin/expenses/:id',
    'PUT /v1/admin/expenses/:id/restore',
    'POST /v1/admin/users',
    'PUT /v1/admin/users/:id',
    'PUT /v1/admin/users/:id/restore',
    'DELETE /v1/admin/users/:id',
    'PUT /v1/admin/users/:userId/plan',
    'POST /v1/admin/categories',
    'PUT /v1/admin/categories/:id',
    'DELETE /v1/admin/categories/:id',
    'PUT /v1/admin/categories/:id/restore',
    'GET /v1/admin/plans',
    'GET /v1/admin/plans/distribution',
    'GET /v1/audit-logs',
    'GET /v1/audit-logs/user/:userId',
    'GET /v1/audit-logs/security/recent',
    'GET /v1/audit-logs/stats',
    'GET /v1/cache/stats',
    'GET /v1/cache/user/:userId/status',
    'DELETE /v1/cache/user/:userId',
    'POST /v1/cache/invalidate-users',
    'DELETE /v1/cache/plan/:planSlug',
    'GET /v1/scopes',
    'GET /v1/scopes/category/:category',
    'GET /v1/scopes/:scope',
    'GET /v1/scopes/:scope/expand',
    'POST /v1/temporary-permissions',
    'DELETE /v1/temporary-permissions/:id',
    'PATCH /v1/temporary-permissions/:id/extend',
    'GET /v1/temporary-permissions/user/:userId',
    'GET /v1/temporary-permissions/expiring-soon',
    'GET /v1/temporary-permissions/stats',
    'GET /v1/permissions/matrix',
    'GET /v1/permissions/summary',
    'GET /v1/permissions/visualization',
    'GET /v1/permissions/export',
    'GET /v1/permissions/compare/plans',
    'GET /v1/permissions/compare/roles',
    'GET /v1/permissions/plan/:slug',
    'GET /v1/permissions/role/:role',
    'POST /v1/roles',
    'PUT /v1/roles/:id',
    'DELETE /v1/roles/:id',
    'POST /v1/notifications/broadcast',
    'POST /v1/notifications/broadcast/preview',
    'GET /v1/notifications/broadcast/history',
  ],
  superadmin: [
    'PUT /v1/admin/app-settings',
    'GET /v1/admin/billing/status',
    'POST /v1/admin/billing/test-event',
    'POST /v1/admin/plans',
    'PUT /v1/admin/plans/:id',
    'DELETE /v1/admin/plans/:id',
    'DELETE /v1/audit-logs/cleanup',
    'DELETE /v1/cache/flush',
    'POST /v1/cache/warmup',
    'POST /v1/temporary-permissions/process-expired',
  ],
};

type Level = keyof typeof ACCESS;
const LEVELS: Level[] = ['public', 'user', 'moderator', 'admin', 'superadmin'];
const ROLES = [
  UserRole.User,
  UserRole.Moderator,
  UserRole.Admin,
  UserRole.SuperAdmin,
];
const DENIED = ['AUTHZ_INSUFFICIENT_PERMISSIONS', 'PERMISSION_DENIED'];

const app = configureExpressApp();
const routes = [
  ...new Set(mountedRoutes(app).map((r) => `${r.method} ${r.path}`)),
];
const levelOf = (route: string) =>
  LEVELS.find((level) => ACCESS[level].includes(route));

function call(route: string, token: string) {
  const [method, path] = route.split(' ');
  const url = path.replace(/:\w+/g, '507f1f77bcf86cd799439011');
  return (request(app) as any)
    [method.toLowerCase()](url)
    .set('Authorization', `Bearer ${token}`);
}

async function tokenFor(role: UserRole) {
  const user = await User.create({
    email: `${role}@example.test`,
    password: 'not-used',
    role,
  });
  await user.createSession();
  return (await User.findById(user._id))!.generateAccessAuthToken();
}

beforeEach(async () => {
  // Handlers run for allowed roles: never reach a price feed or Google from here.
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no network'));
  await planService.seedDefaultPlans();
  for (const slug of ['moderator', 'admin', 'superadmin']) {
    await Role.create({
      name: slug,
      slug,
      permissions: [Permission.ADMIN_USERS],
      isSystem: true,
    });
  }
});

afterEach(() => jest.restoreAllMocks());

it('lists every mounted route exactly once, and nothing that is gone', () => {
  const listed = LEVELS.flatMap((level) => ACCESS[level]);
  expect([...listed].sort()).toEqual([...routes].sort());
});

it('rejects an invalid token on every non-public route', async () => {
  const wrong: string[] = [];
  for (const route of routes) {
    const res = await call(route, 'invalid');
    const rejected =
      res.status === 401 && res.body?.error?.code === 'AUTH_INVALID_TOKEN';
    if (rejected === (levelOf(route) === 'public')) {
      wrong.push(`${route} -> ${res.status}`);
    }
  }
  expect(wrong).toEqual([]);
}, 120000);

it.each(ROLES)(
  'gives %s exactly its routes, and no route answers an empty request with a 500',
  async (role) => {
    const wrong: string[] = [];
    for (const route of routes) {
      if (levelOf(route) === 'public') continue;
      // Some routes end the session or delete the account: start each one fresh.
      await User.deleteMany({});
      const res = await call(route, await tokenFor(role));
      const denied =
        res.status === 403 && DENIED.includes(res.body?.error?.code);
      const allowed =
        ROLES.indexOf(role) + 1 >= LEVELS.indexOf(levelOf(route)!);
      if (denied === allowed || res.status === 401 || res.status === 500) {
        wrong.push(`${route} -> ${res.status} ${res.body?.error?.code ?? ''}`);
      }
    }
    expect(wrong).toEqual([]);
  },
  120000
);
