/**
 * Accounts, Transfers, Budgets, Vault, Receipts, Telemetry, Billing and the public web pages.
 * `mounts` and `examples` feed the catalog; the default build feeds the collection.
 */
const T = '2026-10-20T12:00:00.000Z';
const INSTALL = '11111111-1111-4111-8111-111111111111';
const PIXEL = 'data:image/png;base64,AAAA';

const mounts = {
  'account.route.ts': [{ variable: 'router', prefix: '/accounts', tag: 'Accounts' }],
  'transfer.route.ts': [{ variable: 'router', prefix: '/transfers', tag: 'Transfers' }],
  'budget.route.ts': [{ variable: 'router', prefix: '/budgets', tag: 'Budgets' }],
  'vault.route.ts': [{ variable: 'router', prefix: '/vault', tag: 'Vault' }],
  'receipt.route.ts': [{ variable: 'router', prefix: '/receipts', tag: 'Receipts' }],
  'telemetry.route.ts': [
    { variable: 'telemetryRoutes', prefix: '/telemetry', tag: 'Telemetry' },
    { variable: 'telemetryAdminRoutes', prefix: '/admin/telemetry', tag: 'Admin' },
  ],
  'billing.route.ts': [
    { variable: 'billingRoutes', prefix: '/billing', tag: 'Billing' },
    { variable: 'billingAdminRoutes', prefix: '/admin/billing', tag: 'Admin' },
  ],
  // Served from the site root, not under /v1.
  'account-page.route.ts': [{ variable: 'router', prefix: '/account', tag: 'Web pages', site: true }],
  'legal-page.route.ts': [{ variable: 'router', prefix: '', tag: 'Web pages', site: true }],
};

const examples = {
  'PUT /accounts/{clientId}': { name: 'PM wallet', kind: 'cash', currency: 'EGP', openingBalance: 150.5, updatedAt: T },
  'PUT /transfers/{clientId}': { fromAccountId: '{{moneyAccountId}}', toAccountId: 'pm_other_account', amount: 25.75, currency: 'EGP', date: T, updatedAt: T },
  'PUT /budgets/{clientId}': { scope: 'overall', amount: 500, currency: 'EGP', updatedAt: T },
  'PUT /vault/assets/{clientId}': { type: 'other', name: 'PM asset', details: { currentValue: 90 }, purchasedAt: T, cost: { amount: 80, currency: 'EGP' }, updatedAt: T },
  'PUT /receipts/stored/{key}': { merchant: 'PM shop', items: [{ name: 'Bread', amount: 5 }], source: 'offline', scannedAt: T, thumb: PIXEL },
  'POST /receipts/extract': { image: PIXEL, locale: 'en' },
  'POST /telemetry/events': { installId: INSTALL, appVersion: '1.0.0', platform: 'android', lang: 'en', events: [{ name: 'app_open' }] },
  'DELETE /telemetry/events': { installId: INSTALL },
  'POST /billing/revenuecat/webhook': { event: { type: 'TEST' } },
  'POST /admin/billing/test-event': { userId: '{{userId}}', planSlug: 'pro', type: 'purchase' },
};

