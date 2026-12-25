import request from 'supertest';
import { configureExpressApp } from '../app';
import {
  AuditAction,
  AuditLog,
  AuditSeverity,
} from '../models/audit-log.model';
import { User, UserRole } from '../models/user.model';
import { cacheService } from '../services/cache.service';
import { permissionCacheService } from '../services/permission-cache.service';
import { planService } from '../services/plan.service';

/** Staff screens that only read or clean up: audit log, permissions, scopes and caches. */
const app = configureExpressApp();
let token: string;
let me: string;
const call = (method: 'get' | 'post' | 'delete', path: string, body?: object) =>
  request(app)
    [method](`/v1${path}`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);
const get = (path: string) => call('get', path);

beforeEach(async () => {
  await planService.seedDefaultPlans();
  const user: any = await User.create({
    email: 'root@staff.test',
    username: 'root',
    password: 'not-used',
    role: UserRole.SuperAdmin,
  });
  me = String(user._id);
  await user.createSession();
  token = await (await User.findById(me))!.generateAccessAuthToken();
});

describe('audit log', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  beforeEach(async () => {
    await AuditLog.deleteMany({});
    await AuditLog.create([
      {
        action: AuditAction.USER_LOGIN_FAILED,
        severity: AuditSeverity.WARNING,
        success: false,
        timestamp: day(1),
      },
      {
        action: AuditAction.ROLE_CHANGED,
        severity: AuditSeverity.CRITICAL,
        success: true,
        actorId: me,
        timestamp: day(2),
      },
      {
        action: AuditAction.ROLE_CHANGED,
        severity: AuditSeverity.CRITICAL,
        success: true,
        actorId: me,
        timestamp: day(3),
      },
    ]);
  });
  const actions = (res: request.Response) =>
    res.body.data.logs.map((l: any) => l.timestamp.slice(8, 10));

  it('filters, sorts and pages', async () => {
    expect(
      actions(await get('/audit-logs?endDate=2026-01-03T00:00:00Z'))
    ).toEqual(['03', '02', '01']);
    expect(
      actions(
        await get(
          `/audit-logs?actorId=${me}&action=${AuditAction.ROLE_CHANGED}&severity=critical&success=true&startDate=2026-01-02&sortBy=timestamp&sortOrder=asc&limit=1&skip=1`
        )
      )
    ).toEqual(['03']);
    expect(
      actions(
        await get(
          `/audit-logs?action=${AuditAction.ROLE_CHANGED}&action=${AuditAction.USER_LOGIN_FAILED}&severity=warning&severity=error`
        )
      )
    ).toEqual(['01']);
    expect(
      (await get(`/audit-logs/user/${me}?limit=1&skip=1`)).body.data
    ).toMatchObject({
      total: 2,
      logs: [{ timestamp: '2026-01-02T00:00:00.000Z' }],
    });
    expect(actions(await get('/audit-logs/security/recent?limit=5'))).toEqual([
      '01',
    ]);
  });

  it('counts a period, and refuses one without dates', async () => {
    expect(
      (await get('/audit-logs/stats?startDate=2026-01-01&endDate=2026-01-02'))
        .body.data
    ).toMatchObject({
      totalLogs: 2,
      successRate: 50,
      bySeverity: { warning: 1, critical: 1 },
      topActors: [{ actorId: me, count: 1 }],
    });
    expect((await get('/audit-logs/stats?startDate=2026-01-01')).status).toBe(
      400
    );
    for (const path of [
      '/audit-logs/stats?startDate=x&endDate=y',
      '/audit-logs?startDate=x',
    ])
      expect((await get(path)).status).toBe(400);
  });

  it('cleans up only what is older than asked', async () => {
    await AuditLog.create({
      action: AuditAction.USER_LOGIN_FAILED,
      severity: AuditSeverity.WARNING,
      success: false,
      timestamp: new Date(),
    });
    for (const wrong of ['', '?olderThanDays=0', '?olderThanDays=x'])
      expect((await call('delete', `/audit-logs/cleanup${wrong}`)).status).toBe(
        400
      );
    expect(
      (await call('delete', '/audit-logs/cleanup?olderThanDays=30')).body.data
        .deletedCount
    ).toBe(3);
  });
});

