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
  const tag = async (label) => {
    await press(/^Tag activity,/);
    await role('radio', label).click();
    await text(label).waitFor();
  };
  const shot = async (key) => {
    await page.evaluate(() => document.fonts.ready);
    await text(/Demo · Sample data only/).waitFor();
    await page.screenshot({ path: path.join(out, 'hours-' + key + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
  };
  const noPay = async () =>
    assert.doesNotMatch(await page.locator('body').innerText(), /₱|Gross pay|Withholding|Net pay|Emergency contact|Pay grade/i);

  try {
    await time(0);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await nav('Notifications');
    await press('Delivery settings');
    assert.equal(await role('checkbox', 'Email me about approvals').isDisabled(), true);
    await tab('Organization channels');
    await role('checkbox', 'Approval email').click();
    await role('checkbox', 'Approval push notifications').click();
    await role('checkbox', 'Email new employee invitations').click();
    await press('Save delivery settings');
    await text('Delivery settings saved.').waitFor();
    await shot('delivery');
    await press('Close');
    await nav('Organization');
    await tab('Clock activities');
    await press('Add activity');
    await field('Custom activity 01 · Name').fill('Lunch');
    assert.ok(await role('button', 'Save activities').isDisabled());
    await field('Custom activity 01 · Name').fill('Quality review');
    await field('Admin work · Name').fill('Dispatch support');
    await tab('Overtime and night hours');
    await field('Minimum OT minutes').fill('15');
    await tab('Activity list');
    assert.equal(await field('Custom activity 01 · Name').inputValue(), 'Quality review');
    await press('Save activities');
    await text('Activity settings saved.').waitFor();
    await role('checkbox', 'Quality review · Paid').waitFor();
    await shot('catalog');
    await tab('Overtime and night hours');
    assert.equal(await field('Minimum OT minutes').inputValue(), '15');
    await field('Night starts (HH:mm)').fill('06:00');
    assert.ok(await role('button', 'Save review rules').isDisabled());
    await field('Night starts (HH:mm)').fill('21:30');
    await tab('Activity list');
    await field('Training · Name').fill('Training session');
    await tab('Overtime and night hours');
    await press('Save review rules');
    await text('Review rules saved.').waitFor();
    await shot('thresholds');
    await tab('Activity list');
    assert.equal(await field('Training · Name').inputValue(), 'Training session');
    await press('Save activities');
    await text('Activity settings saved.').waitFor();
    await tab('Overtime and night hours');
    assert.equal(await field('Minimum OT minutes').inputValue(), '15');
    await tab('Custom roles');
    for (const [name, block] of [
      ['Sample sales limits', 'Export sales tables'],
      ['Sample schedule limits', 'Edit schedules'],
    ]) {
      await press('New role');
      await field('Role name').fill(name);
      await role('checkbox', block).click();
      await press('Save');
      await text(name).waitFor();
    }
    await tab('By employee');
    await press('Jordan Lee');
    for (const name of ['Sample sales limits', 'Sample schedule limits']) await role('checkbox', name).click();
    await text('Combined role settings · 2').waitFor();
    await press('Save roles');
    await role('button', 'Save roles').waitFor({ state: 'hidden' });
    await press('Jordan Lee');
    await text('Combined role settings · 2').waitFor();
    await shot('combined-roles');
    await press('Close');
    await as('Staff', 'Jordan Lee');
    await nav('Notifications');
    await press('Delivery settings');
    assert.equal(await role('tab', 'Organization channels').count(), 0);
    assert.ok(!(await role('checkbox', 'Email me about approvals').isChecked()));
    await role('checkbox', 'Email me about approvals').click();
    await press('Save delivery settings');
    await text('Delivery settings saved.').waitFor();
    await press('Close');
    await nav('Clock');
    await tag('Quality review · Paid');
    await time(15);
    await tag('Regular work · Paid');
    await time(25);
    await page.getByTestId('clock-clock_out').click();
    await page.getByTestId('clock-clock_in').waitFor();
    await nav('Payroll audits');
    await tab('Working hours');
    assert.equal(await role('tab', 'Team hours').count(), 0);
    await as('Supervisor', 'Maya Santos');
    await nav('Payroll audits');
    await tab('Team hours');
    await role('table', /^Team hours · /).waitFor();
    await press('Filters');
    await field('From date').fill('2025-12-20');
    await field('To date').fill('2026-12-25');
    await text('Select up to 366 consecutive days.').waitFor();
    await field('From date').fill('2026-11-01');
    await press('Apply filters');
    await role('table', /^Team hours · 2026-11-01 – 2026-12-25/).waitFor();
    await noPay();
    await tab('Activities');
    await role('columnheader', /Quality review/).waitFor();
    await shot('comparison');
    await press(/^Jordan Lee, Team hours/);
    await role('table', /^Working hours · Jordan Lee/).waitFor();
    await press(/^Review period,/);
    await role('radio', /2026-12-02/).click();
    await press(/^2026-12-22, /);
    await text('Quality review · Paid').waitFor();
    await noPay();
    await press('Close');
    await press('Close');
    await field('Name, manager or team').fill('Jordan');
    await tab('Daily rows');
    await text(/1 – 25 \/ 55/).waitFor();
    await press(/^Table options · Team hours/);
    const dl = page.waitForEvent('download');
    await press('Download · 55');
    const file = path.join(out, 'team-days.xlsx');
    await (await dl).saveAs(file);
    const xml = fs.readFileSync(file, 'utf8');
    for (const value of ['2026-11-01', '2026-12-25', 'Quality review', 'Jordan Lee']) assert.ok(xml.includes(value), value);
    assert.doesNotMatch(xml, /gross pay|net pay|salary|grade|withholding|₱/i);
    await press('Filters');
    await press(/^Clock activity,/);
    await role('radio', 'Quality review').click();
    await press('Apply filters');
    await role('button', /^Jordan Lee, 2026-12-22,/).waitFor();
    await noPay();
    await shot('team-filtered');
    await as('Payroll', 'Paulo Reyes');
    await nav('Payroll');
    await press('Payroll review');
    await tab('Rule coverage');
    await text('Local wage order').waitFor();
    await text('Statutory benefits').waitFor();
    await tab('Calendar differences');
    await text('2026-12-24').waitFor();
    await text('2026-12-31').waitFor();
    await shot('rules');
    await press(/^Year,/);
    await role('radio', '2027').click();
    await text('2027-12-24').waitFor();
    await press(/^Month,/);
    await role('radio', 'February').click();
    await text('2027-02-25').waitFor();
    await text('2027-02-06').waitFor();
    await tab('Provider tests');
    const firstButton = (label) => page.getByRole('button', { name: label, exact: true }).filter({ visible: true }).first();
    await firstButton('Prepare test').click();
    await text('Awaiting review').waitFor();
    await tab('Sample reviewer');
    await press('Approve test');
    await press('Run example');
    await text('Lookup needed').waitFor();
    await text('2 / 3').waitFor();
    await press('Look up result');
    await text('3 / 3').waitFor();
    await text('Test matched').waitFor();
    await shot('provider-test');
    await tab('Corrections');
    await press(/^2026-02-01 · REG #1/);
    await field('Gross difference (PHP) · 2026-02-01 · REG #1').fill('35.01');
    await press(/^Period start,/);
    await role('radio', '2026-02-16').click();
    await press(/^2026-02-16 · REG #1/);
    await field('Gross difference (PHP) · 2026-02-16 · REG #1').fill('-15.00');
    const record = async (name, ref, phase) => {
      await field('Review reference').fill(ref);
      await press(name);
      await text(phase + ' · Correction held').waitFor();
    };
    await record('Submit for review', 'PLAN-0001', 'Awaiting review');
    await tab('Sample reviewer');
    await press(/^Ordinary pay · Awaiting review/);
    await record('Approve proposal', 'REVIEW-01', 'Approved for preparation');
    await tab('Sample preparer');
    await press(/^Ordinary pay · Approved for preparation/);
    await field('Workpaper (PHP) · 2026-02-01 · REG #1').fill('35.01');
    await field('Workpaper (PHP) · 2026-02-16 · REG #1').fill('-15.00');
    await field('Payment workpaper ID').fill('PAY-0001');
    await field('Filing workpaper ID').fill('FILE-0001');
    await record('Record workpapers', 'EVIDENCE-01', 'Workpapers received');
    await tab('Sample reviewer');
    await press(/^Ordinary pay · Workpapers received/);
    await record('Confirm match', 'MATCH-0001', 'Differences matched');
    await press(/^Ordinary pay · Differences matched/);
    await shot('private-review');
    assert.deepEqual(errors, []);
    console.log(
      'Passed custom tags, thresholds, combined access, multi-period hours and export, payroll-only correction and matching.',
    );
  } catch (e) {
    await page.screenshot({ path: path.join(out, 'expanded-failure.png') });
    console.log(page.url(), (await page.locator('body').innerText()).slice(-850), errors.slice(0, 2));
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
