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
    await page.screenshot({ path: path.join(out, 'reviews-' + name + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
  };
  const view = async () => {
    await nav('More');
    await press('Performance');
    await text(
      'All open reviews and reviews completed for periods ending in these dates. New reviews use the selected dates.',
    ).waitFor();
  };
  const jordan = /^Jordan Lee · Completed cases · /;
  const saved = async () => text('Changes saved.').waitFor();
  try {
    await time(0);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await view();
    await tab('Goals');
    await press('New goal');
    await field('Goal name').fill('Completed cases');
    await field('Target · Completion rate').fill('120');
    assert.ok(await role('button', 'Save goal').isDisabled());
    await field('Target · Completion rate').fill('95');
    await press('Save goal');
    await saved();
    await tab('Departments');
    await text('Organization totals').waitFor();
    await shot('org');
    for (const [width, height] of [
      [1366, 768],
      [1280, 720],
      [1440, 900],
      [1512, 1024],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      const last = role('link', 'Payroll');
      const settings = role('link', 'Organization');
      await shot('desktop-' + height);
      const r = await last.boundingBox(),
        s = await settings.boundingBox();
      assert.ok(r && s && r.y + r.height <= s.y, JSON.stringify({ width, height, r, s }));
    }
    await as('Supervisor', 'Maya Santos');
    await view();
    await press('Start review');
    await press(/^Employee, Select/);
    await role('radio', /^Jordan Lee/).click();
    await press(/^Goal, Select/);
    await role('radio', /^Completed cases/).click();
    await press('Request self-review');
    await saved();
    await as('Staff', 'Jordan Lee');
    await view();
    await press(jordan);
    await field('Self-review · 8–2,000').fill('I closed the priority cases.');
    await press('Submit self-review');
    await saved();
    await as('Supervisor', 'Maya Santos');
    await view();
    await press(jordan);
    await text('I closed the priority cases.').waitFor();
    await press(/^Rating out of 5,/);
    await role('radio', '4 / 5').click();
    await field('Feedback · 8–2,000').fill('Improved case turnaround.');
    await press('Send for final review');
    await saved();
    await as('Staff', 'Jordan Lee');
    await view();
    await press(jordan);
    await text('I closed the priority cases.').waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /Improved case turnaround|4\/5|Publish feedback/);
    await page.keyboard.press('Escape');
    await as('Manager', 'Elena Cruz');
    await view();
    await press(/^Stage, All stages/);
    await role('radio', 'Needs my action').click();
    await role('button', jordan).waitFor();
    await shot('manager');
    await press(jordan);
    await text('Improved case turnaround.').waitFor();
    await press('Publish feedback');
    await saved();
    await as('Staff', 'Jordan Lee');
    await view();
    await press(jordan);
    await text('Improved case turnaround.').waitFor();
    await press('Acknowledge receipt');
    await saved();
    await text('Completed').waitFor();
    await shot('complete');
    await field('Through').fill('2026-12-01');
    await text('No reviews in this view.').waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'Passed HR goal configuration, scoped review, hidden drafts, independent sign-off, employee receipt and date filtering.',
    );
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
