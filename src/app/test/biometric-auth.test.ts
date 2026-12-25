import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { User, BiometricCredential } from '../models';
import userRoutes from '../routes/user.route';
import { BiometricCredentialService } from '../services/biometric-credential.service';
import { NotificationService } from '../services/notification.service';
import { UserService } from '../services/user.service';

const app = express();
app.use(express.json());
app.use('/v1/user', userRoutes);
const password = 'Testing-Password-42!';

async function account(email = `bio-${Date.now()}@example.test`) {
  return User.create({ email, password: await bcrypt.hash(password, 4) });
}
async function access(user: any) {
  const refreshToken = await UserService.generateRefreshToken();
  const sessionId = await UserService.addRefreshToken(user, refreshToken);
  // a sign-in just made: enrolment needs no password then
  await User.updateOne(
    { _id: user._id, 'sessions.sessionId': sessionId },
    { $set: { 'sessions.$.method': 'password' } }
  );
  return UserService.generateAccessToken(user, sessionId);
}

describe('AUTH.5 biometric sign-in backend', () => {
  let dispatch: jest.SpiedFunction<
    typeof NotificationService.dispatchUserEvent
  >;

  beforeEach(() => {
    dispatch = jest
      .spyOn(NotificationService, 'dispatchUserEvent')
      .mockResolvedValue({
        created: true,
        channels: ['inbox', 'realtime', 'push'],
      });
  });

  afterEach(() => jest.restoreAllMocks());

  it('enrolls a 256-bit credential and persists only its hash', async () => {
    const user = await account();
    const response = await request(app)
      .post('/v1/user/biometric/enroll')
      .set('Authorization', `Bearer ${await access(user)}`)
      .send({ deviceId: 'install-a', label: 'My phone', platform: 'android' });
    expect(response.status).toBe(201);
    const raw = response.body.data.credential;
    expect(raw).toHaveLength(64);
    const saved = await BiometricCredential.findOne({
      userId: user._id,
    }).select('+credentialHash');
    expect(saved?.credentialHash).toBe(
      crypto.createHash('sha256').update(raw).digest('hex')
    );
    expect((saved as any)?.credential).toBeUndefined();
  });

  it('rejects unauthenticated enrollment and supports multiple devices', async () => {
    expect(
      (
        await request(app)
          .post('/v1/user/biometric/enroll')
          .send({ deviceId: 'x', label: 'x', platform: 'android' })
      ).status
    ).toBe(401);
    const user = await account();
    const token = await access(user);
    await request(app)
      .post('/v1/user/biometric/enroll')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: 'a', label: 'A', platform: 'android' });
    await request(app)
      .post('/v1/user/biometric/enroll')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: 'b', label: 'B', platform: 'android' });
    expect(await BiometricCredential.countDocuments({ userId: user._id })).toBe(
      2
    );
  });

  it('re-enrollment atomically replaces the same device credential', async () => {
    const user = await account();
    const token = await access(user);
    const first = await request(app)
      .post('/v1/user/biometric/enroll')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: 'same', label: 'A', platform: 'android' });
    const second = await request(app)
      .post('/v1/user/biometric/enroll')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: 'same', label: 'B', platform: 'android' });
    expect(
      await BiometricCredential.countDocuments({
        userId: user._id,
        deviceId: 'same',
      })
    ).toBe(1);
    expect(
      (
        await request(app)
          .post('/v1/user/biometric/signin')
          .send({ deviceId: 'same', credential: first.body.data.credential })
      ).status
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/v1/user/biometric/signin')
          .send({ deviceId: 'same', credential: second.body.data.credential })
      ).status
    ).toBe(200);
  });

  it('returns the normal auth envelope, updates lastUsedAt, and rejects generic failures', async () => {
    const user = await account();
    const token = await access(user);
    const enrolled = await request(app)
      .post('/v1/user/biometric/enroll')
      .set('Authorization', `Bearer ${token}`)
      .send({ deviceId: 'sign-in', label: 'Phone', platform: 'android' });
    const response = await request(app)
      .post('/v1/user/biometric/signin')
      .send({ deviceId: 'sign-in', credential: enrolled.body.data.credential });
    expect(response.status).toBe(200);
    expect(response.body.data.tokens.accessToken).toBeTruthy();
    expect(response.body.data.tokens.refreshToken).toBeTruthy();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].metadata).toEqual({
      authenticationMethod: 'biometric',
      occurredAt: expect.any(String),
    });
    const saved = await BiometricCredential.findOne({
      userId: user._id,
      deviceId: 'sign-in',
    });
    expect(saved?.lastUsedAt).toBeTruthy();
    const bad = await request(app)
      .post('/v1/user/biometric/signin')
      .send({ deviceId: 'unknown', credential: 'bad' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('BIOMETRIC_AUTH_FAILED');
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('revokes the current credential and password reset revokes all credentials', async () => {
    const user = await account();
    const token = await access(user);
    await BiometricCredentialService.enroll(user.id, 'a', 'A', 'android');
    await BiometricCredentialService.enroll(user.id, 'b', 'B', 'android');
    expect(
      (
        await request(app)
          .delete('/v1/user/biometric/current')
          .set('Authorization', `Bearer ${token}`)
          .send({ deviceId: 'a' })
      ).status
    ).toBe(200);
    expect(
      (
        await BiometricCredentialService.revokeAllForUser(
          user.id,
          'password_reset'
        )
      ).modifiedCount
    ).toBe(1);
    expect(
      await BiometricCredential.countDocuments({
        userId: user._id,
        revokedAt: { $exists: true },
      })
    ).toBe(2);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('revokes other phones on remote sign-out, keeps this one', async () => {
    const user = await account();
    const enroll = async (deviceId: string) => {
      const token = await access(user);
      const response = await request(app)
        .post('/v1/user/biometric/enroll')
        .set('Authorization', `Bearer ${token}`)
        .send({ deviceId, label: deviceId, platform: 'android' });
      return { token, credential: response.body.data.credential as string };
    };
    const signIn = (deviceId: string, credential: string) =>
      request(app)
        .post('/v1/user/biometric/signin')
        .send({ deviceId, credential });
    const lost = await enroll('lost-phone');
    const mine = await enroll('my-phone');

    const out = await request(app)
      .delete('/v1/user/sessions/others')
      .set('Authorization', `Bearer ${mine.token}`);
    expect(out.status).toBe(200);
    expect((await signIn('lost-phone', lost.credential)).status).toBe(401);
    expect((await signIn('my-phone', mine.credential)).status).toBe(200);
  });
});
