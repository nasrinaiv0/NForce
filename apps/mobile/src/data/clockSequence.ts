import { z } from 'zod';
import { activities, isPaid, type Activity } from './hourLedger';
import { ApiError, type ClockIntent, type ClockReceipt, type ClockPolicy } from './types';

/** One interrupted shift at most. Keep receipts, never device timestamps.
 * A transport failure can leave the first receipt committed on the server. */
export const maxSequence = 24;
const base = { key: z.string().min(1).max(128), clockInId: z.string().min(1).max(128).optional() };
const intent = z.union([
  z.object({ ...base, type: z.enum(['clock_in', 'break_start', 'break_end', 'clock_out']) }),
  z.object({
    ...base,
    type: z.literal('activity'),
    activity: z.enum(activities),
    policyVersion: z.int().nonnegative().optional(),
  }),
]);
const rest = z.object({
  queue: z
    .array(intent)
    .max(maxSequence - 1)
    .optional(),
  manual: z.boolean().optional(),
});
const bad = (): never => {
  throw new ApiError('invalid', 'Cannot read the interrupted clock action.');
};
function parseStep(raw: unknown): ClockIntent {
  const parsed = intent.safeParse(raw);
  if (!parsed.success) return bad();
  const { type, key, clockInId } = parsed.data;
  const identity = { key, ...(clockInId ? { clockInId } : {}) };
  return type !== 'activity'
    ? { type, ...identity }
    : {
        type,
        ...identity,
        activity: parsed.data.activity,
        ...(parsed.data.policyVersion !== undefined ? { policyVersion: parsed.data.policyVersion } : {}),
      };
}
export function restoredClock(raw: unknown): ClockReceipt {
  const root = parseStep(raw);
  const props = rest.safeParse(raw);
  if (!props.success) return bad();
  const queue = props.data.queue?.map(parseStep) ?? [];
  if (
    queue.some(
      (action, i) =>
        !!action.clockInId ||
        action.type === 'clock_in' ||
        action.type === 'break_start' ||
        (action.type === 'clock_out' && i !== queue.length - 1) ||
        (action.type === 'activity' && action.policyVersion === undefined),
    ) ||
    new Set([root.key, ...queue.map((step) => step.key)]).size !== queue.length + 1
  )
    return bad();
  return { ...root, ...(props.data.manual ? { manual: true } : {}), ...(queue.length ? { queue } : {}) };
}
export function clockSequence(pending: ClockReceipt): ClockIntent[] {
  return [parseStep(pending), ...(pending.queue ?? []).map(parseStep)];
}
export type Followup = Activity | 'break_end' | 'clock_out';
export function availableFollowups(r: ClockReceipt, policy?: ClockPolicy): Followup[] {
  const steps = clockSequence(r);
  if (r.manual || steps.length >= maxSequence || (r.type !== 'clock_in' && !r.clockInId)) return [];
  const last = steps.at(-1)!;
  if (last.type === 'clock_out') return [];
  if (last.type === 'break_start') return ['break_end', 'clock_out'];
  if (last.type === 'activity') {
    if (!policy || last.policyVersion !== policy.version) return ['clock_out'];
    if (!isPaid(last.activity, policy.rule)) return ['break_end', 'clock_out'];
  }
  const current = last.type === 'activity' ? last.activity : 'work';
  const tags = policy?.rule.enabled.filter((id) => id !== current) ?? [];
  return [...tags, 'clock_out'];
}
export function appendClockIntent(
  receipt: ClockReceipt | null,
  tail: string,
  raw: ClockIntent,
  policy?: ClockPolicy,
): ClockReceipt {
  const action = parseStep(raw);
  if (
    !receipt ||
    tail !== (receipt.queue?.at(-1) ?? receipt).key ||
    action.clockInId ||
    action.key.trim().length < 8 ||
    action.type === 'clock_in' ||
    action.type === 'break_start' ||
    (action.type === 'activity' && (!policy || action.policyVersion !== policy.version)) ||
    !availableFollowups(receipt, policy).includes(action.type === 'activity' ? action.activity : action.type) ||
    clockSequence(receipt).some((item) => item.key === action.key)
  ) {
    throw new ApiError('conflict', 'The pending actions changed. Check your clock before adding another action.');
  }
  return { ...receipt, queue: [...(receipt.queue ?? []), action] };
}
