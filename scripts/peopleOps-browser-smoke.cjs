// Run from the repo against a local single-page *demo* export on 127.0.0.1:8767.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:8767';

async function exercise(page, persona) {
  page.setDefaultTimeout(15000);
  const role = (r, name) => page.getByRole(r, { name, exact: typeof name === 'string' }).last();
  const button = (name) => role('button', name);
  const select = (name) => role('tab', name).click();
  const field = (label) => page.getByLabel(label, { exact: true }).last();
  const saved = () => page.getByText('Changes saved', { exact: true }).last().waitFor();
  const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.getByText('Use fictional information only. Demo changes last until reload.', { exact: true }).waitFor();
  if (persona === 'hr') {
    await button(/^Amir Blake,.*Interview/).click();
    await button('Move to · Offer').click();
    await saved();
    await button(/^Amir Blake,.*Offer/).waitFor();
    await select('Checklists');
    await button(/^Omar Haddad, Offboarding/).click();
    const step = async (label) => {
      const check = role('checkbox', label);
      await check.click();
      await page.getByRole('checkbox', { name: label, checked: true }).waitFor();
    };
    await step('Verify asset return');
    await step('Review access removal plan');
    await button('Sign off checklist').click();
    await page.getByText(/^Cleared · /).waitFor();
    await button('Close').click();
    await select('Documents');
    await button('File document').click();
    await button(/^Employee, /).click();
    await role('radio', /^Jordan Lee,/).click();
    await field('Document title').fill('Workshop visitor guide');
    const choose = page.waitForEvent('filechooser');
    await button('Import text file').click();
    await (
      await choose
    ).setFiles({
      name: 'example.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Fictional visitor instructions for the workshop.'),
    });
    await role('checkbox', 'Share with employee for acknowledgment').click();
    await button('File document').click();
    await saved();
    await button(/^Workshop visitor guide, Jordan Lee/).waitFor();
    await select('Discipline');
    await button(/^Diego Ramos, Attendance/).click();
    await field('Confidential note').fill('Fictional internal review was started.');
    await button('Start review').click();
    await saved();
    await button(/^Diego Ramos, Attendance, In review/).waitFor();
    await select('Benefits');
    await button(/^Priya Nair, Learning allowance, Requested/).click();
    await button('Approve enrollment').click();
    await saved();
    await button(/^Priya Nair, Learning allowance, Enrolled/).waitFor();
    await select('Leave accruals');
    await button(/^Jordan Lee, Vacation, Due now/).click();
    assert.ok(await button('Post credit').isDisabled());
    await role('checkbox', 'I reviewed the period and credit. Posting is final.').click();
    await button('Post credit').click();
    await saved();
    await button(/^Jordan Lee, Vacation, Active/).waitFor();
  } else {
    assert.equal(await page.getByRole('tab', { name: 'Discipline' }).count(), 0);
    if (persona === 'owner') return;
    assert.equal(await page.getByRole('tab', { name: 'Recruitment' }).count(), 0);
    await select('Documents');
    assert.equal(await page.getByRole('button', { name: 'File document' }).count(), 0);
    if (persona === 'staff') {
      await button(/^Visitor safety handbook, Jordan Lee/).click();
      await role('checkbox', 'I have read this document.').click();
      await button('Acknowledge receipt').click();
      await saved();
      await button(/^Visitor safety handbook, Jordan Lee, Policy, Acknowledged/).waitFor();
      await select('Benefits');
      await button(/^Learning allowance,/).click();
      await button('Request enrollment').click();
      await saved();
      await button(/^Learning allowance, All, Requested/).waitFor();
    } else {
      await page.getByText('No documents on file', { exact: true }).waitFor();
    }
  }
  await fit();
  await page.setViewportSize({ width: 375, height: 800 });
  await select('Documents');
  await fit();
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const text of [
    'Fictional internal review',
    'Fictional visitor instructions',
    'Workshop visitor guide',
    'Visitor safety handbook',
  ])
    assert.ok(!stored.includes(text));
}

async function run() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    for (const persona of ['hr', 'staff', 'manager', 'owner']) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 940 },
        locale: 'en-US',
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 100));
      });
      await page.addInitScript(
        (p) =>
          localStorage.setItem(
            'nforce.preferences.v2',
            JSON.stringify({
              backend: 'demo',
              persona: p,
              locale: 'en',
              reduceMotion: true,
            }),
          ),
        persona,
      );
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
        // The single-page export is served by a plain static server without rewrite rules.
        if (url.pathname === '/more/people-ops') {
          const response = await route.fetch({ url: origin + '/', maxRedirects: 0 });
          assert.equal(response.status(), 200);
          return route.fulfill({ response });
        }
        return route.continue();
      });
      await page.goto(origin + '/more/people-ops');
      await exercise(page, persona);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Verified People Ops recruitment, clearance, private documents, cases, benefits, leave and personal access.');
  } finally {
    await browser.close();
  }
}
module.exports = { exercise };
if (require.main === module)
  run().catch((e) => {
    console.error(e.message.slice(0, 450));
    process.exitCode = 1;
  });
