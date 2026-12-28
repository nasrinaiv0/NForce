import type { RoleTemplate } from '@nforce/core';
import { describe, it, expect } from 'vitest';

import { createMockApi } from '@/data/mockApi';

function setup() {
  let role: RoleTemplate = 'supervisor';
  const app = createMockApi({ getPersona: () => role, latencyMs: 0, now: () => new Date('2026-11-24T03:00:00Z') });
  return {
    app,
    as: (r: RoleTemplate) => {
      role = r;
    },
  };
}
describe('completed payroll audits', () => {
  it('shows scoped, completed time and findings without disclosing private notes or pay', async () => {
    const { app, as } = setup();
    const mine = await app.payrollAudits();
    expect(mine.some((r) => r.userId === 'u_jordan' && r.scope === 'team')).toBe(true);
    expect(mine.some((r) => r.userId === 'u_lea')).toBe(false);
    as('manager');
    const reports = await app.payrollAudits();
    expect(reports.some((r) => r.userId === 'u_lea')).toBe(true);
    for (const r of reports.filter((r) => r.scope === 'team')) {
      expect(r.completedAt).toBeTruthy();
      expect(r).not.toHaveProperty('amounts');
      expect(r).not.toHaveProperty('privateNote');
      expect(r.finding).toBeTruthy();
    }
    as('staff');
    const history = await app.payrollAudits();
    expect(history.length).toBeGreaterThan(0);
    expect(history.every((r) => r.scope === 'self' && r.userId === 'u_jordan')).toBe(true);
    expect(history[0]?.amounts).toHaveProperty('netCents');
    expect(history[0]?.amounts).not.toHaveProperty('employerCostCents');
    as('executive');
    expect((await app.payrollAudits()).every((r) => r.scope === 'self')).toBe(true);
  });
  it('publishes findings only on payroll completion and separates personal release from review', async () => {
    const { app, as } = setup();
    as('payroll');
    const pending = (await app.payrollAudits()).find((r) => r.scope === 'payroll' && r.userId === 'u_priya' && r.canFinish)!;
    expect(pending.amounts).toHaveProperty('employerContributionCents');
    as('manager');
    expect(
      (await app.payrollAudits()).find((r) => r.userId === pending.userId && r.periodStart === pending.periodStart),
    ).toBeUndefined();
    await expect(app.completeAudit(pending, 'verified', 'Payroll checked')).rejects.toThrow();
    as('payroll');
    await expect(app.completeAudit(pending, 'verified', ' ')).rejects.toThrow();
    await app.completeAudit(pending, 'verified', 'Payroll checked');
    await expect(app.completeAudit(pending, 'verified', 'New finding')).rejects.toThrow();
    as('supervisor');
    const audited = (await app.payrollAudits()).find((r) => r.userId === pending.userId && r.periodStart === pending.periodStart)!;
    expect(audited.finding).toBe('verified');
    expect(audited).not.toHaveProperty('amounts');
    as('payroll');
    await app.prepareRelease(pending);
    await expect(app.authorizeRelease(pending)).rejects.toThrow();
    const independent = (await app.payrollAudits()).find((r) => r.scope === 'payroll' && r.canApproveRelease)!;
    await app.authorizeRelease(independent);
    await expect(app.authorizeRelease(independent)).rejects.toThrow();
  });
});
