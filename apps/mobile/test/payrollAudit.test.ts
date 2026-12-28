import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import {
  approvePayrollRelease,
  finishPayrollAudit,
  loadPayrollAudits,
  payrollAuditFindingLabel,
  payrollAuditFindings,
  requestPayrollRelease,
  type PayrollAuditRow,
} from '@/data/payrollAudit';

const org = 'fb100000-0000-4000-8000-000000000001';
const employee = 'fb000000-0000-4000-8000-000000000002';
const reviewer = 'fb000000-0000-4000-8000-000000000004';
const requestId = 'fb000000-0000-4000-8000-000000000007';
const period = '2026-02-01';
const completedAt = '2026-03-01T04:15:11.002531+00:00';
const privateNote = 'Fictional reconciliation complete';
const target = { userId: employee, periodStart: period, revision: 1 } as const;
const team = {
  ...target,
  name: 'A. Cruz',
  periodEnd: '2026-02-28',
  scope: 'team',
  workedSeconds: '576000',
  overtimeSeconds: '0.000001',
  finding: 'verified',
  completedAt,
} as const;
const self = { ...team, scope: 'self' } as const;
const amounts = {
  grossCents: '3000000',
  employeeContributionCents: '245000',
  withholdingCents: '100755',
  netCents: '2654245',
};
const queued = {
  ...team,
  scope: 'payroll',
  completedAt: null,
  finding: null,
  privateNote: null,
  amounts: {
    ...amounts,
    employerContributionCents: '398000',
    employerCostCents: '3398000',
    exemptCents: '0',
    taxableCents: '2755000',
  },
  releaseStatus: 'unreleased',
  requestId: null,
  canFinish: true,
  canRequestRelease: false,
  canApproveRelease: false,
} as const satisfies PayrollAuditRow;
const verified = {
  ...queued,
  completedAt,
  privateNote,
  finding: 'verified',
  canFinish: false,
  canRequestRelease: true,
} as const satisfies PayrollAuditRow;
const pending = {
  ...verified,
  releaseStatus: 'pending',
  requestId,
  canRequestRelease: false,
  canApproveRelease: true,
} as const satisfies PayrollAuditRow;
const page = (rows: unknown[], actorId = reviewer, scope: PayrollAuditRow['scope'] = 'team') => ({
  organizationId: org,
  actorId,
  scope,
  periodStart: null,
  rows,
  next: null,
});
const receipt = { organizationId: org, actorId: reviewer, ...target };
const identity = { p_organization_id: org, p_actor_id: reviewer };
const key = { ...identity, p_period_start: period, p_user_id: employee, p_revision: 1 };

