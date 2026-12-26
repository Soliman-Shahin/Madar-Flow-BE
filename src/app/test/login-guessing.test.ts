import express from 'express';
import request from 'supertest';
import {
  checkBruteForce,
  recordFailedLogin,
} from '../middleware/brute-force.middleware';

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
// A slow password check, so the requests overlap the way real ones do.
app.post('/login', checkBruteForce, (req, res) => {
  setTimeout(() => {
    recordFailedLogin(req.body.email, req.ip!);
    res.status(401).end();
  }, 100);
});

let n = 0;
const login = (email: string) =>
  request(app)
    .post('/login')
    .set('X-Forwarded-For', `10.7.0.${++n}`)
    .send({ email })
    .then((r) => r.status);

it('lets no more than five guesses per account through, even in parallel', async () => {
  const burst = await Promise.all(
    Array.from({ length: 20 }, () => login('burst@x.test'))
  );
  expect(burst.filter((s) => s === 401)).toHaveLength(5);
  expect(burst.filter((s) => s === 429)).toHaveLength(15);
  expect(await login('burst@x.test')).toBe(429);
  expect(await login('other@x.test')).toBe(401);
});
