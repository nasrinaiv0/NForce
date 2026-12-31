// Fictional workforce only. Never open a configured service or an external host.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:8767';
const out = process.env.NFORCE_EVIDENCE || '/tmp/nforce-hours';
fs.mkdirSync(out, { recursive: true });
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({
    viewport: { width: 1512, height: 1024 },
    locale: 'en-US',
    reducedMotion: 'reduce',
    acceptDownloads: true,
  });
  const errors = [];
  page.setDefaultTimeout(18000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 180));
  });
  await page.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  await page.addInitScript(() =>
    localStorage.setItem(
      'nforce.preferences.v2',
      JSON.stringify({ backend: 'demo', persona: 'owner', locale: 'en', reduceMotion: true }),
    ),
  );
  const time = async (min) => page.clock.setFixedTime(new Date(Date.parse('2026-12-22T02:00:00Z') + min * 60000));
  const role = (kind, name) =>
    page
      .getByRole(kind, { name, exact: typeof name === 'string' })
      .filter({ visible: true })
      .last();
  const press = (name) => role('button', name).click();
  const text = (name) =>
    page
      .getByText(name, { exact: typeof name === 'string' })
      .filter({ visible: true })
      .last();
  const field = (label) => page.getByLabel(label, { exact: true }).filter({ visible: true }).last();
  const nav = (name) => role('link', new RegExp('^' + name + '(,|$)')).click();
  const tab = (name) => role('tab', name).click();
  const as = async (persona, user) => {
    await nav('More');
    await press('Settings');
    await role('checkbox', persona).click();
    await page.getByRole('navigation').getByText(user, { exact: true }).waitFor();
  };

  const shot = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, 'sales-' + name + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
  };
  const view = async () => {
    await nav('More');
    await press('CRM');
    await text('Weighted forecast').waitFor();
  };
  const saved = async () => text('Sales changes saved.').waitFor();
  try {
    await time(0);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await view();
    await tab('Territories');
    await press('New territory');
    await field('Territory name').fill('Central');
    await press(/^Representative, /);
    await role('radio', /^Jordan Lee/).click();
    await field('Quota · PHP').fill('6000000');
    await field('Commission · %').fill('101');
    assert.ok(await role('button', 'Save territory').isDisabled());
    await field('Commission · %').fill('2.50');
    await press('Save territory');
    await saved();
    await role('button', 'Central, Jordan Lee').waitFor();
    await press(/^View, Territory plans/);
    await role('radio', 'Customer accounts').click();
    await press(/^Meridian Telecom, Unassigned/);
    await press(/^Territory, /);
    await role('radio', /^Central/).click();
    await press('Save assignment');
    await saved();
    await role('button', 'Meridian Telecom, Central').waitFor();
    await shot('accounts');
    await nav('Organization');
    await tab('Access rules');
    await field('Search name, role, manager or department').fill('Jordan');
    await press(/^Jordan Lee,/);
    await press('View');
    await press('Save');
    await text('Changes saved').waitFor();
    await view();
    await press(/^Contact-center renewal, Meridian Telecom/);
    await press(/^Stage, Proposal/);
    await role('radio', 'Won').click();
    await press('Save');
    await role('button', /^Stage, Proposal/).waitFor({ state: 'hidden' });
    await tab('Commissions');
    await role('button', /^Contact-center renewal, Jordan Lee/).waitFor();
    await text('₱120,000.00').waitFor();
    await shot('credits');
    await as('Staff', 'Jordan Lee');
    await view();
    await role('button', /^Contact-center renewal,/).waitFor();
    assert.equal(await role('button', /^Billing BPO expansion,/).count(), 0);
    assert.equal(await role('button', 'New deal').count(), 0);
    await tab('Territories');
    await text('80.00%').waitFor();
    assert.equal(await role('button', 'New territory').count(), 0);
    await tab('Commissions');
    await text('₱120,000.00').waitFor();
    assert.equal(await role('button', /^Contact-center renewal, Jordan Lee/).count(), 0);
    await shot('representative');
    await as('Owner', 'Sofia Reyes');
    await view();
    await tab('Commissions');
    await press(/^Contact-center renewal, Jordan Lee/);
    await field('Reversal reason').fill('Customer withdrew the order.');
    await press('Reverse commission');
    await saved();
    await text('Reversed').waitFor();
    await text('₱0.00').waitFor();
    assert.deepEqual(errors, []);
    console.log('Passed sales assignment, account visibility, win credit, quota progress, staff restrictions and reversal.');
  } catch (e) {
    await page.screenshot({ path: path.join(out, 'hours-issue.png') });
    console.log(page.url(), (await page.locator('body').innerText()).slice(-540), errors.slice(0, 2));
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
