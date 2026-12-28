import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export const payrollAuditFindings = ['verified', 'time_discrepancy', 'overtime_discrepancy', 'leave_discrepancy'] as const;
const finding = z.enum(payrollAuditFindings);
export type PayrollAuditFinding = z.infer<typeof finding>;

const labels = {
  en: {
    verified: 'Verified',
    time_discrepancy: 'Work hours differ',
    overtime_discrepancy: 'Overtime hours differ',
    leave_discrepancy: 'Leave records differ',
  },
  fil: {
    verified: 'Napatunayan',
    time_discrepancy: 'May pagkakaiba sa oras ng trabaho',
    overtime_discrepancy: 'May pagkakaiba sa overtime',
    leave_discrepancy: 'May pagkakaiba sa tala ng pagliban',
  },
  es: {
    verified: 'Verificado',
    time_discrepancy: 'Diferencia en horas trabajadas',
    overtime_discrepancy: 'Diferencia en horas extra',
    leave_discrepancy: 'Diferencia en registros de ausencia',
  },
} satisfies Record<'en' | 'fil' | 'es', Record<PayrollAuditFinding, string>>;

export function payrollAuditFindingLabel(value: PayrollAuditFinding, locale: keyof typeof labels) {
  return labels[locale][value];
}

// PostgreSQL UUIDs include pre-existing identifiers without RFC version bits.
const id = z.guid().toLowerCase();
const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const revision = z.union([z.literal(1), z.literal(2)]);
const note = z
  .string()
  .trim()
  .refine((s) => Array.from(s).length >= 8 && Array.from(s).length <= 500);
const seconds = z.string().regex(/^\d{1,7}(?:\.\d{1,6})?$/);
const cents = z.string().regex(/^\d{1,30}$/);
const personalAmounts = z.strictObject({
  grossCents: cents,
  employeeContributionCents: cents,
  withholdingCents: cents,
  netCents: cents,
});
const fullAmounts = personalAmounts.extend({
  employerContributionCents: cents,
  employerCostCents: cents,
  taxableCents: cents,
  exemptCents: cents,
});
const recordKey = { periodStart: date, userId: id, revision };
const common = {
  ...recordKey,
  name: z
    .string()
    .trim()
    .min(1)
    .refine((s) => Array.from(s).length <= 120),
  periodEnd: date,
  workedSeconds: seconds,
  overtimeSeconds: seconds,
};
const completed = { ...common, finding, completedAt: instant };

const auditRow = z.discriminatedUnion('scope', [
  z.strictObject({ ...completed, scope: z.literal('team'), amounts: z.never().optional() }),
  z.strictObject({
    ...completed,
    scope: z.literal('self'),
    amounts: personalAmounts.optional(),
    releasedAt: instant.optional(),
  }),
  z.strictObject({
    ...common,
    scope: z.literal('payroll'),
    amounts: fullAmounts,
    finding: finding.nullable(),
    completedAt: instant.nullable(),
    privateNote: note.nullable(),
    releaseStatus: z.enum(['unreleased', 'pending', 'released']),
    requestId: id.nullable(),
    canFinish: z.boolean(),
    canRequestRelease: z.boolean(),
    canApproveRelease: z.boolean(),
  }),
]);

export type PayrollAuditRow = z.infer<typeof auditRow>;

const identity = { organizationId: id, actorId: id };
const cursor = z.strictObject({ periodStart: date, userId: id });
const page = z.strictObject({
  ...identity,
  scope: z.enum(['self', 'team', 'payroll']),
  periodStart: date.nullable(),
  rows: z.array(auditRow).max(100),
  next: cursor.nullable(),
});

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new Error('Payroll audit unavailable');
}

function checked<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  // Zod and transport diagnostics can include the original private payload.
  ensure(result.success);
  return result.data;
}

async function rpc(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    const { data, error } = await client.rpc(name, args);
    ensure(!error);
    return data;
  } catch {
    throw new Error('Payroll audit unavailable');
  }
}

function validateRow(row: PayrollAuditRow, actorId: string, periodStart: string | null) {
  ensure((row.scope === 'self') === (row.userId === actorId));
  ensure(periodStart === null || row.periodStart === periodStart);
  ensure(row.periodStart <= row.periodEnd);
  const days = 1 + (Date.parse(row.periodEnd) - Date.parse(row.periodStart)) / 86400000;
  ensure(days <= 31 && Number(row.workedSeconds) <= days * 86400);
  ensure(Number(row.overtimeSeconds) <= Number(row.workedSeconds));

  if (row.amounts) {
    const a = row.amounts;
    ensure(BigInt(a.grossCents) === BigInt(a.employeeContributionCents) + BigInt(a.withholdingCents) + BigInt(a.netCents));
  }
  if (row.scope === 'self') ensure(Boolean(row.amounts) === Boolean(row.releasedAt));
  if (row.scope !== 'payroll') return;

  const a = row.amounts;
  const deductible = BigInt(a.grossCents) - BigInt(a.taxableCents) - BigInt(a.exemptCents);
  ensure(deductible >= 0n && deductible <= BigInt(a.employeeContributionCents));
  ensure(BigInt(a.employerCostCents) === BigInt(a.grossCents) + BigInt(a.employerContributionCents));

  const unfinished = row.finding === null;
  const pending = row.releaseStatus === 'pending';
  ensure(unfinished === (row.completedAt === null) && unfinished === (row.privateNote === null));
  ensure(unfinished === row.canFinish);
  ensure(pending === (row.requestId !== null) && (!pending || row.finding === 'verified'));
  ensure(!row.canApproveRelease || pending);
  ensure(!row.canRequestRelease || (row.finding === 'verified' && row.releaseStatus === 'unreleased'));
}

