// Run against a local synthetic export. All service requests are intercepted.
// No real credentials, reset links, mail, or hosted projects are used.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const origin = 'http://127.0.0.1:' + (Number(process.env.CLOCK_SMOKE_PORT) || 8767);
const stub = 'https://nforce-synthetic.supabase.co';
const account = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'recovery@example.invalid',
  user_metadata: {},
  app_metadata: {},
  role: 'authenticated',
};
const fragment = '#type=recovery&access_token=fixture-session&refresh_token=fixture-refresh&token_type=bearer&expires_in=3600';

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, locale: 'en-US', serviceWorkers: 'block' });
  page.setDefaultTimeout(10000);
  const errors = [],
    extra = [],
    writes = [],
    logouts = [],
    requests = [];
  let authorized = true;
  page.on('pageerror', () => errors.push('page error'));
  try {
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) {
        if (request.isNavigationRequest()) return route.fulfill({ response: await route.fetch({ url: origin + '/' }) });
        return route.continue();
      }
      if (url.origin !== stub) {
        extra.push('external');
        return route.abort();
      }
      const reply = (json, status = 200) => route.fulfill({ json, status, headers: { 'access-control-allow-origin': origin } });
      if (request.method() === 'OPTIONS') return reply({});
      if (url.pathname === '/auth/v1/recover') {
        requests.push(request.postDataJSON().email === account.email && url.searchParams.get('redirect_to') === origin);
        return reply({});
      }
      if (url.pathname === '/auth/v1/user') {
        if (request.method() === 'PUT') writes.push(request.postDataJSON().password === 'fixture-new-password');
        return authorized ? reply(account) : reply({ message: 'Expired' }, 401);
      }
      if (url.pathname === '/auth/v1/logout') {
        logouts.push(url.searchParams.get('scope'));
        return reply({});
      }
      extra.push(url.pathname.startsWith('/rest/') ? 'workspace read' : 'unexpected request');
      return reply([]);
    });
    const go = async (suffix = '') => {
      await page.goto('about:blank');
      await page.goto(origin + '/' + suffix, { waitUntil: 'domcontentloaded' });
    };
    const button = (name) => page.getByRole('button', { name, exact: true }).last();
    const entry = page.getByPlaceholder('you@company.com');
    const clean = async () => {
      assert.equal(new URL(page.url()).hash, '', 'recovery fragment must be removed');
      const leaked = await page.evaluate(() =>
        /fixture-session|fixture-refresh|fixture-new-password/.test(
          JSON.stringify([localStorage, sessionStorage, history.state]) + document.body.innerText,
        ),
      );
      assert.equal(leaked, false, 'sensitive values on disk or in page');
      assert.deepEqual(extra, [], 'recovery must not load organization data');
    };
    await go();
    await entry.fill(account.email);
    await button('Email me a reset link').click();
    await page.getByText(/a reset link is on its way/).waitFor();
    assert.deepEqual(requests, [true]);
    await go(fragment);
    const save = button('Save and sign in again');
    await save.waitFor();
    await clean();
    await page.getByLabel('Password', { exact: true }).fill('fixture-new-password');
    const repeat = page.getByLabel('Confirm password', { exact: true });
    await repeat.fill('different-value');
    assert.ok(await save.isDisabled());
    await repeat.fill('fixture-new-password');
    await save.click();
    await entry.waitFor();
    assert.deepEqual(writes, [true]);
    assert.deepEqual(logouts, ['local']);
    await clean();
    await go(fragment);
    await button('Cancel').click();
    await entry.waitFor();
    assert.deepEqual(logouts, ['local', 'local']);
    await clean();
    authorized = false;
    for (const suffix of ['#error=access_denied&error_code=otp_expired&error_description=Expired', fragment, '#type=recovery']) {
      await go(suffix);
      await page.getByText(/This link has expired/).waitFor();
      assert.equal(await save.count(), 0);
      await clean();
      await button('Sign in').click();
      await entry.waitFor();
    }
    assert.deepEqual(writes, [true]);
    assert.deepEqual(errors, []);
    console.log(
      'Passed isolated reset request, matching confirmation, session-only sign-out, cancel, expired and incomplete links.',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error.message.replace(/#[^\s]+/g, '[fragment]'));
  process.exitCode = 1;
});
