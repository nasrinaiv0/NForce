// Run against a synthetic web export. No requests leave the loopback test.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:8767';
const stub = 'https://nforce-synthetic.supabase.co';
const payrollId = '00000000-0000-4000-8000-000000000001';
const org = '00000000-0000-4000-8000-000000000002';
const member = '00000000-0000-4000-8000-000000000003';
const employee = '00000000-0000-4000-8000-000000000004';
const reviewer = '00000000-0000-4000-8000-000000000005';
const email = 'test@example.invalid';
const next = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const posts = [],
    entries = [];
  try {
    for (const [role, user] of [
      ['payroll', payrollId],
      ['staff', employee],
      ['payroll', reviewer],
      ['manager', '00000000-0000-4000-8000-000000000006'],
    ]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, locale: 'en-US', serviceWorkers: 'block' });
      const errors = [];
      let step = 0,
        sent = false;
      const calls = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => errors.push(e.message));
      const text = (name) => page.getByText(name, { exact: true }).last();
      const button = (name) => page.getByRole('button', { name, exact: true }).last();
      try {
        await page.addInitScript(() =>
          localStorage.setItem('nforce.preferences.v2', JSON.stringify({ backend: 'demo', locale: 'en', reduceMotion: true })),
        );
        await page.route('**/*', async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin === origin) {
            if (request.isNavigationRequest()) return route.fulfill({ response: await route.fetch({ url: origin + '/' }) });
            return route.continue();
          }
          if (url.origin !== stub) return route.abort();
          const reply = (json) => route.fulfill({ status: 200, json, headers: { 'access-control-allow-origin': origin } });
          if (request.method() === 'OPTIONS') return reply({});
          switch (url.pathname.split('/').at(-1)) {
            case 'token':
              return reply({
                token_type: 'bearer',
                access_token: 'synthetic-access',
                refresh_token: 'synthetic-refresh',
                expires_in: 3600,
                user: { id: user, email, role: 'authenticated', user_metadata: {}, app_metadata: {} },
              });
            case 'identity_access_status':
              return reply({
                userId: user,
                organizationId: org,
                role: role,
                access: 'ready',
                level: 'aal1',
                enrolled: false,
                requiresMfa: false,
                sso: false,
                expiresAt: null,
              });
            case 'organization_identity':
              return reply({ name: 'Synthetic', color: 'navy', logo: '', blocked: [] });
            case 'my_workspaces':
              return reply([
                { organization_id: org, name: 'Synthetic', time_zone: 'UTC', membership_id: member, role_key: role },
              ]);
            case 'report_time_inputs':
              return reply([]);
            case 'schedule_directory':
            case 'org_directory':
              return reply([
                {
                  user_id: user,
                  membership_id: member,
                  display_name: 'Test Employee',
                  job_title: 'Staff',
                  location: '',
                  status: 'active',
                  department_id: null,
                  department_name: null,
                  team_id: null,
                  team_name: null,
                  reports_to_user: null,
                  role_key: role,
                  shift_start: '09:00:00',
                  shift_end: '18:00:00',
                  rest_days: [6, 7],
                },
              ]);

            case 'workforce_week': {
              const p = request.postDataJSON().p_period_start;
              return reply([
                {
                  userId: user,
                  name: 'Test Employee',
                  team: null,
                  manager: null,
                  mode: 'view',
                  depth: 0,
                  status: step ? 'submitted' : 'draft',
                  days: Array.from({ length: 7 }, (_, index) => ({
                    date: next(p, index),
                    firstIn: null,
                    lastOut: null,
                    workedMinutes: index === 0 ? 465 : 0,
                    breakMinutes: 0,
                    adjustmentMinutes: 0,
                    open: false,
                  })),
                },
              ]);
            }
            case 'payroll_reconciliation': {
              const args = request.postDataJSON();
              calls.push('reconciliation');
              assert.equal(role, 'payroll');
              assert.equal(args.p_actor, user);
              const period = args.p_week_start,
                payDate = next(period, 6);
              return reply({
                organizationId: org,
                userId: user,
                period,
                external: false,
                entries: [
                  {
                    start: period,
                    payDate,
                    records: 1,
                    replacements: 0,
                    holds: 1,
                    disputes: 1,
                    differences: 0,
                    net: '71125',
                    debit: '90000',
                    credit: '90000',
                  },
                ],
                reports: [
                  {
                    month: payDate.slice(0, 7) + '-01',
                    state: 'reviewed',
                    agencies: ['bir', 'pagibig', 'philhealth', 'sss'].map((agency) => ({
                      agency,
                      liability: '1500',
                      reviewed: '0',
                      outstanding: '1500',
                      pending: 0,
                    })),
                  },
                ],
              });
            }
            case 'payroll_posting_queue': {
              calls.push('posting');
              const args = request.postDataJSON();
              assert.equal(args.p_actor, user);
              if (role !== 'payroll') return reply([]);
              const check = user === reviewer;
              return reply([
                {
                  id: member,
                  userId: employee,
                  name: 'Jordan Entry',
                  kind: 'week',
                  period: args.p_week_start,
                  state: sent ? (check ? 'replaced' : 'pending') : check ? 'pending' : 'correction',
                  action: sent ? null : check ? 'replace' : 'propose',
                  itemIndex: sent && check ? null : 3,
                  reference: sent !== check ? 'payroll case 304' : null,
                  code: sent && check ? null : 'commission',
                  originalCents: sent && check ? null : 10000,
                  replacementCents: sent !== check ? 20000 : null,
                },
              ]);
            }
            case 'confirm_payroll_posting': {
              const args = request.postDataJSON();
              assert.equal(args.p_actor, user);
              entries.push(args);
              sent = true;
              return reply({ id: org, operation: args.p_operation, revision: args.p_operation === 'replace' ? 2 : 1 });
            }
            case 'week_review': {
              const { p_period_start: period, p_scope: scope } = request.postDataJSON();
              calls.push(scope);
              if (role === 'manager' || (scope === 'payroll' && role !== 'payroll')) return reply(null);
              const own = scope === 'self';
              const review = user === payrollId && step === 0;
              const prepared = user === reviewer && step === 0;
              const locked = user === reviewer && step > 0;
              const changes = review
                ? [
                    {
                      date: period,
                      delta: 0,
                      state: 'review',
                      canReview: true,
                      added: [{ start: period + 'T13:45:00+00:00', end: period + 'T14:15:00+00:00' }],
                      removed: [{ start: period + 'T06:00:00+00:00', end: period + 'T06:30:00+00:00' }],
                    },
                  ]
                : [];
              const state = locked ? 'locked' : own ? (step ? 'submitted' : 'returned') : review ? 'review' : 'approved';
              return reply({
                organizationId: org,
                period,
                scope,
                zone: 'Asia/Manila',
                version: String(step + 1).repeat(64),
                outsideCount: 0,
                prepared,
                locked,
                canLock: prepared,
                canPrepare: user === payrollId && step === 1,
                rows: [
                  {
                    userId: employee,
                    name: 'Avery Shift',
                    state,
                    minutes: 465,
                    overtime: review ? null : 0,
                    unapprovedSeconds: review ? null : 0,
                    canSubmit: own && !step,
                    canReturn: false,
                    changes,
                  },
                ],
              });
            }
            case 'apply_week_review': {
              const data = request.postDataJSON();
              posts.push(data);
              step++;
              return reply({ operation: data.p_operation, id: member });
            }
            default:
              return reply([]);
          }
        });
        const link = (name) => page.getByRole('link', { name, exact: true }).first();
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        await page.getByPlaceholder('you@company.com').fill(email);
        await page.getByPlaceholder('At least 8 characters').fill('synthetic-input');
        await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();

        if (role === 'payroll') {
          await link('Payroll').click();
          await text('Weekly reconciliation').waitFor();
          await text('Reconciliation checks').waitFor();
          await text('₱711.25').waitFor();
          await text('Pag-IBIG').waitFor();
          if (user === payrollId) {
            await page.getByPlaceholder('Employee, status or change date').fill('no match');
            await text('Avery Shift').waitFor({ state: 'hidden' });
            await page.getByPlaceholder('Employee, status or change date').fill('Avery');
            await text('Avery Shift').click();
            await text('Reconcile time').click();
            await text('Added').waitFor();
            assert.match(await page.locator('body').innerText(), /10:15 PM|22:15/i);
            assert.ok(await button('Reconcile time').isDisabled());
            await page
              .getByLabel(/Evidence reference/)
              .last()
              .fill('fixture review 100');
            await button('Reconcile time').click();
            await button('Prepare for lock').waitFor();
            await text('Jordan Entry').click();
            await page.getByLabel('Corrected amount in PHP').fill('100.00');
            await page.getByLabel('Review reference').fill('payroll case 304');
            assert.ok(await button('Propose correction').isDisabled());
            await page.getByLabel('Corrected amount in PHP').fill('200.00');
            await button('Propose correction').click();
            await text('Sent for independent review.').waitFor();
          } else {
            await button('Lock week').click();
            await page
              .getByLabel(/Evidence reference/)
              .last()
              .fill('fixture checker');
            await button('Lock week').click();
            await text('Locked').waitFor();
            await text('Jordan Entry').click();
            await text('payroll case 304').waitFor();
            await page.getByRole('button', { name: /^Decision,/ }).click();
            await text('Approve replacement').click();
            await page.getByLabel('Review reference').fill('independent check 304');
            await button('Approve replacement').click();
            await text('Revision 2').waitFor();
          }
        } else if (role === 'staff') {
          await link('Timesheets').click();
          await button('Previous week').click();
          await button('Submit timesheet').click();
          await button('Submit timesheet').click();
          await text('Awaiting approval').waitFor();
        } else {
          await link('Clock').waitFor();
          assert.equal(await link('Payroll').count(), 0);
          assert.equal(await text('Weekly reconciliation').count(), 0);
          assert.ok(!calls.includes('payroll') && !calls.includes('posting'));
        }
        assert.equal(calls.includes('reconciliation'), role === 'payroll');
        assert.deepEqual(errors, []);
      } catch (e) {
        console.error(role, user, calls, (await page.locator('body').innerText()).slice(-1050), errors);
        throw e;
      } finally {
        await page.close();
      }
    }
    assert.deepEqual(
      entries.map((e) => [e.p_operation, e.p_cents, e.p_item_index]),
      [
        ['propose', 20000, 3],
        ['replace', null, 3],
      ],
    );
    assert.deepEqual(
      posts.map((p) => p.p_operation),
      ['review', 'submit', 'lock'],
    );
    assert.equal(posts[0].p_employee, employee);
    assert.equal(posts[0].p_day, posts[0].p_period_start);
    assert.equal(posts[1].p_evidence, null);
    assert.equal(posts[2].p_employee, null);
    assert.equal(new Set(posts.map((p) => p.p_receipt)).size, 3);
    assert.ok(
      posts.every(
        (p) =>
          p.p_organization_id === org &&
          p.p_version === '1'.repeat(64) &&
          !Object.keys(p).some((k) => /amount|minutes|range/.test(k)),
      ),
    );
    console.log(
      'Passed weekly review, minutes-only employee submission, independent payroll lock, supplemental correction and manager isolation.',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
