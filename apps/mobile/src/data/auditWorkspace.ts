import { addDays, timeAuthority, type DateKey, type OrgMember, type UserId } from '@nforce/core';

import type { DirectoryPerson } from './mockApi';
import { payrollAuditFindings, type PayrollAuditFinding, type PayrollAuditRow } from './payrollAudit';
import { ApiError } from './types';

export interface AuditWorkspace {
  payrollAudits(period?: string): Promise<PayrollAuditRow[]>;
  completeAudit(row: PayrollAuditRow, finding: PayrollAuditFinding, privateNote: string): Promise<void>;
  prepareRelease(row: PayrollAuditRow): Promise<void>;
  authorizeRelease(row: PayrollAuditRow): Promise<void>;
}

/** This fixture is never constructed for a server-backed dataset. */
export function createDemoAudits(config: {
  people: readonly DirectoryPerson[];
  members: ReadonlyMap<UserId, OrgMember>;
  actor(): DirectoryPerson;
  start: DateKey;
  now(): Date;
  totals: (p: DirectoryPerson, start: DateKey) => { worked: number; overtime: number };
  audit: (actor: UserId, action: string, detail: string) => void;
}): AuditWorkspace {
  type Payroll = Extract<PayrollAuditRow, { scope: 'payroll' }>;
  const records = new Map<string, { userId: UserId; row: Payroll; maker?: string }>();
  const personal = { grossCents: '3000000', employeeContributionCents: '245000', withholdingCents: '100755', netCents: '2654245' };
  const amounts = {
    ...personal,
    employerContributionCents: '390000',
    employerCostCents: '3390000',
    taxableCents: '2755000',
    exemptCents: '0',
  };
  const now = () => config.now().toISOString();
  const seed = () => {
    if (records.size) return;
    for (const person of config.people) {
      const id = person.id;
      const outstanding = id === 'u_priya';
      const pending = id === 'u_sam';
      const finding = outstanding ? null : id === 'u_diego' ? 'time_discrepancy' : 'verified';
      const time = config.totals(person, config.start);
      const row: Payroll = {
        userId: id,
        name: person.name,
        periodStart: config.start,
        periodEnd: addDays(config.start, 6),
        revision: 1,
        workedSeconds: String(time.worked * 60),
        overtimeSeconds: String(time.overtime * 60),
        scope: 'payroll',
        amounts,
        finding,
        completedAt: outstanding ? null : new Date(addDays(config.start, 7) + 'T08:00:00Z').toISOString(),
        privateNote: outstanding ? null : 'Demo · attendance and payroll totals checked.',
        releaseStatus: pending ? 'pending' : finding === 'verified' ? 'released' : 'unreleased',
        requestId: pending ? 'sample-prepared-release' : null,
        canFinish: outstanding,
        canRequestRelease: false,
        canApproveRelease: pending,
      };
      records.set(id, { row, userId: id, ...(pending ? { maker: 'demo-second-reviewer' } : {}) });
    }
  };
  const denied = () => new ApiError('forbidden', 'This payroll record is unavailable.');
  const get = (target: PayrollAuditRow) => {
    seed();
    const me = config.actor();
    const entry = records.get(target.userId);
    if (
      !entry ||
      me.id === target.userId ||
      me.role !== 'payroll' ||
      !config.members.has(me.id) ||
      !config.members.has(entry.userId) ||
      target.periodStart !== entry.row.periodStart ||
      target.revision !== entry.row.revision
    )
      throw denied();
    return entry;
  };
  return {
    async payrollAudits(period) {
      seed();
      const me = config.actor();
      if (!config.members.has(me.id)) throw denied();
      const visible: PayrollAuditRow[] = [];
      for (const { row: r, userId } of records.values()) {
        if ((period && period !== r.periodStart) || !config.members.has(userId)) continue;
        if (me.role === 'payroll' && me.id !== userId) {
          visible.push({ ...r, amounts: { ...r.amounts } });
          continue;
        }
        if (!r.completedAt || !r.finding) continue;
        const access = timeAuthority(me.id, userId, config.members);
        if (!access) continue;
        const result = {
          userId,
          name: r.name,
          revision: r.revision,
          periodStart: r.periodStart,
          periodEnd: r.periodEnd,
          workedSeconds: r.workedSeconds,
          overtimeSeconds: r.overtimeSeconds,
          completedAt: r.completedAt,
          finding: r.finding,
        };
        if (access.depth === 0)
          visible.push({
            ...result,
            scope: 'self',
            ...(r.releaseStatus === 'released' ? { amounts: { ...personal }, releasedAt: r.completedAt } : {}),
          });
        else visible.push({ ...result, scope: 'team' });
      }
      return visible;
    },
    async completeAudit(target, finding, note) {
      const entry = get(target);
      if (!entry.row.canFinish || !payrollAuditFindings.includes(finding) || note.trim().length < 8 || note.trim().length > 500)
        throw denied();
      entry.row = {
        ...entry.row,
        canFinish: false,
        finding,
        completedAt: now(),
        privateNote: note.trim(),
        canRequestRelease: finding === 'verified',
      };
      config.audit(config.actor().id, 'payroll.audit_completed', entry.userId);
    },
    async prepareRelease(target) {
      const entry = get(target);
      if (!entry.row.canRequestRelease) throw denied();
      entry.maker = config.actor().id;
      entry.row = { ...entry.row, releaseStatus: 'pending', requestId: 'release-' + entry.userId, canRequestRelease: false };
      config.audit(config.actor().id, 'payroll.release_requested', entry.userId);
    },
    async authorizeRelease(target) {
      const entry = get(target);
      if (
        !entry.row.canApproveRelease ||
        !entry.maker ||
        entry.maker === config.actor().id ||
        target.scope !== 'payroll' ||
        target.requestId !== entry.row.requestId
      )
        throw denied();
      entry.row = { ...entry.row, releaseStatus: 'released', requestId: null, canApproveRelease: false };
      config.audit(config.actor().id, 'payroll.released', entry.userId);
    },
  };
}