function transport(...responses: unknown[]) {
  const rpc = vi.fn(async () => ({ data: responses.shift(), error: null }));
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe('payroll audit projection', () => {
  it('loads only the requested period, preserves exact decimal time and allows a payroll queue', async () => {
    const result = { ...page([queued], reviewer, 'payroll'), periodStart: period };
    const { client, rpc } = transport(result);
    await expect(loadPayrollAudits(client, org, reviewer, period)).resolves.toEqual([queued]);
    expect(rpc).toHaveBeenCalledWith('payroll_audits', {
      ...identity,
      p_period_start: period,
      p_cursor_period: null,
      p_cursor_user: null,
    });
  });

  it('follows the last row cursor and rejects a repeated or unrelated cursor', async () => {
    const next = { periodStart: period, userId: employee };
    const first = { ...page([team]), next };
    const earlier = { ...team, periodStart: '2026-01-01', periodEnd: '2026-01-31' };
    const { client, rpc } = transport(first, page([earlier]));
    await expect(loadPayrollAudits(client, org, reviewer)).resolves.toEqual([team, earlier]);
    expect(rpc).toHaveBeenLastCalledWith('payroll_audits', {
      ...identity,
      p_period_start: null,
      p_cursor_period: period,
      p_cursor_user: employee,
    });
    await expect(loadPayrollAudits(transport(first, first).client, org, reviewer)).rejects.toThrow();
    await expect(
      loadPayrollAudits(transport({ ...first, next: { ...next, userId: reviewer } }).client, org, reviewer),
    ).rejects.toThrow();
  });

  it('accepts only completed self results, with personal totals after release', async () => {
    const released = { ...self, amounts, releasedAt: completedAt };
    for (const row of [self, released]) {
      await expect(loadPayrollAudits(transport(page([row], employee, 'self')).client, org, employee)).resolves.toEqual([row]);
    }
    for (const row of [
      { ...self, amounts },
      { ...self, releasedAt: completedAt },
      { ...released, amounts: queued.amounts },
      { ...self, privateNote },
      { ...self, finding: null },
      { ...self, completedAt: null },
      team,
      queued,
    ]) {
      await expect(loadPayrollAudits(transport(page([row], employee, 'payroll')).client, org, employee)).rejects.toThrow();
    }
  });

  it('rejects any extra team information, even nested, empty, or null fields', async () => {
    for (const extra of [
      { amounts },
      { privateNote: null },
      { grossCents: '0' },
      { canFinish: false },
      { evidence: {} },
      { releaseStatus: 'released' },
      { amounts: null },
      { finding: 'gross changed' },
      { completedAt: null },
    ]) {
      await expect(loadPayrollAudits(transport(page([{ ...team, ...extra }])).client, org, reviewer)).rejects.toThrow();
    }
  });

  it('rejects mixed identities, duplicate or ineffective revisions, and mismatched period filters', async () => {
    for (const response of [
      { ...page([team]), organizationId: employee },
      page([team], employee),
      page([self]),
      page([team, { ...team, revision: 2 }]),
      page([{ ...team, revision: 3 }]),
      { ...page([team]), periodStart: period },
      { ...page([team]), note: privateNote },
    ]) {
      await expect(loadPayrollAudits(transport(response).client, org, reviewer)).rejects.toThrow();
    }
    await expect(
      loadPayrollAudits(transport({ ...page([team]), periodStart: '2026-01-01' }).client, org, reviewer, '2026-01-01'),
    ).rejects.toThrow();
  });

  it('discards a partial payroll queue if authorization changes while paging', async () => {
    const first = { ...page([queued], reviewer, 'payroll'), next: { periodStart: period, userId: employee } };
    const earlier = { ...team, periodStart: '2026-01-01', periodEnd: '2026-01-31' };
    await expect(loadPayrollAudits(transport(first, page([earlier])).client, org, reviewer)).rejects.toThrow();
    await expect(loadPayrollAudits(transport(first, page([], reviewer, 'self')).client, org, reviewer)).rejects.toThrow();
    await expect(loadPayrollAudits(transport(page([queued])).client, org, reviewer)).rejects.toThrow();
    await expect(loadPayrollAudits(transport(first, page([], reviewer, 'payroll')).client, org, reviewer)).resolves.toEqual([queued]);
  });

  it('rejects impossible amounts, durations, dates and inconsistent payroll actions', async () => {
    for (const row of [
      { ...queued, amounts: { ...queued.amounts, grossCents: 3000000 } },
      { ...queued, amounts: { ...queued.amounts, netCents: '2654246' } },
      { ...queued, amounts: { ...queued.amounts, employerCostCents: '1' } },
      { ...queued, amounts: { ...queued.amounts, exemptCents: '250000' } },
      { ...queued, workedSeconds: '0' },
      { ...queued, overtimeSeconds: '-1' },
      { ...team, periodEnd: '2026-02-29' },
      { ...team, completedAt: 'March' },
      { ...queued, privateNote },
      { ...verified, finding: 'time_discrepancy' },
      { ...pending, requestId: null },
      { ...pending, canRequestRelease: true },
      { ...pending, releaseStatus: 'released' },
      { ...verified, canFinish: true },
    ]) {
      await expect(loadPayrollAudits(transport(page([row], reviewer, row.scope)).client, org, reviewer)).rejects.toThrow();
    }
  });

  it('provides distinct English, Filipino and Spanish labels for all controlled findings', () => {
    expect(payrollAuditFindings).toHaveLength(4);
    for (const finding of payrollAuditFindings) {
      const labels = (['en', 'fil', 'es'] as const).map((locale) => payrollAuditFindingLabel(finding, locale));
      expect(new Set(labels).size).toBe(3);
      expect(labels.every((label) => label.length > 0 && !label.includes('_'))).toBe(true);
    }
  });
});

describe('payroll audit decisions', () => {
  it('sends only the selected identity and decision inputs, never client-computed amounts', async () => {
    const { client, rpc } = transport(
      { ...receipt, status: 'completed' },
      { ...receipt, status: 'pending', requestId },
      { ...receipt, status: 'released', requestId },
    );
    await finishPayrollAudit(client, org, reviewer, queued, 'verified', '  ' + privateNote + '  ');
    await requestPayrollRelease(client, org, reviewer, verified);
    await approvePayrollRelease(client, org, reviewer, pending);
    expect(rpc.mock.calls).toEqual([
      ['payroll_audit_finish', { ...key, p_finding: 'verified', p_private_note: privateNote }],
      ['payroll_release_request', key],
      ['payroll_release_approve', { ...key, p_request_id: requestId }],
    ]);
  });

  it('blocks self actions, invalid notes, unsupported codes, and unavailable actions before transmission', async () => {
    const { client, rpc } = transport();
    for (const note of [' short  ', ' '.repeat(20), 'a'.repeat(501)]) {
      await expect(finishPayrollAudit(client, org, reviewer, queued, 'verified', note)).rejects.toThrow();
    }
    await expect(finishPayrollAudit(client, org, reviewer, queued, 'paid' as never, privateNote)).rejects.toThrow();
    await expect(finishPayrollAudit(client, org, employee, queued, 'verified', privateNote)).rejects.toThrow();
    await expect(finishPayrollAudit(client, org, reviewer, team, 'verified', privateNote)).rejects.toThrow();
    await expect(requestPayrollRelease(client, org, reviewer, queued)).rejects.toThrow();
    await expect(approvePayrollRelease(client, org, reviewer, { ...pending, canApproveRelease: false })).rejects.toThrow();
    await expect(loadPayrollAudits(client, org, reviewer, '2026-04-31')).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects stale, cross-tenant or malformed receipts, and keeps private error details out of the UI', async () => {
    const success = { ...receipt, status: 'released', requestId };
    for (const bad of [
      { ...success, revision: 2 },
      { ...success, userId: reviewer },
      { ...success, organizationId: reviewer },
      { ...success, actorId: employee },
      { ...success, requestId: employee },
      { ...success, status: 'pending' },
      { ...success, privateNote },
      null,
    ]) {
      await expect(approvePayrollRelease(transport(bad).client, org, reviewer, pending)).rejects.toThrow();
    }
    const client = { rpc: async () => ({ data: success, error: { message: privateNote } }) } as unknown as SupabaseClient;
    await expect(approvePayrollRelease(client, org, reviewer, pending)).rejects.toThrow(/unavailable/i);
    await expect(loadPayrollAudits(client, org, reviewer)).rejects.toThrow(/unavailable/i);
  });
});
