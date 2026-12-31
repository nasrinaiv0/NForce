import { type RoleTemplate } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { batchEntry, checkBatch, defaultRouting, readRouting } from '@/data/approvalRouting';
import { createMockApi } from '@/data/mockApi';

function mock() {
  let role: RoleTemplate = 'owner';
  const api = createMockApi({ getPersona: () => role, now: () => new Date('2026-11-23T02:30:00Z'), latencyMs: 0 });
  return {
    api,
    as: (next: RoleTemplate) => {
      role = next;
    },
  };
}
describe('approval rules for ordinary requests', () => {
  it('accepts only typed rules and staggered reminders, with a separate fixed manager policy', () => {
    const config = defaultRouting();
    for (const change of [{ route: 'staff' }, { remind: 0 }, { escalate: 24 }, { escalate: 721 }, { remind: '8' }]) {
      expect(() => readRouting({ ...config, rules: { ...config.rules, leave: { ...config.rules.leave, ...change } } })).toThrow();
    }
    expect(() => readRouting({ ...config, rules: { ...config.rules, time_adjustment: config.rules.leave } })).toThrow();
  });
  it('keeps the rule at submission and previews new routes by kind', async () => {
    const { api, as } = mock();
    const policy = await api.approvalRouting();
    policy.rules.overtime.route = 'sequential';
    policy.rules.leave.route = 'manager';
    await api.saveApprovalRouting(policy);
    await expect(api.saveApprovalRouting(policy)).rejects.toMatchObject({ code: 'conflict' });
    as('staff');
    await expect(api.saveApprovalRouting(policy)).rejects.toMatchObject({ code: 'forbidden' });
    expect((await api.approverPreview('leave')).map((x) => x.level)).toEqual(['manager']);
    expect((await api.approverPreview('overtime')).map((x) => x.level)).toEqual(['supervisor', 'manager']);
    const r = await api.requestOvertime({ date: '2026-11-20', minutes: 30, reason: 'Late coverage' });
    as('owner');
    const changed = await api.approvalRouting();
    changed.rules.overtime.route = 'manager';
    await api.saveApprovalRouting(changed);
    as('manager');
    expect((await api.approvals()).find((row) => row.id === r.id)?.canDecide).toBe(false);
    await expect(api.decide(r.id, 'approve')).rejects.toThrow();
    as('supervisor');
    await api.decide(r.id, 'approve');
    as('manager');
    await api.decide(r.id, 'approve');
    as('staff');
    expect((await api.myRequests()).find((row) => row.id === r.id)?.status).toBe('approved');
    expect((await api.approverPreview('overtime')).map((x) => x.level)).toEqual(['manager']);
  });
  it('uses the assigned step, protects against stale selections and requires a return reason', async () => {
    const { api, as } = mock();
    as('supervisor');
    const actor = (await api.session()).user.id;
    const entries = (await api.approvals()).flatMap((item) => batchEntry(item, actor) ?? []).slice(0, 2);
    expect(entries).toHaveLength(2);
    expect(() => checkBatch([...entries, ...entries], 'approve')).toThrow();
    await expect(api.decideBatch(entries, 'return')).rejects.toThrow();
    as('manager');
    await expect(api.decideBatch(entries, 'approve')).rejects.toThrow();
    as('supervisor');
    await api.decideBatch(entries, 'return', 'Please correct the submitted dates');
    const list = await api.approvals();
    expect(entries.every((x) => list.find((r) => r.id === x.id)?.status === 'returned')).toBe(true);
    await expect(api.decideBatch(entries, 'approve')).rejects.toThrow();
  });
});
