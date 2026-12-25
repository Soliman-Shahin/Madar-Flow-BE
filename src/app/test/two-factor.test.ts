import request from 'supertest';
import bcrypt from 'bcryptjs';
import { configureExpressApp } from '../app';
import { User, UserRole } from '../models';
import { UserService } from '../services/user.service';
import { base32Encode, matchTotp, totpAt } from '../shared/totp';
import { planService } from '../services/plan.service';
import { encryptCryptoJS } from '../shared/encryption-cryptojs-compat';
import { Role } from '../models/role.model';
import { Permission } from '../types/permissions.types';
import { MailService } from '../services/mail.service';

const app = configureExpressApp();
const PASSWORD = 'Str0ng!Passw0rd#24';
const KEY = 'test-only-two-factor-key-0123456789abcdef';

let ip = 0;
const post = (path: string, body: object, token?: string) => {
  const req = request(app)
    .post(path)
    .set('X-Forwarded-For', `10.91.0.${++ip}`);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req.send(body);
};

const step = () => Math.floor(Date.now() / 30000);

beforeAll(() => {
  process.env.TWO_FACTOR_ENCRYPTION_KEY = KEY;
});
let mail: jest.SpyInstance;
const mailed = () => mail.mock.calls.map((c) => c[1]);
beforeEach(async () => {
  mail = jest.spyOn(MailService, 'sendSecurityAlert').mockResolvedValue();
  mail.mockClear();
  await planService.seedDefaultPlans();
});
afterEach(() => {
  delete process.env.TWO_FACTOR_REQUIRED_FOR_STAFF;
});

async function account(email: string, extra: object = {}) {
  await User.create({
    email,
    password: await bcrypt.hash(PASSWORD, 4),
    ...extra,
  });
  return login(email);
}
const login = (email: string) =>
  post('/v1/user/login', { email, password: PASSWORD });

async function enrol(token: string) {
  const setup = await post('/v1/user/2fa/setup', { password: PASSWORD }, token);
  const secret: string = setup.body.data.secret;
  const enabled = await post(
    '/v1/user/2fa/enable',
    { otp: totpAt(secret, step() - 1) },
    token
  );
  return { secret, codes: enabled.body.data.recoveryCodes as string[] };
}

describe('TOTP', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(secret, Math.floor(2000000000 / 30))).toBe('279037');
    expect(matchTotp(secret, '287082', 59_000)).toBe(1);
    expect(matchTotp(secret, '287082', 200_000)).toBeNull();
  });
});

