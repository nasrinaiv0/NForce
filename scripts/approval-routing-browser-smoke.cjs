// Fictional workforce only. Never open a configured service or an external host.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:8767';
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
  try {
    await time(0);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await nav('Organization');

    await tab('Approval rules');
    await role('button', /^Overtime, Supervisor or manager/).click();
    await press(/^Approval order,/);
    await role('radio', 'Supervisor first').click();
    await field('Remind after · 1–168 h').fill('12');
    await field('Escalate after · 2–720 h').fill('8');
    assert.ok(await role('button', 'Save rule').isDisabled());
    await field('Escalate after · 2–720 h').fill('18');
    await press('Save rule');
    await text('Rules saved for new requests.').waitFor();
    await role('button', /^Overtime, Supervisor first/).waitFor();
    await as('Supervisor', 'Maya Santos');
    await nav('Approvals');
    const search = page.getByPlaceholder('Search people, types, dates…').filter({ visible: true }).last();
    await role('button', /^Review multiple/).waitFor();
    await search.fill('no-person-matches-this');
    await role('button', /^Review multiple/).waitFor({ state: 'hidden' });
    await search.fill('');
    await press(/^Review multiple/);
    await press('Select all');
    await press(/^Decision,/);
    await role('radio', 'Return').click();
    const confirm = role('button', /^Return · /);
    assert.ok(await confirm.isDisabled());
    await field('Reason for all selected requests').fill('Check the schedule against the submitted dates');
    const n = Number((await confirm.innerText()).split('·').at(-1).trim());
    assert.ok(n >= 2 && n <= 25);
    await confirm.click();
    await text('Reviewed · ' + n).waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'Passed individual routing, reminder validation, filtered batches and required return reasons for ' + n + ' requests.',
    );
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-1250), errors);
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