/** Results are ordered by period descending, then employee UUID ascending. */
export async function loadPayrollAudits(
  client: SupabaseClient,
  organizationId: string,
  actorId: string,
  periodStart?: string,
): Promise<PayrollAuditRow[]> {
  const org = checked(id, organizationId);
  const actor = checked(id, actorId);
  const period = periodStart === undefined ? null : checked(date, periodStart);
  const rows: PayrollAuditRow[] = [];
  let scope: PayrollAuditRow['scope'] | undefined;
  let next: z.infer<typeof cursor> | null = null;
  do {
    const raw = await rpc(client, 'payroll_audits', {
      p_organization_id: org,
      p_actor_id: actor,
      p_period_start: period,
      p_cursor_period: next?.periodStart ?? null,
      p_cursor_user: next?.userId ?? null,
    });
    const result = checked(page, raw);
    ensure(result.organizationId === org && result.actorId === actor && result.periodStart === period);
    scope ??= result.scope;
    ensure(scope === result.scope);
    for (const row of result.rows) {
      ensure(row.scope === 'self' || row.scope === scope);
      validateRow(row, actor, period);
      const previous = rows[rows.length - 1];
      ensure(
        !previous ||
          row.periodStart < previous.periodStart ||
          (row.periodStart === previous.periodStart && row.userId > previous.userId),
      );
      rows.push(row);
    }
    next = result.next;
    if (next) {
      const last = result.rows[result.rows.length - 1];
      ensure(last && next.userId === last.userId && next.periodStart === last.periodStart);
    }
  } while (next);
  return rows;
}

const receiptKey = { ...identity, ...recordKey };
const receipt = z.discriminatedUnion('status', [
  z.strictObject({ ...receiptKey, status: z.literal('completed') }),
  z.strictObject({ ...receiptKey, status: z.literal('pending'), requestId: id }),
  z.strictObject({ ...receiptKey, status: z.literal('released'), requestId: id }),
]);

type Decision =
  | { status: 'completed'; finding: PayrollAuditFinding; privateNote: string }
  | { status: 'pending' }
  | { status: 'released' };

async function decide(
  client: SupabaseClient,
  organizationId: string,
  actorId: string,
  selected: PayrollAuditRow,
  decision: Decision,
): Promise<void> {
  const org = checked(id, organizationId);
  const actor = checked(id, actorId);
  const row = checked(auditRow, selected);
  ensure(row.scope === 'payroll');
  validateRow(row, actor, row.periodStart);
  const key = {
    p_organization_id: org,
    p_actor_id: actor,
    p_period_start: row.periodStart,
    p_user_id: row.userId,
    p_revision: row.revision,
  };
  let raw: unknown;
  if (decision.status === 'completed') {
    ensure(row.canFinish);
    raw = await rpc(client, 'payroll_audit_finish', {
      ...key,
      p_finding: checked(finding, decision.finding),
      p_private_note: checked(note, decision.privateNote),
    });
  } else if (decision.status === 'pending') {
    ensure(row.canRequestRelease);
    raw = await rpc(client, 'payroll_release_request', key);
  } else {
    ensure(row.canApproveRelease && row.requestId);
    raw = await rpc(client, 'payroll_release_approve', { ...key, p_request_id: row.requestId });
  }
  const response = checked(receipt, raw);
  ensure(response.organizationId === org && response.actorId === actor && response.status === decision.status);
  ensure(response.userId === row.userId && response.periodStart === row.periodStart && response.revision === row.revision);
  if (response.status === 'released') ensure(response.requestId === row.requestId);
}

export function finishPayrollAudit(
  client: SupabaseClient,
  organizationId: string,
  actorId: string,
  row: PayrollAuditRow,
  finding: PayrollAuditFinding,
  privateNote: string,
) {
  return decide(client, organizationId, actorId, row, { status: 'completed', finding, privateNote });
}

export function requestPayrollRelease(client: SupabaseClient, organizationId: string, actorId: string, row: PayrollAuditRow) {
  return decide(client, organizationId, actorId, row, { status: 'pending' });
}

export function approvePayrollRelease(client: SupabaseClient, organizationId: string, actorId: string, row: PayrollAuditRow) {
  return decide(client, organizationId, actorId, row, { status: 'released' });
}