describe('permission matrix', () => {
  it('shows, exports and compares plans and roles', async () => {
    const matrix = (await get('/permissions/matrix')).body.data;
    const summary = (await get('/permissions/summary')).body.data;
    expect(summary.totalPermissions).toBe(matrix.permissions.length);
    const { data: free } = (await get('/permissions/plan/free')).body;
    expect(free.permissions).toHaveLength(free.count);
    expect(
      (await get('/permissions/role/admin')).body.data.count
    ).toBeGreaterThan(0);

    const csv = await get('/permissions/export?format=csv');
    expect(csv.text.split('\n')).toHaveLength(matrix.permissions.length + 1);
    expect(csv.headers['content-disposition']).toContain(
      'permission-matrix.csv'
    );
    expect((await get('/permissions/export?format=md')).text).toContain(
      '# Permission Matrix'
    );
    expect((await get('/permissions/export')).body.permissions).toHaveLength(
      matrix.permissions.length
    );

    const plans = (await get('/permissions/compare/plans?plan1=free&plan2=pro'))
      .body.data;
    expect(plans.common.length + plans.onlyIn1.length).toBe(free.count);
    const roles = (
      await get('/permissions/compare/roles?role1=admin&role2=admin')
    ).body.data;
    expect(roles).toMatchObject({ similarity: 100, onlyIn1: [], onlyIn2: [] });
    expect((await get('/permissions/visualization')).status).toBe(200);
  });

  it('answers a wrong name as the caller’s mistake', async () => {
    const answers: Record<string, number> = {};
    for (const path of [
      'compare/plans',
      'compare/roles?role1=admin',
      'plan/x',
      'role/x',
      'compare/plans?plan1=free&plan2=x',
      'compare/roles?role1=admin&role2=x',
    ])
      answers[path] = (await get(`/permissions/${path}`)).status;
    expect(answers).toEqual({
      'compare/plans': 400,
      'compare/roles?role1=admin': 400,
      'plan/x': 404,
      'role/x': 404,
      'compare/plans?plan1=free&plan2=x': 404,
      'compare/roles?role1=admin&role2=x': 404,
    });
  });
});

describe('scopes', () => {
  it('describes each scope and what this person has', async () => {
    const all = (await get('/scopes')).body.data;
    const one = all[0].scope;
    expect((await get(`/scopes/${one}`)).body.data).toEqual(all[0]);
    expect((await get(`/scopes/${one}/expand`)).body.data.count).toBe(
      all[0].permissionCount
    );
    expect(
      (await get(`/scopes/category/${all[0].category}`)).body.data.scopes
    ).toContain(one);
    const mine = (await get('/scopes/me')).body.data.scopes;
    for (const { scope } of all)
      expect((await get(`/scopes/check/${scope}`)).body.data.hasScope).toBe(
        mine.includes(scope)
      );
    const missing = (
      await call('post', '/scopes/missing', {
        scopes: all.map((s: any) => s.scope),
      })
    ).body.data;
    expect([...missing.missingScopes, ...mine].sort()).toEqual(
      all.map((s: any) => s.scope).sort()
    );
  });

  it('refuses a scope that does not exist', async () => {
    for (const path of [
      '/scopes/x',
      '/scopes/x/expand',
      '/scopes/check/x',
      '/scopes/category/x',
    ])
      expect((await get(path)).status).toBe(400);
    for (const scopes of [undefined, [], ['x']])
      expect((await call('post', '/scopes/missing', { scopes })).status).toBe(
        400
      );
  });
});

it('empties the caches it is asked to, and no others', async () => {
  const cached = async () =>
    (await get(`/cache/user/${me}/status`)).body.data.isCached;
  await call('post', '/cache/warmup', { userIds: [me] });
  expect(await cached()).toBe(true);
  await call('delete', '/cache/plan/enterprise');
  expect(await cached()).toBe(true);
  await call('delete', '/cache/plan/free');
  expect(await cached()).toBe(false);
  for (const clear of [
    () => call('delete', `/cache/user/${me}`),
    () => call('post', '/cache/invalidate-users', { userIds: [me] }),
    () => call('delete', '/cache/flush'),
  ]) {
    await call('post', '/cache/warmup', { userIds: [me] });
    expect((await clear()).status).toBe(200);
    expect(permissionCacheService.isCached(me)).toBe(false);
  }
  expect((await get('/cache/stats')).status).toBe(200);
  cacheService.set('a:1', 1, 60);
  cacheService.set('b:1', 2, 60);
  expect([
    cacheService.delByPrefix('a:'),
    cacheService.has('a:1'),
    cacheService.get('b:1'),
    cacheService.getTtl('b:1')! > Date.now(),
    cacheService.del('b:1'),
  ]).toEqual([1, false, 2, true, 1]);
});
