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
    await nav('Organization');
    await tab('Clock activities');
    for (const name of ['Break', 'Meeting', 'Special Project', 'Coaching']) {
      assert.ok(await role('checkbox', name + ' · Paid').isChecked());
    }
    assert.ok(!(await role('checkbox', 'Lunch · Paid').isChecked()));
    await role('checkbox', 'Training · Paid').click();
    await role('checkbox', 'Admin work · Available').click();
    await press('Save activities');
    await text('Activity settings saved.').waitFor();
    await shot('rules');
    await as('Staff', 'Jordan Lee');
    await nav('Clock');
    await tag('Break · Paid');
    await time(15);
    await tag('Coaching · Paid');
    await time(25);
    await tag('Special Project · Paid');
    await time(40);
    await tag('Meeting · Paid');
    await time(50);
    await press(/^Tag activity,/);
    assert.equal(await page.getByRole('radio', { name: /Admin work/ }).count(), 0);
    await role('radio', 'Training · Unpaid').click();
    await role('button', 'Resume work').waitFor();
    await time(55);
    await press('Resume work');
    await tag('Regular work · Paid');
    await time(60);
    await tag('Lunch · Unpaid');
    await role('button', 'Resume work').waitFor();
    await shot('lunch');
    await time(90);
    await press('Resume work');
    await role('button', /^Tag activity, Regular work/).waitFor();
    await time(150);
    await shot('timeline');
    await page.getByTestId('clock-clock_out').click();
    await page.getByTestId('clock-clock_in').waitFor();
    await nav('Payroll audits');
    await tab('Working hours');
    await press('Filters');
    assert.equal(await field('Manager').count(), 0);
    await field('From date').fill('2026-11-30');
    await field('To date').fill('2026-12-31');
    await text('Select up to 31 consecutive days.').waitFor();
    assert.ok(await role('button', 'Apply filters').isDisabled());
    await field('From date').fill('2026-12-15');
    await press('Apply filters');
    await role('table', /Working hours · Jordan Lee · 2026-12-15 – 2026-12-31/).waitFor();
    assert.equal(await role('button', /^Employee,/).count(), 0);
    assert.equal(await field('Name, manager or team').count(), 0);
    await shot('personal');
    await press(/^2026-12-22, /);
    await role('button', 'Close').waitFor();
    assert.equal(await role('button', /^Correction,/).count(), 0);
    await press('Close');
    await as('Supervisor', 'Maya Santos');
    await nav('Payroll audits');
    await role('tab', 'Working hours').waitFor();
    if (!(await role('button', /^Employee, Jordan Lee/).count())) {
      await press(/^Employee,/);
      await role('radio', /Jordan Lee/).click();
    }
    const report = () =>
      page
        .getByRole('table', { name: /Working hours · Jordan Lee/ })
        .filter({ visible: true })
        .last();
    await report().waitFor();
    const headers = await report().getByRole('columnheader').allTextContents();
    for (const h of [
      'Schedule hours',
      'Worked hours',
      'Lunch',
      'Break',
      'PTO hours',
      'Pre-shift OT',
      'Post-shift OT',
      'Total OT',
      'RDOT',
      'ND hours',
      'ND OT',
      'ND RDOT',
      'Undertime',
      'Late',
      'Total deductible hours',
      'Special holiday',
      'Absence',
      'Excess breaks',
    ]) {
      assert.ok(headers.includes(h), 'missing ' + h);
    }
    await noPay();
    await shot('all');
    await press('Filters');
    await field('From date').fill('2026-12-01');
    await field('To date').fill('2026-12-31');
    await press('Apply filters');
    const entireMonth = page
      .getByRole('table', { name: /Working hours · Jordan Lee · 2026-12-01 – 2026-12-31/ })
      .filter({ visible: true })
      .last();
    await entireMonth.waitFor();
    assert.equal(await entireMonth.getByRole('row').count(), 33);
    const bar = role('scrollbar', 'Scroll working hours columns');
    const viewport = role('region', 'Working hours table');
    await bar.press('End');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[role=scrollbar]')].some((el) => Number(el.getAttribute('aria-valuenow')) > 1300),
    );
    const far = await viewport.evaluate((el) => el.scrollLeft);
    assert.ok(far > 1300);
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const box = await viewport.boundingBox();
    const header = await entireMonth.getByRole('columnheader').first().boundingBox();
    const end = await entireMonth.getByRole('row').last().boundingBox();
    const lastDate = await entireMonth.getByRole('row').nth(31).getByRole('cell').first().boundingBox();
    assert.ok(Math.abs(lastDate.x - header.x) < 1, 'Shift dates must stay under the pinned date header');
    assert.ok(lastDate.y >= header.y + header.height - 1 && lastDate.y < end.y, 'Last date is visible above totals');
    assert.ok(header.x >= box.x - 1 && header.x < box.x + 12, 'Date pinned at rightmost columns');
    assert.ok(header.y >= box.y - 1 && header.y < box.y + 7, 'Column names pinned at bottom of report');
    assert.ok(
      end.y + end.height <= box.y + box.height + 1 && end.y + end.height > box.y + box.height - 30,
      'Totals remain visible',
    );
    assert.ok(end.y + end.height <= page.viewportSize().height, 'Totals must fit in the visible desktop');
    await noPay();
    await shot('month');
    await bar.press('Home');
    assert.equal(await viewport.evaluate((el) => el.scrollLeft), 0);
    const rail = await bar.boundingBox();
    await page.mouse.move(rail.x + 8, rail.y + 8);
    await page.mouse.down();
    await page.mouse.move(rail.x + rail.width * 0.35, rail.y + 8, { steps: 5 });
    await page.mouse.up();
    assert.ok((await viewport.evaluate((el) => el.scrollLeft)) > 200);
    await press(/^2026-12-01 – 2026-12-31/);
    await report().waitFor();
    await tab('Activities');
    const target = () => role('button', /^2026-12-22, /);
    await target().waitFor();
    const cells = await target().getByRole('cell').allTextContents();
    assert.deepEqual(cells.slice(2, 8), ['0:15', '0:30', '0:15', '0:10', '0:10', '0:05']);
    await shot('activities');
    await press('Filters');
    await press(/^Clock activity,/);
    await role('radio', 'Meeting').click();
    await press('Apply filters');
    await text('Filtered total').waitFor();
    const dates = report().getByRole('row');
    assert.equal(await dates.count(), 3);
    assert.deepEqual((await dates.last().getByRole('cell').allTextContents()).slice(2, 8), cells.slice(2, 8));
    await noPay();
    await shot('filtered');
    await press(/^Table options · Jordan Lee/);
    const filteredDownload = page.waitForEvent('download');
    await press('Download · 1');
    const filteredBook = await filteredDownload;
    const filteredPath = path.join(out, 'filtered-hours.xlsx');
    await filteredBook.saveAs(filteredPath);
    const content = fs.readFileSync(filteredPath).toString('utf8');
    assert.match(content, /2026-12-22/);
    assert.match(content, /Filtered total/);
    assert.doesNotMatch(content, />2026-12-21<|gross|cents|salary|@example/i);
    await press('Filters');
    await press('Clear filters');
    await target().waitFor();
    await tab('All hours');
    await press(/^Table options · Jordan Lee/);
    const download = page.waitForEvent('download');
    await press('Download · 7');
    const book = await download;
    assert.match(book.suggestedFilename(), /\.xlsx$/);
    const saved = path.join(out, 'hours.xlsx');
    await book.saveAs(saved);
    const contents = fs.readFileSync(saved).toString('utf8');
    assert.match(contents, /Total deductible hours/);
    assert.doesNotMatch(contents, /gross|withholding|cents|salary|decisionReason|privateNote|@example/i);
    await nav('My team');
    await press(/Jordan Lee, Customer Success Specialist/);
    await press(/^Jordan Lee, 2026-12-21,/);
    await press(/^Correction,/);
    await role('radio', 'Add time range').click();
    await field('Start time').fill('21:30');
    await field('End time').fill('22:30');
    await field('Reason').fill('Verified post-shift call');
    await text('0:00 → 0:30').waitFor();
    await shot('proposal');
    await press('Send for approval');
    await text('Sent for Manager approval').waitFor();
    await as('Manager', 'Elena Cruz');
    await nav('Approvals');
    await press(/Jordan Lee.*Time adjustment/);
    await text('21:30 – 22:30').waitFor();
    await press('Approve');
    await role('button', /Jordan Lee.*Time adjustment/).waitFor({ state: 'hidden' });
    await nav('Payroll audits');
    await role('table', /^Working hours · /).waitFor();
    await press('Filters');
    await field('Manager').fill('Maya');
    await press('Apply filters');
    await field('Name, manager or team').fill('Jordan');
    await report().waitFor();
    await tab('Overtime & night');
    await role('button', /^2026-12-21, /).waitFor();
    assert.equal(
      (
        await role('button', /^2026-12-21, /)
          .getByRole('cell')
          .allTextContents()
      )[10],
      '0:30',
    );
    await noPay();
    await shot('recomputed');
    await role('button', /^2026-12-21, /).click();
    await press(/^Correction,/);
    await role('radio', 'Remove time range').click();
    await field('Start time').fill('22:15');
    await field('End time').fill('22:30');
    await field('Reason').fill('Supervisor confirmed actual completion');
    await press('Apply adjustment');
    await text('Adjustment applied').waitFor();
    assert.equal(
      (
        await role('button', /^2026-12-21, /)
          .getByRole('cell')
          .allTextContents()
      )[10],
      '0:15',
    );
    await tab('Completed audits');
    await press(/Jordan Lee.*Verified/);
    await role('button', /^2026-12-07, /).click();
    assert.equal(await role('button', /^Correction,/).count(), 0);
    await noPay();
    await shot('frozen');
    console.log(
      'Passed activity policy, clock tags, personal date limits, pinned month, manager filtering, Excel, schedule adjustment, approval, direct reversal, ND and locked detail.',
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
