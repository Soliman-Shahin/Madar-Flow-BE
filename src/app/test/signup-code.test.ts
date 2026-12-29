import express from 'express';
import request from 'supertest';
import { Category, PendingSignup, User } from '../models';
import userRoutes from '../routes/user.route';
import { advancedEncryptionMiddleware } from '../middleware/encryption-advanced.middleware';
import { encryptCryptoJS } from '../shared/encryption-cryptojs-compat';
import { CONSENT_VERSIONS } from '../config/consent.config';
import { MailService } from '../services/mail.service';

const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use(advancedEncryptionMiddleware);
app.use('/v1/user', userRoutes);

const account = {
  email: 'Code@Example.test',
  password: 'Testing-Password-42!',
  termsAccepted: true,
  privacyAccepted: true,
  termsVersion: CONSENT_VERSIONS.terms,
  privacyVersion: CONSENT_VERSIONS.privacy,
};
let ip = 0;
const post = (
  path: string,
  body: Record<string, unknown>,
  from = `10.1.0.${++ip}`
) =>
  request(app)
    .post(`/v1/user${path}`)
    .set('X-Forwarded-For', from)
    .send({ data: encryptCryptoJS(body) });

let codes: string[];
let send: jest.SpyInstance;
beforeEach(() => {
  process.env.EMAIL_VERIFICATION_REQUIRED = 'true';
  codes = [];
  send = jest
    .spyOn(MailService, 'sendSignupCode')
    .mockImplementation(async (_email, code) => {
      codes.push(code);
    });
});
afterEach(() => {
  delete process.env.EMAIL_VERIFICATION_REQUIRED;
  jest.restoreAllMocks();
});

const begin = async () =>
  (await post('/signup', account)).body.data.signupToken as string;
const wrong = () =>
  String((Number(codes.at(-1)) + 1) % 1_000_000).padStart(6, '0');

describe('sign-up with an e-mail code', () => {
  it('creates the account only after the right code', async () => {
    const first = await post('/signup', account);
    expect(first.body.data.emailCodeRequired).toBe(true);
    expect(first.body.data.accessToken).toBeUndefined();
    expect(await User.countDocuments()).toBe(0);
    const stored = await PendingSignup.findOne().lean();
    expect(stored!.codeHash).not.toBe(codes[0]);
    expect(stored!.passwordHash).not.toBe(account.password);

    const signupToken = first.body.data.signupToken;
    const bad = await post('/signup/verify', { signupToken, code: wrong() });
    expect(bad.status).toBe(400);
    expect(bad.body.error?.code ?? bad.body.code).toBe('EMAIL_CODE_INVALID');

    const ok = await post('/signup/verify', { signupToken, code: codes[0] });
    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toBeTruthy();
    const user = await User.findOne({ email: 'code@example.test' });
    expect(user!.emailProvenAt).toBeTruthy();
    expect(user!.termsVersion).toBe(CONSENT_VERSIONS.terms);
    expect(await Category.countDocuments({ user: user!._id })).toBeGreaterThan(
      0
    );
    expect(await PendingSignup.countDocuments()).toBe(0);

    const again = await post('/signup/verify', { signupToken, code: codes[0] });
    expect(again.status).toBe(400);
  });

  it('gives five guesses in total, even in parallel', async () => {
    const signupToken = await begin();
    const guess = wrong();
    await Promise.all(
      Array.from({ length: 12 }, () =>
        post('/signup/verify', { signupToken, code: guess })
      )
    );
    const right = await post('/signup/verify', { signupToken, code: codes[0] });
    expect(right.status).toBe(400);
    expect(await User.countDocuments()).toBe(0);
  });

  it("another person's code does not finish this sign-up", async () => {
    const mine = await begin();
    await begin(); // someone else, same address: their code reaches the mailbox
    const res = await post('/signup/verify', {
      signupToken: mine,
      code: codes[1] === codes[0] ? wrong() : codes[1],
    });
    expect(res.status).toBe(400);
    expect(await User.countDocuments()).toBe(0);
  });

  it('waits before another code', async () => {
    const signupToken = await begin();
    expect((await post('/signup/resend', { signupToken })).status).toBe(429);
    await PendingSignup.updateMany({}, { sentAt: new Date(0) });
    expect((await post('/signup/resend', { signupToken })).status).toBe(200);
  });

  it('caps one requester without shutting the owner out, and caps the mailbox', async () => {
    const stranger = await Promise.all(
      Array.from({ length: 9 }, () => post('/signup', account, '10.2.0.1'))
    );
    expect(stranger.filter((r) => r.status === 200)).toHaveLength(5);
    expect((await post('/signup', account)).status).toBe(200);

    // one at a time: the sign-in guard also limits parallel requests for one address
    const others = [];
    for (let i = 0; i < 12; i++) others.push(await post('/signup', account));
    expect(others.filter((r) => r.status === 200)).toHaveLength(9);
    expect(codes).toHaveLength(15);
  });

  it('refuses an expired code and keeps nothing when mail fails', async () => {
    const signupToken = await begin();
    await PendingSignup.updateMany({}, { codeExpiresAt: new Date(0) });
    expect(
      (await post('/signup/verify', { signupToken, code: codes[0] })).status
    ).toBe(400);
    await PendingSignup.deleteMany({});
    send.mockRejectedValue(new Error('down'));
    expect((await post('/signup', account)).status).toBe(503);
    expect(await PendingSignup.countDocuments()).toBe(0);
  });

  it('charges resends to whoever started, and keeps the old code when refused', async () => {
    const mine: string[] = [];
    for (const host of ['1', '2', '3', '4', '5'])
      mine.push(
        (await post('/signup', account, `2001:db8:1:2::${host}`)).body.data
          .signupToken
      );
    await PendingSignup.updateMany({}, { sentAt: new Date(0) });
    const before = codes.at(-1)!;
    // another network asking does not make it another requester
    const res = await post('/signup/resend', { signupToken: mine[4] });
    expect(res.status).toBe(429);
    expect(codes).toHaveLength(5);
    expect((await post('/signup', account, '2001:db8:1:2:9::9')).status).toBe(
      429
    );
    expect((await post('/signup', account)).status).toBe(200);
    const ok = await post('/signup/verify', {
      signupToken: mine[4],
      code: before,
    });
    expect(ok.status).toBe(200);
  });
});
