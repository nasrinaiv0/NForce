import { z } from 'zod';
import { ApiError, type ApprovalItem, type RequestKind } from './types';

export const ordinaryKinds = [
  'leave',
  'day_off',
  'overtime',
  'correction',
  'timesheet',
] as const satisfies readonly RequestKind[];
const rule = z
  .strictObject({
    route: z.enum(['standard', 'manager', 'sequential']),
    remind: z.int().min(1).max(168),
    escalate: z.int().min(2).max(720),
  })
  .refine((x) => x.remind < x.escalate);
export const rulesSchema = z.record(z.enum(ordinaryKinds), rule);
const settings = z.strictObject({ version: z.int().nonnegative(), rules: rulesSchema });
export type Routing = z.infer<typeof settings>;
export type RoutingRule = z.infer<typeof rule>;
export function defaultRouting(): Routing {
  return settings.parse({
    version: 0,
    rules: Object.fromEntries(ordinaryKinds.map((k) => [k, { route: 'standard', remind: 24, escalate: 48 }])),
  });
}
export function readRouting(raw: unknown): Routing {
  const parsed = settings.safeParse(raw);
  if (!parsed.success) throw new ApiError('invalid', 'Check the approval routes and reminder hours.');
  return parsed.data;
}
const batch = z
  .array(z.strictObject({ id: z.string().min(1), requesterId: z.string().min(1), level: z.enum(['supervisor', 'manager']) }))
  .min(1)
  .max(25)
  .refine((items) => new Set(items.map((r) => r.id)).size === items.length);
export type ReviewEntry = z.infer<typeof batch>[number];
export function batchEntry(row: ApprovalItem, viewer: string): ReviewEntry | undefined {
  const pending = row.steps.find((x) => x.status === 'pending');
  return row.status === 'pending' &&
    row.canDecide &&
    row.requester.id !== viewer &&
    pending?.approver.id === viewer &&
    row.actingAs === pending.level
    ? { id: row.id, requesterId: row.requester.id, level: pending.level }
    : undefined;
}
export function checkBatch(raw: unknown, decision: 'approve' | 'return', reason?: string) {
  const parsed = batch.safeParse(raw);
  if (
    !parsed.success ||
    !['approve', 'return'].includes(decision) ||
    (decision === 'return' && !reason?.trim()) ||
    (reason?.length ?? 0) > 500
  )
    throw new ApiError('invalid', 'Check the selected requests and enter a reason for a return.');
  return parsed.data;
}
