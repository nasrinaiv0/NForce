import { addDays, compareInstants, isDateKey, isoWeekday, type DateKey } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

const day = z
  .string()
  .refine(isDateKey)
  .transform((v) => v as DateKey);
const id = z.guid();
const instant = z.iso.datetime({ offset: true });
const spans = z
  .array(z.strictObject({ start: instant, end: instant }).refine((s) => compareInstants(s.start, s.end) < 0))
  .refine((list) => list.every((s, n) => n === 0 || compareInstants(list[n - 1]!.end, s.start) < 0));
const change = z.strictObject({
  date: day,
  delta: z.int(),
  state: z.enum(['pending', 'review', 'reviewed', 'evidence']),
  added: spans,
  removed: spans,
  canReview: z.boolean(),
});
const row = z.strictObject({
  userId: id,
  name: z.string(),
  state: z.enum(['pending', 'evidence', 'review', 'draft', 'submitted', 'approved', 'returned', 'locked', 'stale', 'overtime']),
  minutes: z.int().nullable(),
  overtime: z.int().nonnegative().nullable(),
  unapprovedSeconds: z.int().nonnegative().nullable(),
  changes: z.array(change).max(7),
  canSubmit: z.boolean(),
  canReturn: z.boolean(),
});
const review = z.strictObject({
  organizationId: id,
  period: day,
  scope: z.enum(['self', 'payroll']),
  zone: z.string().min(1),
  version: z.string().regex(/^[0-9a-f]{64}$/),
  rows: z.array(row),
  locked: z.boolean(),
  outsideCount: z.int().nonnegative(),
  prepared: z.boolean(),
  canPrepare: z.boolean(),
  canLock: z.boolean(),
});
export type WeekReview = z.infer<typeof review>;
export type WeekMember = z.infer<typeof row>;
export type WeekChange = z.infer<typeof change>;
export type WeekViewer = { organizationId: string; userId: string; scope: WeekReview['scope']; period: DateKey };
export type WeekAction =
  | { operation: 'submit' | 'return'; userId: string }
  | { operation: 'review'; userId: string; date: DateKey }
  | { operation: 'prepare' | 'lock' };

const denied = (): never => {
  throw new ApiError('forbidden', 'Weekly review unavailable.');
};
export function readWeekReview(value: unknown, v: WeekViewer): WeekReview {
  const parsed = review.safeParse(value);
  if (!parsed.success) return denied();
  const x = parsed.data;
  if (
    x.organizationId !== v.organizationId ||
    x.period !== v.period ||
    x.scope !== v.scope ||
    isoWeekday(x.period) !== 1 ||
    new Set(x.rows.map((r) => r.userId)).size !== x.rows.length ||
    (x.scope === 'self' &&
      (x.rows.length !== 1 || x.rows[0]?.userId !== v.userId || x.canPrepare || x.canLock || x.prepared || x.outsideCount)) ||
    ((x.canPrepare || x.canLock || x.prepared) &&
      (x.locked || !x.rows.length || x.outsideCount || x.rows.some((r) => r.state !== 'approved'))) ||
    (x.canPrepare && x.prepared) ||
    (x.canLock && !x.prepared)
  )
    return denied();
  try {
    new Intl.DateTimeFormat('en', { timeZone: x.zone }).format(0);
  } catch {
    return denied();
  }
  for (const r of x.rows) {
    if (
      (x.locked && (r.canReturn || r.canSubmit || r.changes.length || !['locked', 'evidence'].includes(r.state))) ||
      (!x.locked && r.state === 'locked') ||
      (r.canSubmit && (r.userId !== v.userId || !['draft', 'returned'].includes(r.state))) ||
      (r.canReturn && (r.state !== 'stale' || r.userId === v.userId || x.scope !== 'payroll')) ||
      new Set(r.changes.map((c) => c.date)).size !== r.changes.length
    )
      return denied();
    for (const c of r.changes) {
      if (
        c.date < x.period ||
        c.date > addDays(x.period, 6) ||
        (c.canReview && (c.state !== 'review' || r.userId === v.userId || x.scope !== 'payroll'))
      )
        return denied();
    }
  }
  return x;
}
export function weekActionArgs(board: WeekReview, v: WeekViewer, action: WeekAction, evidence: string, receipt: string) {
  readWeekReview(board, v);
  const op = action.operation;
  const uid = 'userId' in action ? action.userId : null;
  const when = 'date' in action ? action.date : null;
  const who = board.rows.find((r) => r.userId === uid);
  const canRun =
    op === 'submit'
      ? v.scope === 'self' && who?.canSubmit
      : op === 'review'
        ? who?.changes.some((c) => c.date === when && c.canReview)
        : op === 'return'
          ? who?.canReturn
          : op === 'prepare'
            ? board.canPrepare
            : op === 'lock' && board.canLock;
  const ref = op === 'submit' ? null : evidence.trim();
  if (
    board.locked ||
    !canRun ||
    receipt.trim().length < 8 ||
    receipt.length > 128 ||
    (ref !== null && (ref.length < 8 || ref.length > 250))
  )
    return denied();
  return {
    p_actor: v.userId,
    p_organization_id: board.organizationId,
    p_period_start: board.period,
    p_operation: op,
    p_employee: uid,
    p_day: when,
    p_version: board.version,
    p_evidence: ref,
    p_receipt: receipt,
  };
}
export function verifiedWeekAction(raw: unknown, action: WeekAction) {
  const result = z.strictObject({ id, operation: z.literal(action.operation) }).safeParse(raw);
  if (!result.success) throw new ApiError('server_error', 'Refresh to confirm this action.');
  return result.data;
}
