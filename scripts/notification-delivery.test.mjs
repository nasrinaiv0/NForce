import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverOnce } from './notification-delivery.mjs';

const uuid = (n) => 'f1000000-0000-4000-8000-' + String(n).padStart(12, '0');
const org = uuid(1);
const environment = {
  NFORCE_DELIVERY_MODE: 'approved',
  NFORCE_DELIVERY_ORG: org,
  NFORCE_DELIVERY_ROUTE: 'local-fixture',
  NFORCE_DELIVERY_ORIGIN: 'https://gateway.example.test',
  NFORCE_DELIVERY_TOKEN: 'unit-only-gateway-credential',
  NFORCE_DELIVERY_PROJECT: 'https://fixture.supabase.co',
  NFORCE_DELIVERY_SERVICE_KEY: 'unit-only-service-credential',
};
const db = (n) => environment.NFORCE_DELIVERY_PROJECT + '/rest/v1/rpc/' + n;
const job = (n) => ({ organizationId: org, id: uuid(n), lease: uuid(n + 100) });
const detail = (n) => ({
  organizationId: org,
  id: uuid(n),
  channel: 'email',
  template: 'invitation',
  route: 'local-fixture',
  recipient: 'worker@example.test',
});
function fixture(change = {}) {
  const calls = [],
    final = [],
    sent = [];
  let cursor = 0,
    round = 0;
  const fetch = async (url, options) => {
    calls.push(url);
    const input = JSON.parse(options.body);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    if (url === environment.NFORCE_DELIVERY_ORIGIN + '/v1/notifications') {
      assert.equal(options.headers.Authorization, 'Bearer ' + environment.NFORCE_DELIVERY_TOKEN);
      assert.equal(options.headers['Idempotency-Key'], input.id);
      assert.equal(options.headers.apikey, undefined);
      assert.ok(!options.body.includes('credential'));
      sent.push(input);
      return change.post ? change.post(input) : Response.json({ id: input.id, accepted: true, receipt: 'result-001' });
    }
    assert.equal(input.p_organization_id, org);
    assert.equal(options.headers.apikey, environment.NFORCE_DELIVERY_SERVICE_KEY);
    if (url === db('process_due_reminders')) {
      assert.equal(input.p_after, cursor === 0 ? null : uuid(9));
      return Response.json({ organizationId: org, created: ++cursor, next: cursor === 1 ? uuid(9) : null });
    }
    if (url === db('claim_notification_delivery')) return Response.json(round++ ? [] : (change.jobs ?? [job(2)]));
    if (url === db('prepare_notification_delivery')) return Response.json(change.prepare ? change.prepare(input) : detail(2));
    if (url === db('finish_notification_delivery')) {
      final.push(input);
      return Response.json(input.p_outcome === 'retry' ? 'waiting' : input.p_outcome);
    }
    throw Error('Unexpected request.');
  };
  return { calls, final, sent, run: (env = environment) => deliverOnce(env, fetch) };
}
test('never contacts a service without complete, explicitly enabled operator configuration', async () => {
  const f = fixture();
  assert.deepEqual(await f.run({}), { enabled: false });
  for (const bad of [
    { NFORCE_DELIVERY_TOKEN: '' },
    { NFORCE_DELIVERY_ORIGIN: 'http://example.test' },
    { NFORCE_DELIVERY_ORIGIN: 'https://gateway.example.test/redirect' },
    { NFORCE_DELIVERY_ORIGIN: 'https://user:pw@example.test' },
    { NFORCE_DELIVERY_ORIGIN: 'https://127.0.0.1' },
    { NFORCE_DELIVERY_PROJECT: 'https://wrong.example.test' },
    { NFORCE_DELIVERY_ORG: 'wrong' },
    { NFORCE_DELIVERY_ROUTE: '../../other' },
  ])
    await assert.rejects(f.run({ ...environment, ...bad }));
  assert.equal(f.calls.length, 0);
});
test('paginates due notices and uses only the claimed id and approved minimal template', async () => {
  const f = fixture();
  const summary = await f.run();
  assert.equal(summary.created, 3);
  assert.equal(summary.accepted, 1);
  assert.deepEqual(f.sent, [detail(2)]);
  assert.deepEqual(f.final, [
    { p_organization_id: org, p_id: uuid(2), p_lease: uuid(102), p_outcome: 'accepted', p_receipt: 'result-001' },
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /worker|recipient|test|credential/);
});
test('stops on crossed tenants, lease reuse, leaked fields and unknown destinations', async () => {
  for (const bad of [
    { jobs: [{ ...job(2), organizationId: uuid(7) }] },
    { jobs: [job(2), job(2)] },
    ...[
      { id: uuid(3) },
      { organizationId: uuid(6) },
      { token: 'secret' },
      { recipient: 'a@b.test\nother' },
      { route: 'unconfigured' },
      { channel: 'push' },
      { template: 'warning' },
    ].map((x) => ({ prepare: () => ({ ...detail(2), ...x }) })),
  ]) {
    const f = fixture(bad);
    await assert.rejects(f.run());
    assert.equal(f.sent.length, 0);
  }
  const f = fixture({ prepare: () => null });
  assert.equal((await f.run()).cancelled, 1);
  assert.equal(f.final.length, 0);
});
test('requires an exact receipt, retries transient failures and holds invalid provider responses', async () => {
  for (const [post, outcome] of [
    [
      () => {
        throw Error('ambiguous provider interruption');
      },
      'retry',
    ],
    [() => new Response(null, { status: 429 }), 'retry'],
    [() => new Response(null, { status: 503 }), 'retry'],
    [() => new Response(null, { status: 400 }), 'failed'],
    [() => Response.json({ id: uuid(9), accepted: true, receipt: 'wrong-id' }), 'failed'],
    [() => Response.json({ id: uuid(2), accepted: true, receipt: 'unsafe value' }), 'failed'],
  ]) {
    const f = fixture({ post });
    await f.run();
    assert.equal(f.final[0].p_outcome, outcome);
    assert.equal(f.final[0].p_receipt, null);
  }
});
test('push requires an opaque verified handle, never an arbitrary URL', async () => {
  const push = { ...detail(2), template: 'approval', channel: 'push', recipient: uuid(40) };
  const f = fixture({ prepare: () => push });
  await f.run();
  assert.deepEqual(f.sent, [push]);
  const invalid = fixture({ prepare: () => ({ ...push, recipient: 'https://example.test/' }) });
  await assert.rejects(invalid.run());
  assert.equal(invalid.sent.length, 0);
});