describe('two-factor sign-in', () => {
  it('asks for a code after the password, opens no session without it', async () => {
    const first = await account('two@example.test');
    const { secret, codes } = await enrol(first.body.data.accessToken);
    expect(codes).toHaveLength(8);

    const second = await login('two@example.test');
    expect(second.body.data.twoFactorRequired).toBe(true);
    expect(second.body.data.accessToken).toBeUndefined();
    expect(second.headers['access-token']).toBeUndefined();
    const { challengeToken } = second.body.data;

    const wrong = await post('/v1/user/2fa/verify', {
      challengeToken,
      otp: '000000',
    });
    expect(wrong.status).toBe(422);

    const otp = totpAt(secret, step());
    const ok = await post('/v1/user/2fa/verify', { challengeToken, otp });
    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toBeTruthy();
    expect(ok.body.data.user.twoFactor).toBeUndefined();

    // Neither the challenge nor the code works twice.
    const again = await post('/v1/user/2fa/verify', { challengeToken, otp });
    expect(again.status).toBe(401);
    const next = await login('two@example.test');
    const replay = await post('/v1/user/2fa/verify', {
      challengeToken: next.body.data.challengeToken,
      otp,
    });
    expect(replay.status).toBe(422);

    const stored = await User.findOne({ email: 'two@example.test' })
      .select('+twoFactor')
      .lean();
    expect(stored!.twoFactor!.secret).not.toContain(secret);
    expect(stored!.twoFactor!.recoveryHashes).not.toContain(codes[0]);
  });

  it('reads the encrypted body the mobile app sends', async () => {
    const first = await account('phone@example.test');
    const { codes } = await enrol(first.body.data.accessToken);
    const second = await login('phone@example.test');
    const data = encryptCryptoJS({
      challengeToken: second.body.data.challengeToken,
      otp: codes[0],
    });
    expect((await post('/v1/user/2fa/verify', { data })).status).toBe(200);
  });

  it('spends a recovery code once, and locks the account after repeated wrong codes', async () => {
    const first = await account('lock@example.test');
    const { codes } = await enrol(first.body.data.accessToken);
    const challenge = async () =>
      (await login('lock@example.test')).body.data.challengeToken;
    const verify = async (challengeToken: string, otp: string) =>
      post('/v1/user/2fa/verify', { challengeToken, otp });

    expect((await verify(await challenge(), codes[0])).status).toBe(200);
    expect((await verify(await challenge(), codes[0])).status).toBe(422);

    // Five tries per challenge, ten per account.
    let token = await challenge();
    for (let i = 0; i < 4; i++) await verify(token, '000000');
    await verify(token, '000000');
    expect((await verify(token, codes[1])).status).toBe(401);
    token = await challenge();
    for (let i = 0; i < 4; i++) await verify(token, '000000');
    const locked = await verify(token, codes[1]);
    expect(locked.status).toBe(429);
  });

  it('ends other sessions on enable and needs the password to start', async () => {
    const first = await account('end@example.test', { plan: 'premium' });
    const other = await login('end@example.test');
    const token = first.body.data.accessToken;
    expect(
      (await post('/v1/user/2fa/setup', { password: 'nope' }, token)).status
    ).toBe(422);
    await enrol(token);
    const me = (t: string) =>
      request(app).get('/v1/user/me').set('Authorization', `Bearer ${t}`);
    expect((await me(token)).status).toBe(200);
    expect((await me(other.body.data.accessToken)).status).toBe(401);
  });

  it('gives unenrolled staff no staff powers when it is required', async () => {
    const admin = await account('boss@example.test', {
      role: UserRole.SuperAdmin,
    });
    const token = admin.body.data.accessToken;
    await Role.create({
      slug: UserRole.SuperAdmin,
      name: 'Super admin',
      permissions: [Permission.ADMIN_USERS],
    });
    const stats = () =>
      request(app)
        .get('/v1/admin/stats')
        .set('Authorization', `Bearer ${token}`);
    expect((await stats()).status).toBe(200);
    process.env.TWO_FACTOR_REQUIRED_FOR_STAFF = 'true';
    expect((await stats()).status).toBe(403);
    const { secret } = await enrol(token);
    expect((await stats()).status).toBe(200);
    // Permissions come from a second read of the user; it must see the same.
    const roles = await request(app)
      .get('/v1/roles')
      .set('Authorization', `Bearer ${token}`);
    expect(roles.status).toBe(200);
    const off = await post(
      '/v1/user/2fa/disable',
      { otp: totpAt(secret, step()), password: PASSWORD },
      token
    );
    expect(off.status).toBe(403);
  });

  it('asks for the password to turn it off, and e-mails the owner', async () => {
    const first = await account('mail@example.test');
    const token = first.body.data.accessToken;
    const { secret, codes } = await enrol(token);
    expect(mailed()).toEqual(['two_factor_enabled']);

    const off = (body: object) => post('/v1/user/2fa/disable', body, token);
    const otp = totpAt(secret, step());
    expect((await off({ otp })).body.error.code).toBe('INVALID_PASSWORD');
    const fresh = await post(
      '/v1/user/2fa/recovery-codes',
      { otp: codes[0], password: 'nope' },
      token
    );
    expect(fresh.status).toBe(422);
    expect((await off({ otp, password: PASSWORD })).status).toBe(200);
    expect(mailed()).toEqual(['two_factor_enabled', 'two_factor_disabled']);
  });

  it('remembers a phone until the password is reset, never a browser or staff', async () => {
    const first = await account('trust@example.test');
    const { codes } = await enrol(first.body.data.accessToken);
    const signIn = (email: string, extra: object = {}) =>
      post('/v1/user/login', { email, password: PASSWORD, ...extra });
    const verify = async (email: string, otp: string) =>
      post('/v1/user/2fa/verify', {
        challengeToken: (await signIn(email)).body.data.challengeToken,
        otp,
        rememberDevice: true,
      });

    const trustedDevice = (await verify('trust@example.test', codes[0])).body
      .data.trustToken;
    expect(trustedDevice).toMatch(/^[0-9a-f]{64}$/);
    expect(mailed()).toContain('device_trusted');
    const again = await signIn('trust@example.test', { trustedDevice });
    expect(again.body.data.accessToken).toBeTruthy();
    expect(
      (await signIn('trust@example.test', { trustedDevice: 'a'.repeat(64) }))
        .body.data.twoFactorRequired
    ).toBe(true);

    const signedOut = await request(app)
      .delete('/v1/user/sessions/others')
      .set('Authorization', `Bearer ${again.body.data.accessToken}`);
    expect(signedOut.status).toBe(200);
    expect(
      (await signIn('trust@example.test', { trustedDevice })).body.data
        .twoFactorRequired
    ).toBe(true);

    const renewed = (await verify('trust@example.test', codes[1])).body.data
      .trustToken;
    const user = await User.findOne({ email: 'trust@example.test' });
    await UserService.endAllAccess(user!, 'password_reset');
    expect(
      (await signIn('trust@example.test', { trustedDevice: renewed })).body.data
        .twoFactorRequired
    ).toBe(true);

    const boss = await account('staff@example.test', { role: UserRole.Admin });
    const staff = await enrol(boss.body.data.accessToken);
    expect(
      (await verify('staff@example.test', staff.codes[0])).body.data.trustToken
    ).toBeUndefined();
  });

  it('wants proof of identity before a fingerprint on an older sign-in', async () => {
    const first = await account('finger@example.test');
    const token = first.body.data.accessToken;
    const enroll = (body: object = {}) =>
      post(
        '/v1/user/biometric/enroll',
        { deviceId: 'd1', label: 'Phone', platform: 'android', ...body },
        token
      );
    expect((await enroll()).status).toBe(201);
    await User.updateOne(
      { email: 'finger@example.test' },
      { $set: { 'sessions.$[].createdAt': new Date(Date.now() - 11 * 60000) } }
    );
    expect((await enroll()).body.error.code).toBe('REAUTH_REQUIRED');
    expect((await enroll({ password: 'nope' })).status).toBe(422);
    expect((await enroll({ password: PASSWORD })).status).toBe(201);
  });

  it('lets a super admin reset someone else; proving the e-mail keeps it', async () => {
    const admin = await account('root@example.test', {
      role: UserRole.SuperAdmin,
    });
    const victim = await account('lost@example.test');
    await enrol(victim.body.data.accessToken);
    const id = victim.body.data.user._id;
    const reset = await post(
      `/v1/admin/users/${id}/two-factor/reset`,
      {},
      admin.body.data.accessToken
    );
    expect(reset.status).toBe(200);
    const self = await post(
      `/v1/admin/users/${admin.body.data.user._id.toUpperCase()}/two-factor/reset`,
      {},
      admin.body.data.accessToken
    );
    expect(self.status).toBe(400);
    expect((await login('lost@example.test')).body.data.accessToken).toBeTruthy();

    const squatted = await account('squat@example.test');
    await enrol(squatted.body.data.accessToken);
    const user = await User.findOne({ email: 'squat@example.test' });
    await UserService.proveEmail(user!);
    const after = await User.findById(user!._id).select('+twoFactor').lean();
    // Whoever only holds the Google account does not get past the code.
    expect(after!.twoFactorEnabled).toBe(true);
    expect(after!.twoFactor!.secret).toBeTruthy();
  });

  it('wants a fresh sign-in from an account with no password', async () => {
    const first = await account('google-only@example.test');
    const token = first.body.data.accessToken;
    await User.updateOne(
      { email: 'google-only@example.test' },
      {
        $unset: { password: 1 },
        $set: {
          signupType: 'google',
          'sessions.$[].createdAt': new Date(Date.now() - 11 * 60 * 1000),
        },
      }
    );
    const stale = await post('/v1/user/2fa/setup', {}, token);
    expect(stale.body.error.code).toBe('REAUTH_REQUIRED');
    const sessions = (set: object) =>
      User.updateOne({ email: 'google-only@example.test' }, { $set: set });
    await sessions({
      'sessions.$[].createdAt': new Date(),
      'sessions.$[].method': 'biometric',
    });
    expect((await post('/v1/user/2fa/setup', {}, token)).status).toBe(403);
    await sessions({ 'sessions.$[].method': 'google_native' });
    expect((await post('/v1/user/2fa/setup', {}, token)).status).toBe(200);
  });
});
