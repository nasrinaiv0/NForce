// Run against a synthetic web export. No requests leave the loopback test.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:' + (Number(process.env.CLOCK_SMOKE_PORT) || 8767);
const stub = 'https://nforce-synthetic.supabase.co';
const user = '00000000-0000-4000-8000-000000000001';
const org = '00000000-0000-4000-8000-000000000002';
const member = '00000000-0000-4000-8000-000000000003';
const email = 'staff@example.invalid';

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, locale: 'en-US', serviceWorkers: 'block' });
  const errors = [],
    events = [],
    sync = [];
  let punch;
  let previousTag;
  const recordedTags = [];
  let dropActivity = true;
  const sequences = [];
  let outage = true;
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes('ERR_INTERNET_DISCONNECTED')) errors.push(msg.text().slice(0, 300));
  });
  try {
    await page.addInitScript(() => {
      if (location.protocol === 'http:')
        localStorage.setItem('nforce.preferences.v2', JSON.stringify({ backend: 'demo', locale: 'en', reduceMotion: true }));
    });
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
            role: 'staff',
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
          // Simulate an unusable response before the user retries.
          if (outage) return reply({ unavailable: true });
          return reply([{ organization_id: org, name: 'Synthetic', time_zone: 'UTC', membership_id: member, role_key: 'staff' }]);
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
              role_key: 'staff',
              shift_start: '09:00:00',
              shift_end: '18:00:00',
              rest_days: [6, 7],
            },
          ]);
        case 'attendance_events':
          return reply(events);
        case 'clock_activities': {
          const items = events.length ? [{ at: events[0].occurred_at, tag: 'work', paid: true }, ...recordedTags] : [];
          return reply({
            organizationId: org,
            userId: user,
            version: 2,
            active: events.at(-1)?.type === 'clock_out' ? null : (items.at(-1)?.tag ?? null),
            since: items.at(-1)?.at ?? null,
            items,
            rule: {
              enabled: ['work', 'break', 'meeting', 'lunch'],
              unpaid: ['lunch'],
              deduction: 'late_undertime',
              nightStart: 1320,
              nightEnd: 360,
              minimumOT: 30,
              regular: 480,
            },
          });
        }
        case 'tag_clock_activity': {
          const body = request.postDataJSON();
          if (dropActivity) {
            previousTag = body;
            return route.abort('internetdisconnected');
          }
          assert.deepEqual(body, previousTag);
          recordedTags.push({ tag: body.p_activity, paid: true, at: new Date().toISOString() });
          return reply(null);
        }
        case 'sync_clock_sequence': {
          const batch = request.postDataJSON();
          sequences.push(batch);
          for (const step of batch.p_actions) {
            const at = new Date(Date.now() + events.length * 2).toISOString();
            if (step.type === 'activity') recordedTags.push({ tag: step.activity, at, paid: step.activity !== 'lunch' });
            if (step.type === 'activity' && step.activity !== 'lunch') continue;
            if (step.type === 'break_end') recordedTags.push({ tag: 'work', at, paid: true });
            events.push({
              user_id: user,
              id: 'event-' + events.length,
              type: step.type === 'activity' ? 'break_start' : step.type,
              occurred_at: at,
              source: 'web',
              idempotency_key: step.key,
              note: null,
            });
          }
          return reply('recorded');
        }
        case 'clock_for_actor':
          punch = request.postDataJSON();
          return route.abort('internetdisconnected');
        case 'sync_clock_event': {
          const payload = request.postDataJSON();
          sync.push(payload);
          events.push({
            id: 'clock-id',
            user_id: user,
            type: payload.p_type,
            occurred_at: new Date().toISOString(),
            source: 'web',
            idempotency_key: payload.p_key,
            note: null,
          });
          return reply('recorded');
        }
        default:
          return reply([]);
      }
    });
    const link = (name) => page.getByRole('link', { name, exact: true }).first();
    const signIn = async () => {
      await page.getByPlaceholder('you@company.com').fill(email);
      await page.getByPlaceholder('At least 8 characters').fill('synthetic-input');
      await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();
    };
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await signIn();
    await page.getByText('Workspace unavailable', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Create workspace' }).count(), 0);
    assert.equal(await page.getByText(/Sample data only/).count(), 0);
    outage = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await link('Clock').click();
    const action = page.getByTestId('clock-clock_in');
    await action.click({ trial: true });
    await page.context().setOffline(true);
    await action.click();
    await page.getByText(/Waiting to reconnect/).waitFor();
    assert.equal(sync.length, 0);
    await link('Home').click();
    await page.waitForURL('**/home');
    const response = page.waitForResponse((r) => r.url().endsWith('/rpc/sync_clock_event'));
    await page.context().setOffline(false);
    await response;
    await link('Clock').click();
    await page.getByTestId('clock-clock_out').click({ trial: true });
    await page.getByText(/Punch confirmed/).waitFor();
    assert.deepEqual(sync, [
      { p_organization_id: org, p_actor: user, p_type: 'clock_in', p_source: 'web', p_key: punch.p_idempotency_key },
    ]);
    assert.equal(events.length, 1);
    await page
      .getByRole('button', { name: /^Tag activity, Regular work/ })
      .last()
      .click();
    await page.context().setOffline(true);
    await page.getByRole('radio', { name: 'Meeting · Paid' }).last().click();
    await page.getByText(/Waiting to reconnect/).waitFor();
    assert.equal(recordedTags.length, 0);
    assert.deepEqual(previousTag, {
      p_actor: user,
      p_organization_id: org,
      p_source: 'web',
      p_activity: 'meeting',
      p_key: previousTag.p_key,
      p_version: 2,
      p_clock_in: 'clock-id',
    });
    assert.notEqual(previousTag.p_key, punch.p_idempotency_key);
    await link('Home').click();
    await page.waitForURL('**/home');
    dropActivity = false;
    const tagRecorded = page.waitForResponse((r) => r.url().endsWith('/rpc/tag_clock_activity'));
    await page.context().setOffline(false);
    await tagRecorded;
    await link('Clock').click();
    await page
      .getByRole('button', { name: /^Tag activity, Meeting · Paid/ })
      .last()
      .waitFor();
    assert.equal(recordedTags.length, 1);
    assert.equal(events.length, 1);
    dropActivity = true;
    await page
      .getByRole('button', { name: /^Tag activity, Meeting/ })
      .last()
      .click();
    await page.context().setOffline(true);
    await page.getByRole('radio', { name: 'Lunch · Unpaid' }).last().click();
    await page.getByText(/Waiting to reconnect/).waitFor();
    const follow = async (name, count) => {
      await page
        .getByRole('button', { name: /^Add pending action,/ })
        .last()
        .click();
      await page.getByRole('radio', { name, exact: true }).last().click();
      await page.getByText(new RegExp('Pending actions · ' + count)).waitFor();
    };
    await follow('Resume work', 2);
    await follow('Break · Paid', 3);
    await follow('Clock out', 4);
    assert.equal(sequences.length, 0);
    assert.equal(await page.getByRole('button', { name: /^Add pending action,/ }).count(), 0);
    // Discard the JS heap and the in-memory login before connectivity returns.
    await page.goto('about:blank');
    await page.context().setOffline(false);
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('you@company.com').waitFor();
    assert.equal(sequences.length, 0);
    await signIn();
    await link('Clock').click();
    await page.getByText('Pending actions · 4', { exact: true }).waitFor();
    await page.getByText(/Automatic sync stopped/).waitFor();
    assert.equal(sequences.length, 0);
    const next = page.waitForResponse((r) => r.url().endsWith('/rpc/sync_clock_sequence'));
    await page.getByRole('button', { name: 'Sync now', exact: true }).last().click();
    await next;
    await page.getByTestId('clock-clock_in').click({ trial: true });
    await page.getByText(/Punch confirmed/).waitFor();
    assert.equal(sequences.length, 1);
    assert.deepEqual(
      sequences[0].p_actions.map(({ key, ...action }) => action),
      [
        { type: 'activity', activity: 'lunch', policyVersion: 2, clockInId: 'clock-id' },
        { type: 'break_end' },
        { type: 'activity', activity: 'break', policyVersion: 2 },
        { type: 'clock_out' },
      ],
    );
    assert.equal(sequences[0].p_actions[0].key, previousTag.p_key);
    assert.equal(new Set(sequences[0].p_actions.map((a) => a.key)).size, 4);
    assert.deepEqual(
      events.map((e) => e.type),
      ['clock_in', 'break_start', 'break_end', 'clock_out'],
    );
    assert.deepEqual(errors, []);
    console.log(
      'Passed offline clock-in, a paid tag from Home and a four-step shift recovery, without client timestamps or duplicate submissions.',
    );
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-600), errors);
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
