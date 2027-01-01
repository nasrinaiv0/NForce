import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exerciseClaim } from './provider-rehearsal.mjs';

const id = 'aaaaaaaa-bbbb-4444-bbbb-cccccccccccc';
const packet = {
  environment: 'sandbox',
  currency: 'PHP',
  channel: 'bank',
  amount: '83525',
  month: '2026-02-01',
  id,
  detail: { testAlias: '11111111-cccc-4555-aaaa-777777777777' },
};
const job = { mode: 'submit', packet, claim: '77777777-abcd-4000-aaaa-ff00ff00ff00' };
const echo = async (p) => ({ packet: p, receipt: 'DEMO-MATCH-1', state: 'matched' });
const adapter = { environment: 'sandbox', channel: 'bank', submit: echo, lookup: echo };

test('an idempotent test submission sends only the synthetic packet', async () => {
  let seen = 0;
  const out = await exerciseClaim(job, {
    ...adapter,
    submit: async (p, { idempotencyKey }) => {
      assert.equal(idempotencyKey, id);
      assert.deepEqual(p, packet);
      seen++;
      return echo(p);
    },
  });
  assert.equal(seen, 1);
  assert.deepEqual(out, await echo(packet));
});
test('lookup is separate from submission and both require explicit sandbox bindings', async () => {
  let writes = 0;
  const result = await exerciseClaim(
    { ...job, mode: 'lookup' },
    {
      ...adapter,
      submit: async () => {
        writes++;
        throw Error('unexpected');
      },
    },
  );
  assert.equal(writes, 0);
  assert.equal(result.state, 'matched');
  for (const patch of [{ environment: 'live' }, { channel: 'ledger' }, { lookup: undefined }, { submit: null }])
    await assert.rejects(exerciseClaim(job, { ...adapter, ...patch }));
});
test('reject new fields, real destination fields, non-test scope or ambiguous money before calling an adapter', async () => {
  let sent = 0;
  for (const change of [
    { bank: 'never' },
    { detail: { ...packet.detail, employeeId: 'id' } },
    { environment: 'test' },
    { currency: 'USD' },
    { month: '2026-12-01' },
    { id: id + '\n' },
    { amount: '90.10' },
    { amount: '-1' },
    { amount: '000' },
    { amount: '0' },
    { amount: 1 },
    { amount: '1'.repeat(30) },
  ])
    await assert.rejects(exerciseClaim({ ...job, packet: { ...packet, ...change } }, { ...adapter, submit: async () => sent++ }));
  assert.equal(sent, 0);
});
test('unknown replies require lookup, including timeout, a late response, an altered amount or a missing receipt', async () => {
  for (const submit of [
    async () => {
      throw Error('unavailable');
    },
    async () => new Promise(() => {}),
    async () => ({ packet, receipt: null, state: 'matched' }),
    async () => ({ packet, receipt: 'DEMO-MATCH-1', state: 'ok' }),
    async () => ({ packet: { ...packet, amount: '9' }, receipt: 'DEMO-MATCH-1', state: 'matched' }),
    async (p) => {
      p.detail.testAlias = id;
      return echo(p);
    },
    async (p) => ({ ...(await echo(p)), extra: 'not allowed' }),
  ])
    assert.deepEqual(await exerciseClaim(job, { ...adapter, submit }, 15), { state: 'unknown', receipt: null, packet });
  assert.equal(packet.detail.testAlias, '11111111-cccc-4555-aaaa-777777777777');
});
test('only a confirmed non-acceptance allows retry and a decline carries a reference', async () => {
  for (const reply of [
    { state: 'not_accepted', receipt: null },
    { state: 'declined', receipt: 'DECLINE-0001' },
  ])
    assert.deepEqual(await exerciseClaim(job, { ...adapter, submit: async (packet) => ({ ...reply, packet }) }), {
      ...reply,
      packet,
    });
});
test('agency and ledger packet validators enforce balances and account identity before a call', async () => {
  const filing = { ...packet, channel: 'filing', amount: '0', detail: { agency: 'bir' } };
  assert.equal((await exerciseClaim({ ...job, packet: filing }, { ...adapter, channel: 'filing' })).state, 'matched');
  await assert.rejects(
    exerciseClaim({ ...job, packet: { ...filing, detail: { agency: 'other' } } }, { ...adapter, channel: 'filing' }),
  );
  const lines = [
    'wage_expense',
    'employer_contribution_expense',
    'net_payable',
    'withholding_payable',
    'sss_payable',
    'philhealth_payable',
    'pagibig_payable',
  ].map((account, i) => ({ account, debit: i === 0 ? packet.amount : '0', credit: i === 2 ? packet.amount : '0' }));
  const ledger = { ...packet, channel: 'ledger', detail: { lines } };
  const handler = { ...adapter, channel: 'ledger' };
  assert.equal((await exerciseClaim({ ...job, packet: ledger }, handler)).state, 'matched');
  lines[3].credit = '1';
  await assert.rejects(exerciseClaim({ ...job, packet: ledger }, handler));
  lines[3].credit = '0';
  lines[0].account = lines[1].account;
  await assert.rejects(exerciseClaim({ ...job, packet: ledger }, handler));
});
