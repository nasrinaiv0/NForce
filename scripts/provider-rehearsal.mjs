// Provider-neutral test contract. No endpoint, credentials, production mode,
// dispatch loop or dependency on a browser. Bind only a reviewed test double.
import { isDeepStrictEqual } from 'node:util';
const ensure = (condition) => {
  if (!condition) throw Error('Invalid provider test envelope.');
};
function exact(obj, names) {
  return (
    obj &&
    typeof obj === 'object' &&
    Object.getPrototypeOf(obj) === Object.prototype &&
    isDeepStrictEqual(Object.keys(obj).sort(), names.split(' ').sort())
  );
}
const uuid = (v) =>
  typeof v === 'string' && v.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const money = (n) => typeof n === 'string' && /^(0|[1-9][0-9]{0,21})$/.test(n) && !/\s/.test(n);
const accounts = [
  'wage_expense',
  'employer_contribution_expense',
  'net_payable',
  'withholding_payable',
  'sss_payable',
  'philhealth_payable',
  'pagibig_payable',
];

function validate(job, adapter) {
  ensure(exact(job, 'claim mode packet') && uuid(job.claim) && ['submit', 'lookup'].includes(job.mode));
  const p = job.packet;
  ensure(
    exact(p, 'id environment channel month currency amount detail') &&
      uuid(p.id) &&
      p.environment === 'sandbox' &&
      p.currency === 'PHP' &&
      typeof p.month === 'string' &&
      p.month.length === 10 &&
      /^2026-(0[1-9]|10)-01$/.test(p.month) &&
      money(p.amount),
  );
  ensure(
    adapter?.environment === 'sandbox' &&
      adapter.channel === p.channel &&
      typeof adapter.submit === 'function' &&
      typeof adapter.lookup === 'function',
  );
  const d = p.detail;
  if (p.channel === 'bank') ensure(p.amount !== '0' && exact(d, 'testAlias') && uuid(d.testAlias));
  else if (p.channel === 'filing') ensure(exact(d, 'agency') && ['bir', 'pagibig', 'philhealth', 'sss'].includes(d.agency));
  else if (p.channel === 'ledger') {
    ensure(p.amount !== '0' && exact(d, 'lines') && Array.isArray(d.lines) && d.lines.length === accounts.length);
    const seen = new Set();
    let dr = 0n,
      cr = 0n;
    for (const l of d.lines) {
      ensure(
        exact(l, 'account debit credit') &&
          accounts.includes(l.account) &&
          !seen.has(l.account) &&
          money(l.debit) &&
          money(l.credit),
      );
      ensure(accounts.indexOf(l.account) < 2 ? l.credit === '0' : l.debit === '0');
      seen.add(l.account);
      dr += BigInt(l.debit);
      cr += BigInt(l.credit);
    }
    ensure(dr === cr && cr === BigInt(p.amount));
  } else ensure(false);
}

// Do not retry internally. A timed-out submission may still have reached the
// provider. Only the custody store can issue a fresh lease or request lookup.
export async function exerciseClaim(job, adapter, timeoutMs = 10000) {
  validate(job, adapter);
  ensure(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 30000);
  const packet = structuredClone(job.packet);
  const unknown = { state: 'unknown', receipt: null, packet };
  const abort = new AbortController();
  let timer;
  try {
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve(unknown);
      }, timeoutMs);
    });
    const result = await Promise.race([
      adapter[job.mode](structuredClone(packet), { signal: abort.signal, idempotencyKey: packet.id }),
      deadline,
    ]);
    ensure(exact(result, 'packet receipt state') && isDeepStrictEqual(result.packet, packet));
    const { receipt, state } = result;
    ensure(['matched', 'declined', 'unknown', 'not_accepted'].includes(state));
    ensure(
      state === 'matched' || state === 'declined'
        ? typeof receipt === 'string' && /^[A-Za-z][A-Za-z0-9_-]{7,79}$/.test(receipt) && !/\s/.test(receipt)
        : receipt === null,
    );
    return { state, receipt, packet };
  } catch {
    return unknown;
  } finally {
    clearTimeout(timer);
  }
}
