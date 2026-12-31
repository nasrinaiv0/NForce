import { addDays, isDateKey, isoWeekday, type DateKey } from '@nforce/core';
import { z } from 'zod';
import type { PostingScope } from './postingReview';
import { ApiError } from './types';
const count = z.int().nonnegative();
const cents = z.string().regex(/^(0|[1-9][0-9]{0,28})$/);
const date = z
  .string()
  .refine(isDateKey)
  .transform((s) => s as DateKey);
const batch = z
  .strictObject({
    start: date,
    payDate: date,
    records: z.int().positive(),
    holds: count,
    disputes: count,
    differences: count,
    replacements: count,
    net: cents,
    debit: cents,
    credit: cents,
  })
  .refine(
    (r) =>
      r.payDate >= r.start &&
      r.records >= r.holds &&
      r.records >= r.replacements &&
      r.holds >= Math.max(r.disputes, r.differences) &&
      (r.differences > 0 || (r.debit === r.credit && BigInt(r.net) <= BigInt(r.credit))),
  );
const agency = z
  .strictObject({
    agency: z.enum(['bir', 'pagibig', 'philhealth', 'sss']),
    liability: cents,
    reviewed: cents,
    outstanding: cents,
    pending: count,
  })
  .refine((r) => BigInt(r.liability) === BigInt(r.reviewed) + BigInt(r.outstanding));
const report = z
  .strictObject({ month: date, state: z.enum(['unreviewed', 'hold', 'reviewed']), agencies: z.array(agency).max(4) })
  .refine(
    (r) =>
      r.month.endsWith('-01') &&
      (r.state === 'reviewed' ? new Set(r.agencies.map((a) => a.agency)).size === 4 : r.agencies.length === 0),
  );
const response = z.strictObject({
  userId: z.guid(),
  organizationId: z.guid(),
  period: date,
  external: z.literal(false),
  entries: z.array(batch).max(64),
  reports: z.array(report).max(3),
});
export type Reconciliation = z.infer<typeof response>;
export function readReconciliation(data: unknown, viewer: PostingScope): Reconciliation {
  const result = response.safeParse(data);
  const deny = (): never => {
    throw new ApiError('forbidden', 'Reconciliation unavailable.');
  };
  if (!result.success) return deny();
  const s = result.data;
  const months = new Set(s.entries.map((b) => b.payDate.slice(0, 7)));
  const reported = new Set(s.reports.map((r) => r.month.slice(0, 7)));
  if (
    s.organizationId !== viewer.organizationId ||
    s.userId !== viewer.userId ||
    s.period !== viewer.period ||
    isoWeekday(s.period) !== 1 ||
    s.entries.some((r) => r.start < s.period || r.start > addDays(s.period, 6)) ||
    new Set(s.entries.map((r) => r.start + '/' + r.payDate)).size !== s.entries.length ||
    months.size !== reported.size ||
    s.reports.length !== reported.size ||
    [...months].some((m) => !reported.has(m))
  )
    return deny();
  return s;
}
