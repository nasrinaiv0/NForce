import { UserId } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';

import { defaultHoursRule } from '@/data/hourLedger';
import { createLiveApi } from '@/data/liveApi';
import { buildLiveData, fetchLiveRows, toApiError, type DirectoryRow, type LiveRows, type Workspace } from '@/data/liveDataset';
import { ApiError } from '@/data/types';

/**
 * The live backend against a simulated Supabase client: rows in, the same
 * screens out, and every write sent to the right database function with the
 * right arguments. (End-to-end checks against the real project run once the
 * project is reachable.)
 */
const ORG = 'b1000000-0000-0000-0000-000000000001';
const NOW = new Date('2026-11-24T03:00:00Z'); // Tue 11:00 in Manila
const U = (n: number) => `a0000000-0000-0000-0000-00000000000${n}`;
const M = (n: number) => `c0000000-0000-0000-0000-00000000000${n}`;
const workspace: Workspace = {
  organizationId: ORG,
  name: 'Bayside Logistics',
  timeZone: 'Asia/Manila',
  membershipId: M(1),
  role: 'owner',
};

const person = (n: number, name: string, role: string, boss: number | null, extra: Partial<DirectoryRow> = {}): DirectoryRow => ({
  user_id: U(n),
  membership_id: M(n),
  display_name: name,
  job_title: `${role} title`,
  location: 'Cebu Port',
  status: 'active',
  department_id: 'd1',
  department_name: 'Operations',
  team_id: null,
  team_name: null,
  reports_to_user: boss === null ? null : U(boss),
  role_key: role,
  shift_start: '09:00:00',
  shift_end: '18:00:00',
  rest_days: [6, 7],
  ...extra,
});

function rows(): LiveRows {
  return {
    directory: [
      person(1, 'Ana Reyes', 'owner', null),
      person(2, 'Ben Cruz', 'manager', 1),
      person(3, 'Cy Tan', 'supervisor', 2),
      person(4, 'Dee Lim', 'staff', 3, { shift_start: '22:00:00', shift_end: '07:00:00' }),
      person(5, 'Eve Santos', 'staff', 3, { status: 'ended' }),
    ],
    events: [
      {
        id: 'e1',
        user_id: U(4),
        type: 'clock_in',
        occurred_at: '2026-11-23T14:02:00+00:00',
        source: 'mobile',
        idempotency_key: 'k-00000001',
        note: null,
      },
      {
        id: 'e2',
        user_id: U(4),
        type: 'clock_out',
        occurred_at: '2026-11-23T23:01:00+00:00',
        source: 'mobile',
        idempotency_key: 'k-00000002',
        note: null,
      },
    ],
    requests: [
      {
        id: 'r1',
        requester_id: U(4),
        kind: 'leave',
        payload: { kind: 'leave', leaveTypeId: 'vacation', leaveType: 'Vacation', start: '2026-12-14', end: '2026-12-15', days: 2 },
        status: 'pending',
        created_at: '2026-11-22T01:00:00Z',
      },
    ],
    steps: [
      {
        request_id: 'r1',
        position: 2,
        level: 'manager',
        approver_id: U(2),
        status: 'waiting',
        decided_by: null,
        decided_at: null,
        reason: null,
      },
      {
        request_id: 'r1',
        position: 1,
        level: 'supervisor',
        approver_id: U(3),
        status: 'pending',
        decided_by: null,
        decided_at: null,
        reason: null,
      },
    ],
    sheets: [{ user_id: U(4), period_start: '2026-11-16', status: 'approved', version: 3 }],
    balances: [
      { user_id: U(4), leave_type: 'sick', available_days: '7.00', entitled_days: '7.00' },
      { user_id: U(4), leave_type: 'vacation', available_days: '13.50', entitled_days: '15.00' },
    ],
    leaveTypes: [
      { key: 'sick', name: 'Sick leave', allow_half_days: true, min_notice_days: 0, max_consecutive_days: 10 },
      { key: 'vacation', name: 'Vacation', allow_half_days: true, min_notice_days: 3, max_consecutive_days: 15 },
    ],
    holidays: [{ date: '2026-11-30', kind: 'regular', name: 'Bonifacio Day' }],
    workItems: [
      { id: 'w1', assignee_id: U(4), created_by: U(3), title: 'Load truck 12', status: 'todo', priority: 'high', due: '2026-11-24' },
    ],
    payrollPeriods: [{ period_start: '2026-11-09' }],
    deals: [
      {
        id: 'deal1',
        account_id: 'acc1',
        name: 'Port renewal',
        stage: 'proposal',
        amount_minor: '120000000',
        currency: 'PHP',
        owner_id: U(1),
        close_date: '2026-12-20',
      },
    ],
    accounts: [{ id: 'acc1', name: 'Harbor Freight' }],
    audit: [
      {
        id: 7,
        actor_id: U(1),
        action: 'member.added',
        entity: 'membership',
        data: { role: 'staff' },
        occurred_at: '2026-11-20T00:00:00Z',
      },
    ],
  };
}

describe('mapping database rows', () => {
  const live = buildLiveData(rows(), { workspace, userId: U(4) });
  const ds = live.dataset;

  it('maps people, night shifts, reporting lines and departures', () => {
    const dee = ds.people.find((p) => p.id === U(4));
    expect(dee).toMatchObject({
      name: 'Dee Lim',
      initials: 'DL',
      role: 'staff',
      managerId: U(3),
      shift: { start: [22, 0], end: [7, 0], night: true },
    });
    expect(ds.people.find((p) => p.id === U(2))?.shift.night).toBeUndefined();
    expect(ds.offboarded).toEqual([U(5)]);
    expect(ds.departments.d1).toBe('Operations');
    expect(live.membershipOf.get(U(3))).toBe(M(3));
    expect(live.departmentIdOf.get('Operations')).toBe('d1');
  });

  it('orders approval steps, converts numbers and keeps leave types in order', () => {
    expect(ds.requests[0]?.state.steps.map((s) => `${s.level}:${s.status}`)).toEqual(['supervisor:pending', 'manager:waiting']);
    expect(ds.balances[U(4)]?.map((b) => [b.leaveTypeId, b.available, b.entitled])).toEqual([
      ['sick', 7, 7],
      ['vacation', 13.5, 15],
    ]);
    expect(ds.deals[0]).toMatchObject({ account: 'Harbor Freight', ownerName: 'Ana Reyes', amountMinor: 120000000 });
    expect(ds.holidays['2026-11-30']?.name).toBe('Bonifacio Day');
    expect(ds.audit[0]?.detail).toBe('membership · staff');
  });
});

