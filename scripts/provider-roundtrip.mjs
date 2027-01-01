// Only invoked by scripts/test-db.sh with its own Unix socket, cloned
// database and fictional fixtures. Never takes a DSN or network host.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import assert from 'node:assert/strict';
import { exerciseClaim } from './provider-rehearsal.mjs';

const [psql, work, port] = process.argv.slice(2);
assert(isAbsolute(work) && !work.includes(',') && /^\d{4,5}$/.test(port));
assert((await stat(join(work, '.s.PGSQL.' + port))).isSocket());
const sql = async (stmt) => {
  const { stdout } = await promisify(execFile)(
    psql,
    [
      '-X',
      '-qAt',
      '-h',
      work,
      '-p',
      port,
      '-U',
      'postgres',
      '-d',
      'nforce_provider_fixture',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      stmt,
    ],
    { env: { PATH: process.env.PATH } },
  );
  return JSON.parse(stdout.trim() || 'null');
};
const grant = (channel) =>
  "select * from app.payroll_test_access where channel='" + channel + "' and month_start=date '2026-02-01'";
const claim = (channel) => sql('select app.claim_payroll_test(organization_id,route) from (' + grant(channel) + ') g');
const finish = (job, result) => {
  // Never interpolate test strings or network responses into SQL.
  const receipt = Buffer.from(JSON.stringify(result)).toString('hex');
  assert(/^[0-9a-f-]{36}$/.test(job.claim));
  return sql(
    "select app.finish_payroll_test(organization_id,route,claim,convert_from(decode('" +
      receipt +
      "','hex'),'UTF8')::jsonb) from app.payroll_test_attempt where claim='" +
      job.claim +
      "'::uuid",
  );
};
const processed = new Map();
const testDouble = (channel) => ({
  environment: 'sandbox',
  channel,
  async submit(packet, { idempotencyKey }) {
    assert.equal(packet.id, idempotencyKey);
    assert(!processed.has(idempotencyKey));
    const response = { packet, state: 'matched', receipt: 'SIM-' + idempotencyKey };
    processed.set(idempotencyKey, response);
    if (channel === 'bank') throw Error('Fictional response lost after acceptance');
    return response;
  },
  async lookup(_, { idempotencyKey }) {
    return processed.get(idempotencyKey);
  },
});

const jobs = (await Promise.all([claim('bank'), claim('bank')])).filter(Boolean);
assert.equal(jobs.length, 1);
const original = jobs[0];
const lost = await exerciseClaim(original, testDouble('bank'));
assert.equal(lost.state, 'unknown');
await finish(original, lost);
const recovered = await claim('bank');
assert.equal(recovered.mode, 'lookup');
assert.equal(recovered.packet.id, original.packet.id);
const result = await exerciseClaim(recovered, testDouble('bank'));
const responses = await Promise.all([finish(recovered, result), finish(recovered, result)]);
assert.deepEqual(responses, [
  { claim: recovered.claim, state: 'matched' },
  { claim: recovered.claim, state: 'matched' },
]);
assert.equal(await claim('bank'), null);
for (const channel of ['ledger', 'filing']) {
  for (let i = 0; i < (channel === 'ledger' ? 1 : 4); i++) {
    const job = await claim(channel);
    const reply = await exerciseClaim(job, testDouble(channel));
    assert.equal((await finish(job, reply)).state, 'matched');
  }
  assert.equal(await claim(channel), null);
}
assert.equal(processed.size, 6);
assert.equal(await sql("select count(*) from app.payroll_test_result where outcome='matched'"), 6);
assert.equal(await sql('select count(*) from app.ph_remittance_receipt'), 0);
console.log(
  'Six synthetic items matched. One bank claim, one recovery lookup and one durable receipt despite concurrent callbacks.',
);
