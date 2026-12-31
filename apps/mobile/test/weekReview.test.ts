import { describe, expect, it } from 'vitest';
import { readWeekReview, verifiedWeekAction, weekActionArgs, type WeekReview, type WeekViewer } from '@/data/weekReview';

const userId = 'fab50000-0000-4000-8000-000000000004';
const payrollId = 'fab50000-0000-4000-8000-000000000007';
const v: WeekViewer = {
  organizationId: 'fab50000-0000-4000-8000-000000000001',
  userId: payrollId,
  period: '2024-12-09',
  scope: 'payroll',
};
const self = { ...v, scope: 'self', userId } as const;
function board(): WeekReview {
  return {
    organizationId: v.organizationId,
    period: v.period,
    scope: 'payroll',
    version: 'a'.repeat(64),
    zone: 'Asia/Manila',
    locked: false,
    prepared: false,
    canPrepare: false,
    canLock: false,
    outsideCount: 0,
    rows: [
      {
        userId,
        name: 'Lee',
        state: 'review',
        minutes: 465,
        overtime: null,
        unapprovedSeconds: null,
        canSubmit: false,
        canReturn: false,
        changes: [
          {
            date: v.period,
            state: 'review',
            delta: 0,
            canReview: true,
            added: [{ start: '2024-12-09T13:45:00+00:00', end: '2024-12-09T14:15:00+00:00' }],
            removed: [{ start: '2024-12-09T06:00:00+00:00', end: '2024-12-09T06:30:00+00:00' }],
          },
        ],
      },
    ],
  };
}
describe('week review boundary', () => {
  it('allows exactly one confirmed target and sends no client totals or pay bands', () => {
    const review = readWeekReview(board(), v);
    const action = { operation: 'review', userId, date: v.period } as const;
    expect(weekActionArgs(review, v, action, '  review case 12345  ', 'example-001')).toEqual({
      p_actor: v.userId,
      p_organization_id: v.organizationId,
      p_period_start: v.period,
      p_operation: 'review',
      p_employee: userId,
      p_day: v.period,
      p_version: review.version,
      p_evidence: 'review case 12345',
      p_receipt: 'example-001',
    });
    expect(() => weekActionArgs(review, v, { ...action, date: '2024-12-10' }, 'review case 12345', 'example-002')).toThrow();
    expect(() => weekActionArgs(review, v, action, 'short', 'example-002')).toThrow();
    expect(() => weekActionArgs(review, v, { operation: 'lock' }, 'review case 12345', 'example-002')).toThrow();
    expect(() => verifiedWeekAction({ id: payrollId, operation: 'lock' }, action)).toThrow();
    expect(verifiedWeekAction({ id: payrollId, operation: 'review' }, action)).toEqual({ id: payrollId, operation: 'review' });
  });
  it('rejects monetary values, private evidence, other tenants and stale review metadata', () => {
    const b = board(),
      r = b.rows[0]!;
    for (const value of [
      { ...b, amount: 21000 },
      { ...b, rows: [{ ...r, source: [] }] },
      { ...b, rows: [r, r] },
      { ...b, locked: true },
      { ...b, canPrepare: true },
      { ...b, organizationId: userId },
      { ...b, period: '2024-12-16' },
      { ...b, rows: [{ ...r, changes: [{ ...r.changes[0], date: '2024-12-16' }] }] },
      { ...b, rows: [{ ...r, changes: [{ ...r.changes[0], state: 'pending' }] }] },
    ])
      expect(() => readWeekReview(value, v)).toThrow();
    expect(() => readWeekReview(b, { ...v, userId })).toThrow();
  });
  it('shows self-service submission only for the exact employee and week', () => {
    const b = board(),
      r = b.rows[0]!;
    b.scope = 'self';
    r.state = 'returned';
    r.canSubmit = true;
    r.changes = [];
    expect(() => readWeekReview(b, { ...self, userId: payrollId })).toThrow();
    expect(() => readWeekReview({ ...b, rows: [r, { ...r, userId: payrollId }] }, self)).toThrow();
    expect(weekActionArgs(b, self, { operation: 'submit', userId }, '', 'self-test-1')).toMatchObject({
      p_employee: userId,
      p_evidence: null,
      p_day: null,
    });
    expect(() => weekActionArgs(b, self, { operation: 'submit', userId: payrollId }, '', 'self-test-1')).toThrow();
  });
  it('only locks a prepared, approved review with no out-of-roster time', () => {
    const b = board(),
      r = b.rows[0]!;
    b.prepared = true;
    b.canLock = true;
    r.state = 'approved';
    r.changes = [];
    r.overtime = 0;
    r.unapprovedSeconds = 0;
    expect(weekActionArgs(b, v, { operation: 'lock' }, 'approval 75', 'lock-test-1')).toMatchObject({
      p_operation: 'lock',
      p_employee: null,
    });
    expect(() => readWeekReview({ ...b, outsideCount: 1 }, v)).toThrow();
  });
});
