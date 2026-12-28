import type { RoleTemplate } from '@nforce/core';
import { expect, it } from 'vitest';

import { createMockApi } from '@/data/mockApi';

const now = () => new Date('2026-12-28T10:00:00Z');
const newDeal = { name: 'Renewal', account: 'Pilot', stage: 'lead', amountMinor: 999, closeDate: '2027-01-30' } as const;
const date = '2027-02-03';
const holiday = { date, kind: 'special', name: 'Local holiday' } as const;

it('keeps a deal history, rejects stale edits and enforces stage and scope rules', async () => {
  let role: RoleTemplate = 'owner';
  const app = createMockApi({ now, getPersona: () => role, latencyMs: 0 });
  await expect(app.saveDeal({ ...newDeal, amountMinor: 0.25 })).rejects.toThrow();
  const id = await app.saveDeal(newDeal);
  const edit = { ...newDeal, id, version: 1, stage: 'lost' } as const;
  await expect(app.saveDeal(edit)).rejects.toThrow();
  await app.saveDeal({ ...edit, stage: 'qualified' });
  await expect(app.saveDeal({ ...edit, reason: 'Budget' })).rejects.toThrow();
  await app.saveDeal({ ...edit, version: 2, reason: 'Budget' });
  await expect(app.saveDeal({ ...edit, version: 3, stage: 'lead' })).rejects.toThrow();
  role = 'executive';
  expect((await app.dealActivity(id)).map((a) => a.stage)).toEqual(['lost', 'qualified', 'lead']);
  await expect(app.saveDeal(newDeal)).rejects.toThrow();
  role = 'staff';
  await expect(app.dealActivity(id)).rejects.toThrow();
});

it('restricts changes to future holidays and rejects stale calendar updates', async () => {
  let role: RoleTemplate = 'staff';
  const app = createMockApi({ now, getPersona: () => role, latencyMs: 0 });
  await expect(app.saveHoliday(holiday)).rejects.toThrow();
  role = 'org_admin';
  await expect(app.saveHoliday({ ...holiday, date: '2026-12-28' })).rejects.toThrow();
  await app.saveHoliday(holiday);
  await expect(app.saveHoliday(holiday)).rejects.toThrow();
  await app.saveHoliday({ ...holiday, kind: 'regular' }, holiday);
  expect((await app.admin()).holidays.find((h) => h.date === date)?.kind).toBe('regular');
  await expect(app.saveHoliday(holiday, holiday)).rejects.toThrow();
});

it('changes new-hire credits without rewriting existing balances or accepting stale policy edits', async () => {
  let role: RoleTemplate = 'owner';
  const app = createMockApi({ now, getPersona: () => role, latencyMs: 0 });
  const policies = (await app.admin()).policies;
  const existing = await app.balances();
  const vacation = policies.find((p) => p.id === 'vacation')!;
  const updated = { ...vacation, annualDays: 18, minNoticeDays: 5 };
  await app.saveLeavePolicy(updated);
  expect((await app.admin()).policies.find((p) => p.id === 'vacation')).toMatchObject({
    version: 2,
    annualDays: 18,
    minNoticeDays: 5,
  });
  expect(await app.balances()).toEqual(existing);
  await expect(app.saveLeavePolicy(vacation)).rejects.toThrow();
  role = 'staff';
  await expect(app.saveLeavePolicy({ ...updated, version: 2 })).rejects.toThrow();
});
