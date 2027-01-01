// Operator-only. Never import into the client or deploy in the public web bundle.
// Run once per approved organization. Provider deduplication on id is mandatory.
import { pathToFileURL } from 'node:url';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const isId = (v) => typeof v === 'string' && v.length === 36 && uuid.test(v);
const exact = (value, fields) =>
  value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === fields;
const ensure = (ok) => {
  if (!ok) throw Error('Delivery configuration or response unavailable.');
};
const post = (token, body, additional = {}) => ({
  method: 'POST',
  redirect: 'error',
  cache: 'no-store',
  signal: AbortSignal.timeout(10000),
  headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...additional },
  body: JSON.stringify(body),
});

async function checkedJson(response) {
  ensure(response.ok && response.headers.get('content-type')?.includes('application/json'));
  const reader = response.body?.getReader();
  ensure(reader);
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      ensure(length <= 16384);
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function configuration(env) {
  const org = env.NFORCE_DELIVERY_ORG,
    route = env.NFORCE_DELIVERY_ROUTE;
  const service = env.NFORCE_DELIVERY_SERVICE_KEY,
    token = env.NFORCE_DELIVERY_TOKEN;
  const host = env.NFORCE_DELIVERY_ORIGIN,
    project = env.NFORCE_DELIVERY_PROJECT;
  ensure(isId(org) && typeof route === 'string' && /^[a-z][a-z0-9_-]{2,62}$/.test(route) && !/\s/.test(route));
  ensure(service !== token && [service, token].every((s) => typeof s === 'string' && s.length >= 16 && !/\s/.test(s)));
  ensure(typeof host === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host) && new URL(host).origin === host);
  ensure(
    typeof project === 'string' &&
      /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(project) &&
      new URL(project).origin === project &&
      host !== project,
  );
  return { org, route, service, token, host, project };
}

async function submit(message, config, transport) {
  ensure(exact(message, 'channel,id,organizationId,recipient,route,template') && message.route === config.route);
  const { recipient, channel, template } = message;
  ensure(typeof recipient === 'string' && ['approval', 'invitation'].includes(template));
  ensure(
    channel === 'email'
      ? recipient.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient)
      : channel === 'push' && template === 'approval' && isId(recipient),
  );
  let response;
  try {
    response = await transport(config.host + '/v1/notifications', post(config.token, message, { 'Idempotency-Key': message.id }));
  } catch {
    return ['retry', null];
  }
  if (response.status === 429 || response.status === 408 || response.status >= 500) return ['retry', null];
  if (!response.ok) return ['failed', null];
  try {
    const ack = await checkedJson(response);
    ensure(
      exact(ack, 'accepted,id,receipt') &&
        ack.accepted === true &&
        ack.id === message.id &&
        typeof ack.receipt === 'string' &&
        /^[a-zA-Z0-9_-]{8,100}$/.test(ack.receipt) &&
        !/\s/.test(ack.receipt),
    );
    return ['accepted', ack.receipt];
  } catch {
    return ['failed', null];
  }
}

export async function deliverOnce(env, transport = globalThis.fetch) {
  if (env.NFORCE_DELIVERY_MODE !== 'approved') return { enabled: false };
  const config = configuration(env),
    { org, service, project } = config;
  const rpc = async (name, args) =>
    checkedJson(
      await transport(project + '/rest/v1/rpc/' + name, post(service, { p_organization_id: org, ...args }, { apikey: service })),
    );
  const stats = { enabled: true, created: 0, accepted: 0, cancelled: 0, waiting: 0, failed: 0, more: false };
  let after = null;
  for (let n = 0; n < 100; n++) {
    const page = await rpc('process_due_reminders', { p_after: after, p_limit: 100 });
    ensure(
      exact(page, 'created,next,organizationId') &&
        page.organizationId === org &&
        Number.isInteger(page.created) &&
        page.created >= 0 &&
        page.created <= 100 &&
        (page.next === null || (isId(page.next) && page.next > (after ?? ''))),
    );
    stats.created += page.created;
    after = page.next;
    if (!after) break;
  }
  stats.more = !!after;
  // Small batches leave enough lease time even when a gateway times out.
  for (let n = 0; n < 50; n++) {
    const jobs = await rpc('claim_notification_delivery', { p_limit: 3 });
    ensure(
      Array.isArray(jobs) &&
        jobs.length <= 3 &&
        jobs.every((x) => exact(x, 'id,lease,organizationId') && x.organizationId === org && isId(x.id) && isId(x.lease)) &&
        new Set(jobs.map((x) => x.id)).size === jobs.length,
    );
    if (!jobs.length) return stats;
    for (const { id, lease } of jobs) {
      const scope = { p_id: id, p_lease: lease };
      const message = await rpc('prepare_notification_delivery', scope);
      if (message === null) {
        stats.cancelled++;
        continue;
      }
      ensure(message.id === id && message.organizationId === org);
      const [outcome, receipt] = await submit(message, config, transport);
      const state = await rpc('finish_notification_delivery', { ...scope, p_outcome: outcome, p_receipt: receipt });
      ensure(outcome === 'retry' ? ['waiting', 'failed'].includes(state) : state === outcome);
      stats[state]++;
    }
  }
  return { ...stats, more: true };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== '--once') {
    process.stderr.write('Use --once to run a single authorized cycle.\n');
    process.exitCode = 2;
  } else {
    try {
      const totals = await deliverOnce(process.env);
      process.stdout.write(JSON.stringify(totals) + '\n');
      if (totals.failed || totals.more) process.exitCode = 1;
    } catch {
      process.stderr.write('Cycle stopped. Check authorization, provider binding, receipts and pending leases.\n');
      process.exitCode = 1;
    }
  }
}
