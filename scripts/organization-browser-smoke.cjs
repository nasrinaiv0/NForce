// Run against an isolated sample build on localhost. No tenant data is used.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const origin = 'http://127.0.0.1:8767';
const out = process.env.NFORCE_EVIDENCE || '/tmp/nforce-organization';
fs.mkdirSync(out, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, reducedMotion: 'reduce', locale: 'en-US' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 250));
  });
  page.setDefaultTimeout(9000);
  const role = (role, name) => page.getByRole(role, { name, exact: typeof name === 'string' }).last();
  const shot = async (label) => {
    await page.screenshot({ path: path.join(out, label + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    assert.deepEqual(errors, []);
  };
  const field = (label) => page.getByLabel(label, { exact: true }).last();
  const save = async () => {
    await role('button', 'Save').click();
    await page.getByText('Changes saved', { exact: true }).last().waitFor();
  };
  try {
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
    await page.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
    await page.goto(origin);
    await role('link', 'Organization').click();
    await field('Display name').fill('Willow Studio');
    await field('Legal name').fill('Willow Design Ltd');
    await field('Business email').fill('invalid');
    assert.ok(await role('button', 'Save').isDisabled());
    await field('Business email').fill('office@example.test');
    await field('Industry').fill('Design');
    await field('Website (https://)').fill('https://example.test');
    await field('Phone').fill('555 000 0000');
    await field('Business address').fill('22 Example Avenue');
    await field('Sidebar color · plum').click();
    const chooser = page.waitForEvent('filechooser');
    await role('button', 'Choose logo').click();
    await (await chooser).setFiles('apps/mobile/assets/brand/logo.png');
    await role('button', 'Remove').waitFor();
    await shot('profile');
    await save();
    await page.getByRole('navigation').getByText('Willow Studio', { exact: true }).waitFor();
    await role('tab', 'Departments').click();
    await role('button', 'New department').click();
    await field('Name').fill('Customer Care');
    await save();
    await role('button', /^Customer Care,/).waitFor();
    await shot('departments');
    await role('tab', 'Access rules').click();
    await field('Search name, role, manager or department').fill('Jordan');
    await role('button', /^Jordan Lee,/).click();
    await role('button', 'View').click();
    await field('Restricted here · Create personal tasks').click();
    await save();
    await field('Restricted here · Create personal tasks').waitFor();
    assert.ok(await field('Restricted here · Create personal tasks').isChecked());
    await role('button', /^Jordan Lee,.*CRM View/).waitFor();
    await shot('employee');
    await role('button', 'Department').click();
    await role('button', /^Operations,/).click();
    await field('Restricted here · Assign team tasks').click();
    await save();
    await shot('access');
    await role('link', 'More').click();
    await role('button', 'Settings').click();
    await role('checkbox', 'Staff').click();
    await page.getByText('Jordan Lee', { exact: true }).filter({ visible: true }).first().waitFor();
    assert.equal(await page.getByRole('link', { name: 'Organization', exact: true }).count(), 0);
    await role('link', 'Work').click();
    await page.getByText('Willow Studio', { exact: true }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: 'New task', exact: true }).count(), 0);
    await shot('staff');
    console.log('Verified desktop branding, department creation, employee and department rules, and profile change.');
  } catch (e) {
    await page.screenshot({ path: path.join(out, 'issue.png') });
    console.log((await page.locator('body').innerText()).slice(-470), errors.slice(0, 2));
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message.slice(0, 420));
  process.exitCode = 1;
});