function build({ ok, success, get, put, setupAuth, secondLogin, otherUser }) {
  const body = 'const body = pm.response.json();';
  const noauth = { auth: { type: 'noauth' } };
  const check = (text, expression) => `pm.test('${text}', () => ${expression});`;
  const status = (text, ...codes) => check(text, `pm.expect(pm.response.code).to.be.oneOf([${codes}])`);
  const page = (text) => [ok(), check('answers a web page', "pm.expect(pm.response.headers.get('Content-Type')).to.include('text/html')"), check(`page shows ${text}`, `pm.expect(pm.response.text()).to.include('${text}')`)];
  // Nothing is published in a fresh database, which is a 404 page.
  const legal = [status('the published text, or a page that says there is none', 200, 404), check('answers a web page', "pm.expect(pm.response.headers.get('Content-Type')).to.include('text/html')")];

  const flow = {
    'GET /accounts/usage': { test: [body, ok(), success, check('counts the live accounts', "pm.expect(body.data.used).to.be.a('number')")] },
    'GET /vault/usage': { test: [body, ok(), success, check('counts the live items', "pm.expect(body.data.used).to.be.a('number')")] },
    'GET /vault/prices': { test: [status('prices, or a clear answer when the feeds are down', 200, 503)] },
    'GET /receipts/usage': { test: [body, ok(), success, check('counts the scans', "pm.expect(body.data.used).to.be.a('number')")] },
    'POST /receipts/extract': { test: [body, ok(501), check('says that no reader is configured', "pm.expect(body.error.code).to.eql('RECEIPT_AI_UNAVAILABLE')")] },
    'POST /telemetry/events': { test: [body, status('accepted', 200, 201, 202), success] },
    'DELETE /telemetry/events': { test: [body, ok(), success] },
    'POST /billing/sync': { test: [body, ok(503), check('says that billing is not configured', "pm.expect(body.error.code).to.eql('BILLING_NOT_CONFIGURED')")] },
    'POST /billing/revenuecat/webhook': { test: [status('an unsigned event is refused', 401, 403, 503)] },
    'GET /admin/telemetry/summary': { test: [body, ok(), success] },
    'GET /admin/billing/status': { token: 'superToken', test: [body, ok(), success] },
    'POST /admin/billing/test-event': { token: 'superToken', test: [status('applied in test mode, refused when it is off', 200, 403)] },
    'GET /privacy': { test: legal },
    'GET /terms': { test: legal },
    'GET /account/reset-password': { test: [ok(400), check('a link without a token is refused', "pm.expect(pm.response.text()).to.include('reset link is not valid')")] },
    'GET /account/delete': { test: page('Delete your') },
    'POST /account/delete': { test: page('Check your e-mail') },
    'GET /account/delete/confirm': { test: [ok(400), check('a link without a token is refused', "pm.expect(pm.response.text()).to.include('invalid or has expired')")] },
    'POST /account/delete/confirm': { test: [ok(400), check('nothing is deleted without a token', "pm.expect(pm.response.text()).to.include('invalid or has expired')")] },
  };

  const extrasByFolder = {};
  const orderByFolder = {
    Telemetry: ['POST /telemetry/events', 'DELETE /telemetry/events'],
    Billing: ['POST /billing/revenuecat/webhook', 'POST /billing/sync'],
  };
  for (const folder of ['Telemetry', 'Billing']) extrasByFolder[folder] = { first: [...setupAuth] };

  // Things a person owns under an id the phone chose: save, list, another person sees and changes nothing, delete.
  const owned = (folder, list, param, id, idValue, field, value, extra = []) => {
    const one = `${list}/{${param}}`;
    const url = `${list}/{{${id}}}`;
    const mine = (rows) => `${rows}.find((row) => row.${param} === pm.environment.get('${id}'))`;
    const urlVars = { [`{{${param}}}`]: `{{${id}}}` };
    flow[`PUT ${one}`] = { urlVars, pre: [`pm.environment.set('${id}', ${idValue});`], test: [body, ok(), success] };
    flow[`GET ${list}`] = { test: [body, ok(), success, check('lists what was saved', `pm.expect(${mine('body.data')}.${field}).to.eql(${JSON.stringify(value)})`)] };
    flow[`GET ${one}`] = { urlVars, test: [body, ok(), success] };
    flow[`DELETE ${one}`] = { urlVars, test: [body, ok(), success] };
    orderByFolder[folder] = [...extra, `PUT ${one}`, `GET ${list}`, `GET ${one}`, `DELETE ${one}`];
    extrasByFolder[folder] = {
      first: [...setupAuth],
      mid: [
        secondLogin,
        get(`NEGATIVE Another user does not see it in ${list}`, list, [body, ok(), check('not listed for another user', `pm.expect(${mine('body.data')}).to.eql(undefined)`)], otherUser),
        { ...get('NEGATIVE Another user cannot delete it', url, [ok()], otherUser), request: { ...get('', url, [], otherUser).request, method: 'DELETE' } },
        get('NEGATIVE The owner still has it', list, [body, ok(), check('still there after another user tried', `pm.expect(${mine('body.data')}.isDeleted || false).to.eql(false)`)]),
      ],
      last: [
        get('NEGATIVE Deleted one is gone', list, [body, ok(), check('gone or marked deleted', `{ const row = ${mine('body.data')}; pm.expect(!row || row.isDeleted).to.eql(true); }`)]),
        put('NEGATIVE Empty body -> 400', url, '{}', [ok(400)]),
        get(`NEGATIVE ${folder} require auth -> 401`, list, [ok(401)], noauth),
      ],
    };
  };
  const stamp = (prefix) => `'${prefix}_' + Date.now()`;
  owned('Accounts', '/accounts', 'clientId', 'moneyAccountId', stamp('pm_account'), 'openingBalance', 150.5, ['GET /accounts/usage']);
  owned('Transfers', '/transfers', 'clientId', 'moneyTransferId', stamp('pm_transfer'), 'amount', 25.75);
  owned('Budgets', '/budgets', 'clientId', 'moneyBudgetId', "'b_overall'", 'amount', 500);
  owned('Vault', '/vault/assets', 'clientId', 'moneyAssetId', stamp('pm_asset'), 'cost.amount', 80, ['GET /vault/usage', 'GET /vault/prices']);
  owned('Receipts', '/receipts/stored', 'key', 'moneyReceiptId', stamp('pm_receipt'), 'merchant', 'PM shop', ['GET /receipts/usage', 'POST /receipts/extract']);
  return { flow, extrasByFolder, orderByFolder };
}

module.exports = { mounts, examples, build };
