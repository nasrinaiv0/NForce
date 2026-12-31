import type { DateKey } from '@nforce/core';
import { describe, it, expect } from 'vitest';
import { readReconciliation } from '@/data/reconciliation';
const viewer = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  userId: '00000000-0000-4000-8000-000000000002',
  period: '2026-01-26' as DateKey,
};
const batch = {
  start: '2026-02-01',
  payDate: '2026-02-28',
  records: 1,
  replacements: 0,
  holds: 1,
  disputes: 0,
  differences: 0,
  net: '71125',
  debit: '97020',
  credit: '97020',
};
const agencies = ['bir', 'pagibig', 'philhealth', 'sss'].map((agency) => ({
  agency,
  liability: '954020',
  reviewed: '954010',
  outstanding: '10',
  pending: 0,
}));
const report = { month: '2026-02-01', state: 'reviewed', agencies };
const data = { ...viewer, external: false, entries: [batch], reports: [report] };
describe('payroll reconciliation projection', () => {
  it('retains the actual cutoff and exact centavo totals, excludes external confirmation', () => {
    expect(readReconciliation(data, viewer)).toEqual(data);
    const large = '90071992547409999';
    expect(readReconciliation({ ...data, entries: [{ ...batch, debit: large, credit: large }] }, viewer).entries[0]?.debit).toBe(
      large,
    );
  });
  it('rejects invalid scope, stale or duplicated cohorts, unbalanced amounts and implicit provider claims', () => {
    for (const patch of [
      { organizationId: viewer.userId },
      { userId: viewer.organizationId },
      { external: true },
      { bankAccount: 'no' },
      { entries: [batch, batch] },
      { entries: [{ ...batch, start: '2026-02-02' }] },
      { entries: [{ ...batch, credit: '0' }] },
      { entries: [{ ...batch, disputes: 2 }] },
      { entries: [{ ...batch, net: 71125 }] },
      { reports: [] },
      { reports: [report, report] },
      { reports: [{ ...report, state: 'unreviewed' }] },
      { reports: [{ ...report, agencies: [...agencies.slice(0, 3), agencies[0]] }] },
      { reports: [{ ...report, agencies: agencies.map((a) => ({ ...a, reviewed: '954020' })) }] },
    ])
      expect(() => readReconciliation({ ...data, ...patch }, viewer)).toThrow();
  });
});
