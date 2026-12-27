import express from 'express';
import request from 'supertest';
import { User } from '../models/user.model';
import adminRoutes from '../routes/admin.route';
import userRoutes from '../routes/user.route';
import * as socket from '../services/socket.service';

const app = express();
app.use(express.json());
app.use('/v1/admin', adminRoutes);
app.use('/v1/user', userRoutes);

const events: unknown[] = [];
const dropped: string[] = [];

beforeEach(() => {
  events.length = dropped.length = 0;
  jest.spyOn(socket, 'getSocketService').mockReturnValue({
    broadcastToStaff: (event: unknown) => events.push(event),
    disconnectUser: (id: string) => dropped.push(id),
    disconnectSessions: async (id: string) => void dropped.push(id),
  } as never);
});
afterEach(() => jest.restoreAllMocks());

async function signedIn(email: string, role = 'user') {
  const user = await User.create({ email, password: 'x'.repeat(60), role });
  await user.createSession();
  const token = (await User.findById(user._id))!.generateAccessAuthToken();
  return {
    id: String(user._id),
    auth: { Authorization: `Bearer ${await token}` },
  };
}

it('never sends a new account password to the staff dashboards', async () => {
  const admin = await signedIn('admin@events.test', 'admin');
  await request(app)
    .post('/v1/admin/users')
    .set(admin.auth)
    .send({ email: 'made@events.test', password: 'Made-By-Admin-42!' })
    .expect(201);
  expect(events).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain('Made-By-Admin-42!');
});

it('drops live connections when a role changes or an account is closed', async () => {
  const admin = await signedIn('boss@events.test', 'admin');
  const staff = await signedIn('staff@events.test', 'moderator');
  const put = (body: object) =>
    request(app)
      .put(`/v1/admin/users/${staff.id}`)
      .set(admin.auth)
      .send(body)
      .expect(200);
  await put({ fullName: 'Same Role', role: 'moderator' });
  expect(dropped).toEqual([]);
  await put({ role: 'user' });
  await put({ isActive: false });
  await request(app)
    .delete(`/v1/admin/users/${staff.id}`)
    .set(admin.auth)
    .expect(200);
  expect(dropped).toEqual([staff.id, staff.id, staff.id]);
});

it('lets a profile edit remove the picture but not set one', async () => {
  const me = await signedIn('pic@events.test');
  await User.updateOne({ _id: me.id }, { image: 'data:image/png;base64,AAAA' });
  const put = (image: unknown) =>
    request(app)
      .put('/v1/user/me')
      .set(me.auth)
      .send({ image, phone: '01000000000' })
      .expect(200);
  await put('https://tracker.example/x.png');
  expect((await User.findById(me.id))!.image).toBe(
    'data:image/png;base64,AAAA'
  );
  await put(null);
  expect((await User.findById(me.id))!.image).toBeFalsy();
});
