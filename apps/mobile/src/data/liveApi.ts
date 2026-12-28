import { loadPayrollAudits, finishPayrollAudit, requestPayrollRelease, approvePayrollRelease } from './payrollAudit';
import { UserId, localDateKey, type DateKey, type Task } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';

import { buildLiveData, fetchLiveRows, toApiError, type LiveData, type LiveRows, type Workspace } from './liveDataset';
import { readAdjustments, readTeam, readWeek, requireWeek } from './workforce';
import { createMockApi } from './mockApi';
import { employeeChanges, scheduleForSave, validEmail, withPrivateRecord } from './personnel';
import { ApiError, type EmployeeInput, type EmployeeUnits, type NForceApi } from './types';

/**
 * The live backend: reads are computed from a snapshot of the organization
 * (row-level security limits it to what the signed-in person may see), using
 * the same rules as everywhere else. Every write is first checked against
 * that snapshot, so errors read the same as in the demo, then sent to the
 * database function that enforces it for real; the snapshot then reloads.
 */
export interface LiveApiOptions {
  readonly client: SupabaseClient;
  readonly workspace: Workspace;
  readonly userId: string;
  readonly now?: () => Date;
  /** Where clock events come from (`web` in browsers, `mobile` in the apps). */
  readonly source?: 'web' | 'mobile';
}

interface Loaded {
  readonly engine: NForceApi;
  readonly data: LiveData;
}