describe('database errors', () => {
  it('uses the code before the colon and keeps the explanation', () => {
    const e = toApiError({ code: '42501', message: 'self_approval: you cannot decide your own request' });
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code: 'self_approval', message: 'You cannot decide your own request' });
  });
  it('maps bare SQL states to app codes', () => {
    expect(toApiError({ code: '42501', message: 'forbidden' })).toMatchObject({
      code: 'forbidden',
      message: "You don't have access to do that.",
    });
    expect(toApiError({ code: '22023', message: 'invalid manager: choose an active member of this organization' })).toMatchObject({
      code: 'invalid',
    });
    expect(toApiError({ code: '23514', message: 'reporting line would contain a cycle' })).toMatchObject({ code: 'invalid' });
  });
});

// ------------------------------------------------------------------ simulated client

type Row = Record<string, unknown>;
interface RpcResult {
  data?: unknown;
  error?: { code: string; message: string };
}

function fakeClient(state: LiveRows, rpcs: Record<string, (args: Row) => RpcResult> = {}) {
  const calls: { fn: string; args: Row }[] = [];
  const reads:string[]=[];
  const windows:Record<string,string[]>={};
  const tables: Record<string, readonly unknown[]> = {
    attendance_events: state.events,
    approval_requests: state.requests,
    approval_steps: state.steps,
    timesheets: state.sheets,
    leave_balances: state.balances,
    leave_types: state.leaveTypes,
    holidays: state.holidays,
    work_items: state.workItems,
    payroll_periods: state.payrollPeriods,
    crm_deals: state.deals,
    crm_accounts: state.accounts,
    audit_events: state.audit,
  };
  const query = (all: readonly unknown[],table='directory') => {
    reads.push(table);
    const record=(v:string)=>{(windows[table]??=[]).push(v)};
    let rows = [...all] as Row[];
    const result = () => ({ data: rows, error: null });
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => (record(col+'='+String(v)),(rows = rows.filter((r) => !(col in r) || r[col] === v)), q),
      lt: (col: string, v: string) => (record(col+'<'+v),(rows = rows.filter((r) => !(col in r) || String(r[col]) < v)),q),
      in: (col: string, vs:string[]) => ((rows = rows.filter((r) => !(col in r) || vs.includes(String(r[col])))),q),
      gte: (col: string, v: string) => (record(col+'>='+v),(rows = rows.filter((r) => !(col in r) || String(r[col]) >= v)), q),
      or: (expr:string,options?:{referencedTable:string}) => {
        const from = expr.split('status.eq.pending,created_at.gte.')[1];
        if (!from) throw new Error('Missing inbox condition');
        rows = rows.filter(r=>{
          const parent = options?.referencedTable==='approval_requests' ? state.requests.find(v=>v.id===r.request_id) : r;
          return parent && (parent.status==='pending'||String(parent.created_at)>=from);
        });
        return q;
      },
      order: () => q,
      limit: (n: number) => ((rows = rows.slice(0, n)), q),
      range: (a: number, b: number) => Promise.resolve({ data: rows.slice(a, b + 1), error: null }),
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad),
    };
    return q;
  };
  const client = {
    from: (t: string) => query(tables[t] ?? [],t),
    rpc: (fn: string, args: Row = {}) => {
      if (fn === 'schedule_directory') return query(state.directory);
      if (fn === 'report_time_inputs') {
        const ret=rpcs[fn]?.(args)??{data:[]};
        if(ret.error)return {order(){return this},range:()=>Promise.resolve({data:null,error:ret.error})};
        return query(ret.data as readonly unknown[],'report_time_inputs');
      }
      calls.push({ fn, args });
      const r = rpcs[fn]?.(args) ?? (fn === 'organization_identity' ? { data: { name: workspace.name, color: 'navy', logo: '', blocked: [] } } : {});
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
    },
  };
  return { client: client as unknown as SupabaseClient, calls,reads,windows };
}

const make = (userId: string, rpcs?: Record<string, (args: Row) => RpcResult>) => {
  const state = rows();
  const { client, calls } = fakeClient(state, rpcs);
  const api = createLiveApi({ client, workspace, userId, now: () => NOW, source: 'web' });
  return { api, calls, state };
};

