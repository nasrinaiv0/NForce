import { type DateKey, type RoleTemplate } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '@/data/mockApi';
import { readPerformance, validReviewPeriod, observedValue, checkReview } from '@/data/performance';

const period = { from: '2026-11-01' as DateKey, to: '2026-11-23' as DateKey };
function scenario() {
  let role: RoleTemplate = 'owner';
  const api = createMockApi({ getPersona: () => role, now: () => new Date('2026-11-23T02:30:00Z'), latencyMs: 0 });
  const as = (r: RoleTemplate) => {
    role = r;
    return api.performance(period);
  };
  return { api, as };
}
describe('goals, reviews and department reporting', () => {
  it('gives reports to their managers, independent sign-off and only final feedback to staff', async () => {
    const { api, as } = scenario();
    const id = await api.reviewChange(
      { action: 'goal', title: 'Care team', departmentId: null, metric: 'hours', target: 90 },
      'new-goal-1',
    );
    const s = await as('supervisor');
    const input = { ...period, action: 'start' as const, userId: 'u_jordan', goalId: id };
    const reviewId = await api.reviewChange(input, 'start-id01');
    expect(await api.reviewChange(input, 'start-id01')).toBe(reviewId);
    expect(s.summary.reduce((sum, m) => sum + m.headcount, 0)).toBe(s.people.length - 1);
    await expect(api.reviewChange({ ...input, userId: s.userId }, 'own-cycle')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.reviewChange(input, 'duplicate-id')).rejects.toMatchObject({ code: 'conflict' });
    const staff = await as('staff');
    expect(staff.rows[0]?.actions).toEqual(['reflect']);
    expect(staff.summary).toEqual([]);
    expect(staff.people).toHaveLength(1);
    await api.reviewChange(
      { action: 'reflect', id: reviewId, version: 0, note: 'I reviewed my completed tasks.' },
      'self-note-1',
    );
    await as('supervisor');
    const draft = { action: 'feedback' as const, id: reviewId, version: 1, score: 4, note: 'Well handled.' };
    await api.reviewChange(draft, 'draft-001');
    await expect(api.reviewChange({ ...draft, score: 5 }, 'draft-001')).rejects.toThrow();
    const staffPending = await as('staff');
    expect(staffPending.rows[0]).toMatchObject({ stage: 'feedback', feedback: null, score: null });
    const bad = { ...staffPending, rows: [{ ...staffPending.rows[0], feedback: draft.note }] };
    expect(() => readPerformance(bad, staff.organizationId, staff.userId, period)).toThrow();
    const operations = await as('operations');
    expect(operations.scope).toBe('organization');
    expect(operations.people).toHaveLength(1);
    expect(operations.rows).toEqual([]);
    const manager = await as('manager');
    expect(manager.rows[0]?.actions).toEqual(['publish', 'return']);
    await api.reviewChange({ action: 'return', id: reviewId, version: 2, note: 'Include examples.' }, 'return-01');
    await expect(api.reviewChange(draft, 'stale-001')).rejects.toMatchObject({ code: 'conflict' });
    await api.reviewChange({ ...draft, version: 3, score: 5, note: 'Strong contribution.' }, 'draft-002');
    const publish = { action: 'publish' as const, id: reviewId, version: 4 };
    await expect(api.reviewChange(publish, 'own-draft')).rejects.toThrow();
    await as('hr');
    await api.reviewChange(publish, 'approved-01');
    await api.reviewChange({ action: 'archive', id }, 'archive-goal');
    const result = await as('staff');
    expect(result.rows[0]).toMatchObject({ feedback: 'Strong contribution.', score: 5, actions: ['acknowledge'] });
    await api.reviewChange({ action: 'acknowledge', id: reviewId, version: 5 }, 'final-001');
    expect((await as('owner')).rows[0]?.stage).toBe('completed');
    await expect(api.reviewChange(input, 'start-id02')).rejects.toThrow();
  });
  it('restricts department objectives and rejects invalid goals, dates and client totals', async () => {
    const { api, as } = scenario();
    const employee = await as('staff');
    const hr = await as('hr');
    const other = hr.departments.find((p) => p.id !== employee.people[0]?.departmentId)!;
    const id = await api.reviewChange(
      { action: 'goal', title: 'Other team only', departmentId: other.id, metric: 'tasks', target: 9 },
      'other-team',
    );
    expect((await as('staff')).goals.find((g) => g.id === id)).toBeUndefined();
    await expect(api.reviewChange({ action: 'archive', id }, 'archive-illegal')).rejects.toThrow();
    await as('owner');
    await expect(
      api.reviewChange({ action: 'start', userId: employee.userId, goalId: id, ...period }, 'wrong-dept'),
    ).rejects.toThrow();
    expect(validReviewPeriod('2025-01-01', '2026-01-02', period.to)).toBe(false);
    expect(validReviewPeriod('2026-11-24', '2026-11-24', period.to)).toBe(false);
    expect(() =>
      checkReview({ action: 'start', userId: 'id', goalId: id, ...period, observed: 12 }, 'receipt-01', period.to),
    ).toThrow();
    expect(() =>
      checkReview(
        { action: 'goal', title: 'Too high', metric: 'completion', target: 110, departmentId: null },
        'receipt-02',
        period.to,
      ),
    ).toThrow();
    const empty = { finished: 0, due: 0, approvedMinutes: 465 };
    expect(observedValue(empty, 'completion')).toBeNull();
    expect(observedValue({ ...empty, finished: 1, due: 3 }, 'completion')).toBe(33.33);
    expect(observedValue(empty, 'hours')).toBe(7.75);
  });
});