export function createLiveApi(options: LiveApiOptions): NForceApi {
  const { client, workspace } = options;
  const now = options.now ?? (() => new Date());
  const org = workspace.organizationId;
  const source = options.source ?? 'mobile';
  // Coalesce overlapping reads only. A refetch must see changes made by other sessions.
  const loading = new Map<string, Promise<Loaded>>();
  const load = (include?: readonly (keyof LiveRows)[]): Promise<Loaded> => {
    const key = include?.join(',') ?? '*';
    const current = loading.get(key);
    if (current) return current;
    const request = (async () => {
      const rows = await fetchLiveRows(client, org, localDateKey(now(), workspace.timeZone) as DateKey, workspace.timeZone, include);
      const data = buildLiveData(rows, { workspace, userId: options.userId });
      const engine = createMockApi({ dataset: data.dataset, latencyMs: 0, now, getPersona: () => 'staff' });
      return { engine, data };
    })().finally(() => {
      if (loading.get(key) === request) loading.delete(key);
    });
    loading.set(key, request);
    return request;
  };
  const refresh = () => {
    loading.clear();
  };
  const engine = async (include?: readonly (keyof LiveRows)[]) => (await load(include)).engine;

  const rpc = async <T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await client.rpc(fn, args);
    if (error !== null) throw toApiError(error);
    return data as T;
  };
  /** Run a write; the snapshot always reloads afterwards (also on failure). */
  const write = async <T>(work: (loaded: Loaded) => Promise<T>, include?: readonly (keyof LiveRows)[]): Promise<T> => {
    const loaded = await load(include);
    try {
      return await work(loaded);
    } finally {
      refresh();
    }
  };
  const membership = (data: LiveData, userId: string) => {
    const id = data.membershipOf.get(userId);
    if (id === undefined) throw new ApiError('not_found', 'That person is not in this organization.');
    return id;
  };
  const employeeUnits = () => rpc<EmployeeUnits>('employee_units', { p_organization_id: org });
  const saveEmployee = (input: Partial<EmployeeInput>, id?: UserId) =>
    write(async ({ data, engine: e }) => {
      const email = input.email?.trim() ?? '';
      if (id === undefined && !validEmail(email)) throw new ApiError('invalid', 'Enter an account email.');
      // Preview permissions without mutating the snapshot shared by other screens.
      const access = id === undefined ? (await e.session()).capabilities : (await e.profile(id)).access;
      if (!('canEdit' in access ? access.canEdit : access.managePeople)) throw new ApiError('forbidden', 'Cannot edit this employee.');
      if (input.role && !access.assignableRoles.includes(input.role)) throw new ApiError('escalation', 'Cannot assign this role.');
      const units = input.department !== undefined || input.teamName !== undefined ? await employeeUnits() : undefined;
      const userId = await rpc<string>('save_employee', {
        p_organization_id: org,
        p_membership_id: id === undefined ? null : membership(data, id),
        p_email: id === undefined ? email : null,
        p_changes: employeeChanges(input, units),
      });
      refresh();
      const saved = await (await engine([])).directory().catch(() => []);
      const entry = saved.find((row) => row.person.id === userId);
      if (!entry) throw new ApiError('saved_refresh_failed', 'Saved. Refresh the directory to see the change.');
      return entry;
    });
  const taskFromRow = (r: {
    id: string;
    title: string;
    status: Task['status'];
    priority: Task['priority'];
    assignee_id: string;
    created_by: string;
    due: string | null;
  }): Task => ({
    id: r.id,
    title: r.title,
    status: r.status,
    priority: r.priority,
    assigneeId: UserId(r.assignee_id),
    createdById: UserId(r.created_by),
    ...(r.due !== null ? { due: r.due as DateKey } : {}),
  });

  return {
    // ------------------------------------------------------------ reads
    session: async () => (await engine([])).session(),
    attendance: async () => (await engine(['holidays', 'requests', 'events'])).attendance(),
    shifts: async (from, to) => (await engine(['holidays', 'requests'])).shifts(from, to),
    teamSchedule: async (from, to) => (await engine(['holidays', 'requests'])).teamSchedule(from, to),
    tasks: async (id) => (await engine(['workItems'])).tasks(id),
    balances: async () => (await engine(['balances', 'leaveTypes'])).balances(),
    leaveTypes: async () => (await engine(['leaveTypes'])).leaveTypes(),
    myRequests: async () => (await engine(['requests', 'steps'])).myRequests(),
    previewTimeOff: async (input) => (await engine(['requests', 'holidays', 'balances', 'leaveTypes'])).previewTimeOff(input),
    approverPreview: async () => (await engine([])).approverPreview(),
    approvals: async () => (await engine(['requests', 'steps'])).approvals(),
    // Use targeted, server-scoped reads. A partial directory cannot establish a reporting chain.
    payrollAudits: (period) => loadPayrollAudits(client, org, options.userId, period),
    completeAudit: (row, finding, note) => finishPayrollAudit(client, org, options.userId, row, finding, note),
    prepareRelease: (row) => requestPayrollRelease(client, org, options.userId, row),
    authorizeRelease: (row) => approvePayrollRelease(client, org, options.userId, row),
    myTeam: async (start) => {
      requireWeek(start);
      return readTeam(await rpc('my_team', { p_organization_id: org, p_period_start: start }), start);
    },
    workforceWeek: async (start) => {
      requireWeek(start);
      return readWeek(await rpc('workforce_week', { p_organization_id: org, p_period_start: start }), start);
    },
    adjustments: async () => readAdjustments(await rpc('workforce_adjustments', { p_organization_id: org })),
    issueAdjustment: async (input) => {
      const id = await rpc('issue_time_adjustment', {
        p_organization_id: org,
        p_user_id: input.userId,
        p_work_date: input.workDate,
        p_delta_minutes: input.deltaMinutes,
        p_reason: input.reason.trim(),
        p_key: input.key,
      });
      refresh();
      if (typeof id !== 'string' || !id) throw new ApiError('invalid', 'Check the adjustment history before retrying.');
      return id;
    },
    decideAdjustment: async (id, decision, reason) => {
      await rpc('decide_time_adjustment', {
        p_organization_id: org,
        p_id: id,
        p_approve: decision === 'approve',
        p_reason: reason?.trim() || null,
      });
      refresh();
    },
    timesheet: async (params) => (await engine()).timesheet(params),
    team: async () => (await engine()).team(),
    teamPulse: async () => (await engine()).teamPulse(),
    attendanceReport: async (params) => (await engine()).attendanceReport(params),
    executiveReport: async (params) => (await engine()).executiveReport(params),
    directory: async () => (await engine([])).directory(),
    employeeUnits,
    profile: async (userId) => {
      const profile = await (await engine()).profile(userId);
      if (!profile.canViewRecord) return profile;
      const record = await rpc('employee_private_record', { p_organization_id: org, p_user_id: userId });
      return withPrivateRecord(profile, record, localDateKey(now(), workspace.timeZone));
    },
    payroll: async (periodStart) => (await engine()).payroll(periodStart),
    admin: async () => (await engine(['audit'])).admin(),
    deals: async () => (await engine(['deals', 'accounts'])).deals(),
    notifications: () => rpc('workforce_inbox', { p_organization_id: org }),
    markNotificationsRead: async (ids) => {
      if (ids.length) await rpc('mark_notifications_read', { p_ids: [...ids] });
    },

    // ------------------------------------------------------------ writes
    clock: (type, idempotencyKey) =>
      write(
        async ({ engine: e }) => {
          await e.clock(type, idempotencyKey);
          await rpc('record_attendance_event', {
            p_organization_id: org,
            p_type: type,
            p_idempotency_key: idempotencyKey,
            p_source: source,
          });
          refresh();
          return (await engine(['holidays', 'requests', 'events'])).attendance();
        },
        ['holidays', 'requests', 'events'],
      ),

    createTask: (input) =>
      write(
        async ({ engine: e }) => {
          await e.createTask(input);
          const row = await rpc<Parameters<typeof taskFromRow>[0]>('create_work_item', {
            p_organization_id: org,
            p_title: input.title.trim(),
            p_priority: input.priority,
            p_due: input.due ?? null,
            ...(input.assigneeId ? { p_assignee: input.assigneeId } : {}),
          });
          return taskFromRow(row);
        },
        ['workItems'],
      ),

    reassignTask: async (id, from, to) => {
      const task = await rpc<Parameters<typeof taskFromRow>[0]>('reassign_work_item', {
        p_organization_id: org,
        p_id: id,
        p_from: from,
        p_to: to,
      });
      refresh();
      return taskFromRow(task);
    },

    setTaskDone: (id, done) =>
      write(
        async () =>
          taskFromRow(
            await rpc<Parameters<typeof taskFromRow>[0]>('set_work_item_status', { p_id: id, p_status: done ? 'done' : 'todo' }),
          ),
        ['workItems'],
      ),

    requestClockOut: async (input) => {
      await rpc('submit_request', {
        p_organization_id: org,
        p_kind: 'correction',
        p_payload: { kind: 'correction', date: input.date, requestedAt: input.requestedAt, note: input.note.trim() },
      });
      refresh();
    },

    requestTimeOff: (input) =>
      write(async ({ engine: e }) => {
        const draft = await e.requestTimeOff(input);
        const row = await rpc<{ id: string }>('submit_request', {
          p_organization_id: org,
          p_kind: draft.kind,
          p_payload: draft.payload,
        });
        refresh();
        return (await (await engine(['requests', 'steps'])).myRequests()).find((r) => r.id === row.id) ?? draft;
      }),

    requestOvertime: (input) =>
      write(async ({ engine: e }) => {
        const draft = await e.requestOvertime(input);
        const row = await rpc<{ id: string }>('submit_request', {
          p_organization_id: org,
          p_kind: draft.kind,
          p_payload: draft.payload,
        });
        refresh();
        return (await (await engine(['requests', 'steps'])).myRequests()).find((r) => r.id === row.id) ?? draft;
      }),

    decide: (id, decision, reason) =>
      write(async ({ engine: e }) => {
        await e.decide(id, decision, reason);
        await rpc('decide_request', { p_request_id: id, p_decision: decision, p_reason: reason ?? null });
      }),

    timesheetAction: async () => {
      throw new ApiError('forbidden', 'Live timesheet submission is temporarily unavailable pending accounting validation.');
    },

    createEmployee: (input) => saveEmployee(input),
    updateEmployee: (id, patch) => saveEmployee(patch, id),
    publishSchedule: (id, pattern) =>
      write(async ({ engine: e, data }) => {
        if (!(await e.profile(id)).access.canSchedule) throw new ApiError('forbidden', 'Cannot change this schedule.');
        const { start, end, restDays } = scheduleForSave(pattern);
        await rpc('set_member_schedule', {
          p_membership_id: membership(data, id),
          p_shift_start: start,
          p_shift_end: end,
          p_rest_days: restDays,
        });
      }),

    offboardEmployee: (id) =>
      write(async ({ engine: e, data }) => {
        await e.offboardEmployee(id);
        await rpc('offboard_member', { p_membership_id: membership(data, id) });
      }),

    lockPayroll: async () => {
      throw new ApiError('forbidden', 'Live payroll locking is temporarily unavailable pending accounting validation.');
    },

    moveDeal: (id, stage, reason) =>
      write(async ({ engine: e }) => {
        const moved = await e.moveDeal(id, stage, reason);
        await rpc('move_deal', { p_deal_id: id, p_stage: stage, p_reason: reason ?? null });
        return moved;
      }),
  };
}
