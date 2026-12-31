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
  const saved = async () => {
    await press('Save');
    await text('Changes saved').waitFor();
  };
  const overflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  try {
    await page.clock.install({ time: new Date('2026-12-14T00:00:00Z') });
    await page.goto(origin);
    await nav('Organization');
    await tab('Structure');
    await press('New location');
    await field('Name').fill('Sample branch');
    await field('Code').fill('DEMO-01');
    await saved();
    await text('Sample branch').waitFor();
    await tab(/^Employee fields/);
    await press('New field');
    await field('Name').fill('Certification');
    await saved();
    await text('Certification').waitFor();
    await overflow();
    await tab('Custom roles');
    await press('New role');
    await field('Role name').fill('Manager');
    assert.equal(await role('button', 'Save').isDisabled(), true);
    await field('Role name').fill('Project viewer');
    await role('checkbox', 'Edit schedules').click();
    await saved();
    await text('Project viewer').waitFor();
    await overflow();
    await as('Manager', 'Elena Cruz');
    await nav('Workforce planner');
    await role('button', /^Jordan Lee, /)
      .first()
      .waitFor();
    await page
      .getByRole('button', { name: /^Jordan Lee, / })
      .first()
      .click();
    await field('Start').fill('10:00');
    await field('End').fill('19:00');
    await field('Duty').fill('Mentoring');
    await field('Location').fill('Demo site');
    await press('Publish');
    await text('Changes saved').waitFor();
    await role('button', /^Jordan Lee, .*Mentoring/).waitFor();
    await overflow();
    await nav('My team');
    await press(/Jordan Lee, Customer Success Specialist/);
    await role('button', /^Jordan Lee, 2026-12-14,/).waitFor();
    // The planner keeps its next-week control in its own navigation history.
    // Select the employee's schedule week by the dates displayed beside it.
    const currentWeek = page
      .getByText(/Dec 14 – Dec 20, 2026/)
      .last()
      .locator('..');
    await currentWeek.getByRole('button', { name: 'Next week', exact: true }).click();
    await press(/^Jordan Lee, 2026-12-21, 10:00.*7:00/);
    await text('10:00 – 19:00').waitFor();
    assert.equal(await role('button', /^Correction,/).count(), 0);
    await overflow();
    assert.deepEqual(errors, []);
    console.log('Verified company setup, custom role limits and published shifts.');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 360), e.stack?.match(/planner-browser-smoke\.cjs:\d+/)?.[0]);
  process.exitCode = 1;
});
