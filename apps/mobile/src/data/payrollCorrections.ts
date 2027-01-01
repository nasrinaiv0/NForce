import { z } from 'zod';
import { ApiError } from './types';

const viewer = z.strictObject({ organizationId: z.guid(), actor: z.guid() });
export type CorrectionViewer = z.infer<typeof viewer>;
const employee = viewer.extend({ employeeId: z.guid() });
const cents = z.int().min(-100_000_000_000).max(100_000_000_000);
const reference = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z]/)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((s) => !/\s/.test(s));
const ordinal = z.int().min(0).max(9999);
const code = z.union([
  z
    .string()
    .regex(/^(REG|RD|SH|SH_RD|RH|RH_RD|DH|DH_RD)(_OT)?(_ND)?$/)
    .refine((s) => !/\s/.test(s)),
  z.enum([
    'guaranteed_salary',
    'paid_leave',
    'paid_regular_holiday',
    'monthly_covered',
    'unpaid_nonwork',
    'maternity_covered',
    'commission',
    'taxable_allowance',
    'other_taxable',
    'benefit',
    'other_recorded',
  ]),
]);
const source = z.strictObject({
  period: z.iso.date(),
  revision: z.int().min(1).max(2),
  itemIndex: ordinal,
  payDate: z.iso.date(),
  code,
  day: z.iso.date().nullable(),
  paid: z.boolean(),
  filed: z.boolean(),
  later: z.boolean(),
  monthReport: z.boolean(),
  settled: z.boolean(),
  released: z.boolean(),
  dispute: z.boolean(),
});
export type CorrectionSource = z.infer<typeof source>;
const item = source.extend({ deltaCents: cents });
export type CorrectionItem = z.infer<typeof item>;
export const reasons = ['regular', 'retroactive', 'filing'] as const;
export const agencies = ['review', 'bir', 'sss', 'philhealth', 'pagibig', '2316', 'multiple'] as const;
const plan = z.strictObject({ reason: z.enum(reasons), filing: z.enum(agencies), items: z.array(item).min(1).max(20) });
export type CorrectionPlan = z.infer<typeof plan>;
const handoff = z
  .strictObject({ deltas: z.array(cents).min(1).max(20), paymentRef: reference, filingRef: reference })
  .refine((x) => x.paymentRef !== x.filingRef);
