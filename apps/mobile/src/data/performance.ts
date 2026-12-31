import { daysBetween, isDateKey, type DateKey } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

const id = z.string().min(1);
const date = z
  .string()
  .refine(isDateKey)
  .transform((v) => v as DateKey);
const count = z.int().nonnegative();
const score = z.int().min(1).max(5);
const note = z
  .string()
  .trim()
  .min(8)
  .max(2000)
  .refine((v) => v.replace(/\s/g, '').length >= 2);
const metric = z.enum(['completion', 'tasks', 'hours']);
const goals = {
  title: z.string().trim().min(3).max(100),
  metric,
  target: z.number().positive().max(100000),
  departmentId: id.nullable(),
};
const goal = z.strictObject({ ...goals, id, archived: z.boolean() });
const cycle = { userId: id, goalId: id, from: date, to: date };
const step = { id, version: count };
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('goal'), ...goals }),
  z.strictObject({ action: z.literal('archive'), id }),
  z.strictObject({ action: z.literal('start'), ...cycle }),
  z.strictObject({ action: z.literal('reflect'), ...step, note }),
  z.strictObject({ action: z.literal('feedback'), ...step, note, score }),
  z.strictObject({ action: z.literal('return'), ...step, note }),
  z.strictObject({ action: z.literal('publish'), ...step }),
  z.strictObject({ action: z.literal('acknowledge'), ...step }),
]);
const reviewer = z.strictObject({
  id,
  name: z.string(),
  departmentId: id.nullable(),
  department: z.string(),
  authority: z.enum(['self', 'supervisor', 'manager', 'hr']),
});
const row = z.strictObject({
  ...cycle,
  ...step,
  observed: z.number().nonnegative().nullable(),
  stage: z.enum(['reflect', 'feedback', 'publish', 'acknowledge', 'completed']),
  actions: z.array(z.enum(['reflect', 'feedback', 'publish', 'return', 'acknowledge'])).max(2),
  reflection: note.nullable(),
  feedback: note.nullable(),
  returned: note.nullable(),
  score: score.nullable(),
});
const summary = z.strictObject({
  departmentId: id.nullable(),
  department: z.string(),
  headcount: z.int().positive(),
  due: count,
  finished: count,
  approvedMinutes: count,
});
const workspace = z.strictObject({
  organizationId: id,
  userId: id,
  from: date,
  to: date,
  manage: z.boolean(),
  scope: z.enum(['personal', 'reports', 'organization']),
  departments: z.array(z.strictObject({ id, name: z.string() })),
  goals: z.array(goal),
  people: z.array(reviewer),
  rows: z.array(row),
  summary: z.array(summary),
});
export type Performance = z.infer<typeof workspace>;
export type ReviewGoal = z.infer<typeof goal>;
export type ReviewRow = z.infer<typeof row>;
export type ReviewPerson = z.infer<typeof reviewer>;
export type ReviewMeasure = Pick<Performance['summary'][number], 'due' | 'finished' | 'approvedMinutes'>;
export type ReviewCommand = z.infer<typeof command>;
export type ReviewPeriod = { from: DateKey; to: DateKey };
export interface PerformanceApi {
  performance(period: ReviewPeriod): Promise<Performance>;
  reviewChange(input: ReviewCommand, receipt: string): Promise<string>;
}

export function validReviewPeriod(from: string, to: string, today: string) {
  return isDateKey(from) && isDateKey(to) && from >= '1900-01-01' && from <= to && to <= today && daysBetween(from, to) < 366;
}
export function checkReview(input: unknown, receipt: string, today: string): ReviewCommand {
  const parsed = command.safeParse(input);
  if (!parsed.success || typeof receipt !== 'string' || receipt.trim().length < 8 || receipt.trim().length > 128)
    throw new ApiError('invalid', 'Check the details. Written notes need 8 to 2,000 characters.');
  const c = parsed.data;
  if (
    c.action === 'goal' &&
    ((c.metric === 'completion' && c.target > 100) ||
      (c.metric === 'tasks' && !Number.isInteger(c.target)) ||
      Number(c.target.toFixed(2)) !== c.target)
  )
    throw new ApiError('invalid', 'Use whole task counts, percentages through 100 and at most two decimal places.');
  if (c.action === 'start' && !validReviewPeriod(c.from, c.to, today))
    throw new ApiError('invalid', 'Choose up to 366 days through today.');
  return c;
}
const duplicate = (arr: { id: string }[]) => new Set(arr.map((v) => v.id)).size !== arr.length;
export function readPerformance(raw: unknown, organization: string, actor: string, period: ReviewPeriod): Performance {
  const result = workspace.safeParse(raw);
  const deny = (): never => {
    throw new ApiError('forbidden', 'Review workspace unavailable.');
  };
  if (!result.success) return deny();
  const w = result.data;
  if (
    w.organizationId !== organization ||
    w.userId !== actor ||
    w.from !== period.from ||
    w.to !== period.to ||
    !w.people.some((p) => p.id === actor) ||
    w.people.some((p) => (p.id === actor) !== (p.authority === 'self') || (p.authority === 'hr' && !w.manage)) ||
    (!w.manage && w.departments.length > 0) ||
    (w.scope === 'personal' && (w.summary.length || w.people.length !== 1)) ||
    w.summary.some((s) => s.finished > s.due) ||
    [w.rows, w.people, w.goals, w.departments].some(duplicate)
  )
    return deny();
  const byId = new Map(w.people.map((p) => [p.id, p.authority]));
  const ids = new Set(w.goals.map((g) => g.id));
  for (const r of w.rows) {
    const authority = byId.get(r.userId),
      own = authority === 'self',
      released = r.stage === 'acknowledge' || r.stage === 'completed';
    if (
      !authority ||
      !ids.has(r.goalId) ||
      !validReviewPeriod(r.from, r.to, r.to) ||
      (own && (r.stage === 'publish' || r.returned !== null || (!released && (r.feedback !== null || r.score !== null)))) ||
      (released && (!r.feedback || !r.score)) ||
      r.actions.some(
        (a) =>
          (a === 'return' ? 'publish' : a) !== r.stage ||
          (a === 'publish' || a === 'return' ? authority !== 'manager' && authority !== 'hr' : a === 'feedback' ? own : !own),
      )
    )
      return deny();
  }
  return w;
}
export function observedValue(m: ReviewMeasure, type: ReviewGoal['metric']) {
  if (type === 'tasks') return m.finished;
  if (type === 'completion') return m.due ? Math.round((m.finished * 10000) / m.due) / 100 : null;
  return Math.round((m.approvedMinutes * 100) / 60) / 100;
}
