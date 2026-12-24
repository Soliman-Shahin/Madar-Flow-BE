/**
 * Local QA server: in-memory MongoDB + throwaway secrets + the real Express app.
 * Never reads credentials: the app runs from an empty working directory, so dotenv finds no .env,
 * and external-service variables inherited from the shell are forced empty.
 *
 *   node scripts/qa-server.cjs            # port 3100 (QA_PORT to override)
 *
 * Seeds roles, plans and QA fixtures (password printed NOWHERE; read it from
 * the QA_PASSWORD env var or the default shown in the log is NOT used).
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');

const rand = (n = 48) => crypto.randomBytes(n).toString('hex');

(async () => {
  const mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri('madarflow_qa').replace(/\/?\?.*$/, '');
  const port = process.env.QA_PORT || '3100';
  const qaPassword = process.env.QA_PASSWORD || `Qa!${rand(6)}Aa1`;

  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: port,
    MONGO_URI: uri.endsWith('/madarflow_qa') ? uri : `${uri.replace(/\/$/, '')}/madarflow_qa`,
    ACCESS_TOKEN_SECRET: rand(),
    REFRESH_TOKEN_SECRET: rand(),
    JWT_SECRET: rand(),
    ENCRYPTION_KEY: rand(),
    ALLOWED_ORIGINS: `http://localhost:${port}`,
    // Force-disable external services that the shell environment may configure.
    SENTRY_DSN: '',
    RECEIPT_AI_PROVIDER: 'none',
    RESEND_API_KEY: '',
    RESEND_FROM_EMAIL: '',
    FIREBASE_PROJECT_ID: '',
    FIREBASE_PRIVATE_KEY: '',
    FIREBASE_CLIENT_EMAIL: '',
    GOOGLE_CLIENT_ID: 'qa-dummy-client-id',
    GOOGLE_CALLBACK_URL: `http://localhost:${port}/v1/user/google/callback`,
    GOOGLE_CLIENT_SECRET: 'qa-dummy-secret',
    REDIS_URL: '',
    REVENUECAT_WEBHOOK_AUTH: '',
    REVENUECAT_SECRET_API_KEY: '',
    TEST_FIXTURES_PASSWORD: qaPassword,
  };

  const root = path.join(__dirname, '..');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'madarflow-qa-'));
  env.TS_NODE_PROJECT = path.join(root, 'tsconfig.json');
  const start = (script) =>
    spawn(process.execPath, ['-r', require.resolve('ts-node/register'), path.join(root, script)], { env, cwd, stdio: 'inherit' });

  // Must stay async: a blocked event loop stops draining mongod's output pipe and freezes the database (D-005).
  const run = (script) =>
    new Promise((resolve, reject) => {
      start(script).on('error', reject).on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`[qa-server] ${script} failed (${code})`))
      );
    });

  await run('src/app/scripts/seed-test-fixtures.ts');
  await run('src/app/scripts/seed-roles.ts');
  await run('src/app/scripts/seed-plans.ts');

  console.log(`[qa-server] starting on http://localhost:${port}/v1 (in-memory DB)`);
  const server = start('src/app/server.ts');
  const stop = async () => {
    server.kill();
    await mongo.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})();
