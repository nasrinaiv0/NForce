import { z } from 'zod';
import { ApiError } from './types';

const scope = z.strictObject({ organizationId: z.guid(), actor: z.guid(), month: z.iso.date().regex(/^2026-(0[1-9]|10)-01$/) });
export type TestScope = z.infer<typeof scope>;
const channels = ['bank', 'filing', 'ledger'] as const;
const count = z.int().min(0).max(10000);
const row = z
  .strictObject({
    channel: z.enum(channels),
    state: z.enum(['unconfigured', 'held', 'ready', 'prepared', 'queued', 'working', 'retry', 'recovery', 'blocked', 'matched']),
    version: z
      .string()
      .length(64)
      .regex(/^[a-f0-9]+$/)
      .nullable(),
    total: z
      .string()
      .max(22)
      .regex(/^(0|[1-9][0-9]*)$/)
      .refine((s) => !/\s/.test(s))
      .nullable(),
    records: count,
    matched: count,
    working: count,
    retry: count,
    recovery: count,
    blocked: count,
    canPrepare: z.boolean(),
    canApprove: z.boolean(),
  })
  .refine((r) => {
    const occupied = r.matched + r.working + r.retry + r.recovery + r.blocked;
    const early = r.state === 'ready' || r.state === 'prepared';
    if (
      occupied > r.records ||
      (r.canPrepare && r.state !== 'ready') ||
      (r.canApprove && r.state !== 'prepared') ||
      early !== (r.version !== null)
    )
      return false;
    if (r.state === 'unconfigured') return r.records === 0 && r.total === null;
    if (r.state === 'held') return r.total === null;
    if (
      !r.records ||
      r.total === null ||
      (r.channel === 'bank' && r.total === '0') ||
      (r.channel === 'ledger' && r.records !== 1) ||
      (r.channel === 'filing' && r.records !== 4)
    )
      return false;
    if (early) return occupied === 0;
    return (
      r.state ===
      (r.matched === r.records
        ? 'matched'
        : r.blocked
          ? 'blocked'
          : r.recovery
            ? 'recovery'
            : r.retry
              ? 'retry'
              : r.working
                ? 'working'
                : 'queued')
    );
  });
export type TestChannel = z.infer<typeof row>;
export type TestAction = 'prepare' | 'approve';
const report = scope.extend({ environment: z.literal('sandbox'), external: z.literal(false), channels: z.array(row).length(3) });
function fail(): never {
  throw new ApiError('forbidden', 'Test review unavailable.');
}
export function parseProviderReview(raw: unknown, p: TestScope) {
  const r = report.safeParse(raw).data;
  if (
    !r ||
    r.organizationId !== p.organizationId ||
    r.actor !== p.actor ||
    r.month !== p.month ||
    channels.some((c, i) => c !== r.channels[i]?.channel)
  )
    return fail();
  return r;
}
export function providerReviewArgs(p: TestScope, r: TestChannel, op: TestAction) {
  if (
    !scope.safeParse(p).success ||
    !row.safeParse(r).success ||
    !r.version ||
    !(op === 'prepare' ? r.canPrepare : op === 'approve' && r.canApprove)
  )
    return fail();
  return {
    p_organization_id: p.organizationId,
    p_actor: p.actor,
    p_month: p.month,
    p_channel: r.channel,
    p_version: r.version,
    p_op: op,
  };
}
export function confirmProviderReview(value: unknown, before: TestChannel, op: TestAction) {
  const r = row.safeParse(value).data;
  if (
    !r ||
    r.channel !== before.channel ||
    r.total !== before.total ||
    r.records !== before.records ||
    r.matched > 0 ||
    r.canPrepare ||
    r.canApprove ||
    (op === 'prepare' ? r.state !== 'prepared' || r.version === before.version : op !== 'approve' || r.state !== 'queued')
  )
    return fail();
  return r;
}

// In-memory exercise for the public sample. It can only mutate its own fixed
// fictional rows and has no dispatch or backend path.
export function demoProviderReview() {
  const viewer = (role: 'maker' | 'reviewer'): TestScope => ({
    organizationId: 'be100000-0000-4000-8000-000000000001',
    actor: role === 'maker' ? 'be100000-0000-4000-8000-000000000002' : 'be100000-0000-4000-8000-000000000003',
    month: '2026-02-01',
  });
  const states = channels.map(
    (channel, i): TestChannel => ({
      channel,
      records: [3, 4, 1][i]!,
      total: ['7680000', '1430000', '9110000'][i]!,
      state: 'ready',
      version: String(i + 1).repeat(64),
      canPrepare: false,
      canApprove: false,
      matched: 0,
      recovery: 0,
      retry: 0,
      working: 0,
      blocked: 0,
    }),
  );
  function board(p: TestScope) {
    if (p.actor !== viewer('maker').actor && p.actor !== viewer('reviewer').actor) return fail();
    const maker = p.actor === viewer('maker').actor;
    return parseProviderReview(
      {
        ...viewer(maker ? 'maker' : 'reviewer'),
        environment: 'sandbox',
        external: false,
        channels: states.map((r) => ({
          ...r,
          canPrepare: maker && r.state === 'ready',
          canApprove: !maker && r.state === 'prepared',
        })),
      },
      p,
    );
  }
  function index(p: TestScope, r: TestChannel) {
    const i = channels.indexOf(r.channel),
      live = board(p).channels[i];
    if (
      !live ||
      live.version !== r.version ||
      live.state !== r.state ||
      live.canPrepare !== r.canPrepare ||
      live.canApprove !== r.canApprove ||
      live.records !== r.records ||
      live.total !== r.total
    )
      return fail();
    return i;
  }
  function apply(p: TestScope, r: TestChannel, op: TestAction) {
    const i = index(p, r);
    providerReviewArgs(p, r, op);
    const next = confirmProviderReview(
      {
        ...states[i],
        state: op === 'prepare' ? 'prepared' : 'queued',
        version: op === 'prepare' ? String(i + 4).repeat(64) : null,
      },
      r,
      op,
    );
    states[i] = next;
    return next;
  }
  function step(p: TestScope, r: TestChannel) {
    const i = index(p, r);
    if (!['queued', 'retry', 'recovery'].includes(r.state)) return fail();
    const result =
      r.state === 'queued' && r.channel === 'bank'
        ? { state: 'recovery', recovery: 1, matched: 2 }
        : r.state === 'queued' && r.channel === 'filing'
          ? { state: 'retry', retry: 1, matched: 3 }
          : { state: 'matched', matched: r.records, retry: 0, recovery: 0 };
    states[i] = row.parse({ ...states[i], ...result });
    return states[i]!;
  }
  return { viewer, board, apply, step };
}
