import { checkReadiness, readReadiness } from './payrollReadiness';
import {checkTeamPage,readTeamPage} from './teamHours';
import {readSales,salesInput} from './salesOps';
import {checkReview,readPerformance,validReviewPeriod} from './performance';
import {readReports} from './reportLookup';
import { checkBatch,readRouting } from './approvalRouting';
import { checkPeriod,correctionRanges,hoursConfig,hoursRule,workThresholds,readHourRoster,readLedger,readTags,type Activity } from './hourLedger';
import {liveViews} from './savedViews';
import { batchSchema } from './directoryBatch';
import { structureSchema,structureChange } from './structure';
import { roleCatalogSchema, roleChangeSchema, validateExport } from './roleProfiles';
import { changeSchema, identitySchema, settingsSchema } from './organization';
import { clockSequence } from './clockSequence';
import { clockRecovery } from './clockRecovery';
import { loadPayrollAudits, finishPayrollAudit, requestPayrollRelease, approvePayrollRelease } from './payrollAudit';
import { UserId, addDays, isoWeekday, localDateKey, type DateKey, type Task } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';

import { buildLiveData, fetchLiveRows, toApiError, type LiveData, type LiveRows, type LiveWindow, type Workspace } from './liveDataset';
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
  const interrupted = clockRecovery(org, options.userId);
  const source = options.source ?? 'mobile';
  // Coalesce overlapping reads only. A refetch must see changes made by other sessions.
  const loading = new Map<string, Promise<Loaded>>();
  const localDay = () => localDateKey(now(), workspace.timeZone);
  const monday = (day: DateKey) => addDays(day,1-isoWeekday(day));
  const reportWindow = (weeks=4): LiveWindow => {
    if (!Number.isInteger(weeks) || weeks<1 || weeks>8) throw new ApiError('invalid','Select up to eight weeks.');
    const day=localDay();
    // Both comparison windows and all eight complete trend weeks must fit.
    const comparison=addDays(day,-14*weeks);
    const trend=addDays(monday(day),-56);
    return {from:comparison<trend?comparison:trend,to:addDays(day,-1)};
  };
  const currentWeek = (): LiveWindow => ({from:monday(localDay()),to:localDay()});
  const load = (include: readonly (keyof LiveRows)[], subject?: string, window?: LiveWindow): Promise<Loaded> => {
    const key = JSON.stringify([subject,include,window,localDay()]);
    const current = loading.get(key);
    if (current) return current;
    const request = (async () => {
      const rows = await fetchLiveRows(client, org, localDay(), workspace.timeZone, include, subject, window,
        include.includes('timeInputs')?options.userId:undefined);
      const data = buildLiveData(rows, { workspace, userId: options.userId });
      let adapter: NForceApi | undefined;
      return {
        get engine() {
          adapter ??= createMockApi({ dataset: data.dataset, latencyMs: 0, now, getPersona: () => 'staff' });
          return adapter;
        },
        data,
      };
    })().finally(() => {
      if (loading.get(key) === request) loading.delete(key);
    });
    loading.set(key, request);
    return request;
  };
  const refresh = () => {
    loading.clear();
  };
  const engine = async (include: readonly (keyof LiveRows)[], subject?: string, window?: LiveWindow) => (await load(include, subject, window)).engine;
  const personal = (include: readonly (keyof LiveRows)[]) => engine(include, options.userId);

  const rpc = async <T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await client.rpc(fn, args);
    if (error !== null) throw toApiError(error);
    return data as T;
  };
  /** Run a write; the snapshot always reloads afterwards (also on failure). */
  const write = async <T>(work: (loaded: Loaded) => Promise<T>, include: readonly (keyof LiveRows)[], subject?: string): Promise<T> => {
    const loaded = await load(include, subject);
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
  async function withIdentity(include: readonly (keyof LiveRows)[]) {
    const [snapshot, raw] = await Promise.all([
      load(include), rpc('organization_identity', { p_organization_id: org }),
    ]);
    const identity = identitySchema.parse(raw);
    const api = createMockApi({
      dataset: snapshot.data.dataset, viewerIdentity: identity, latencyMs: 0, now, getPersona: () => 'staff',
    });
    return { api, identity };
  }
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
    }, []);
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

  const tag = async (activity:Activity,key:string,clockInId?:string,policyVersion?:number)=>{
    if(!clockInId||policyVersion===undefined||!Number.isInteger(policyVersion)||policyVersion<0)throw new ApiError('invalid','Refresh the current shift first.');
    await rpc('tag_clock_activity',{p_organization_id:org,p_actor:options.userId,p_activity:activity,p_key:key,p_source:source,p_clock_in:clockInId,p_version:policyVersion});
    refresh();
  };
  return {
    hourRoster:async()=>readHourRoster(await rpc('working_hours_people',{p_organization_id:org,p_actor:options.userId}),org,options.userId),
    workingHoursPage:async p=>{
      checkTeamPage(p,options.userId);
      const raw=await rpc('team_working_hours',{p_organization_id:org,p_actor:options.userId,p_user_ids:p.userIds,p_from:p.from,p_to:p.to});
      return readTeamPage(raw,p,org,options.userId);
    },
    workingHours:async q=>{
      checkPeriod(q);
      return readLedger(await rpc('working_hours',{p_organization_id:org,p_user_id:q.userId,p_from:q.from,p_to:q.to,p_revision:q.revision??null}),q,org,options.userId);
    },
    hoursSettings:async()=>hoursConfig.parse(await rpc('hours_settings',{p_organization_id:org})),
    saveHoursSettings:async (version,rule)=>hoursConfig.parse(await rpc('save_hours_settings',{p_organization_id:org,p_version:version,p_rule:hoursRule.parse(rule)})),
    saveWorkThresholds:async (version,thresholds)=>hoursConfig.parse(await rpc('save_work_thresholds',{p_organization_id:org,p_version:version,p_thresholds:workThresholds.parse(thresholds)})),
    clockActivities:async()=>readTags(await rpc('clock_activities',{p_organization_id:org}),org,options.userId),
    tagActivity:(activity,key,clockInId,policyVersion)=>interrupted.send({type:'activity',activity,key,...(clockInId?{clockInId}:{}),...(policyVersion!==undefined?{policyVersion}:{})},()=>tag(activity,key,clockInId,policyVersion),async()=>undefined),
    // ------------------------------------------------------------ reads
    session: async () => {
      const { api, identity } = await withIdentity([]);
      const session = await api.session();
      return { ...session, identity, organization: { ...session.organization, name: identity.name } };
    },
    ...liveViews(org,rpc),
    directoryBatch: async (version,input)=>{
      const parsed=batchSchema.parse(input);
      const batch=parsed.kind==='invite'?{kind:parsed.kind,rows:parsed.rows.map(({name:_name,...row})=>row)}:parsed;
      const count=await rpc<number>('apply_directory_batch',{p_organization_id:org,p_version:version,p_batch:batch});
      refresh();
      if(!Number.isSafeInteger(count)||count<1||count>100)throw new ApiError('invalid','Invalid import response.');
      return count;
    },
    companyStructure: async () => structureSchema.parse(await rpc('company_structure',{p_organization_id:org})),
    updateStructure: async (version,change) => {
      const result=await rpc('save_company_structure',{p_organization_id:org,p_version:version,p_change:structureChange.parse(change)});
      refresh();
      return structureSchema.parse(result);
    },
    roleCatalog: async () => roleCatalogSchema.parse(await rpc('access_profiles', { p_organization_id: org })),
    updateRoles: async (version,change) => {
      const result = await rpc('save_access_profiles', { p_organization_id:org,p_version:version,p_change:roleChangeSchema.parse(change) });
      refresh();
      return roleCatalogSchema.parse(result);
    },
    authorizeExport: async (area,format,count) => {
      validateExport([],area,format,count);
      await rpc('authorize_table_export', { p_organization_id:org, p_area:area,p_format:format,p_count:count });
    },
    organizationSettings: async () => settingsSchema.parse(await rpc('organization_settings', { p_organization_id: org })),
    updateOrganization: async (version, change) => {
      const value = await rpc('save_organization_settings', {
        p_organization_id: org, p_version: version, p_change: changeSchema.parse(change),
      });
      refresh();
      return settingsSchema.parse(value);
    },
    attendance: async () => (await personal(['timeInputs','holidays','requests','events'])).attendance(),
    shifts: async (from, to) => (await personal(['holidays', 'requests'])).shifts(from, to),
    teamSchedule: async (from, to) => (await engine(['holidays', 'requests'])).teamSchedule(from, to),
    tasks: async (id) => (await engine(['workItems'])).tasks(id),
    balances: async () => (await personal(['balances', 'leaveTypes'])).balances(),
    leaveTypes: async () => (await engine(['leaveTypes'])).leaveTypes(),
    myRequests: async () => (await personal(['requests', 'steps'])).myRequests(),
    previewTimeOff: async (input) => (await personal(['requests', 'holidays', 'balances', 'leaveTypes'])).previewTimeOff(input),
    approvalRouting: async()=>readRouting(await rpc('approval_routing',{p_organization_id:org})),
    saveApprovalRouting:async(raw)=>{
      const policy=readRouting(raw);
      return readRouting(await rpc('save_approval_routing',{p_organization_id:org,p_actor:options.userId,p_version:policy.version,p_rules:policy.rules}));
    },
    decideBatch:async(entries,decision,reason)=>{
      const items=checkBatch(entries,decision,reason);
      const count=await rpc<number>('decide_request_batch',{p_organization_id:org,p_actor:options.userId,
        p_items:items,p_decision:decision,p_reason:reason?.trim()||null});
      refresh();
      if(count!==items.length)throw new ApiError('server_error','Refresh the selected requests.');
    },
    approverPreview:async(kind='leave')=>{
      const [steps,policy]=await Promise.all([(await engine([])).approverPreview(kind),rpc('approval_routing',{p_organization_id:org})]);
      return readRouting(policy).rules[kind].route==='manager' ?
        steps.filter(s=>s.level==='manager').map(s=>({...s,status:'pending' as const})):steps;
    },
    approvals: async () => (await engine(['requests', 'steps'])).approvals(),
    // Use targeted, server-scoped reads. A partial directory cannot establish a reporting chain.
    payrollAudits: (period) => loadPayrollAudits(client, org, options.userId, period),
    completeAudit: (row, finding, note) => finishPayrollAudit(client, org, options.userId, row, finding, note),
    prepareRelease: (row) => requestPayrollRelease(client, org, options.userId, row),
    authorizeRelease: (row) => approvePayrollRelease(client, org, options.userId, row),
    salesWorkspace:async()=>readSales(await rpc('sales_workspace',{p_organization_id:org,p_actor:options.userId}),org,options.userId),
    salesChange:async(input,receipt)=>{
      const id=await rpc('change_sales',{p_organization_id:org,p_actor:options.userId,p_command:salesInput(input,receipt),p_receipt:receipt});
      if(typeof id!=='string'||!id)throw new ApiError('invalid','Invalid sales receipt.');
      refresh();
      return id;
    },
    performance:async(period)=>{
      if(!validReviewPeriod(period.from,period.to,localDateKey(now(),workspace.timeZone)))throw new ApiError('invalid','Choose up to 366 days through today.');
      const data=await rpc('performance_workspace',{p_organization_id:org,p_actor:options.userId,p_from:period.from,p_to:period.to});
      return readPerformance(data,org,options.userId,period);
    },
    reviewChange:async(input,receipt)=>{
      const cmd=checkReview(input,receipt,localDateKey(now(),workspace.timeZone));
      const id=await rpc('change_performance',{p_organization_id:org,p_actor:options.userId,p_command:cmd,p_receipt:receipt});
      if(typeof id!=='string'||!id)throw new ApiError('invalid','Invalid review receipt.');
      return id;
    },
    findReports:async(query)=>{
      const term=query.trim();
      if(term.length<2||term.length>64)return [];
      return readReports(await rpc('find_reports',{p_organization_id:org,p_actor:options.userId,p_query:term}),options.userId);
    },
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
      const id = await rpc(input.ranges?'issue_time_ranges':'issue_time_adjustment', {
        ...(input.ranges?{p_ranges:correctionRanges.parse(input.ranges)}:{}),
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
    timesheet: async (params) => {
      const start=params?.periodStart ?? monday(localDay());
      requireWeek(start);
      const from=params?.periodStart ?? addDays(start,-7);
      return (await engine(['timeInputs','events','holidays','requests','sheets','payrollPeriods'],params?.userId??options.userId,
        {from,to:addDays(start,6),requests:'work-time'})).timesheet(params);
    },
    team: async () => (await engine(['timeInputs','events','holidays','requests'],undefined,currentWeek())).team(),
    teamPulse: async () => (await engine(['timeInputs','events','holidays','requests'],undefined,currentWeek())).teamPulse(),
    attendanceReport: async (params) => (await engine(['timeInputs','events','holidays','requests'],
      params.scope==='me'?options.userId:undefined,{...reportWindow(params.weeks),requests:'approved-time'})).attendanceReport(params),
    executiveReport: async (params) => (await engine(['timeInputs','events','holidays','requests','steps','balances','leaveTypes','sheets'],
      undefined,reportWindow(params?.weeks))).executiveReport(params),
    directory: async () => (await engine([])).directory(),
    employeeUnits,
    profile: async (userId) => {
      const profile = await (await engine(['timeInputs','events','holidays','requests','steps','balances','leaveTypes'], userId,
        {from:addDays(localDay(),-30),to:localDay()})).profile(userId);
      if (!profile.canViewRecord) return profile;
      const record = await rpc('employee_private_record', { p_organization_id: org, p_user_id: userId });
      return withPrivateRecord(profile, record, localDateKey(now(), workspace.timeZone));
    },
    payroll: async (periodStart) => {
      const from=periodStart??addDays(monday(localDay()),-7);
      requireWeek(from);
      return (await engine(['timeInputs','events','requests','sheets','holidays','payrollPeriods'],undefined,
        {from,to:addDays(from,6),requests:'work-time'})).payroll(periodStart);
    },
    payrollReadiness: async (params) => {
      if (workspace.role !== 'payroll') throw new ApiError('forbidden','Review unavailable.');
      checkReadiness(params);
      const result=await rpc('payroll_period_readiness',{p_organization_id:org,p_actor:options.userId,
        p_site:params.site,p_from:params.from,p_to:params.to});
      return readReadiness(result,params,{organizationId:org,actor:options.userId});
    },
    admin: async () => (await engine(['audit','holidays','leaveTypes'])).admin(),
    saveLeavePolicy: async (p) => {
      await rpc('save_leave_policy', {p_organization_id: org, p_key: p.id, p_version: p.version, p_annual_days: p.annualDays,
        p_notice: p.minNoticeDays, p_max_days: p.maxConsecutiveDays, p_half_days: p.allowHalfDays});
      refresh();
    },
    saveHoliday: async (h, prior) => {
      await rpc('save_future_holiday', { p_organization_id: org, p_date: h.date, p_kind: h.kind, p_name: h.name,
        p_expected_name: prior?.name ?? null, p_expected_kind: prior?.kind ?? null });
      refresh();
    },
    saveDeal: async (d) => {
      const id = await rpc<string>('save_crm_deal', { p_organization_id: org, p_id: d.id ?? null, p_version: d.version ?? null,
        p_name: d.name, p_account: d.account, p_stage: d.stage, p_amount_minor: d.amountMinor,
        p_close_date: d.closeDate, p_reason: d.reason ?? null });
      refresh();
      return id;
    },
    dealActivity: (id) => rpc('crm_deal_activity',{p_organization_id: org, p_id: id}),
    deals: async () => (await withIdentity(['deals', 'accounts'])).api.deals(),
    notifications: () => rpc('workforce_inbox', { p_organization_id: org }),
    markNotificationsRead: async (ids) => {
      if (ids.length) await rpc('mark_notifications_read', { p_ids: [...ids] });
    },

    // ------------------------------------------------------------ writes
    pendingClock: interrupted.pending,
    appendClock: interrupted.append,
    resolveClock: (key, mode) => interrupted.resolve(key, mode, async (r) => {
      if(r.queue?.length || (r.clockInId && r.type!=='activity')){
        const result=await rpc<string>('sync_clock_sequence',{p_organization_id:org,p_actor:options.userId,p_source:source,p_actions:clockSequence(r)});
        if(result!=='recorded')throw new ApiError('server_error','Cannot verify clock actions. Retry the sync.');
        refresh();
        return 'recorded';
      }
      if(r.type==='activity'){await tag(r.activity,r.key,r.clockInId,r.policyVersion);return 'recorded'}
      const result = await rpc<import('./types').ClockResolution>('sync_clock_event', {
        p_organization_id: org, p_actor: options.userId, p_type: r.type, p_key: r.key, p_source: source,
      });
      refresh();
      return result;
    }),
    clock: async (type, key, clockInId) => {
      // Avoid a full organization read before a time-sensitive server stamp.
      return interrupted.send({ type, key,...(clockInId&&type!=='clock_in'?{clockInId}:{}) }, async () => {
        await rpc('clock_for_actor', { p_organization_id: org, p_actor: options.userId, p_type: type,
          p_idempotency_key: key, p_source: source });
      }, async () => {
        refresh();
        return (await personal(['timeInputs','holidays','requests','events'])).attendance();
      });
    },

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
        return (await (await personal(['requests', 'steps'])).myRequests()).find((r) => r.id === row.id) ?? draft;
      }, ['requests','holidays','balances','leaveTypes'], options.userId),

    requestOvertime: (input) =>
      write(async ({ engine: e }) => {
        const draft = await e.requestOvertime(input);
        const row = await rpc<{ id: string }>('submit_request', {
          p_organization_id: org,
          p_kind: draft.kind,
          p_payload: draft.payload,
        });
        refresh();
        return (await (await personal(['requests', 'steps'])).myRequests()).find((r) => r.id === row.id) ?? draft;
      }, ['requests','holidays','events','sheets'], options.userId),

    decide: (id, decision, reason) =>
      write(async ({ engine: e }) => {
        await e.decide(id, decision, reason);
        await rpc('decide_request', { p_request_id: id, p_decision: decision, p_reason: reason ?? null });
      }, ['requests','steps','events','sheets','holidays','balances','leaveTypes']),

    timesheetAction: async () => {
      throw new ApiError('forbidden', 'Live timesheet submission is temporarily unavailable pending accounting validation.');
    },

    createEmployee: (input) => saveEmployee(input),
    updateEmployee: (id, patch) => saveEmployee(patch, id),
    publishSchedule: (id, pattern) =>
      write(async ({ engine: e, data }) => {
        if (!(await e.profile(id)).access.canSchedule) throw new ApiError('forbidden', 'Cannot change this schedule.');
        const { start, end, restDays, effectiveFrom, mealStart, mealMinutes } = scheduleForSave(pattern,localDateKey(now(),workspace.timeZone));
        const dated = [effectiveFrom,mealStart,mealMinutes].some(v=>v!==null&&v!==undefined);
        await rpc(dated?'publish_weekly_schedule':'set_member_schedule', {
          ...(dated?{p_effective:effectiveFrom??null,p_meal_start:mealStart??null,p_meal_minutes:mealMinutes??null}:{}),
          p_membership_id: membership(data, id),
          p_shift_start: start,
          p_shift_end: end,
          p_rest_days: restDays,
        });
      }, []),

    offboardEmployee: (id) =>
      write(async ({ engine: e, data }) => {
        await e.offboardEmployee(id);
        await rpc('offboard_member', { p_membership_id: membership(data, id) });
      }, []),

    lockPayroll: async () => {
      throw new ApiError('forbidden', 'Live payroll locking is temporarily unavailable pending accounting validation.');
    },

    moveDeal: async (id, stage, reason) => {
      const { api } = await withIdentity(['deals', 'accounts']);
      const moved = await api.moveDeal(id, stage, reason);
      await rpc('move_deal', { p_deal_id: id, p_stage: stage, p_reason: reason ?? null });
      refresh();
      return moved;
    },
  };
}
