import { describe, it, expect } from 'vitest';
import type { RoleTemplate, DateKey } from '@nforce/core';
import { createMockApi } from '@/data/mockApi';
import { commissionMinor, decimalMinor, quotaProgress, readSales, salesInput } from '@/data/salesOps';
const plan = {
  action: 'plan' as const,
  id: null,
  name: 'East',
  version: 0,
  userId: 'u_jordan',
  from: '2026-12-01' as DateKey,
  to: '2026-12-31' as DateKey,
  rateBps: 250,
  quotaMinor: 600000000,
};
const setup = () => {
  let role: RoleTemplate = 'owner';
  const api = createMockApi({ getPersona: () => role, latencyMs: 0, now: () => new Date('2026-12-22T02:00:00Z') });
  return {
    api,
    as: (r: RoleTemplate) => {
      role = r;
    },
    grant: (version: number) =>
      api.updateOrganization(version, {
        kind: 'access',
        rule: { scope: 'employee', id: 'u_jordan', sales: 'edit', blocked: [] },
      }),
  };
};
describe('territories and sales credits', () => {
  it('limits existing permissions, freezes win terms and accepts only one reversal', async () => {
    const { api, as, grant } = setup();
    const id = await api.salesChange(plan, 'plan-001');
    expect(await api.salesChange(plan, 'plan-001')).toBe(id);
    const w = await api.salesWorkspace();
    const account = w.accounts.find((a) => a.name === 'Meridian Telecom')!;
    const assign = { action: 'account' as const, id: account.id, version: account.version, planId: id, planVersion: 1 };
    await api.salesChange(assign, 'assignment-1');
    await expect(api.salesChange(assign, 'duplicate')).rejects.toThrow();
    as('staff');
    await expect(api.salesWorkspace()).rejects.toThrow();
    as('owner');
    await grant(0);
    as('staff');
    const sales = await api.salesWorkspace();
    expect(sales.members).toHaveLength(0);
    expect(sales.accounts).toHaveLength(1);
    expect(sales.credits).toHaveLength(0);
    expect(sales.limited).toBe(true);
    const data = await api.deals();
    expect(data.length).toBe(2);
    expect(data.every((d) => d.account === account.name)).toBe(true);
    await expect(api.salesChange(plan, 'plan-002')).rejects.toThrow();
    await expect(api.dealActivity('deal_2')).rejects.toThrow();
    await expect(api.moveDeal('deal_2', 'won')).rejects.toThrow();
    await expect(
      api.saveDeal({ name: 'Hidden', account: 'Outside region', closeDate: '2026-12-26', stage: 'lead', amountMinor: 45 }),
    ).rejects.toThrow();
    await api.moveDeal('deal_1', 'won');
    await expect(api.moveDeal('deal_1', 'won')).rejects.toThrow();
    const credited = await api.salesWorkspace();
    expect(credited.credits).toHaveLength(1);
    expect(credited.credits[0]).toMatchObject({ rateBps: 250, planVersion: 1, userId: 'u_jordan', creditMinor: 12000000 });
    expect(quotaProgress(credited.plans[0]!, credited.credits)).toBe('80.00%');
    as('owner');
    await api.salesChange({ ...plan, id, version: 1, userId: null, rateBps: 300 }, 'plan-002');
    expect((await api.salesWorkspace()).credits[0]?.rateBps).toBe(250);
    as('staff');
    expect(await api.deals()).toEqual([]);
    const history = await api.salesWorkspace();
    expect(history.credits[0]?.dealName).toBeNull();
    expect(() =>
      readSales(
        { ...history, credits: [{ ...history.credits[0], userId: 'someone-else' }] },
        history.organizationId,
        history.userId,
      ),
    ).toThrow();
    as('owner');
    const reverse = { action: 'reverse' as const, id: 'deal_1', reason: 'Customer canceled.' };
    await api.salesChange(reverse, 'reverse-001');
    await expect(api.salesChange(reverse, 'reverse-002')).rejects.toThrow();
    expect(quotaProgress(credited.plans[0]!, (await api.salesWorkspace()).credits)).toBe('0.00%');
    as('staff');
    expect((await api.salesWorkspace()).credits[0]).toMatchObject({ reversed: true, reason: null });
    as('owner');
    await api.salesChange({ action: 'scope', id: 'u_jordan', version: 1, limited: false }, 'release-1');
    as('staff');
    expect((await api.deals()).length).toBeGreaterThan(2);
  });
  it('checks rate bounds and centavos with exact integer arithmetic', () => {
    expect(commissionMinor(10020, 250)).toBe(251);
    expect(commissionMinor(Number.MAX_SAFE_INTEGER, 10000)).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => commissionMinor(2, 10001)).toThrow();
    expect(() => salesInput({ ...plan, rateBps: 10.5 }, 'fraction')).toThrow();
    expect(() => salesInput({ ...plan, from: '2023-01-01' }, 'period-1')).toThrow();
    expect(() => salesInput({ ...plan, creditMinor: 12 }, 'invented')).toThrow();
    expect(decimalMinor('1.25')).toBe(125);
    expect(decimalMinor('0.001')).toBeNaN();
  });
});
