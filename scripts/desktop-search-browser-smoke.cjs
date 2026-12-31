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

    await as('Supervisor', 'Maya Santos');
    const search = field('Employee, team, department or page');
    await page.keyboard.press('Control+k');
    await search.fill('jordan');
    await page.locator('#workspace-hit-0').getByText('Jordan Lee', { exact: true }).waitFor();
    await page.keyboard.press('Enter');
    await page.waitForURL(/my-team\//);
    await press('Search workspace');
    await search.fill('Priya');
    await page.keyboard.press('Enter');
    await page.waitForURL(/my-team\/.*priya/);
    await press('Search workspace');
    await search.fill('Jordan');
    await page.keyboard.press('Enter');
    await page.waitForURL(/my-team\/.*jordan/);
    await text('Jordan Lee').waitFor();
    await role('tab', 'Payroll audits').waitFor();
    await press('Search workspace');
    await search.fill('approval');
    await page.locator('#workspace-hit-0').getByText('Approvals', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+k');
    await search.fill('Payroll audits');
    await page.locator('#workspace-hit-0').getByText('Payroll audits', { exact: true }).waitFor();
    await page.keyboard.press('Enter');
    await page.waitForURL(/payroll-audits/);
    await as('Staff', 'Jordan Lee');
    await page.keyboard.press('Control+k');
    const personal = field('Find a page');
    await personal.fill('Maya Santos');
    await text(/no matches|no results|nothing matches/i).waitFor();
    assert.equal(await role('button', /^Maya Santos,/).count(), 0);
    await personal.fill('Approvals');
    assert.equal(await role('button', 'Approvals').count(), 0);
    await personal.fill('Timesheets');
    await page.locator('#workspace-hit-0').getByText('Timesheets', { exact: true }).waitFor();
    await page.keyboard.press('Enter');
    await page.waitForURL(/timesheets/);
    assert.deepEqual(errors, []);
    console.log('Passed team and page search at desktop width, keyboard selection, Escape and role changes.');
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-900), errors);
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
