import { UserId, addDays, type RoleTemplate } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { createLiveApi } from '@/data/liveApi';
import { createMockApi } from '@/data/mockApi';

const start = '2026-11-16';
const now = () => new Date('2026-11-24T03:00:00Z');
const worker = UserId('u_jordan');
const issue = {
  userId: worker,
  workDate: start,
  deltaMinutes: 35,
  reason: 'Time on the support line',
  key: 'test-issue-00001',
} as const;

function setup() {
  let persona: RoleTemplate = 'supervisor';
  const app = createMockApi({ now, getPersona: () => persona, latencyMs: 0 });
  return {
    app,
    as: (role: RoleTemplate) => {
      persona = role;
    },
    day: async () => (await app.workforceWeek(start)).find((x) => x.userId === worker)?.days[0],
  };
}

describe('time workspace', () => {
  it('assigns and moves authorized work between reports, without exposing private tasks', async () => {
    const { app, as } = setup();
    const task = await app.createTask({ assigneeId: worker, title: 'File closeout', priority: 'high' });
    expect((await app.tasks(worker)).some((t) => t.id === task.id)).toBe(true);
    const peer = UserId('u_priya');
    await expect(app.reassignTask(task.id, worker, UserId('u_lea'))).rejects.toThrow();
    await app.reassignTask(task.id, worker, peer);
    expect((await app.tasks(worker)).some((t) => t.id === task.id)).toBe(false);
    expect((await app.tasks(peer)).some((t) => t.id === task.id)).toBe(true);
    as('staff');
    await expect(app.tasks(peer)).rejects.toThrow();
    await expect(app.createTask({ assigneeId: peer, title: 'File closeout', priority: 'high' })).rejects.toThrow();
  });

  it('offers a minimal management roster for the active reporting line', async () => {
    const { app, as } = setup();
    const reports = await app.myTeam(start);
    expect(reports).toHaveLength(5);
    const employee = reports.find((x) => x.userId === worker);
    expect(employee?.days).toHaveLength(7);
    expect(employee?.manager).toBe('Maya Santos');
    expect(Object.keys(employee!).sort()).toEqual(['days', 'department', 'depth', 'manager', 'name', 'team', 'title', 'userId']);
    expect(reports.some((x) => x.name === 'Lea Garcia')).toBe(false);
    as('manager');
    expect((await app.myTeam(start)).find((x) => x.userId === worker)?.depth).toBe(2);
    as('executive');
    expect((await app.myTeam(start)).find((x) => x.userId === worker)?.depth).toBe(3);
    as('staff');
    expect(await app.myTeam(start)).toEqual([]);
  });

  it('scopes people through the reporting line and role even for the same department', async () => {
    const { app, as } = setup();
    const rows = await app.workforceWeek(start);
    expect(rows.filter((r) => r.depth > 0)).toHaveLength(5);
    expect(rows.find((r) => r.userId === worker)).toMatchObject({ depth: 1, mode: 'submit' });
    expect(rows.some((r) => r.userId === 'u_lea')).toBe(false);
    await expect(app.issueAdjustment({ ...issue, userId: UserId('u_lea') })).rejects.toMatchObject({ code: 'forbidden' });
    as('manager');
    const reports = await app.workforceWeek(start);
    expect(reports.find((r) => r.userId === worker)).toMatchObject({ depth: 2, mode: 'direct' });
    expect(reports.find((r) => r.userId === 'u_maya')).toMatchObject({ depth: 1, mode: 'direct' });
    for (const role of ['staff', 'executive', 'owner', 'hr', 'operations', 'org_admin'] as const) {
      as(role);
      const own = await app.workforceWeek(start);
      expect(own.map((r) => [r.depth, r.mode])).toEqual([[0, 'view']]);
      await expect(app.issueAdjustment(issue)).rejects.toMatchObject({ code: 'forbidden' });
    }
    as('payroll');
    expect((await app.workforceWeek(start)).every((x) => x.mode === 'view')).toBe(true);
    await expect(app.issueAdjustment(issue)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('holds payroll for proposed and unreconciled changes and updates the manager inbox', async () => {
    const { app, as } = setup();
    const id = await app.issueAdjustment(issue);
    for (const decision of [false, true]) {
      if (decision) {
        as('manager');
        expect((await app.notifications()).some((n) => n.kind === 'approval_needed')).toBe(true);
        await app.decideAdjustment(id, 'approve');
      }
      as('payroll');
      const register = await app.payroll(start);
      expect(register.rows.find((r) => r.userId === worker)?.flags).toContain('time_review');
      expect(register.canLock).toBe(false);
      await expect(app.lockPayroll(start)).rejects.toMatchObject({ code: 'not_ready' });
    }
  });

  it('waits for the Manager, posts a single time delta, and preserves punches', async () => {
    const { app, as, day } = setup();
    const before = await day();
    const beforeSheet = await app.timesheet({ userId: worker, periodStart: start });
    const id = await app.issueAdjustment(issue);
    expect(await app.issueAdjustment(issue)).toBe(id);
    await expect(app.issueAdjustment({ ...issue, deltaMinutes: 17 })).rejects.toThrow();
    await expect(app.issueAdjustment({ ...issue, key: 'test-issue-00002' })).rejects.toThrow();
    expect(await day()).toEqual(before);
    for (const role of ['supervisor', 'executive', 'owner', 'staff', 'payroll'] as const) {
      as(role);
      await expect(app.decideAdjustment(id, 'approve')).rejects.toThrow();
    }
    as('manager');
    expect((await app.adjustments()).find((x) => x.id === id)).toMatchObject({ status: 'pending', canDecide: true, direct: false });
    await app.decideAdjustment(id, 'approve');
    await expect(app.decideAdjustment(id, 'approve')).rejects.toThrow();
    as('staff');
    expect(await day()).toEqual({ ...before, adjustmentMinutes: 35 });
    expect((await app.adjustments()).find((x) => x.id === id)).toMatchObject({
      status: 'approved',
      decidedBy: 'Elena Cruz',
      direct: false,
      canDecide: false,
    });
    expect((await app.timesheet({ periodStart: start })).totals.worked).toEqual(beforeSheet.totals.worked + 35);
  });

  it('allows a Manager to apply a decrease immediately and return a proposal with a reason', async () => {
    const { app, as, day } = setup();
    const id = await app.issueAdjustment(issue);
    as('manager');
    await expect(app.decideAdjustment(id, 'return', ' ')).rejects.toThrow();
    await app.decideAdjustment(id, 'return', 'Check the attendance log');
    expect((await day())?.adjustmentMinutes).toBe(0);
    const direct = await app.issueAdjustment({ ...issue, deltaMinutes: -15, key: 'test-manager-001' });
    expect((await app.adjustments()).find((x) => x.id === direct)).toMatchObject({
      status: 'approved',
      direct: true,
      canDecide: false,
    });
    as('supervisor');
    expect((await day())?.adjustmentMinutes).toBe(-15);
    expect((await app.adjustments()).find((x) => x.id === id)?.decisionReason).toBe('Check the attendance log');
  });

  it('rechecks the reporting relationship when an employee transfers', async () => {
    const { app, as } = setup();
    const id = await app.issueAdjustment(issue);
    as('owner');
    await app.updateEmployee(worker, { managerId: UserId('u_hana') });
    for (const role of ['supervisor', 'manager'] as const) {
      as(role);
      expect((await app.workforceWeek(start)).find((r) => r.userId === worker)).toBeUndefined();
      expect((await app.adjustments()).some((r) => r.id === id)).toBe(false);
      await expect(app.decideAdjustment(id, 'approve')).rejects.toThrow();
      await expect(app.timesheet({ userId: worker, periodStart: start })).rejects.toThrow();
    }
  });

  it('rejects invalid dates, week boundaries, self edits and out-of-range adjustments', async () => {
    const { app, as } = setup();
    as('manager');
    for (const change of [
      { reason: '  ' },
      { reason: 'x'.repeat(501) },
      { workDate: addDays(start, -7) },
      { workDate: addDays(start, 10) },
      { deltaMinutes: 0 },
      { deltaMinutes: 3.5 },
      { deltaMinutes: 1440 },
      { deltaMinutes: -1440 },
      { userId: UserId('u_elena') },
    ])
      await expect(app.issueAdjustment({ ...issue, ...change })).rejects.toThrow();
    await expect(app.workforceWeek(addDays(start, 1))).rejects.toThrow();
  });
});

describe('live workforce transport', () => {
  const org = 'aa000000-0000-4000-8000-000000000001';
  const userId = 'bb000000-0000-4000-8000-000000000001';
  const workspace = { organizationId: org, membershipId: 'm1', name: 'Sample', timeZone: 'Asia/Manila', role: 'manager' as const };
  it('uses the authenticated org RPCs even when the directory would be empty or unavailable', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: userId, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    const live = createLiveApi({ client: { rpc } as unknown as SupabaseClient, workspace, userId, now });
    expect(await live.workforceWeek(start)).toEqual([]);
    expect(await live.adjustments()).toEqual([]);
    expect(await live.issueAdjustment(issue)).toBe(userId);
    await live.decideAdjustment(userId, 'return', 'Wrong date');
    expect(rpc.mock.calls).toEqual([
      ['workforce_week', { p_organization_id: org, p_period_start: start }],
      ['workforce_adjustments', { p_organization_id: org }],
      [
        'issue_time_adjustment',
        {
          p_organization_id: org,
          p_user_id: worker,
          p_delta_minutes: 35,
          p_work_date: start,
          p_reason: issue.reason,
          p_key: issue.key,
        },
      ],
      ['decide_time_adjustment', { p_organization_id: org, p_id: userId, p_approve: false, p_reason: 'Wrong date' }],
    ]);
  });
  it('rejects corrupt weeks and stale data if the transport returns an error', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ userId, days: [] }], error: null })
      .mockResolvedValueOnce({ data: [], error: { code: '42501', message: 'denied' } });
    const live = createLiveApi({ client: { rpc } as unknown as SupabaseClient, workspace, userId, now });
    await expect(live.workforceWeek(start)).rejects.toThrow();
    await expect(live.adjustments()).rejects.toThrow();
  });
});