describe('live backend', () => {
  it('uses an approved midnight interval, the published assignment and local thresholds on every reporting surface', async () => {
    const state=rows();
    const start=state.events[0]!.occurred_at, end=state.events[1]!.occurred_at;
    const gap={start:'2026-11-23T15:45:00Z',end:'2026-11-23T16:15:00Z'};
    const events:LiveRows['events']=[state.events[0]!,
      {...state.events[0]!,type:'break_start',id:'e3',idempotency_key:'pause-003',occurred_at:gap.start},
      {...state.events[0]!,type:'break_end',id:'e4',idempotency_key:'resume-004',occurred_at:gap.end},
      state.events[1]!];
    const approved={
      date:'2026-11-23',open:false,locked:false,pending:false,tags:[],tagsKnown:false,approvedOT:0,
      rule:{...defaultHoursRule(),regular:450},
      schedule:{source:'planner',rest:false,holiday:null,leave:'none',unpaid:0,pto:0,start:'2026-11-23T13:45:00Z',end:'2026-11-23T22:45:00Z'},
      work:[{start,end:gap.start},{start:gap.end,end}], adjustments:[{minutes:30,ranges:[gap]}],
    };
    const {client}=fakeClient({...state,events},{report_time_inputs:(args)=>({data:[{
      actor_id:args.p_actor,organization_id:args.p_organization_id,user_id:U(4),work_date:approved.date,
      zone:workspace.timeZone,sampled_at:NOW.toISOString(),evidence:approved,
    }]})});
    const me=createLiveApi({client,workspace,userId:U(4),now:()=>NOW});
    const manager=createLiveApi({client,workspace,userId:U(2),now:()=>NOW});
    const expected={workedMinutes:539,overtimeMinutes:89,nightMinutes:478,lateMinutes:17};
    expect((await me.attendanceReport({scope:'me'})).metrics).toMatchObject(expected);
    expect((await me.timesheet()).totals).toMatchObject({worked:539,overtime:89,night:478});
    expect((await manager.attendanceReport({scope:'team'})).people.find(i=>i.person.id===U(4))?.metrics).toMatchObject(expected);
    expect((await manager.team()).find(i=>i.person.id===U(4))).toMatchObject({weekMinutes:539,weekOvertimeMinutes:89,weekNightMinutes:478});
    expect((await manager.profile(UserId(U(4)))).attendance?.metrics).toMatchObject(expected);
    expect((await me.attendance()).weekWorkedMinutes).toBe(539);
  });

  it('fails whole reports on unavailable, duplicate or mismatched scope evidence',async()=>{
    const policy={organization_id:ORG,actor_id:U(4),user_id:null,work_date:'2026-11-23',zone:workspace.timeZone,
      sampled_at:NOW.toISOString(),evidence:defaultHoursRule()};
    for(const ret of [
      {error:{code:'42501',message:'forbidden'}},{data:[policy,policy]},{data:[{...policy,actor_id:U(1)}]},
      {data:[{...policy,organization_id:'another'}]},{data:[{...policy,user_id:U(3)}]},
      {data:[{...policy,work_date:'2025-11-23'}]},{data:[{...policy,amount:1}]}
    ]) {
      const {api}=make(U(4),{report_time_inputs:()=>ret});
      await expect(api.attendanceReport({scope:'me'})).rejects.toBeInstanceOf(ApiError);
    }
    const {api}=make(U(4),{report_time_inputs:()=>({data:[{...policy,evidence:{...defaultHoursRule(),regular:420}}]})});
    expect((await api.attendanceReport({scope:'me'})).metrics.overtimeMinutes).toBe(119);
  });

  it('keeps old pending requests and their named reviewers in both inboxes',async()=>{
    const original=rows();
    const state={...original,requests:original.requests.map(r=>({...r,created_at:'2024-01-01T00:00:00Z'}))};
    const {client}=fakeClient(state);
    const lead=createLiveApi({client,workspace,userId:U(3),now:()=>NOW});
    const me=createLiveApi({client,workspace,userId:U(4),now:()=>NOW});
    expect(await lead.approvals()).toMatchObject([{id:'r1',canDecide:true}]);
    expect(await me.myRequests()).toMatchObject([{id:'r1',status:'pending'}]);
  });
  it('fetches only attendance inputs and the requested person for a personal report and weekly sheet',async()=>{
    const {client,reads,windows}=fakeClient(rows());
    const api=createLiveApi({client,workspace,userId:U(4),now:()=>NOW});
    await api.attendanceReport({scope:'me',weeks:4});
    expect(reads.sort()).toEqual(['approval_requests','attendance_events','directory','holidays','report_time_inputs']);
    for (const table of ['approval_requests','attendance_events'])
      expect(windows[table]).toContain((table==='approval_requests'?'requester_id':'user_id')+'='+U(4));
    reads.length=0;
    await api.timesheet({periodStart:'2026-11-23'});
    expect(reads.sort()).toEqual(['approval_requests','attendance_events','directory','holidays','payroll_periods','report_time_inputs','timesheets']);
    expect(windows['timesheets']).toEqual(expect.arrayContaining(['user_id='+U(4),'period_start>=2026-11-23','period_start<2026-11-30']));
    expect(windows['attendance_events']).toEqual(expect.arrayContaining(['occurred_at>=2026-11-20T16:00:00.000Z','occurred_at<2026-12-01T16:00:00.000Z']));
    await expect(api.attendanceReport({scope:'me',weeks:999})).rejects.toMatchObject({code:'invalid'});
  });
  it('does not fetch unrelated payroll, CRM, requests or audit history to transfer an employee',async()=>{
    const {client,reads}=fakeClient(rows(),{save_employee:()=>({data:U(4)})});
    const api=createLiveApi({client,workspace,userId:U(1),now:()=>NOW});
    await api.updateEmployee(UserId(U(4)),{title:'Dispatch'});
    expect(reads).toEqual(['directory','directory']);
  });
  it('reads to the exact total even when the server enforces a smaller page limit, and rejects a changing total',async()=>{
    const all=rows().directory;
    const pages:number[]=[];
    let drift=0;
    const client={rpc:()=>({order:()=>({range:(a:number,b:number)=>{
      pages.push(a);
      return Promise.resolve({data:all.slice(a,Math.min(a+2,b+1)),count:all.length+(a?drift:0),error:null});
    }})})} as unknown as SupabaseClient;
    expect((await fetchLiveRows(client,ORG,'2026-11-24','Asia/Manila',[])).directory).toHaveLength(5);
    expect(pages).toEqual([0,2,4]);
    drift=1;
    await expect(fetchLiveRows(client,ORG,'2026-11-24','Asia/Manila',[])).rejects.toMatchObject({code:'conflict'});
  });
  it('limits personal and selected employee reads before pagination', async () => {
    const {client}=fakeClient(rows());
    const own=await fetchLiveRows(client, ORG, '2026-11-24','Asia/Manila',['events','requests','balances'],U(3));
    expect(own.events).toHaveLength(0);
    expect(own.requests.every(r=>r.requester_id===U(3))).toBe(true);
    expect(own.balances.every(b=>b.user_id===U(3))).toBe(true);
    const report=await fetchLiveRows(client, ORG, '2026-11-24','Asia/Manila',['events'],U(4));
    expect(report.events).toHaveLength(2);
    expect(report.directory).toHaveLength(5);
  });

  it('loads the live calendar, preserves system attribution and forwards versioned edits',async()=>{
    const state=rows();
    const {client,calls}=fakeClient({...state,audit:[{id:1,actor_id:null,action:'sync',entity:'calendar',data:{},occurred_at:NOW.toISOString()}]},{
      save_crm_deal:()=>({data:'saved-id'}),
    });
    const api=createLiveApi({client,workspace,userId:U(1),now:()=>NOW});
    const admin=await api.admin();
    expect(admin.audit[0]?.actor.name).toBe('System');
    expect(admin.holidays[0]?.name).toBe('Bonifacio Day');
    await api.saveLeavePolicy({...admin.policies[0]!,minNoticeDays:3});
    await api.saveHoliday({date:'2027-04-01',kind:'special',name:'Observance'});
    expect(await api.saveDeal({name:'Test',account:'Example',amountMinor:105,closeDate:'2027-01-01',stage:'qualified',id:'current',version:4})).toBe('saved-id');
    expect(calls).toMatchObject([
      {fn:'save_leave_policy',args:{p_organization_id:ORG,p_notice:3,p_version:1}},
      {fn:'save_future_holiday',args:{p_organization_id:ORG,p_date:'2027-04-01',p_expected_name:null}},
      {fn:'save_crm_deal',args:{p_organization_id:ORG,p_version:4,p_amount_minor:105}},
    ]);
  });

  it('refreshes concurrent edits on a second read', async () => {
    const { api, state } = make(U(4));
    expect((await api.tasks())[0]?.status).toBe('todo');
    Object.assign(state.workItems[0]!, { status: 'done' });
    expect((await api.tasks())[0]?.status).toBe('done');
  });
  it('reads durable notifications and persists read receipts across sessions', async () => {
    const id = U(7);
    let read = false;
    const { client } = fakeClient(rows(), {
      workforce_inbox: () => ({
        data: [{ id, kind: 'approval_needed', at: NOW.toISOString(), params: { count: '1' }, read, href: '/more/approvals' }],
      }),
      mark_notifications_read: (args) => {
        read = (args.p_ids as string[]).includes(id);
        return { data: 1 };
      },
    });
    const session = () => createLiveApi({ client, workspace, userId: U(3), now: () => NOW });
    expect((await session().notifications())[0]).toMatchObject({ id, read: false });
    await session().markNotificationsRead([id]);
    expect((await session().notifications())[0]?.read).toBe(true);
  });
  it('loads individual sales access from the authenticated workspace and keeps inherited edits restricted', async () => {
    const {api}=make(U(4),{organization_identity:()=>({data:{name:'Bayside Logistics',logo:'',color:'teal',blocked:['crm.manage'],sales:'edit'}})});
    const user=await api.session();
    expect(user.modules).toContain('crm');
    expect(user.capabilities.manageDeals).toBe(false);
    await expect(api.deals()).resolves.toBeDefined();
  });
  it('computes screens from the database rows', async () => {
    const { api } = make(U(4), {
      organization_identity: () => ({ data: { name: 'Bayside Logistics', color: 'navy', logo: '', blocked: ['work.create'] } }),
    });
    const session = await api.session();
    expect(session.identity?.blocked).toEqual(['work.create']);
    expect(session.user.name).toBe('Dee Lim');
    expect(session.organization).toMatchObject({ id: ORG, name: 'Bayside Logistics', timeZone: 'Asia/Manila' });
    expect((await api.tasks()).map((t) => t.title)).toEqual(['Load truck 12']);
    expect((await api.leaveTypes()).map((l) => l.name)).toEqual(['Sick leave', 'Vacation']);
    expect((await api.myRequests())[0]?.steps.map((s) => s.approver.name)).toEqual(['Cy Tan', 'Ben Cruz']);
    // The night shift that started Monday 22:02 belongs to Monday.
    const sheet = await api.timesheet({ periodStart: '2026-11-23' });
    expect(sheet.days[0]).toMatchObject({ date: '2026-11-23', nightMinutes: expect.any(Number) });
    expect(sheet.days[0]?.nightMinutes).toBeGreaterThan(400);
  });

  it('submits a missing overnight clock-out and denies a closed shift', async () => {
    const data = rows();
    const input = { date: '2026-11-23', requestedAt: '2026-11-23T23:04:00.000Z', note: 'Shift ended after handover' } as const;
    await expect(
      make(U(4), { submit_request: () => ({ error: { code: '22023', message: 'No matching open shift' } }) }).api.requestClockOut(
        input,
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
    const { client, calls } = fakeClient(
      { ...data, events: data.events.slice(0, 1) },
      { submit_request: () => ({ data: { id: 'fix' } }) },
    );
    const api = createLiveApi({ client, workspace, userId: U(4), now: () => NOW });
    await api.requestClockOut(input);
    expect(calls[0]).toMatchObject({
      fn: 'submit_request',
      args: { p_kind: 'correction', p_payload: { kind: 'correction', ...input } },
    });
  });

  it('preserves one interrupted intent across reloads, scoped by user and organization', async () => {
    const first = make(U(3), {clock_for_actor: () => {throw new TypeError('Network unavailable');}});
    await expect(first.api.clock('clock_in','offline-001')).rejects.toThrow();
    const {api,calls} = make(U(3),{sync_clock_event:()=>({data:'recorded'})});
    expect(await api.pendingClock()).toEqual({type:'clock_in',key:'offline-001'});
    expect(await make(U(4)).api.pendingClock()).toBeNull();
    expect(await createLiveApi({client:fakeClient(rows()).client,workspace:{...workspace,organizationId:'different'},userId:U(3)}).pendingClock()).toBeNull();
    await expect(api.clock('clock_in','offline-002')).rejects.toThrow();
    await expect(api.resolveClock('offline-002','send')).rejects.toThrow();
    expect(await api.resolveClock('offline-001','send')).toBe('recorded');
    expect(calls).toEqual([{fn:'sync_clock_event',args:{p_organization_id:ORG,p_actor:U(3),p_key:'offline-001',p_type:'clock_in',p_source:'web'}}]);
    expect(await api.pendingClock()).toBeNull();
  });

  it('recovers one shift as an actor-bound sequence even after another timeout', async () => {
    const started = make(U(3), { clock_for_actor: () => { throw new TypeError('offline'); } });
    await expect(started.api.clock('clock_in', 'start-233')).rejects.toThrow();
    const lunch = { type: 'activity', activity: 'lunch', policyVersion: 3, key: 'lunch-233' } as const;
    const done = { type: 'clock_out', key: 'close-233' } as const;
    await started.api.appendClock('start-233', lunch, { version: 3, rule: defaultHoursRule() });
    await started.api.appendClock(lunch.key, done);
    const timeout = make(U(3), { sync_clock_sequence: () => { throw new TypeError('timeout'); } });
    await expect(timeout.api.resolveClock('start-233', 'send')).rejects.toThrow();
    const { api, calls } = make(U(3), { sync_clock_sequence: () => ({ data: 'recorded' }) });
    await expect(api.resolveClock('start-233', 'send')).resolves.toBe('recorded');
    expect(calls).toEqual(timeout.calls);
    expect(calls).toEqual([{ fn: 'sync_clock_sequence', args: {
      p_organization_id: ORG, p_actor: U(3), p_source: 'web',
      p_actions: [{ type: 'clock_in', key: 'start-233' }, lunch, done],
    } }]);
    expect(await api.pendingClock()).toBeNull();
  });

  it('keeps a refused clock-out bound to the original shift and requires explicit resolution', async () => {
    const { api, calls } = make(U(3), {
      clock_for_actor: () => { throw new TypeError('offline'); },
      sync_clock_sequence: () => ({ error: { code: '22023', message: 'The shift changed' } }),
    });
    await expect(api.clock('clock_out', 'close-211', 'prior-shift')).rejects.toThrow();
    await expect(api.resolveClock('close-211', 'send')).rejects.toMatchObject({ code: 'invalid' });
    const action = { type: 'clock_out', key: 'close-211', clockInId: 'prior-shift' };
    expect(calls.at(-1)).toMatchObject({ fn: 'sync_clock_sequence', args: { p_actions: [action] } });
    expect(await api.pendingClock()).toEqual({ ...action, manual: true });
    await api.resolveClock('close-211', 'discard');
  });

  it('stops automatic replay after a refusal, including across restarts',async()=>{
    const {api}=make(U(3),{
      clock_for_actor:()=>{throw new TypeError('Offline');},
      sync_clock_event:()=>({error:{code:'42501',message:'Week is locked'}}),
    });
    await expect(api.clock('clock_in','locked-001')).rejects.toThrow();
    await expect(api.resolveClock('locked-001','send')).rejects.toThrow();
    const restored=make(U(3)).api;
    expect(await restored.pendingClock()).toEqual({type:'clock_in',key:'locked-001',manual:true});
    await restored.resolveClock('locked-001','discard');
  });

  it('keeps the receipt if the post-write refresh fails', async () => {
    const data=rows();
    const {client}=fakeClient({...data,directory:[]},{clock_for_actor:()=>({data:null})});
    const api=createLiveApi({client,workspace,userId:U(3),now:()=>NOW});
    await expect(api.clock('clock_in','clock-readback')).rejects.toThrow();
    expect(await api.pendingClock()).toMatchObject({key:'clock-readback'});
    expect(await make(U(3),{sync_clock_event:()=>({data:'recorded'})}).api.resolveClock('clock-readback','send')).toBe('recorded');
  });

  it('clears definitive refusals but preserves uncertain responses until confirmed or discarded', async () => {
    const {api}=make(U(3),{clock_for_actor:()=>({error:{code:'42501',message:'forbidden'}})});
    await expect(api.clock('clock_in','denied-001')).rejects.toThrow();
    expect(await api.pendingClock()).toBeNull();
    const lost=make(U(3),{clock_for_actor:()=>({error:{code:'',message:'Failed to fetch'}})});
    await expect(lost.api.clock('clock_in','interrupted-002')).rejects.toThrow();
    await expect(api.resolveClock('interrupted-002','send')).rejects.toThrow();
    expect(await api.resolveClock('interrupted-002','discard')).toBe('discarded');
    expect(await api.pendingClock()).toBeNull();
  });

  it('clocks in through the actor-bound attendance RPC and reloads', async () => {
    const { api, calls, state } = make(U(3), {
      clock_for_actor: (a) => {
        (state.events as unknown as Row[]).push({
          id: 'e9',
          user_id: U(3),
          type: a.p_type,
          occurred_at: NOW.toISOString(),
          source: 'web',
          idempotency_key: a.p_idempotency_key,
          note: null,
        });
        return { data: {} };
      },
    });
    const snap = await api.clock('clock_in', 'key-12345678');
    expect(calls).toEqual([
      {
        fn: 'clock_for_actor',
        args: { p_actor: U(3), p_organization_id: ORG, p_type: 'clock_in', p_idempotency_key: 'key-12345678', p_source: 'web' },
      },
    ]);
    expect(snap.status).toBe('working');
  });

  it('submits a leave request with the full payload', async () => {
    const { api, calls } = make(U(4), { submit_request: () => ({ data: { id: 'r2' } }) });
    await api.requestTimeOff({ kind: 'leave', leaveTypeId: 'vacation', start: '2026-12-21', end: '2026-12-22' });
    expect(calls[0]).toEqual({
      fn: 'submit_request',
      args: {
        p_organization_id: ORG,
        p_kind: 'leave',
        p_payload: { kind: 'leave', leaveTypeId: 'vacation', leaveType: 'Vacation', start: '2026-12-21', end: '2026-12-22', days: 2 },
      },
    });
  });

  it('checks a decision locally before calling decide_request, and surfaces database errors', async () => {
    const { api, calls } = make(U(3), {
      decide_request: () => ({ error: { code: '42501', message: 'forbidden: you no longer have approval access for this person' } }),
    });
    await expect(api.decide('r1', 'return')).rejects.toMatchObject({ code: 'reason_required' });
    expect(calls).toEqual([]);
    await expect(api.decide('r1', 'approve')).rejects.toMatchObject({
      code: 'forbidden',
      message: 'You no longer have approval access for this person',
    });
    expect(calls).toEqual([{ fn: 'decide_request', args: { p_request_id: 'r1', p_decision: 'approve', p_reason: null } }]);
  });

  it('never lets someone decide their own request, even before reaching the database', async () => {
    const { api, calls } = make(U(4));
    await expect(api.decide('r1', 'approve')).rejects.toMatchObject({ code: 'self_approval' });
    expect(calls).toEqual([]);
  });

  it('saves one transfer and reloads the selected team and department from the directory', async () => {
    const changes = { role: 'supervisor' as const, title: 'Dispatch lead', managerId: UserId(U(2)), departmentId: 'd2', teamId: 't2' };
    const { api, calls, state } = make(U(1), {
      save_employee: () => {
        Object.assign(state.directory[3]!, {
          department_id: 'd2',
          department_name: 'Dispatch',
          team_id: 't2',
          team_name: 'Night',
          role_key: 'supervisor',
          job_title: 'Dispatch lead',
          reports_to_user: U(2),
        });
        return { data: U(4) };
      },
    });
    const saved = await api.updateEmployee(UserId(U(4)), changes);
    expect(calls).toEqual([
      { fn: 'save_employee', args: { p_organization_id: ORG, p_membership_id: M(4), p_email: null, p_changes: changes } },
    ]);
    expect(saved).toMatchObject({
      teamName: 'Night',
      teamId: 't2',
      departmentKey: 'd2',
      manager: { id: U(2) },
      person: { title: 'Dispatch lead' },
    });
  });

  it('discards the preview when a transfer fails and keeps explicit team removal distinct from omission', async () => {
    const { api, calls } = make(U(1), { save_employee: () => ({ error: { code: '42501', message: 'forbidden' } }) });
    await expect(api.updateEmployee(UserId(U(4)), { teamId: null, title: 'New title' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(calls[0]?.args.p_changes).toEqual({ teamId: null, title: 'New title' });
    expect((await api.directory()).find((r) => r.person.id === U(4))?.person.title).toBe('staff title');
  });

  it('adds employees by account email and requires one', async () => {
    const { api, calls } = make(U(1), { save_employee: () => ({ data: U(4) }) });
    const input = {
      name: 'Fay Uy',
      title: 'Dispatcher',
      role: 'staff' as const,
      managerId: UserId(U(3)),
      departmentId: 'd1',
      teamId: 't1',
    };
    await expect(api.createEmployee(input)).rejects.toMatchObject({ code: 'invalid' });
    await api.createEmployee({ ...input, email: ' fay@example.com ' });
    expect(calls).toEqual([
      {
        fn: 'save_employee',
        args: {
          p_organization_id: ORG,
          p_email: 'fay@example.com',
          p_membership_id: null,
          p_changes: { title: 'Dispatcher', role: 'staff', managerId: U(3), departmentId: 'd1', teamId: 't1' },
        },
      },
    ]);
  });

  it('loads even empty units separately from the directory and submits inline creation in the same save', async () => {
    const units = { departments: [{ id: 'd1', name: 'Operations' }], teams: [{ id: 't1', name: 'Empty', departmentId: 'd1' }] };
    const { api, calls } = make(U(1), { employee_units: () => ({ data: units }), save_employee: () => ({ data: U(4) }) });
    expect(await api.employeeUnits()).toEqual(units);
    await api.updateEmployee(UserId(U(4)), { newDepartment: ' Delivery ', newTeam: ' West ' });
    expect(calls.at(-1)?.args.p_changes).toEqual({ newDepartment: 'Delivery', newTeam: 'West' });
  });

  it('reads only actual private fields on demand and never synthesizes absent data', async () => {
    const { api, calls } = make(U(1), {
      employee_private_record: (a) => ({
        data: a.p_user_id === U(4) ? { workEmail: 'dispatch@example.test', hireDate: '2024-05-25', employeeId: 'EMP4' } : null,
      }),
    });
    await api.directory();
    expect(calls).toEqual([]);
    const profile = await api.profile(UserId(U(4)));
    expect(profile.workEmail).toBe('dispatch@example.test');
    expect(profile.sensitive).toEqual({ employeeId: 'EMP4', hireDate: '2024-05-25', tenureMonths: 29, governmentIds: [] });
    const absent = await api.profile(UserId(U(2)));
    expect(absent.sensitive).toBeUndefined();
    expect(absent.workEmail).toBe('—');
    const manager = make(U(2));
    expect((await manager.api.profile(UserId(U(4)))).sensitive).toBeUndefined();
    expect(manager.calls).toEqual([]);
  });

  it('keeps HR data out of group fields and sends an authorized record with the same transfer', async () => {
    const { api, calls } = make(U(1), { save_employee: () => ({ data: U(4) }) });
    const record = { employeeId: 'EMP4', mobile: '123', workEmail: 'dispatch@example.test' };
    await api.updateEmployee(UserId(U(4)), { record, teamId: null });
    expect(calls).toEqual([
      {
        fn: 'save_employee',
        args: { p_organization_id: ORG, p_membership_id: M(4), p_email: null, p_changes: { record, teamId: null } },
      },
    ]);
  });

  it('rejects an invalid or over-broad private projection and never forwards malformed HR edits', async () => {
    const { api, calls } = make(U(1), { employee_private_record: () => ({ data: { employeeId: 'E4', salary: 40000 } }) });
    await expect(api.profile(UserId(U(4)))).rejects.toMatchObject({ code: 'invalid_record' });
    await expect(api.updateEmployee(UserId(U(4)), { record: { hireDate: '2026-02-30' } })).rejects.toMatchObject({
      code: 'invalid_record',
    });
    expect(calls.map((c) => c.fn)).toEqual(['employee_private_record']);
  });

  it('uses stable IDs even when the caller supplies legacy team and department names', async () => {
    const units = { departments: [{ id: 'd1', name: 'Operations' }], teams: [{ id: 't1', name: 'East', departmentId: 'd1' }] };
    const { api, calls } = make(U(1), { employee_units: () => ({ data: units }), save_employee: () => ({ data: U(4) }) });
    await api.updateEmployee(UserId(U(4)), { department: 'Operations', teamName: 'East' });
    expect(calls.at(-1)?.args.p_changes).toEqual({ departmentId: 'd1', teamId: 't1' });
    await expect(api.updateEmployee(UserId(U(4)), { department: 'Missing' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('offers, lists and cancels an in-app invitation without exposing the token to the issuer', async () => {
    const { employeeInvitations } = await import('@/data/employeeInvitations');
    const offer = { id: M(2), email: 'join@example.test', title: 'Dispatcher', role: 'staff', expiresAt: '2026-12-30T00:00:00+00:00' };
    const { client, calls } = fakeClient(rows(), {
      create_employee_invitation: () => ({ data: M(2) }),
      pending_employee_invitations: () => ({ data: [offer] }),
    });
    const invitations = employeeInvitations(client);
    await invitations.create(ORG, {
      email: ' join@example.test ',
      role: 'staff',
      title: ' Dispatcher ',
      managerId: UserId(U(2)),
      newDepartment: 'Cargo',
      newTeam: 'Evening',
    });
    expect(await invitations.pending(ORG)).toEqual([offer]);
    await invitations.revoke(ORG, M(2));
    expect(calls).toEqual([
      {
        fn: 'create_employee_invitation',
        args: {
          p_organization_id: ORG,
          p_email: 'join@example.test',
          p_changes: { role: 'staff', title: 'Dispatcher', managerId: U(2), newDepartment: 'Cargo', newTeam: 'Evening' },
        },
      },
      { fn: 'pending_employee_invitations', args: { p_organization_id: ORG } },
      { fn: 'revoke_employee_invitation', args: { p_organization_id: ORG, p_id: M(2) } },
    ]);
  });

  it('claims the verified account’s offer with no workspace or client-provided email', async () => {
    const { employeeInvitations } = await import('@/data/employeeInvitations');
    const offer = {
      token: M(6),
      organizationName: 'Example',
      title: 'Dispatcher',
      role: 'staff',
      expiresAt: '2026-12-30T00:00:00+00:00',
    };
    const { client, calls } = fakeClient(rows(), {
      my_employee_invitations: () => ({ data: [offer] }),
      accept_employee_invitation: (a) => (a.p_token === M(6) ? { data: ORG } : { error: { code: '42501', message: 'forbidden' } }),
    });
    const invitations = employeeInvitations(client);
    expect(await invitations.mine()).toEqual([offer]);
    expect(await invitations.accept(M(6))).toBe(ORG);
    expect(calls).toEqual([
      { fn: 'my_employee_invitations', args: {} },
      { fn: 'accept_employee_invitation', args: { p_token: M(6) } },
    ]);
    await expect(invitations.accept(M(7))).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('writes dated templates and returns the original shift for earlier days', async () => {
    const { api,calls,state }=make(U(2),{publish_weekly_schedule:(a)=>{
      Object.assign(state.directory[3]!,{shift_start:a.p_shift_start,shift_end:a.p_shift_end,schedule_history:[
        {start:'09:00',end:'18:00',restDays:[6,7]},
        {start:'10:30',end:'19:00',restDays:[6,7],effectiveFrom:a.p_effective,mealStart:'13:45',mealMinutes:30}
      ]});
      return {};
    }});
    const p={start:'10:30',end:'19:00',restDays:[6,7],effectiveFrom:'2026-12-10',mealStart:'13:45',mealMinutes:30} as const;
    await api.publishSchedule(UserId(U(4)),p);
    expect(calls).toEqual([{fn:'publish_weekly_schedule',args:{p_membership_id:M(4),p_shift_start:p.start,p_shift_end:p.end,
      p_rest_days:p.restDays,p_effective:p.effectiveFrom,p_meal_start:p.mealStart,p_meal_minutes:30}}]);
    expect((await api.profile(UserId(U(4)))).pattern).toEqual(p);
    expect((await api.teamSchedule('2026-12-09','2026-12-10')).find(r=>r.person.id===U(4))?.days.map(d=>d.cell)).toMatchObject([
      {kind:'shift',minutes:480},{kind:'shift',minutes:480,mealMinutes:30}]);
  });
  it('publishes a scoped weekly schedule and reads the changed shifts after reload', async () => {
    const { api, calls, state } = make(U(2), {
      set_member_schedule: (a) => {
        Object.assign(state.directory[3]!, { shift_start: a.p_shift_start, shift_end: a.p_shift_end, rest_days: a.p_rest_days });
        return {};
      },
    });
    const shift = { start: '21:30', end: '06:30', restDays: [7, 1] };
    await api.publishSchedule(UserId(U(4)), shift);
    expect(calls).toEqual([
      {
        fn: 'set_member_schedule',
        args: { p_membership_id: M(4), p_shift_start: '21:30', p_shift_end: '06:30', p_rest_days: [1, 7] },
      },
    ]);
    expect(await api.profile(UserId(U(4)))).toMatchObject({ shift: '21:30–06:30', restDays: [1, 7] });
    const staff = make(U(4));
    await expect(staff.api.publishSchedule(UserId(U(3)), shift)).rejects.toMatchObject({ code: 'forbidden' });
    expect(staff.calls).toEqual([]);
  });

  it('offboards by membership and refuses people the viewer cannot manage', async () => {
    const owner = make(U(1));
    await owner.api.offboardEmployee(UserId(U(4)));
    expect(owner.calls).toEqual([{ fn: 'offboard_member', args: { p_membership_id: M(4) } }]);
    const manager = make(U(2));
    await expect(manager.api.offboardEmployee(UserId(U(4)))).rejects.toBeInstanceOf(ApiError);
    expect(manager.calls).toEqual([]);
  });

  it('creates and completes tasks through the work item functions', async () => {
    const row = {
      id: 'w2',
      title: 'Check manifests',
      status: 'todo',
      priority: 'normal',
      assignee_id: U(4),
      created_by: U(4),
      due: null,
    };
    const { api, calls } = make(U(4), {
      create_work_item: () => ({ data: row }),
      set_work_item_status: () => ({ data: { ...row, status: 'done' } }),
    });
    expect(await api.createTask({ title: ' Check manifests ', priority: 'normal' })).toMatchObject({
      id: 'w2',
      title: 'Check manifests',
    });
    expect((await api.setTaskDone('w2', true)).status).toBe('done');
    expect(calls.map((c) => c.fn)).toEqual(['create_work_item', 'set_work_item_status']);
    expect(calls[0]?.args).toEqual({ p_organization_id: ORG, p_title: 'Check manifests', p_priority: 'normal', p_due: null });
  });

  it('reads a full directory and the earlier comparison weeks without loading attendance for sign-in', async () => {
    const state = rows();
    const { client } = fakeClient({
      ...state,
      directory: [...state.directory, ...Array.from({ length: 1001 }, (_, i) => person(i + 9, 'Staff', 'staff', 3))],
      events: [{ ...state.events[0]!, occurred_at: '2026-08-03T16:00:00Z' }],
    });
    const result = await fetchLiveRows(client, ORG, '2026-11-24');
    expect(result.events).toHaveLength(1);
    expect(result.directory).toHaveLength(1006);
    const api = createLiveApi({
      client: {
        ...client,
        from: () => {
          throw Error('Unexpected table read');
        },
      } as unknown as SupabaseClient,
      workspace,
      userId: U(4),
      now: () => NOW,
    });
    expect((await api.session()).role).toBe('staff');
  });

  it('preserves half shifts overnight and follows actual rest days and holidays', async () => {
    const state = rows();
    const date = '2026-11-28';
    const input = { kind: 'leave', leaveTypeId: 'sick', start: date, end: date, halfDay: 'am' } as const;
    const { client, calls } = fakeClient(
      { ...state, directory: state.directory.map((p) => (p.user_id === U(4) ? { ...p, rest_days: [7, 1] } : p)) },
      {
        submit_request: (args) => {
          (state.requests as LiveRows['requests'][number][]).push({
            ...state.requests[0]!,
            id: 'r9',
            payload: args['p_payload'] as LiveRows['requests'][number]['payload'],
            status: 'approved',
          });
          return { data: { id: 'r9' } };
        },
      },
    );
    const api = createLiveApi({ client, workspace, userId: U(4), now: () => NOW });
    await expect(api.previewTimeOff({ ...input, start: '2026-12-07', end: '2026-12-07' })).rejects.toMatchObject({
      code: 'no_working_days',
    });
    await api.requestTimeOff(input);
    expect(calls[0]?.args['p_payload']).toMatchObject({ halfDay: 'am', days: 0.5 });
    expect(await api.shifts(date, date)).toMatchObject([{ start: '2026-11-28T19:00:00.000Z', end: '2026-11-28T23:00:00.000Z' }]);
    const staff = make(U(4)).api;
    await expect(staff.previewTimeOff({ ...input, start: '2026-11-30', end: '2026-11-30' })).rejects.toMatchObject({
      code: 'no_working_days',
    });
  });

  it('pages through more than 1,000 rows', async () => {
    const state = rows();
    const many = Array.from({ length: 2500 }, (_, i) => ({
      id: `x${i}`,
      user_id: U(4),
      type: i % 2 === 0 ? ('clock_in' as const) : ('clock_out' as const),
      occurred_at: new Date(Date.parse('2026-10-01T01:00:00Z') + i * 60_000).toISOString(),
      source: 'mobile' as const,
      idempotency_key: `k-${String(i).padStart(8, '0')}`,
      note: null,
    }));
    const { client } = fakeClient({ ...state, events: many });
    expect((await fetchLiveRows(client, ORG, '2026-11-24')).events).toHaveLength(2500);
    const api = createLiveApi({ client, workspace, userId: U(1), now: () => NOW });
    expect((await api.attendanceReport({ scope: 'org', weeks: 8 })).metrics.headcount).toBeGreaterThan(0);
  });
});

// P0: live accounting stays closed even if a client has access to a workspace.
describe('P0 accounting release gate', () => {
  it('denies live submission and locking without making a database call', async () => {
    const client = new Proxy(
      {},
      {
        get: () => {
          throw new Error('Database must not be called');
        },
      },
    ) as SupabaseClient;
    const api = createLiveApi({ client, workspace, userId: U(4), now: () => NOW });
    await expect(api.timesheetAction('submit', '2026-11-23' as Parameters<typeof api.timesheetAction>[1])).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(api.lockPayroll('2026-11-23' as Parameters<typeof api.lockPayroll>[0])).rejects.toMatchObject({ code: 'forbidden' });
  });
});
