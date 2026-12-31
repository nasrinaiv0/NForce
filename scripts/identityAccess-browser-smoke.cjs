// Run with the local, unconfigured demo served on 127.0.0.1:8767.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:8767';

async function exercise(page) {
  const role = (key, name) => page.getByRole(key, { name, exact: typeof name === 'string' }).last();
  const button = (name) => role('button', name);
  const visible = (text) => page.getByText(text, { exact: true }).last().waitFor();
  const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  const verify = async (code) => {
    await page.getByLabel('Six-digit code', { exact: true }).last().fill(code);
    await button('Verify code').click();
  };
  await visible('Signed-in devices');
  await fit();
  await button('Sign out other devices').click();
  await button('Confirm').click();
  await visible('Other sessions signed out.');
  await button('Sign out other devices').waitFor({ state: 'hidden' });
  await button('Set up authenticator').click();
  await button('Set up authenticator').click();
  await verify('111111');
  await visible('Code rejected. Try a fresh six-digit code.');
  await verify('123456');
  await visible('AAL2');
  await role('tab', 'Workspace policy').click();
  await button(/^Require two steps for,/).click();
  await role('radio', 'Everyone').click();
  await button(/^Maximum session age,/).click();
  await role('radio', '8 hours').click();
  await button(/^Single sign-on,/).click();
  await role('radio', 'Optional').click();
  await page.getByLabel('Show on the sign-in page').last().click();
  await button('Review changes').click();
  await button('Apply policy').click();
  await visible('Security policy saved.');
  await page.setViewportSize({ width: 390, height: 844 });
  await fit();
  await role('tab', 'My account').click();
  await button('Sign out here').click();
  await button('Confirm').click();
  await button('Simulate SSO').click();
  await button('Verify your sign-in').click();
  await verify('123456');
  // Local sign-out discards the protected navigator. A new sign-in starts
  // with a clean Home screen, so revisit the account from More.
  await page.waitForURL(/\/home\/?$/);
  await page.getByText('More', { exact: true }).last().click();
  await button('Security').click();
  await visible('AAL2');
  await visible('Single sign-on');
  await fit();
  assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes('123456')));
}
module.exports = { exercise };

async function main() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const errors = [];
    const page = await browser.newPage({
      viewport: { width: 1440, height: 940 },
      locale: 'en-US',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    page.on('pageerror', () => errors.push('runtime'));
    page.on('console', (event) => {
      if (event.type() === 'error') errors.push('console');
    });
    page.setDefaultTimeout(10000);
    await page.addInitScript(() =>
      localStorage.setItem(
        'nforce.preferences.v2',
        JSON.stringify({
          backend: 'demo',
          persona: 'owner',
          locale: 'en',
          reduceMotion: true,
        }),
      ),
    );
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/more/security' && route.request().isNavigationRequest()) {
        const response = await route.fetch({ url: origin + '/', maxRedirects: 0 });
        return route.fulfill({ response });
      }
      return route.continue();
    });
    await page.goto(origin + '/more/security');
    await exercise(page);
    assert.deepEqual(errors, []);
    console.log('Verified fictional MFA, policy review, session sign-out and narrow layout.');
  } finally {
    await browser.close();
  }
}
if (require.main === module)
  main().catch((e) => {
    console.error(
      'Identity access demo smoke failed.',
      e.message.split('\n')[0],
      e.stack?.match(/identityAccess-browser-smoke\.cjs:\d+/)?.[0],
    );
    process.exitCode = 1;
  });