const operation = z.enum(['open', 'approve', 'decline', 'handoff', 'return', 'reconcile']);
export type CorrectionOp = z.infer<typeof operation>;
const version = z.int().min(1).max(42);
const event = z.strictObject({
  version,
  operation,
  actor: z.guid(),
  reference,
  at: z.iso.datetime({ offset: true }),
  handoff: handoff.nullable(),
});
const record = plan.extend({
  id: z.guid(),
  events: z.array(event).min(1).max(42),
  held: z.literal(true),
  current: z.boolean(),
  action: z.enum(['approve', 'handoff', 'return', 'reconcile']).nullable(),
});
export type CorrectionCase = z.infer<typeof record>;
const queue = viewer.extend({
  after: z.guid().nullable(),
  more: z.boolean(),
  employees: z
    .array(
      z.strictObject({
        employeeId: z.guid(),
        name: z.string().min(1).max(100),
        periods: z.int().positive(),
      }),
    )
    .max(25),
});
const page = employee.extend({
  periods: z.array(z.iso.date()).min(1),
  period: z.iso.date(),
  fromIndex: ordinal,
  nextIndex: ordinal.nullable(),
  sources: z.array(source).max(50),
  cases: z.array(record).max(50),
});
const ack = employee.extend({ caseId: z.guid(), version, operation, held: z.literal(true) });
const denied = (): never => {
  throw new ApiError('forbidden', 'Correction review unavailable.');
};
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const valid = schema.safeParse(value);
  return valid.success ? valid.data : denied();
};
const same = (v: CorrectionViewer, r: CorrectionViewer) => v.organizationId === r.organizationId && v.actor === r.actor;
export const sourceKey = (line: CorrectionSource) => [line.period, line.revision, line.itemIndex].join('/');
export function parseCorrectionDelta(raw: string): number | null {
  const match = /^(-?)(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return null;
  const unsigned = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  if (unsigned > 100_000_000_000 || (unsigned === 0 && match[1])) return null;
  return match[1] ? -unsigned : unsigned;
}

export function readCorrectionQueue(raw: unknown, v: CorrectionViewer, after: string | null = null) {
  const q = parse(queue, raw);
  if (!same(v, q) || after !== q.after || (q.more && q.employees.length !== 25)) return denied();
  let cursor = after ?? '';
  for (const row of q.employees) {
    if (row.employeeId === v.actor || row.employeeId <= cursor) return denied();
    cursor = row.employeeId;
  }
  return q;
}

function verifyPlan(p: CorrectionPlan) {
  if (
    (p.reason === 'filing' && p.filing === 'review') ||
    p.items.some((x) => (p.reason === 'filing') !== (x.deltaCents === 0)) ||
    new Set(p.items.map(sourceKey)).size !== p.items.length
  )
    return denied();
  const revision = new Map<string, number>();
  for (const line of p.items) {
    if (revision.has(line.period) && revision.get(line.period) !== line.revision) return denied();
    revision.set(line.period, line.revision);
  }
  return p;
}
export function correctionAction(r: Omit<CorrectionCase, 'action'>, actor: string): CorrectionCase['action'] {
  if (!r.current || r.events.length >= 42) return null;
  const latest = r.events.at(-1);
  if (actor === r.events[0]?.actor) return latest?.operation === 'approve' || latest?.operation === 'return' ? 'handoff' : null;
  if (latest?.operation === 'open') return 'approve';
  if (latest?.operation === 'handoff')
    return r.items.every((x, i) => x.deltaCents === latest.handoff?.deltas[i]) ? 'reconcile' : 'return';
  return null;
}
const allowed = (action: CorrectionCase['action'], op: CorrectionOp) =>
  action === op || (action === 'approve' && op === 'decline') || (action === 'reconcile' && op === 'return');
function verifyHistory(r: CorrectionCase, actor: string, subject: string) {
  verifyPlan(r);
  const history: CorrectionCase['events'] = [];
  for (const e of r.events) {
    if (
      e.version !== history.length + 1 ||
      e.actor === subject ||
      (e.operation === 'handoff') !== (e.handoff !== null) ||
      (e.handoff && e.handoff.deltas.length !== r.items.length)
    )
      return denied();
    if (
      history.length === 0
        ? e.operation !== 'open'
        : !allowed(correctionAction({ ...r, current: true, events: history }, e.actor), e.operation)
    )
      return denied();
    history.push(e);
  }
  if (correctionAction(r, actor) !== r.action) return denied();
  return r;
}

export function readCorrectionReview(
  raw: unknown,
  v: CorrectionViewer,
  subject: string,
  period: string | null = null,
  fromIndex = 0,
) {
  const q = parse(page, raw);
  const end = q.nextIndex ?? Math.min(10000, fromIndex + 50);
  if (
    !same(v, q) ||
    subject === v.actor ||
    q.employeeId !== subject ||
    q.period !== (period ?? q.periods[0]) ||
    !q.periods.includes(q.period) ||
    q.periods.some((d, i) => i > 0 && d <= (q.periods[i - 1] ?? '')) ||
    q.fromIndex !== fromIndex ||
    (q.nextIndex !== null && q.nextIndex !== fromIndex + 50) ||
    new Set(q.cases.map((c) => c.id)).size !== q.cases.length
  )
    return denied();
  const lines = new Set<string>();
  const revisions = new Map<string, number>();
  const inPage = (x: CorrectionSource) => x.period === q.period && x.itemIndex >= q.fromIndex && x.itemIndex < end;
  const register = (x: CorrectionSource) => {
    const id = sourceKey(x);
    if (lines.has(id) || !q.periods.includes(x.period) || (revisions.has(x.period) && revisions.get(x.period) !== x.revision))
      return denied();
    lines.add(id);
    revisions.set(x.period, x.revision);
  };
  for (const x of q.sources) {
    if (!inPage(x)) return denied();
    register(x);
  }
  for (const r of q.cases) {
    if (!r.items.some(inPage)) return denied();
    verifyHistory(r, v.actor, subject);
    r.items.forEach(register);
  }
  return q;
}

export type CorrectionCommand =
  | { operation: 'open'; details: unknown }
  | { operation: 'handoff'; record: CorrectionCase; details: unknown }
  | { operation: 'approve' | 'decline' | 'return' | 'reconcile'; record: CorrectionCase };
export function correctionArgs(v: CorrectionViewer, subject: string, command: CorrectionCommand, ref: string, receipt: string) {
  parse(employee, { ...v, employeeId: subject });
  if (v.actor === subject) return denied();
  const target = command.operation === 'open' ? null : verifyHistory(parse(record, command.record), v.actor, subject);
  if (target && !allowed(target.action, command.operation)) return denied();
  const details: CorrectionPlan | z.infer<typeof handoff> | Record<string, never> =
    command.operation === 'open'
      ? verifyPlan(parse(plan, command.details))
      : command.operation === 'handoff'
        ? parse(handoff, command.details)
        : {};
  if ('deltas' in details && details.deltas.length !== target?.items.length) return denied();
  return {
    p_organization_id: v.organizationId,
    p_actor: v.actor,
    p_employee_id: subject,
    p_case_id: target?.id ?? null,
    p_version: target?.events.length ?? 0,
    p_operation: command.operation,
    p_reference: parse(reference, ref),
    p_details: details,
    p_receipt: parse(z.guid(), receipt),
  };
}
export function confirmedCorrection(raw: unknown, a: ReturnType<typeof correctionArgs>) {
  const q = parse(ack, raw);
  if (
    q.organizationId !== a.p_organization_id ||
    q.actor !== a.p_actor ||
    q.employeeId !== a.p_employee_id ||
    (a.p_case_id !== null && q.caseId !== a.p_case_id) ||
    q.version !== a.p_version + 1 ||
    q.operation !== a.p_operation
  )
    return denied();
  return q;
}
