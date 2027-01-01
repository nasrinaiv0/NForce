import { sampleReadiness } from './payrollReadiness';
import {checkTeamPage} from './teamHours';
import {demoSales} from './salesOpsDemo';
import {demoPerformance} from './performanceDemo';
import {matchReports} from './reportLookup';
import {checkBatch,defaultRouting,readRouting,type RoutingRule} from './approvalRouting';
import { lockedClassification, verifiedSessions, type ReportInputs } from './reportTime';
import { createDemoHours } from './demoHours';
import { correctSpans,subtractSpans,isPaid,type ShiftPlan,type HoursRule,type TimeSpan } from './hourLedger';
import { publishedShift } from './publishedRoster';
import { bounds } from './rosterPlanner';
import {demoViews} from './savedViews';
import { batchSchema } from './directoryBatch';
import {changeStructure,emptyStructure,visibleStructure} from './structure';
import { applyRoleChange, profileFor, profileOperations, profileRestrictions, roleCatalogSchema, salesAccess, validateExport, type RoleCatalog, type ProfileControl } from './roleProfiles';
import { blocking, changeSchema, emptyBusiness, settingsSchema, validTarget, type Identity, type Rule } from './organization';
import { hasTeamTab, requireWeek, type TeamReport } from './workforce';
import { createDemoAudits } from './auditWorkspace';
import { demoWorkforce } from './demoWorkforce';
import {
  isDateKey,
  DepartmentId,
  OrganizationId,
  PH_DEFAULT_PAY_POLICY,
  TeamId,
  UserId,
  addDays,
  approvalSla,
  assignableRoles,
  authorize,
  canAssignRole,
  ROLE_TEMPLATES,
  canManageMember,
  cancelApproval,
  rerouteApproval,
  planOffboarding,
  authorizeOvertime,
  buildDayRecord,
  buildPayrollRegister,
  dailyRates,
  grantScope,
  moveDeal as moveDealRule,
  summarizeAttendance,
  summarizeBy,
  weeklyTrend,
  availableTimesheetActions,
  buildApprovalChain,
  classifySessions,
  currentApprovers,
  dateRange,
  decideApproval,
  evaluateTimeOff,
  homeWidgets,
  instantFromZoned,
  isoWeekday,
  localDateKey,
  managerChain,
  recordEvent,
  replayAttendance,
  sessionTotals,
  summarizePayLines,
  transitionTimesheet,
  visibleModules,
  weightedMinutes,
  type ApprovalState,
  type AttendanceEvent,
  type ClassifiedDay,
  type DayRecord,
  type Deal,
  type AttendanceEventType,
  type DateKey,
  type HolidayKind,
  type LeavePolicy,
  type OrgMember,
  type PayContext,
  type Permission,
  type ResourceContext,
  type RoleTemplate,
  type Subject,
  type Task,
  type Timesheet,
  type TimesheetStatus,
  type TimesheetTransitionRecord,
  type WorkSession,
} from '@nforce/core';

import { privateDraft, withPrivateRecord, validRecord, scheduleForSave, stageAssignment } from './personnel';
import {
  ApiError,
  type EmployeeUnits,
  type RosterCell,
  type RosterRow,
  type AdminOverview,
  type AttendanceFlag,
  type AttendanceReport,
  type AuditEntry,
  type DirectoryEntry,
  type EmployeeRecordPatch,
  type ExecutiveReport,
  type NotificationItem,
  type PayrollView,
  type PersonProfile,
  type ReportScope,
  type ApprovalItem,
  type ApprovalStepView,
  type AttendanceSnapshot,
  type LeaveBalance,
  type MemberStatus,
  type MyRequest,
  type NForceApi,
  type Person,
  type RequestKind,
  type RequestPayload,
  type SessionInfo,
  type Shift,
  type WeeklySchedule,
  type TeamMember,
  type TimeOffInput,
  type TimesheetDay,
  type TimesheetView,
} from './types';

/**
 * In-memory NForce backend for development, demos, previews and tests.
 *
 * It models a real reporting hierarchy (VP → Manager → Supervisors → Staff)
 * and is intentionally "honest": every read and write goes through the same
 * @nforce/core rules the server enforces (authorization with reporting-line
 * scope, idempotent attendance, leave policy, hierarchical approvals, the
 * timesheet state machine and pay classification). Swapping to the Supabase
 * client changes no screen code.
 */

/** Sheet workflow state kept per person and week. */
export type SheetState = { status: TimesheetStatus; history: TimesheetTransitionRecord[]; version: number };

/**
 * A snapshot of one organization's data as the signed-in person may see it
 * (row-level security already applied by the server). When given, the
 * backend computes every view from it instead of generating demo data.
 */
export interface Dataset {
  readonly timeInputs?: ReportInputs;
  readonly organization: { readonly id: OrganizationId; readonly name: string; readonly timeZone: string };
  readonly actorId: UserId;
  readonly people: readonly DirectoryPerson[];
  readonly offboarded: readonly UserId[];
  readonly departments: Readonly<Record<string, string>>;
  readonly events: readonly AttendanceEvent[];
  readonly requests: readonly RequestRecord[];
  readonly sheets: readonly { readonly userId: UserId; readonly periodStart: DateKey; readonly state: SheetState }[];
  readonly balances: Readonly<Record<string, readonly LeaveBalance[]>>;
  readonly policies: readonly (LeavePolicy & { annualDays?: number; version?: number })[];
  readonly holidays: Readonly<Record<string, { readonly kind: HolidayKind; readonly name: string }>>;
  readonly tasks: readonly Task[];
  readonly lockedPeriods: readonly DateKey[];
  readonly deals: readonly Deal[];
  readonly audit: readonly { readonly id: string; readonly at: string; readonly actorId: UserId; readonly action: string; readonly detail: string }[];
}

export interface MockApiOptions {
  /** Demo profile; each maps to a different person in the hierarchy. */
  readonly getPersona: () => RoleTemplate;
  readonly sessionGeneration?: () => number;
  readonly now?: () => Date;
  readonly latencyMs?: number;
  /** Real data to compute from (live mode). Omit for the generated demo organization. */
  readonly dataset?: Dataset;
  readonly viewerIdentity?: Identity;
}

const ORG = OrganizationId('org_northwind');
const TZ = 'Asia/Manila';
const OPS = DepartmentId('dept_ops');
const PEOPLE_DEPT = DepartmentId('dept_people');
const FINANCE = DepartmentId('dept_finance');
const IT = DepartmentId('dept_it');
const EXEC = DepartmentId('dept_exec');
const DEPARTMENT_NAMES: Readonly<Record<string, string>> = {
  dept_ops: 'Operations',
  dept_people: 'People',
  dept_finance: 'Finance',
  dept_it: 'IT',
  dept_exec: 'Executive Office',
};
const CX = TeamId('team_cx');
const BILLING = TeamId('team_billing');

export interface DirectoryPerson extends Person {
  readonly patterns?: readonly WeeklySchedule[];
  readonly role: RoleTemplate;
  readonly managerId?: UserId;
  readonly teamId?: TeamId;
  readonly teamName?: string;
  readonly departmentId: DepartmentId;
  readonly restDays: readonly number[];
  /** False for live directory entries whose schedule the server redacted. */
  readonly scheduleAvailable?: boolean;
  readonly shift: { readonly start: [number, number]; readonly end: [number, number]; readonly night?: boolean };
  readonly location: string;
}

const initialsOf = (name: string) =>
  name
    .split(' ')
    .map((p) => p[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

const DAY: DirectoryPerson['shift'] = { start: [9, 0], end: [18, 0] };
const EARLY: DirectoryPerson['shift'] = { start: [8, 0], end: [17, 0] };
const mk = (
  id: string,
  name: string,
  title: string,
  role: RoleTemplate,
  hue: number,
  extra: Partial<DirectoryPerson> & { departmentId: DepartmentId },
): DirectoryPerson => ({
  id: UserId(id),
  name,
  title,
  role,
  hue,
  initials: initialsOf(name),
  restDays: [6, 7],
  shift: DAY,
  location: 'Makati HQ · Floor 12',
  ...extra,
});

const cx = { departmentId: OPS, managerId: UserId('u_maya'), teamId: CX, teamName: 'Customer Success' };
const billing = { departmentId: OPS, managerId: UserId('u_kenji'), teamId: BILLING, teamName: 'Billing', shift: EARLY };

const DIRECTORY: readonly DirectoryPerson[] = [
  mk('u_sofia', 'Sofia Reyes', 'CEO · Organization Owner', 'owner', 255, { departmentId: EXEC }),
  mk('u_rafael', 'Rafael Mendoza', 'VP, Operations', 'executive', 15, { departmentId: OPS, managerId: UserId('u_sofia') }),
  mk('u_elena', 'Elena Cruz', 'Operations Manager', 'manager', 290, { departmentId: OPS, managerId: UserId('u_rafael') }),
  mk('u_maya', 'Maya Santos', 'Team Lead, Customer Success', 'supervisor', 230, { ...cx, managerId: UserId('u_elena') }),
  mk('u_kenji', 'Kenji Watanabe', 'Team Lead, Billing', 'supervisor', 190, { ...billing, managerId: UserId('u_elena') }),
  mk('u_jordan', 'Jordan Lee', 'Customer Success Specialist', 'staff', 200, cx),
  mk('u_priya', 'Priya Nair', 'Senior Specialist', 'staff', 330, cx),
  mk('u_diego', 'Diego Ramos', 'Night Support Specialist', 'staff', 25, { ...cx, shift: { start: [22, 0], end: [7, 0], night: true }, location: 'Remote' }),
  mk('u_aiko', 'Aiko Tanaka', 'Quality Analyst', 'staff', 160, { ...cx, restDays: [7, 1] }),
  mk('u_sam', 'Sam Okafor', 'Customer Success Specialist', 'staff', 270, cx),
  mk('u_lea', 'Lea Garcia', 'Billing Specialist', 'staff', 50, billing),
  mk('u_omar', 'Omar Haddad', 'Billing Specialist', 'staff', 120, billing),
  mk('u_nina', 'Nina Petrova', 'Collections Analyst', 'staff', 350, billing),
  mk('u_ivy', 'Ivy Chen', 'Workforce Planner', 'operations', 95, { departmentId: OPS, managerId: UserId('u_elena') }),
  mk('u_hana', 'Hana Yusuf', 'HR Business Partner', 'hr', 310, { departmentId: PEOPLE_DEPT, managerId: UserId('u_rafael') }),
  mk('u_paulo', 'Paulo Reyes', 'Payroll Specialist', 'payroll', 175, { departmentId: FINANCE, managerId: UserId('u_rafael') }),
  mk('u_alex', 'Alex Kim', 'Workspace Administrator', 'org_admin', 210, { departmentId: IT, managerId: UserId('u_rafael') }),
];

export const PERSONA_USER: Readonly<Record<RoleTemplate, UserId>> = {
  staff: UserId('u_jordan'),
  supervisor: UserId('u_maya'),
  manager: UserId('u_elena'),
  operations: UserId('u_ivy'),
  hr: UserId('u_hana'),
  payroll: UserId('u_paulo'),
  executive: UserId('u_rafael'),
  org_admin: UserId('u_alex'),
  owner: UserId('u_sofia'),
};

/** Statutory dates fixed by Philippine law; tenants manage their own calendar. */
export const DEMO_HOLIDAYS: Readonly<Record<string, { kind: HolidayKind; name: string }>> = {
  '2026-11-30': { kind: 'regular', name: 'Bonifacio Day' },
  '2026-12-08': { kind: 'special', name: 'Feast of the Immaculate Conception' },
  '2026-12-25': { kind: 'regular', name: 'Christmas Day' },
  '2026-12-30': { kind: 'regular', name: 'Rizal Day' },
  '2027-01-01': { kind: 'regular', name: "New Year's Day" },
};

const POLICIES: readonly LeavePolicy[] = [
  { leaveTypeId: 'vacation', name: 'Vacation', nonWorkingWeekdays: [6, 7], allowHalfDays: true, minNoticeDays: 3, maxConsecutiveDays: 15, allowNegativeBalance: false },
  { leaveTypeId: 'sick', name: 'Sick leave', nonWorkingWeekdays: [6, 7], allowHalfDays: true, minNoticeDays: 0, maxConsecutiveDays: 10, allowNegativeBalance: false },
  { leaveTypeId: 'wellness', name: 'Wellness day', nonWorkingWeekdays: [6, 7], allowHalfDays: false, minNoticeDays: 1, maxConsecutiveDays: 1, allowNegativeBalance: false },
];

const DECIDE_PERMISSION: Readonly<Record<RequestKind, Permission>> = {
  leave: 'timeoff.approve',
  day_off: 'timeoff.approve',
  overtime: 'timesheet.approve',
  timesheet: 'timesheet.approve',
  correction: 'attendance.correct',
};
const VIEW_PERMISSION: Readonly<Record<RequestKind, Permission>> = {
  leave: 'timeoff.view',
  day_off: 'timeoff.view',
  overtime: 'timesheet.view',
  timesheet: 'timesheet.view',
  correction: 'attendance.view',
};

export interface RequestRecord {
  readonly rule?:RoutingRule;
  readonly id: string;
  readonly kind: RequestKind;
  readonly payload: RequestPayload;
  readonly submittedAt: string;
  state: ApprovalState;
}

const delay = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);

export function createMockApi(options: MockApiOptions): NForceApi {
  const now = options.now ?? (() => new Date());
  const latency = options.latencyMs ?? 300;
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${(++seq).toString(36)}`;

  // Organization settings: the demo organization, or the live dataset's.
  const ds = options.dataset;
  const ORG_ID = ds?.organization.id ?? ORG;
  const ORG_NAME = ds?.organization.name ?? 'Northwind Logistics';
  let business = emptyBusiness(ORG_NAME);
  let restrictions: Rule[] = [];
  let roles:RoleCatalog={version:0,profiles:[],assignments:[]};
  let settingsVersion = 0;
  const ZONE = ds?.organization.timeZone ?? TZ;
  const HOLIDAYS = { ...(ds?.holidays ?? DEMO_HOLIDAYS) };
  const LEAVE_POLICIES = ds ? ds.policies.map(p=>({...p,annualDays:p.annualDays ?? 0,version:p.version ?? 1})) :
    POLICIES.map(p=>({...p,annualDays:p.leaveTypeId==='vacation'?15:p.leaveTypeId==='sick'?7:2,version:1}));
  const DEPARTMENTS = { ...(ds?.departments ?? DEPARTMENT_NAMES) };

  /** Mutable copy: people can be added, edited and offboarded. */
  const allPeople: DirectoryPerson[] = [...(ds?.people ?? DIRECTORY)];
  let structure=emptyStructure();
  const invitedEmails=new Set<string>();
  const privateChanges=new Map<UserId,EmployeeRecordPatch>();
  if(!ds) structure.records=allPeople.map((p,index)=>({userId:p.id,nodeId:null,employeeId:'NF-'+(1000+index),values:{}}));
  let units: EmployeeUnits = {
    departments: Object.entries(DEPARTMENTS).filter(([id]) => id !== 'unassigned').map(([id, name]) => ({ id, name })),
    teams: [...new Map(allPeople.flatMap((p) => p.teamId && p.teamName
      ? [[p.teamId, { id: p.teamId, name: p.teamName, departmentId: p.departmentId === 'unassigned' ? null : p.departmentId }] as const] : [])).values()],
  };
  const commitAssignment = (assignment: ReturnType<typeof stageAssignment>) => {
    units = { departments: assignment.departments, teams: assignment.teams };
    for (const d of units.departments) DEPARTMENTS[d.id] = d.name;
    if (assignment.departmentId === null) DEPARTMENTS.unassigned = 'Unassigned';
  };
  const offboarded = new Set<UserId>(ds?.offboarded ?? []);
  const byId = new Map(allPeople.map((p) => [p.id, p]));
  const orgMembers = new Map<UserId, OrgMember>();
  const rebuildOrg = () => {
    orgMembers.clear();
    for (const p of allPeople) {
      if (offboarded.has(p.id)) continue;
      orgMembers.set(p.id, { id: p.id, roles: [p.role], ...(p.managerId !== undefined ? { managerId: p.managerId } : {}) });
    }
  };
  rebuildOrg();
  const people = (): DirectoryPerson[] => allPeople.filter((p) => !offboarded.has(p.id));
  const replacePerson = (next: DirectoryPerson) => {
    const i = allPeople.findIndex((p) => p.id === next.id);
    if (i >= 0) allPeople[i] = next;
    else allPeople.push(next);
    byId.set(next.id, next);
    rebuildOrg();
  };
  /**
   * Keep pending requests on the current reporting line after any change to
   * the organization: a departed person's own requests are cancelled, and
   * requests waiting on someone who moved, left or lost approval rights go to
   * whoever approves for that person now. Mirrors SQL reroute_pending_requests.
   */
  const reroutePending = () => {
    for (const r of requests) {
      if (r.state.status !== 'pending') continue;
      if (offboarded.has(r.state.requesterId)) {
        r.state = cancelApproval(r.state);
        continue;
      }
      const next = rerouteApproval(r.state, orgMembers);
      if (next.ok) r.state = next.value;
    }
  };
  const person = (id: UserId): DirectoryPerson => {
    const p = byId.get(id);
    if (p === undefined) throw new ApiError('not_found', 'That person is not in this organization.');
    return p;
  };
  const view = (p: DirectoryPerson): Person => ({ id: p.id, name: p.name, title: p.title, initials: p.initials, hue: p.hue });
  const actor = (): DirectoryPerson => person(ds !== undefined ? ds.actorId : PERSONA_USER[options.getPersona()]);
  const limitsOf = (p: DirectoryPerson) => ds
    ? (p.id===ds.actorId?options.viewerIdentity?.limits:undefined)
    : profileFor(roles,p.id)?.blocked;
  const checkControl = (key:ProfileControl) => {
    if (limitsOf(actor())?.includes(key)) throw new ApiError('forbidden','Access restricted by your organization.');
  };
  const salesFor = (p: DirectoryPerson) => ds
    ? (p.id === ds.actorId ? options.viewerIdentity?.sales : undefined)
    : salesAccess(profileFor(roles,p.id),restrictions.find(r => r.scope === 'employee' && r.id === p.id)?.sales,blocking(restrictions,p.role,p.departmentId,p.id));
  const subjectOf = (p: DirectoryPerson): Subject => ({
    userId: p.id,
    organizationId: ORG_ID,
    status: offboarded.has(p.id) ? 'ended' : 'active',
    roles: [p.role],
    restricted: [...(ds && p.id === ds.actorId ? options.viewerIdentity?.blocked ?? [] : blocking(restrictions, p.role, p.departmentId, p.id)),
      ...profileRestrictions(limitsOf(p) ?? [])],
    extraGrants: salesFor(p) === 'edit'
      ? [{ permission: 'crm.view', scope: 'organization' }, { permission: 'crm.manage', scope: 'organization' }]
      : salesFor(p) === 'view' ? [{ permission: 'crm.view', scope: 'organization' }] : [],
    teamIds: p.teamId !== undefined ? [p.teamId] : [],
    departmentId: p.departmentId,
    managerChain: chainOf(p),
  });
  const chainOf = (p: DirectoryPerson): UserId[] => {
    const r = managerChain(p.id, orgMembers);
    return r.ok ? r.value : [];
  };
  const resourceOf = (p: DirectoryPerson): ResourceContext => ({
    organizationId: ORG_ID,
    subjectUserId: p.id,
    departmentId: p.departmentId,
    managerChain: chainOf(p),
    ...(p.teamId !== undefined ? { teamId: p.teamId } : {}),
  });
  const memberTarget = (p: DirectoryPerson) => ({ userId: p.id, roles: [p.role], resource: resourceOf(p) });
  const memberAccess = (me: DirectoryPerson, p: DirectoryPerson) => {
    const s = subjectOf(me);
    const active = !offboarded.has(p.id);
    const canChangeRole = active && canManageMember(s, memberTarget(p), 'change_role', { now: now() }).allowed;
    return {
      canEdit: active && canManageMember(s, memberTarget(p), 'edit', { now: now() }).allowed,
      canSchedule: active && me.id !== p.id && p.scheduleAvailable !== false &&
        authorize(s, 'schedule.manage', resourceOf(p), now()).allowed &&
        (p.role !== 'owner' || authorize(s, 'org.manage', { organizationId: ORG_ID }, now()).allowed),
      canChangeRole,
      canOffboard: active && canManageMember(s, memberTarget(p), 'offboard', { now: now() }).allowed,
      assignableRoles: canChangeRole ? ROLE_TEMPLATES.filter((role) => canManageMember(s, memberTarget(p), 'change_role', { newRole: role, now: now() }).allowed) : [],
    };
  };
  const can = (permission: Permission, target: DirectoryPerson) => authorize(subjectOf(actor()), permission, resourceOf(target), now()).allowed;
  const ensure = (permission: Permission, target: DirectoryPerson) => {
    const d = authorize(subjectOf(actor()), permission, resourceOf(target), now());
    if (!d.allowed) throw new ApiError('forbidden', `You don't have access to this (${d.reason}).`);
  };

  const today = (): DateKey => localDateKey(now(), ZONE);
  const at = (date: DateKey, h: number, m: number) => instantFromZoned(date, h, m, ZONE).toISOString();
  const weekStart = (d: DateKey) => addDays(d, 1 - isoWeekday(d));
  const ago = (minutes: number) => new Date(now().getTime() - minutes * 60_000).toISOString();
  const plusMinutes = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
  const clockText=(hm: readonly [number,number])=>hm.map(n=>String(n).padStart(2,'0')).join(':');
  const ordinaryPattern=(p:DirectoryPerson):WeeklySchedule=>({start:clockText(p.shift.start),end:clockText(p.shift.end),restDays:p.restDays});
  const weeklyAt=(p:DirectoryPerson,d:DateKey):WeeklySchedule=>
    p.patterns?.findLast(row=>!row.effectiveFrom||row.effectiveFrom<=d)??ordinaryPattern(p);
  const evidenceFor = (id:UserId,date:DateKey) => ds?.timeInputs?.days.get(id)?.get(date);
  let ruleOn: (d:DateKey)=>HoursRule|undefined = (date)=>ds?.timeInputs?.policies.get(date);
  const payCtx = (p: DirectoryPerson, date:DateKey): PayContext => {
    const entry=evidenceFor(p.id,date);
    const rule=entry?.day.rule??ruleOn(date);
    const calendar=(d:DateKey)=>d===date?entry?.day.schedule:
      entry?.day.nextCalendar&&d===addDays(date,1)?entry.day.nextCalendar:evidenceFor(p.id,d)?.day.schedule;
    return {
      calendarPremiums: true,
      timeZone: entry?.zone??ZONE,
      policy: rule ? {
        ...PH_DEFAULT_PAY_POLICY, regularDailyMinutes:rule.regular, minimumOvertimeMinutes:rule.minimumOT,
        nightStartMinute:rule.nightStart,nightEndMinute:rule.nightEnd,
      }:PH_DEFAULT_PAY_POLICY,
      isRestDay: (d) => calendar(d)?.rest??dutyFor(p,d).rest,
      holidayOn: (d) => {
        const plan=calendar(d);
        return plan ? plan.holiday??undefined : HOLIDAYS[d]?.kind;
      },
    };
  };
  const classifyWork = (p: DirectoryPerson,sessions: WorkSession[]):ClassifiedDay[] => {
    const byDate=new Map<DateKey,WorkSession[]>();
    for (const session of sessions) {
      const entries=byDate.get(session.workDate)??[];
      entries.push(session);
      byDate.set(session.workDate,entries);
    }
    return Array.from(byDate.keys()).sort().flatMap(date=>{
      const verified=evidenceFor(p.id,date);
      const frozen=verified&&lockedClassification(verified.day);
      return frozen?[frozen]:classifySessions(byDate.get(date)!,payCtx(p,date));
    });
  };

  // ------------------------------------------------------------ schedules
  const onLeave = new Set<string>(); // `${userId}|${date}`
  const halves = new Map<string,'am'|'pm'>();
  const markLeave = (id:UserId, p:Extract<RequestPayload,{kind:'leave'|'day_off'}>) => {
    if (p.kind==='leave' && p.halfDay) halves.set(id+'|'+p.start,p.halfDay);
    else for (const date of dateRange(p.start,p.end)) onLeave.add(id+'|'+date);
  };
  // The planner validates edits against the weekly baseline. Employee views,
  // attendance and PTO use the latest published assignment for each date.
  let paidLunchOn: (d: DateKey) => boolean = () => false;
  let lookupDuty: (id: string, d: DateKey) => ReturnType<typeof publishedShift> = () => undefined;
  const dutyFor = (p: DirectoryPerson, d: DateKey, baseline=false, paidLunch=paidLunchOn(d)) => {
    const verified = !baseline ? evidenceFor(p.id,d) : undefined;
    if(verified) {
      // A missing historical schedule stays unavailable after close.
      const plan=verified.day.schedule;
      return {start:plan?.start??at(d,0,0),end:plan?.end??at(d,0,0),scheduled:!!plan?.start&&!!plan.end,
        assignment:undefined,source:plan?.source??'snapshot' as const,rest:plan?.rest??true,holiday:plan?.holiday??null,
        leave:plan?.leave==='full'||plan?.leave==='day_off',half:undefined,pto:plan?.pto??0,mealStart:plan?.mealStart,
        breakMinutes:plan?.unpaid??0,unpaid:plan?.unpaid??0,
        minutes:plan?.start&&plan.end?(Date.parse(plan.end)-Date.parse(plan.start))/60000-plan.unpaid:0};
    }
    const key=p.id+'|'+d;
    const half=halves.get(key);
    const holiday=HOLIDAYS[d]?.kind??null;
    const leave=onLeave.has(key);
    const assignment=(baseline&&!half&&!leave)||holiday==='regular'?undefined:lookupDuty(p.id,d);
    const weekly=weeklyAt(p,d);
    const rest=assignment===undefined?weekly.restDays.includes(isoWeekday(d)):assignment===null;
    const source=assignment===undefined?'weekly' as const:'planner' as const;
    const assigned=assignment?bounds(d,assignment,ZONE):undefined;
    const clock=(value:string,night=false)=>at(night?addDays(d,1):d,Number(value.slice(0,2)),Number(value.slice(3)));
    let start=assigned?.start??clock(weekly.start);
    let end=assigned?.end??clock(weekly.end,weekly.end<weekly.start);
    const span=Math.round((Date.parse(end)-Date.parse(start))/60000);
    const meal=assignment?.breakMinutes??weekly.mealMinutes??(span>60?60:0);
    const mealStart=!assignment&&weekly.mealStart&&!half&&!leave&&!paidLunch&&!rest&&holiday!=='regular'
     ?clock(weekly.mealStart,weekly.mealStart<weekly.start):undefined;
    const paid=rest||holiday==='regular'?0:span-(paidLunch?0:meal);
    const scheduled=p.scheduleAvailable!==false&&!rest&&!leave&&holiday!=='regular';
    let pto=leave?paid:0;
    if(half&&scheduled){
      const first=Math.floor(paid/2);
      pto=half==='am'?first:paid-first;
      if(half==='am')start=plusMinutes(end,-(paid-first));
      else end=plusMinutes(start,first);
    }
    return {start,end,scheduled,assignment,source,rest,holiday,leave,half,pto,mealStart,
      breakMinutes:half||!scheduled?0:meal,unpaid:paidLunch||half||!scheduled?0:meal,
      minutes:scheduled?paid-pto:0};
  };
  const isScheduled = (p:DirectoryPerson,d:DateKey)=>dutyFor(p,d).scheduled;
  const shiftWindow = (p:DirectoryPerson,d:DateKey)=>{
    const {start,end}=dutyFor(p,d);
    return {start,end};
  };

  // ------------------------------------------------------------ attendance seed
  const events = new Map<UserId, AttendanceEvent[]>();
  const push = (p: DirectoryPerson, type: AttendanceEventType, occurredAt: string) => {
    if (Date.parse(occurredAt) > now().getTime()) return;
    const list = events.get(p.id) ?? [];
    list.push({ id: nextId('evt'), idempotencyKey: nextId('seed'), organizationId: ORG_ID, userId: p.id, type, occurredAt, source: 'mobile' });
    events.set(p.id, list);
  };

  const seedToday = today();
  const lastWeek = addDays(weekStart(seedToday), -7);
  /** Nine full weeks of history feed reports and trends. */
  const HISTORY_WEEKS = 9;
  const historyStart = addDays(weekStart(seedToday), -7 * HISTORY_WEEKS);
  const historicalOvertime: { p: DirectoryPerson; date: DateKey; minutes: number }[] = [];
  if (ds !== undefined) {
    for (const e of [...ds.events].sort((x, y) => x.occurredAt.localeCompare(y.occurredAt))) events.set(e.userId, [...(events.get(e.userId) ?? []), e]);
  } else onLeave.add(`u_nina|${seedToday}`);

  for (const p of ds === undefined ? people() : []) {
    for (const d of dateRange(historyStart, seedToday)) {
      const key = `${p.id}|${d}`;
      const jitterIn = (Math.abs(hash(`${key}in`)) % 9) - 6; // −6…+2 min
      const jitterOut = Math.abs(hash(`${key}out`)) % 9; // 0…8 min
      // Older weeks: realistic sick days, no-shows, late arrivals and approved OT,
      // with punctuality improving over time (a trend worth reporting).
      if (d < lastWeek && !p.restDays.includes(isoWeekday(d)) && HOLIDAYS[d]?.kind !== 'regular') {
        const h = Math.abs(hash(`${key}hist`));
        const weeksAgo = Math.floor((Date.parse(lastWeek) - Date.parse(d)) / (7 * 86_400_000));
        if ((p.role === 'staff' || p.role === 'supervisor') && h % 19 === 0) {
          onLeave.add(key); // sick leave
          continue;
        }
        if (p.role === 'staff' && h % 29 === 7) continue; // unexcused absence
        const window = shiftWindow(p, d);
        const lateEvery = weeksAgo >= 5 ? 9 : weeksAgo >= 3 ? 14 : 23;
        const clockIn = h % lateEvery === 0 ? plusMinutes(window.start, 8 + (h % 27)) : plusMinutes(window.start, jitterIn);
        const otMinutes = (p.role === 'staff' || p.role === 'supervisor') && h % 8 === 3 ? 45 + (h % 7) * 15 : 0;
        push(p, 'clock_in', clockIn);
        if (p.shift.night === true) {
          push(p, 'break_start', at(addDays(d, 1), 2, 0));
          push(p, 'break_end', at(addDays(d, 1), 3, 0));
        } else {
          push(p, 'break_start', at(d, 12, 0));
          push(p, 'break_end', at(d, 13, 0));
        }
        push(p, 'clock_out', plusMinutes(window.end, otMinutes > 0 ? otMinutes : jitterOut));
        if (otMinutes > 0) historicalOvertime.push({ p, date: d, minutes: otMinutes });
        continue;
      }
      // Scenario overrides that exercise every pay category.
      const restDayOt = p.id === 'u_jordan' && d === addDays(lastWeek, 5);
      if (!isScheduled(p, d) && !restDayOt) continue;
      if (p.id === 'u_lea' && d === seedToday) continue; // absent today

      const window = restDayOt ? { start: at(d, 9, 0), end: at(d, 19, 0) } : shiftWindow(p, d);
      const clockIn = p.id === 'u_sam' && d === seedToday ? plusMinutes(window.start, 24) : plusMinutes(window.start, jitterIn);
      let clockOut = plusMinutes(window.end, jitterOut);
      if (p.id === 'u_jordan' && d === addDays(lastWeek, 1)) clockOut = at(d, 20, 30); // ordinary OT
      if (p.id === 'u_priya' && d === addDays(lastWeek, 3)) clockOut = at(d, 22, 45); // OT into the night window
      if (p.id === 'u_omar' && d === addDays(lastWeek, 2)) clockOut = at(d, 20, 0);
      const missingOut = p.id === 'u_diego' && d === addDays(lastWeek, 4); // forgot to clock out

      push(p, 'clock_in', clockIn);
      if (p.shift.night === true) {
        push(p, 'break_start', at(addDays(d, 1), 2, 0));
        push(p, 'break_end', at(addDays(d, 1), 3, 0));
      } else {
        const lunchMinute = isoWeekday(d) % 2 === 0 ? 30 : 0;
        push(p, 'break_start', at(d, 12, lunchMinute));
        push(p, 'break_end', at(d, 13, lunchMinute));
      }
      if (!missingOut) push(p, 'clock_out', clockOut);
    }
  }

  const eventsOf = (id: UserId) => events.get(id) ?? [];
  const replayOf = (id: UserId) => replayAttendance(eventsOf(id), { timeZone: ZONE, now: now() });

  // ------------------------------------------------------------ tasks, balances
  const tasks = new Map<UserId, Task[]>();
  const tasksOf = (p: DirectoryPerson): Task[] => {
    const existing = tasks.get(p.id);
    if (existing !== undefined) return existing;
    if (ds !== undefined) return [];
    const t = (title: string, priority: Task['priority'], due?: number, status: Task['status'] = 'todo', link?: Task['link']): Task => ({
      id: nextId('task'),
      title,
      status,
      priority,
      assigneeId: p.id,
      createdById: p.managerId ?? p.id,
      ...(due !== undefined ? { due: addDays(seedToday, due) } : {}),
      ...(link !== undefined ? { link } : {}),
    });
    const list =
      p.role === 'staff'
        ? [
            t('Follow up on ticket #4821 escalation', 'high', -1),
            t('Update knowledge-base article on refunds', 'normal', 0),
            t('Submit last week’s timesheet', 'urgent', 0),
            t('Complete data privacy refresher', 'normal', 3),
            t('Shadow a Tier 3 call', 'low', 6),
            t('Read the new attendance policy', 'normal', -3, 'done'),
          ]
        : [
            t('Review Q4 coverage plan', 'high', -1),
            t('Clear pending approvals', 'urgent', 0, 'todo', { kind: 'approval', id: 'approvals', label: 'Approvals' }),
            t('Prepare shift handover notes', 'normal', 0, 'in_progress'),
            t('Complete data privacy refresher', 'normal', 3),
            t('1:1 coaching sessions', 'normal', 5),
            t('Collect holiday availability', 'low'),
            t('Submit November expense report', 'normal', -2, 'done'),
          ];
    tasks.set(p.id, list);
    return list;
  };

  for (const task of ds?.tasks ?? []) tasks.set(task.assigneeId, [...(tasks.get(task.assigneeId) ?? []), task]);

  const assignmentTarget=(id:UserId)=>{
    const employee=person(id);
    if(offboarded.has(id)||!chainOf(employee).includes(actor().id))throw new ApiError('forbidden','Outside your team.');
    ensure('work.assign',employee);
    return employee;
  };
  const balances = new Map<UserId, LeaveBalance[]>();
  const balancesOf = (p: DirectoryPerson): LeaveBalance[] => {
    const existing = balances.get(p.id);
    if (existing !== undefined) return existing;
    if (ds !== undefined) return [...(ds.balances[p.id] ?? [])];
    const used = Math.abs(hash(p.id)) % 5;
    const list = [
      { leaveTypeId: 'vacation', name: 'Vacation', available: 12 - used - 0.5, entitled: 15, hue: 225 },
      { leaveTypeId: 'sick', name: 'Sick leave', available: 7 - (used % 3), entitled: 7, hue: 150 },
      { leaveTypeId: 'wellness', name: 'Wellness day', available: 2, entitled: 2, hue: 285 },
    ];
    balances.set(p.id, list);
    return list;
  };

  // ------------------------------------------------------------ audit
  const auditLog: { id: string; at: string; actorId: UserId; action: string; detail: string }[] = [...(ds?.audit ?? [])];
  const audit = (actorId: UserId, action: string, detail: string, at = now().toISOString()) =>
    auditLog.push({ id: nextId('aud'), at, actorId, action, detail });

  const structureContext=()=>{
    const me=actor();
    const allowed=(permission:Permission)=>authorize(subjectOf(me),permission,{organizationId:ORG_ID},now()).allowed;
    const admin=allowed('admin.settings');
    const hr=allowed('people.view')&&allowed('people.view.sensitive');
    if(ds||!allowed('people.directory'))throw new ApiError('forbidden','Employee directory unavailable.');
    return {admin,private:hr,viewer:me.id,
      reports:(id:string)=>(me.role==='manager'||me.role==='supervisor')&&chainOf(person(UserId(id))).includes(me.id),
      active:(id:string)=>byId.has(UserId(id))&&!offboarded.has(UserId(id)),
      canManage:(id:string)=>hr&&byId.has(UserId(id))&&memberAccess(me,person(UserId(id))).canEdit,
      makeId:()=>nextId('unit')};
  };
  function updateDemoRecord(id:UserId,record?:EmployeeRecordPatch){
    let next={...structure,version:structure.version+1};
    if(record&&Object.keys(record).length>0){
      if(!structureContext().private) throw new ApiError('forbidden','Cannot edit private fields.');
      const {employeeId,...other}=record;
      if(employeeId!==undefined)next=changeStructure(structure,structure.version,
        {kind:'edit',users:[id],patch:{employeeId}}, {...structureContext(),canManage:()=>true});
      const changed={...privateChanges.get(id),...other};
      if(!validRecord(Object.fromEntries(Object.entries(changed).filter(([,v])=>v!==null))))throw new ApiError('invalid_record','Invalid employee details.');
      privateChanges.set(id,changed);
    }
    structure=next;
  }
  function settings() {
    const me = actor();
    if (ds || !authorize(subjectOf(me), 'admin.settings', { organizationId: ORG_ID }, now()).allowed)
      throw new ApiError('forbidden', 'Only workspace administrators can manage organization settings.');
    return settingsSchema.parse({ version: settingsVersion, profile: business, departments: units.departments, rules: restrictions });
  }


  // ------------------------------------------------------------ requests
  let routing=defaultRouting();
  const requests: RequestRecord[] = [];
  const submit = (requester: DirectoryPerson, payload: RequestPayload, submittedAt: string): RequestRecord => {
    const rule=routing.rules[payload.kind];
    const chain = buildApprovalChain(requester.id, orgMembers,rule.route);
    if (!chain.ok) throw new ApiError(chain.error.code, chain.error.message);
    const record: RequestRecord = { rule,id: nextId('req'), kind: payload.kind, payload, submittedAt, state: chain.value };
    requests.push(record);
    audit(requester.id, 'request.submitted', payload.kind, submittedAt);
    return record;
  };
  const seedDecide = (r: RequestRecord, by: string, decision: 'approve' | 'return', reason?: string, when: Date = now()) => {
    const result = decideApproval(r.state, UserId(by), decision, { now: when, ...(reason !== undefined ? { reason } : {}) });
    if (result.ok) {
      r.state = result.value;
      audit(UserId(by), `request.${decision}`, r.kind, when.toISOString());
    }
  };
  if (ds !== undefined) {
    for (const r of ds.requests) {
      requests.push({ ...r });
      // Approved leave and days off take people off the schedule.
      const pl = r.payload;
      if (r.state.status === 'approved' && (pl.kind === 'leave' || pl.kind === 'day_off')) markLeave(r.state.requesterId,pl);
    }
  }
  // Historical overtime: filed the next morning, decided along the chain within hours.
  for (const ot of historicalOvertime) {
    const filed = new Date(Date.parse(at(addDays(ot.date, 1), 9, 30)));
    const r = submit(ot.p, { kind: 'overtime', date: ot.date, minutes: ot.minutes, reason: 'Queue coverage' }, filed.toISOString());
    let t = filed.getTime();
    for (const step of r.state.steps) {
      t += (2 + (Math.abs(hash(r.id)) % 20)) * 3_600_000;
      seedDecide(r, step.approverId, 'approve', undefined, new Date(t));
    }
  }

  const P = (id: string) => person(UserId(id));
  const leave = (start: number, end: number, type = 'vacation'): RequestPayload => ({
    kind: 'leave',
    leaveTypeId: type,
    leaveType: LEAVE_POLICIES.find((x) => x.leaveTypeId === type)?.name ?? type,
    start: addDays(seedToday, start),
    end: addDays(seedToday, end),
    days: end - start + 1,
  });
  const dayOff = (offset: number, note?: string): RequestPayload => ({
    kind: 'day_off',
    start: addDays(seedToday, offset),
    end: addDays(seedToday, offset),
    days: 1,
    ...(note !== undefined ? { note } : {}),
  });

  if (ds === undefined) {
    submit(P('u_jordan'), { kind: 'overtime', date: addDays(lastWeek, 1), minutes: 150, reason: 'Customer escalation backlog' }, ago(55));
    submit(P('u_priya'), leave(8, 10), ago(95));
    submit(P('u_diego'), { kind: 'correction', date: addDays(lastWeek, 4), requestedAt: at(addDays(lastWeek, 5), 7, 4), note: 'Forgot to clock out after the night shift' }, ago(130));
    submit(P('u_priya'), { kind: 'overtime', date: addDays(lastWeek, 3), minutes: 225, reason: 'Month-end ticket surge' }, ago(200));
    seedDecide(submit(P('u_aiko'), dayOff(12, 'Family event'), ago(320)), 'u_maya', 'approve');
    submit(P('u_lea'), leave(15, 16), ago(240));
    seedDecide(submit(P('u_omar'), { kind: 'overtime', date: addDays(lastWeek, 2), minutes: 120, reason: 'Invoice run' }, ago(400)), 'u_kenji', 'approve');
    submit(P('u_kenji'), dayOff(6), ago(600));
    submit(P('u_maya'), leave(20, 21), ago(700));
    submit(P('u_elena'), leave(30, 32), ago(900));
    const approvedDayOff = submit(P('u_jordan'), dayOff(10, 'Graduation'), ago(2880));
    seedDecide(approvedDayOff, 'u_maya', 'approve');
    seedDecide(approvedDayOff, 'u_elena', 'approve');
    seedDecide(submit(P('u_nina'), leave(4, 5), ago(1500)), 'u_kenji', 'return', 'Overlaps with month-end close');
  }

  // ------------------------------------------------------------ timesheets
  const sheetState = new Map<string, SheetState>();
  const sheetKey = (id: UserId, start: DateKey) => `${id}|${start}`;
  const stateOf = (id: UserId, start: DateKey): SheetState => sheetState.get(sheetKey(id, start)) ?? { status: 'draft', history: [], version: 1 };

  const sessionsIn = (p: DirectoryPerson, start: DateKey, end: DateKey) =>
    replayOf(p.id).sessions.filter((s) => s.workDate >= start && s.workDate <= end);

  const sheetFor = (p: DirectoryPerson, start: DateKey): Timesheet => {
    const end = addDays(start, 6);
    const entries = sessionsIn(p, start, end)
      .filter((s) => s.clockOut !== undefined)
      .map((s) => {
        const totals = sessionTotals(s, now());
        return { date: s.workDate, workedMinutes: Math.round(totals.workedMs / 60_000), breakMinutes: Math.round(totals.breakMs / 60_000) };
      });
    return {
      id: `ts_${p.id}_${start}`,
      organizationId: ORG_ID,
      userId: p.id,
      ...(p.teamId !== undefined ? { teamId: p.teamId } : {}),
      departmentId: p.departmentId,
      managerChain: chainOf(p),
      periodStart: start,
      periodEnd: end,
      entries,
      adjustments: workforce.forWeek(p.id,start).flatMap(({author,row})=>row.status==='approved'?[{
        date:row.workDate,deltaMinutes:row.deltaMinutes,reason:row.reason,by:author,at:row.decidedAt??row.issuedAt,
      }]:[]),
      ...stateOf(p.id, start),
    };
  };

  const overtimeRequests = (p: DirectoryPerson, date: DateKey) =>
    requests.filter((r) => r.state.requesterId === p.id && r.payload.kind === 'overtime' && r.payload.date === date);
  const otMinutes = (rs: RequestRecord[], status: ApprovalState['status']) =>
    rs.filter((r) => r.state.status === status).reduce((n, r) => n + (r.payload.kind === 'overtime' ? r.payload.minutes : 0), 0);

  /** Replay approved interval edits before classification. Keep the physical
   * attendance record intact, including the actual unpaid pauses. */
  const effectiveSessions=(p:DirectoryPerson,start:DateKey,end:DateKey):WorkSession[]=>{
    const original=sessionsIn(p,start,end);
    if(ds) return verifiedSessions(original,ds.timeInputs?.days.get(p.id),start,end);
    const edits=workforce.changes(p.id,start,end).flatMap(({row})=>row.status==='approved'&&row.ranges?[row]:[]);
    if(!edits.length)return original;
    const dates=new Set(edits.map(r=>r.workDate));
    const results=original.filter(s=>!dates.has(s.workDate));
    for(const date of dates){
       let spans=original.filter(s=>s.workDate===date).flatMap(s=>s.clockOut?subtractSpans([{start:s.clockIn,end:s.clockOut}],
            s.breaks.map(b=>({start:b.start,end:b.end??s.clockOut!}))):[]);
       for(const row of edits.filter(c=>c.workDate===date))spans=correctSpans(spans,row.ranges!,row.deltaMinutes);
       results.push(...spans.map(s=>({workDate:date,clockIn:s.start,clockOut:s.end,breaks:[],overnight:localDateKey(new Date(s.end),ZONE)!==date})));
    }
    return results.sort((a,b)=>Date.parse(a.clockIn)-Date.parse(b.clockIn));
  };
  const unplacedOn = (id: UserId,date: DateKey) => {
    const source = evidenceFor(id,date)?.day;
    if (source) return (source.unplaced??0)+source.adjustments.reduce((n,c)=>n+(c.ranges.length?0:c.minutes),0);
    if (ds) return 0;
    return workforce.changes(id,date,date).reduce((n,c)=>n+(c.row.status==='approved'&&!c.row.ranges?c.row.deltaMinutes:0),0);
  };
  const unplacedDelta=(id:UserId,start:DateKey)=>dateRange(start,addDays(start,6)).reduce((n,d)=>n+unplacedOn(id,d),0);
  const classify = (p: DirectoryPerson, start: DateKey): TimesheetDay[] => {
    const sessions = effectiveSessions(p, start, addDays(start, 6));
    const raw=sessionsIn(p,start,addDays(start,6));
    return classifyWork(p,sessions).map((day) => {
      const rs = overtimeRequests(p, day.date);
      const daySessions = sessions.filter((s: WorkSession) => s.workDate === day.date);
      const breakMinutes = raw.filter(s=>s.workDate===day.date).reduce((n, s) => n + Math.round(sessionTotals(s, now()).breakMs / 60_000), 0);
      const holiday = HOLIDAYS[day.date];
      const firstIn = daySessions.map((s) => s.clockIn).sort()[0];
      const outs = daySessions.map((s) => s.clockOut);
      const lastOut = outs.includes(undefined) ? undefined : (outs as string[]).sort().at(-1);
      return {
        ...day,
        ...(firstIn !== undefined ? { firstIn } : {}),
        ...(lastOut !== undefined ? { lastOut } : {}),
        overtime: authorizeOvertime(day, evidenceFor(p.id,day.date)?.day.locked ? day.overtimeMinutes : otMinutes(rs, 'approved')),
        pendingOvertimeMinutes: otMinutes(rs, 'pending'),
        breakMinutes,
        ...(holiday !== undefined ? { holidayName: holiday.name } : {}),
      };
    });
  };

  const seedSheet = (id: string, to: TimesheetStatus, by: string) =>
    sheetState.set(sheetKey(UserId(id), lastWeek), {
      status: to,
      version: 2,
      history: [{ action: to === 'approved' ? 'approve' : 'submit', from: 'draft', to, by: UserId(by), at: ago(2000) }],
    });
  for (const sh of ds?.sheets ?? []) sheetState.set(sheetKey(sh.userId, sh.periodStart), sh.state);
  for (const p of ds === undefined ? people() : []) {
    if (!['u_jordan', 'u_sam', 'u_priya', 'u_diego'].includes(p.id)) seedSheet(p.id, 'approved', p.managerId ?? p.id);
    for (let w = 2; w <= HISTORY_WEEKS; w++) {
      sheetState.set(sheetKey(p.id, addDays(lastWeek, -7 * (w - 1))), {
        status: 'locked',
        version: 4,
        history: [{ action: 'lock', from: 'approved', to: 'locked', by: UserId('u_paulo'), at: ago(2000 + w * 10_080) }],
      });
    }
  }
  const lockedPeriods = new Set<DateKey>(ds?.lockedPeriods ?? Array.from({ length: HISTORY_WEEKS - 1 }, (_, i) => addDays(lastWeek, -7 * (i + 1))));
  const workforce = demoWorkforce({
    actor, people, person, members: orgMembers, sessions: sessionsIn, effectiveSessions, now, today, nextId, audit,
    checkRanges:(id:UserId,d:DateKey,delta:number,spans:TimeSpan[])=>hourData.checkRanges(id,d,delta,spans),
    status: (id, start) => lockedPeriods.has(start) ? 'locked' : stateOf(id, start).status,
  });

  const sheetTotals = (p: DirectoryPerson, start: DateKey) => {
    const days = classify(p, start);
    return {
      minutes: days.reduce((n, d) => n + d.workedMinutes, 0) + unplacedDelta(p.id,start),
      overtimeMinutes: days.reduce((n, d) => n + d.overtimeMinutes, 0),
    };
  };
  const readyForSubmission = (p: DirectoryPerson, start: DateKey) =>
    addDays(start, 6) < today() && !lockedPeriods.has(start) &&
    !sessionsIn(p, start, addDays(start, 6)).some(s => s.clockOut === undefined) &&
    !workforce.forWeek(p.id, start).some(c => c.row.status === 'pending') &&
    !dateRange(start,addDays(start,6)).some(d=>evidenceFor(p.id,d)?.day.pending) &&
    sheetTotals(p, start).minutes > 0;

  if (ds === undefined) {
    seedSheet('u_sam', 'submitted', 'u_sam');
    const sam = P('u_sam');
    submit(sam, { kind: 'timesheet', periodStart: lastWeek, ...sheetTotals(sam, lastWeek) }, ago(1440));
  }

  // ------------------------------------------------------------ views
  const stepViews = (s: ApprovalState): ApprovalStepView[] =>
    s.steps.map((st) => ({
      level: st.level,
      approver: view(person(st.approverId)),
      status: st.status,
      ...(st.decidedAt !== undefined ? { decidedAt: st.decidedAt } : {}),
      ...(st.reason !== undefined ? { reason: st.reason } : {}),
    }));

  /** Organization owners (org.manage) may decide any request at any stage. */
  const isOwner = (me: DirectoryPerson) => authorize(subjectOf(me), 'org.manage', { organizationId: ORG_ID }, now()).allowed;
  const canDecideRecord = (r: RequestRecord, me: DirectoryPerson) =>
    r.state.status === 'pending' &&
    r.state.requesterId !== me.id &&
    (currentApprovers(r.state).includes(me.id) || (isOwner(me) && r.state.routing!=='sequential')) &&
    can(DECIDE_PERMISSION[r.kind], person(r.state.requesterId));

  const toItem = (r: RequestRecord, me: DirectoryPerson): ApprovalItem => {
    const requester = person(r.state.requesterId);
    const decidable = canDecideRecord(r, me);
    const current = r.state.steps.find((s) => s.status === 'pending');
    return {
      id: r.id,
      kind: r.kind,
      payload: r.payload,
      requester: view(requester),
      ...(requester.teamName !== undefined ? { teamName: requester.teamName } : {}),
      submittedAt: r.submittedAt,
      status: r.state.status,
      steps: stepViews(r.state),
      canDecide: decidable,
      ...(decidable ? { actingAs: current?.approverId === me.id ? current.level : ('manager' as const) } : {}),
    };
  };

  const toMyRequest = (r: RequestRecord): MyRequest => ({
    id: r.id,
    kind: r.kind,
    payload: r.payload,
    status: r.state.status,
    submittedAt: r.submittedAt,
    steps: stepViews(r.state),
  });

  const memberStatus = (p: DirectoryPerson) => {
    const d = today();
    const replay = replayOf(p.id);
    const sessions = effectiveSessions(p,d,d);
    const session = replay.sessions.find((s) => s.clockOut === undefined) ?? sessions[0];
    const isToday = session !== undefined && session.workDate === d;
    const todayMinutes = session && !isToday ? Math.floor(sessionTotals(session, now()).workedMs / 60_000)
      : Math.max(0,Math.floor(sessions.reduce((n,s)=>n+sessionTotals(s,now()).workedMs,0)/60_000)+unplacedOn(p.id,d));
    const scheduled = isScheduled(p, d);
    const window = shiftWindow(p, d);
    const late = isToday && scheduled ? Math.round((Date.parse(session.clockIn) - Date.parse(window.start)) / 60_000) : 0;
    const extra = {
      todayMinutes,
      ...(session !== undefined && (isToday || session.clockOut === undefined) ? { clockIn: session.clockIn } : {}),
      ...(late > 5 ? { lateByMinutes: late } : {}),
    };
    const withStatus = (status: MemberStatus) => ({ status, ...extra });
    // An open session past the max shift length is a missed clock-out, not "working".
    if (session !== undefined && session.clockOut === undefined && replay.exceptions.some((x) => x.kind === 'missed_clock_out' && x.at === session.clockIn)) {
      return { status: 'missed_punch' as const, todayMinutes: 0, clockIn: session.clockIn };
    }
    if (replay.status === 'working' || replay.status === 'on_break') return withStatus(replay.status);
    if (isToday) return withStatus('done');
    if (!scheduled) return withStatus('off');
    const t = now().getTime();
    if (t < Date.parse(window.start) + 5 * 60_000) return withStatus('not_started');
    if (t < Date.parse(window.end)) return withStatus('late');
    return withStatus('absent');
  };

  const teamOf = (me: DirectoryPerson): TeamMember[] => {
    const ws = weekStart(today());
    return people().filter((p) => p.id !== me.id && can('attendance.view', p) &&
      ((me.role !== 'supervisor' && me.role !== 'manager') || workforce.scope(me, p.id))).map((p) => {
      const days = classifyWork(p,effectiveSessions(p, ws, addDays(ws, 6)));
      const open = replayOf(p.id).sessions.find((s) => s.clockOut === undefined && s.workDate >= ws);
      const openMinutes = open !== undefined ? Math.floor(sessionTotals(open, now()).workedMs / 60_000) : 0;
      const manager = p.managerId !== undefined ? byId.get(p.managerId) : undefined;
      return {
        person: view(p),
        role: p.role,
        ...(p.teamName !== undefined ? { teamName: p.teamName } : {}),
        ...(manager !== undefined ? { managerName: manager.name } : {}),
        ...memberStatus(p),
        weekMinutes: days.reduce((n, d) => n + d.workedMinutes, 0) + openMinutes +
          unplacedDelta(p.id,ws),
        weekOvertimeMinutes: days.reduce((n, d) => n + d.overtimeMinutes, 0),
        weekNightMinutes: days.reduce((n, d) => n + d.nightMinutes, 0),
        pendingRequests: requests.filter((r) => r.state.requesterId === p.id && r.state.status === 'pending').length,
      };
    });
  };

  const snapshot = (p: DirectoryPerson): AttendanceSnapshot => {
    const t = now();
    const replay = replayOf(p.id);
    const d = today();
    const open = replay.sessions.find((s) => s.clockOut === undefined);
    const todays = open ?? [...replay.sessions].reverse().find((s) => s.workDate === d);
    const ws = weekStart(d);
    const weekWorkedMinutes = Math.max(0, Math.floor(
      effectiveSessions(p,ws,d).reduce((sum, s) => sum + sessionTotals(s, t).workedMs, 0) / 60_000,
    )+unplacedDelta(p.id,ws));
    const scheduledTodayMinutes = dutyFor(p,open?.workDate??d).minutes;
    return {
      status: replay.status,
      ...(todays !== undefined ? { today: todays } : {}),
      events: todays === undefined ? [] : eventsOf(p.id).filter((e) => Date.parse(e.occurredAt) >= Date.parse(todays.clockIn)),
      exceptions: replay.exceptions.filter((x) => Date.parse(x.at) >= Date.parse(at(ws, 0, 0))),
      weekWorkedMinutes,
      scheduledTodayMinutes,
    };
  };

  const evaluate = (me: DirectoryPerson, input: TimeOffInput) => {
    const base = { organizationId: ORG_ID, userId: me.id, start: input.start, end: input.end };
    const existing = requests
      .filter((r) => r.state.requesterId === me.id && (r.state.status === 'pending' || r.state.status === 'approved'))
      .flatMap((r) => (r.payload.kind === 'leave' || r.payload.kind === 'day_off' ? [{ start: r.payload.start, end: r.payload.end }] : []));
    const draft =
      input.kind === 'day_off'
        ? ({ ...base, kind: 'day_off' } as const)
        : ({ ...base, kind: 'leave', leaveTypeId: input.leaveTypeId ?? '', ...(input.halfDay !== undefined ? { halfDay: input.halfDay } : {}) } as const);
    const policy = LEAVE_POLICIES.find((p) => p.leaveTypeId === input.leaveTypeId);
    const balance = balancesOf(me).find((b) => b.leaveTypeId === input.leaveTypeId);
    const result = evaluateTimeOff(draft, {
      today: today(),
      existing,
      isWorkingDay: d => isWorkday(me,d),
      ...(policy !== undefined ? { policy } : {}),
      ...(balance !== undefined ? { availableBalance: balance.available } : {}),
    });
    if (!result.ok) throw new ApiError(result.error.code, result.error.message);
    return result.value;
  };


  // ------------------------------------------------------------ reporting
  const isWorkday = (p: DirectoryPerson, d: DateKey) => p.scheduleAvailable !== false && !dutyFor(p,d).rest && HOLIDAYS[d]?.kind !== 'regular';
  const groupName = (p: DirectoryPerson) => p.teamName ?? DEPARTMENTS[p.departmentId] ?? p.departmentId;

  /** One record per person per day: the single source for every attendance report. */
  const recordsFor = (p: DirectoryPerson, from: DateKey, to: DateKey): DayRecord[] => {
    const replay = replayOf(p.id);
    const sessions = effectiveSessions(p, from, to);
    const missedDays = new Set(replay.sessions.filter((s) => s.clockOut === undefined &&
      replay.exceptions.some((x) => x.kind === 'missed_clock_out' && x.at === s.clockIn)).map(s => s.workDate));
    const classified = new Map(classifyWork(p,sessions).map((d) => [d.date, d]));
    return dateRange(from, to).map((d) => {
      const session = sessions.find((x) => x.workDate === d);
      const missed = missedDays.has(d);
      const verified=evidenceFor(p.id,d)?.day;
      const holiday = verified?.schedule ? verified.schedule.holiday??undefined : HOLIDAYS[d]?.kind;
      const c = classified.get(d);
      const record = buildDayRecord({
        userId: p.id,
        date: d,
        ...(isScheduled(p,d) ? { scheduledStart: shiftWindow(p, d).start } : {}),
        onLeave: verified?.schedule ? ['full','day_off'].includes(verified.schedule.leave) : onLeave.has(`${p.id}|${d}`),
        ...(holiday !== undefined ? { holiday } : {}),
        ...(session !== undefined ? { clockIn: session.clockIn } : {}),
        ...(c !== undefined ? { classified: c } : {}),
        missedPunch: missed,
      });
      // A legacy minute-only correction affects totals without inventing an
      // arrival, night work, a premium or a clock-out.
      const delta=unplacedOn(p.id,d);
      return delta ? {...record,workedMinutes:Math.max(0,record.workedMinutes+delta)} : record;
    });
  };

  /** Completed days only: reports end yesterday; today is live in the Team view. */
  const periodFor = (weeks: number) => {
    const to = addDays(today(), -1);
    const from = addDays(to, -7 * weeks + 1);
    return { from, to, prevFrom: addDays(from, -7 * weeks), prevTo: addDays(from, -1) };
  };
  const trendStarts = (n = 8) => {
    const lastComplete = addDays(weekStart(today()), -7);
    return Array.from({ length: n }, (_, i) => addDays(lastComplete, -7 * (n - 1 - i)));
  };
  const scopedPeople = (me: DirectoryPerson) => people().filter((p) => p.id !== me.id && can('attendance.view', p));
  const hasOrgReports = (me: DirectoryPerson) => authorize(subjectOf(me), 'reports.organization', { organizationId: ORG_ID }, now()).allowed;

  const approvalRecords = (people: readonly DirectoryPerson[]) => {
    const ids = new Set(people.map((p) => p.id));
    return requests
      // Cancelled requests (the requester left) were never decided: not part of turnaround.
      .filter((r) => ids.has(r.state.requesterId) && r.state.status !== 'cancelled')
      .map((r) => {
        const status = r.state.status as 'pending' | 'approved' | 'returned';
        const decided = r.state.status === 'pending' ? undefined : [...r.state.steps].reverse().find((x) => x.decidedAt !== undefined)?.decidedAt;
        return { kind: r.kind, submittedAt: r.submittedAt, status, ...(decided !== undefined ? { decidedAt: decided } : {}) };
      });
  };

  const payrollFor = (people: readonly DirectoryPerson[], start: DateKey) =>
    buildPayrollRegister(
      people.map((p) => {
        const approved = new Map<DateKey, number>();
        for (const r of requests) {
          if (r.state.requesterId === p.id && r.state.status === 'approved' && r.payload.kind === 'overtime') {
            approved.set(r.payload.date, (approved.get(r.payload.date) ?? 0) + r.payload.minutes);
          }
        }
        return {
          userId: p.id,
          name: p.name,
          days: classify(p, start),
          approvedOvertime: approved,
          timeReview: workforce.forWeek(p.id,start).some(c=>c.row.status!=='returned') ||
            dateRange(start,addDays(start,6)).some(d=>{
              const item=evidenceFor(p.id,d)?.day;
              return item&&!item.locked&&(item.pending||item.adjustments.length>0);
            }),
          timesheetStatus: stateOf(p.id, start).status,
          missedPunches: recordsFor(p, start, addDays(start, 6)).filter((x) => x.missedPunch).length,
        };
      }),
      PH_DEFAULT_PAY_POLICY,
    );

  const seesSchedule = (p: DirectoryPerson) => p.scheduleAvailable !== false && (p.id === actor().id || can('schedule.view', p) || can('attendance.view', p) || can('timesheet.view', p));
  const seesHierarchy = (p: DirectoryPerson) => p.id === actor().id || can('people.view', p) || seesSchedule(p) || can('timeoff.approve', p) || can('timesheet.approve', p) || can('attendance.correct', p);
  const directoryEntry = (p: DirectoryPerson): DirectoryEntry => {
    const manager = p.managerId !== undefined && seesHierarchy(p) ? byId.get(p.managerId) : undefined;
    return {
      person: view(p),
      role: p.role,
      ...(p.teamId !== undefined ? { teamId: p.teamId } : {}),
      ...(p.teamName !== undefined ? { teamName: p.teamName } : {}),
      department: DEPARTMENTS[p.departmentId] ?? p.departmentId,
      departmentKey: p.departmentId,
      ...(manager !== undefined ? { manager: view(manager) } : {}),
    };
  };

  const deals: Deal[] = ds !== undefined ? [...ds.deals] : [
    ['Contact-center renewal', 'Meridian Telecom', 'proposal', 4_800_000_00, 12],
    ['Billing BPO expansion', 'Harbor Freight PH', 'negotiation', 2_350_000_00, 20],
    ['Night support pilot', 'Luzon Health', 'qualified', 950_000_00, 35],
    ['Collections program', 'Visayas Bank', 'lead', 1_600_000_00, 60],
    ['QA outsourcing', 'Archipelago Air', 'won', 1_200_000_00, -10],
    ['Chat support add-on', 'Meridian Telecom', 'won', 640_000_00, -25],
    ['Multilingual desk', 'Pacific Retail', 'lost', 780_000_00, -18],
    ['Workforce analytics', 'Northstar Logistics', 'proposal', 1_150_000_00, 28],
  ].map(([name, account, stage, amount, days], i) => ({
    id: `deal_${i + 1}`,
    name: String(name),
    account: String(account),
    ownerName: i % 2 === 0 ? 'Rafael Mendoza' : 'Elena Cruz',
    stage: stage as Deal['stage'],
    amountMinor: Number(amount),
    currency: 'PHP',
    closeDate: addDays(seedToday, Number(days)),
  }));
  const salesVisible=(p:DirectoryPerson)=>authorize(subjectOf(p),'crm.view',{organizationId:ORG_ID},now()).allowed;
  const sales=demoSales({
    organization:ORG_ID,today,next:nextId,deals,
    actor:()=>{
      const me=actor();
      return {id:me.id,enabled:!ds&&salesVisible(me),owner:me.role==='owner',manage:!ds&&me.role==='owner'&&
        authorize(subjectOf(me),'crm.manage',{organizationId:ORG_ID},now()).allowed};
    },
    reps:()=>people().filter(p=>p.role!=='owner').map(p=>({id:p.id,name:p.name,enabled:salesVisible(p)})),
    audit:(action,id)=>audit(actor().id,action,id),
  });
  const history = new Map<string, import('./types').DealActivity[]>();
  const logDeal = (deal: Deal, action: import('./types').DealActivity['action']) => {
    if(!ds)sales.capture(deal);
    history.set(deal.id, [{ at: now().toISOString(), action, stage: deal.stage }, ...(history.get(deal.id) ?? [])]);
    audit(actor().id, 'crm.' + action, deal.id);
  };
  const decideOne = (id:string,decision:'approve'|'return',reason?:string) => {
    const me = actor();
    const r = requests.find((x) => x.id === id);
    if (r === undefined) throw new ApiError('not_found', 'This request no longer exists.');
    const requester = person(r.state.requesterId);
    if (requester.id === me.id) throw new ApiError('self_approval', 'You cannot decide your own request.');
    const inChain = currentApprovers(r.state).includes(me.id);
    if (r.state.status === 'pending' && (inChain || isOwner(me))) ensure(DECIDE_PERMISSION[r.kind], requester);
    const override = !inChain && isOwner(me);
    const result = decideApproval(r.state, me.id, decision, { now: now(), override, ...(reason !== undefined ? { reason } : {}) });
    if (!result.ok) throw new ApiError(result.error.code, result.error.message);

    // Validate dependent records BEFORE committing, so a decision is never half-applied.
    const p0 = r.payload;
    if (p0.kind === 'timesheet' && decision === 'approve') {
      const current = sheetTotals(requester, p0.periodStart);
      if (!readyForSubmission(requester, p0.periodStart) || current.minutes !== p0.minutes ||
          current.overtimeMinutes !== p0.overtimeMinutes) {
        throw new ApiError('conflict', 'Hours changed or are under review. Return the timesheet for resubmission.');
      }
    }
    let sheetUpdate: SheetState | undefined;
    if (p0.kind === 'timesheet' && result.value.status !== 'pending') {
      const t = transitionTimesheet(sheetFor(requester, p0.periodStart), result.value.status === 'approved' ? 'approve' : 'return', subjectOf(me), {
        now: now(),
        ...(reason !== undefined ? { reason } : {}),
      });
      if (!t.ok) throw new ApiError(t.error.code, t.error.message);
      sheetUpdate = { status: t.value.status, history: [...t.value.history], version: t.value.version };
    }
    r.state = result.value;
    audit(me.id, `request.${decision}`, `${r.kind} · ${requester.name}`);
    if (sheetUpdate !== undefined && p0.kind === 'timesheet') sheetState.set(sheetKey(requester.id, p0.periodStart), sheetUpdate);

    // Effects of a FINAL decision on the authoritative records.
    const p = r.payload;
    const approved = r.state.status === 'approved';
    if (approved && p.kind === 'leave') {
      balances.set(requester.id, balancesOf(requester).map((b) => (b.leaveTypeId === p.leaveTypeId ? { ...b, available: b.available - p.days } : b)));
    }
    if (approved && (p.kind === 'leave' || p.kind === 'day_off')) {
      markLeave(requester.id,p);
    }
    if (approved && p.kind === 'correction' && p.requestedAt) {
      events.set(requester.id, [
        ...eventsOf(requester.id),
        { id: nextId('evt'), idempotencyKey: nextId('corr'), organizationId: ORG_ID, userId: requester.id, type: 'clock_out', occurredAt: p.requestedAt, source: 'correction', note: p.note },
      ]);
    }
  };

  const readNotifications = new Set<string>();

  const respond = async <T>(fn: () => T): Promise<T> => {
    const persona = options.getPersona();
    const generation = options.sessionGeneration?.();
    await delay(latency);
    if (persona !== options.getPersona() || generation !== options.sessionGeneration?.())
      throw new ApiError('forbidden', 'Your workspace changed. Reopen this view.');
    return fn();
  };

  const audits = ds===undefined ? createDemoAudits({
    people:people(), actor, members:orgMembers, start:addDays(lastWeek,-7), now, audit,
    totals:(p,start)=>{
      const days=classify(p,start);
      return {worked:days.reduce((n,d)=>n+d.workedMinutes,0),overtime:days.reduce((n,d)=>n+d.overtimeMinutes,0)};
    },
  }) : undefined;
  const requiredAudits = () => {
    if (!audits) throw new ApiError('forbidden', 'Payroll audit requires server verification.');
    return audits;
  };

  function recordPunch(type:AttendanceEventType,idempotencyKey:string,occurredAt:string) {
    const me=actor();
    ensure('attendance.clock',me);
    const candidate:AttendanceEvent={id:nextId('evt'),idempotencyKey,organizationId:ORG_ID,userId:me.id,type,occurredAt,source:'mobile'};
    const result=recordEvent(eventsOf(me.id),candidate,{timeZone:ZONE,now:now()});
    if(!result.ok)throw new ApiError(result.error.code,result.error.message);
    if(!result.value.duplicate){
      events.set(me.id,[...eventsOf(me.id),result.value.event]);
      audit(me.id,'attendance.'+type,'mobile');
    }
  }
  const planFor=(p:DirectoryPerson,d:DateKey,r:HoursRule):ShiftPlan|null=>{
    if(p.scheduleAvailable===false)return null;
    const {holiday,rest,start,end,scheduled,source,leave,half,pto,unpaid,mealStart}=dutyFor(p,d,false,isPaid('lunch',r));
    const off=leave&&requests.some(rec=>rec.state.status==='approved'&&rec.state.requesterId===p.id&&rec.payload.kind==='day_off'&&
        rec.payload.start<=d&&rec.payload.end>=d);
    return {holiday,rest,start:scheduled?start:null,end:scheduled?end:null,source,unpaid,...(mealStart?{mealStart}:{}),
      pto:off?0:Math.min(1440,pto),leave:leave?off?'day_off':'full':half&&scheduled?'half':'none'};
  };
  const hourData:ReturnType<typeof createDemoHours>=createDemoHours({
    org:ORG_ID,zone:ZONE,actor,now,employee:person,plan:planFor,sessions:sessionsIn,events:eventsOf,
    access:(id)=>{
      if(ds||!orgMembers.has(id)||!can('timesheet.view',actor()))return undefined;
      return workforce.scope(actor(),id)?.mode;
    },
    allow:permission=>{
      if(ds)throw new ApiError('forbidden','Use the verified workspace.');
      if(permission==='admin')settings();
      else ensure(permission==='clock'?'attendance.clock':'attendance.view',actor());
    },
    canSeeAudit:async(id,from,to,revision)=>(await requiredAudits().payrollAudits(from)).some(row=>row.userId===id&&row.revision===revision&&row.periodEnd===to&&!!row.completedAt),
    audit:(action,detail)=>audit(actor().id,action,detail),
    locked:(id,d)=>lockedPeriods.has(weekStart(d))||stateOf(id,weekStart(d)).status==='locked',
    overtime:(p,d)=>otMinutes(overtimeRequests(p,d),'approved'),
    changes:(id,d)=>workforce.forWeek(id,weekStart(d)).map(c=>c.row).filter(r=>r.workDate===d),
    startUnpaid:(key,at)=>recordPunch('break_start',key,at)
  });
  if(!ds)ruleOn=hourData.ruleFor;
  paidLunchOn=(d)=>{ const rule=ruleOn(d); return rule ? isPaid('lunch',rule) : false; };

  // ------------------------------------------------------------ API
  const api:NForceApi={
    ...hourData.api,
    workingHoursPage:async p=>{
      const me=actor().id;
      checkTeamPage(p,me);
      const roster=await api.hourRoster();
      if(p.userIds.some(id=>!roster.people.some(m=>m.userId===id)))throw new ApiError('forbidden','Team unavailable.');
      const results=await Promise.all(p.userIds.map(userId=>api.workingHours({userId,from:p.from,to:p.to})));
      if(actor().id!==me)throw new ApiError('forbidden','Workspace changed.');
      return results;
    },
    hourRoster:()=>respond(()=>{
      const me=actor();
      if(ds)throw new ApiError('forbidden','Use the verified workspace.');
      const list=people().flatMap(p=>{
        const scope=workforce.scope(me,p.id);
        if(!scope||!scope.depth||!can('timesheet.view',p))return [];
        const chain=chainOf(p);
        const managers=(scope.depth<0 ? chain : chain.slice(0,scope.depth)).map(id=>person(id).name);
        return [{userId:p.id,name:p.name,managers,team:p.teamName??null,department:DEPARTMENTS[p.departmentId]??null}];
      });
      return {organizationId:ORG_ID,viewerId:me.id,...(Object.keys(hourData.labels()).length?{labels:hourData.labels()}:{}),people:list.sort((a,b)=>a.name.localeCompare(b.name)||a.userId.localeCompare(b.userId))};
    }),
    ...sales.api,
    ...demoPerformance({
      organization:ORG_ID,current:()=>{
        if(ds||offboarded.has(actor().id))throw new ApiError('forbidden','Reviews unavailable.');
        return actor().id;
      },today,next:nextId,audit:(action,id)=>audit(actor().id,action,id),departments:()=>units.departments,
      context:()=>{
        const me=actor();
        const manage=['owner','hr'].includes(me.role)&&can('people.manage',me)&&can('people.view.sensitive',me);
        const organizationScope=['owner','hr','executive','operations'].includes(me.role)&&can('reports.team',me);
        return {manage,organizationScope,people:people().map(p=>({
          id:p.id,name:p.name,departmentId:p.departmentId==='unassigned'?null:p.departmentId,department:DEPARTMENTS[p.departmentId]??'—',
          authority:me.id===p.id?'self':manage?'hr':(me.role==='manager'||me.role==='supervisor')&&chainOf(p).includes(me.id)&&can('reports.team',p)?me.role:null,
        }))};
      },
      measure:(id,{from,to})=>{
        const p=P(id),tasks=tasksOf(p).filter(t=>t.due&&t.due>=from&&t.due<=to);
        let approvedMinutes=0;
        for(let week=addDays(from,(8-isoWeekday(from))%7);addDays(week,6)<=to;week=addDays(week,7)){
          if(['approved','locked'].includes(stateOf(p.id,week).status))approvedMinutes+=sheetTotals(p,week).minutes;
        }
        return {approvedMinutes,due:tasks.length,finished:tasks.filter(t=>t.status==='done').length};
      },
    }),
    ...demoViews(()=>{
      const me=actor();
      if(ds||offboarded.has(me.id))throw new ApiError('forbidden','Preferences unavailable.');
      return {id:me.id,department:me.departmentId,admin:authorize(subjectOf(me),'admin.settings',{organizationId:ORG_ID},now()).allowed,
        departments:units.departments.map(d=>d.id),audit:(id)=>audit(me.id,'dashboard.updated',id)};
    }),
    payrollAudits: async period => requiredAudits().payrollAudits(period),
    completeAudit: async (row, finding, note) => requiredAudits().completeAudit(row, finding, note),
    prepareRelease: async row => requiredAudits().prepareRelease(row),
    authorizeRelease: async row => requiredAudits().authorizeRelease(row),
    directoryBatch:(version,input)=>respond(()=>{
      const me=actor(),s=subjectOf(me);
      if(ds||!authorize(s,'people.manage',{organizationId:ORG_ID},now()).allowed)throw new ApiError('forbidden','Cannot manage employees.');
      if(version!==structure.version)throw new ApiError('conflict','The directory changed. Reload before saving.');
      const batch=batchSchema.safeParse(input);
      if(!batch.success)throw new ApiError('invalid','Check the employee rows.');
      const b=batch.data;
      const prepared:DirectoryPerson[]=[];
      if(b.kind==='invite'){
        checkControl('people.create');
        for(const row of b.rows){
          if(!canAssignRole(s,row.role,{now:now()}).allowed)throw new ApiError('escalation','Cannot assign this role.');
          if(invitedEmails.has(row.email))throw new ApiError('conflict','Duplicate employee address.');
          const manager=person(UserId(row.managerId));
          if(offboarded.has(manager.id))throw new ApiError('invalid','Inactive manager.');
          const a=stageAssignment({departmentId:row.departmentId,teamId:row.teamId},units,{departmentId:null},nextId);
          prepared.push(mk('u_'+nextId('emp'),row.name,row.title,row.role,Math.abs(hash(row.name))%360,{
            departmentId:DepartmentId(a.departmentId??'unassigned'),managerId:manager.id,
            ...(a.team?{teamId:TeamId(a.team.id),teamName:a.team.name}:{})}));
        }
      }else{
        const c=b.change;
        const proposed=new Map(orgMembers);
        if(c.managerId&&!orgMembers.has(UserId(c.managerId)))throw new ApiError('invalid','Inactive manager.');
        for(const id of b.users){
          const p=person(UserId(id));
          if(!memberAccess(me,p).canEdit)throw new ApiError('forbidden','A selected employee cannot be edited.');
          const a=stageAssignment(c.placement??{},units,{departmentId:p.departmentId==='unassigned'?null:p.departmentId,teamId:p.teamId},nextId);
          const {teamId:_id,teamName:_team,...base}=p;
          const next={...base,title:c.title??p.title,managerId:c.managerId?UserId(c.managerId):p.managerId,
            departmentId:DepartmentId(a.departmentId??'unassigned'),...(a.team?{teamId:TeamId(a.team.id),teamName:a.team.name}:{})};
          proposed.set(next.id,{id:next.id,managerId:next.managerId,roles:[next.role]});
          prepared.push(next);
        }
        if(prepared.some(p=>!managerChain(p.id,proposed).ok))throw new ApiError('invalid','That transfer would create a reporting loop.');
      }
      for(const [idx,p] of prepared.entries()){
        replacePerson(p);
        if(b.kind==='invite'){
          const email=b.rows[idx]!.email;
          invitedEmails.add(email);
          privateChanges.set(p.id,{workEmail:email});
          balances.set(p.id,LEAVE_POLICIES.filter(l=>l.annualDays>0).map((l,j)=>({
            leaveTypeId:l.leaveTypeId,name:l.name,available:l.annualDays,entitled:l.annualDays,hue:[225,150,285][j]??225,
          })));
        }
      }
      structure={...structure,version:structure.version+1};
      if(b.kind==='transfer')reroutePending();
      audit(me.id,'directory.'+b.kind,'Employees · '+prepared.length);
      return prepared.length;
    }),
    companyStructure:()=>respond(()=>visibleStructure(structure,structureContext())),
    updateStructure:(version,change)=>respond(()=>{
      const ctx=structureContext();
      structure=changeStructure(structure,version,change,ctx);
      audit(actor().id,'structure.'+change.kind,'Revision '+structure.version+(change.kind==='edit'?' · '+change.users.length:''));
      return visibleStructure(structure,ctx);
    }),
    roleCatalog: () => respond(() => {
      settings();
      return roleCatalogSchema.parse(roles);
    }),
    updateRoles: (version,change) => respond(() => {
      settings();
      const me=actor();
      if(!isOwner(me))throw new ApiError('forbidden','Only owners can change roles.');
      roles=applyRoleChange(roles,version,change,people().filter(p=>p.role!=='owner'&&p.id!==me.id).map(p=>p.id),()=>nextId('profile'));
      audit(me.id,'access.'+change.kind,'Revision '+roles.version+' · '+(change.kind==='set'?change.userId+' · '+change.ids.length:
        (change.id??(change.kind==='save'?roles.profiles.at(-1)?.id:'default'))+('users' in change?' · '+change.users.length:'')));
      return roleCatalogSchema.parse(roles);
    }),
    authorizeExport: (area,format,count) => respond(() => {
      const me=actor();
      if(ds || offboarded.has(me.id))throw new ApiError('forbidden','Unavailable.');
      validateExport(limitsOf(me),area,format,count);
      if(area==='sales'&&!salesVisible(me))throw new ApiError('forbidden','Sales access required.');
      audit(me.id,'table.export',area+' · '+format+' · '+count);
    }),
    organizationSettings: () => respond(settings),
    updateOrganization: (version, input) => respond(() => {
      settings();
      const me = actor();
      if (version !== settingsVersion) throw new ApiError('conflict', 'Settings changed. Reload the latest version.');
      const parsed = changeSchema.safeParse(input);
      if (!parsed.success) throw new ApiError('invalid', 'Check the organization details.');
      const change = parsed.data;
      if (change.kind === 'profile') {
        business = change.profile;
      } else if (change.kind === 'department') {
        if (change.id !== null && !units.departments.some(d => d.id === change.id))
          throw new ApiError('invalid', 'Unknown department.');
        if (units.departments.some(d => d.id !== change.id && d.name.toLowerCase() === change.name.toLowerCase()))
          throw new ApiError('conflict', 'This department name is already used.');
        const id = change.id ?? nextId('dept');
        const departments = [...units.departments.filter(d => d.id !== id), { id, name: change.name }];
        units = { ...units, departments };
        DEPARTMENTS[id] = change.name;
      } else {
        if (!isOwner(me)) throw new ApiError('forbidden', 'Only owners can change access rules.');
        const rule = change.rule;
        if (!validTarget(rule, units.departments, people())) throw new ApiError('invalid', 'Unknown policy target.');
        restrictions = restrictions.filter(r => r.scope !== rule.scope || r.id !== rule.id);
        if (rule.blocked.length || rule.sales) restrictions.push(rule);
      }
      settingsVersion++;
      audit(me.id, 'organization.' + change.kind, change.kind === 'access'
        ? change.rule.scope + ' · ' + change.rule.id + ' · ' + (change.rule.blocked.join(', ') || 'default') + ' · CRM ' + (change.rule.sales ?? 'default')
        : 'Revision ' + settingsVersion);
      return settings();
    }),
    session: () =>
      respond((): SessionInfo => {
        const me = actor();
        const s = subjectOf(me);
        const manager = me.managerId !== undefined ? byId.get(me.managerId) : undefined;
        return {
          user: view(me),
          organization: { id: ORG_ID, name: business.name, timeZone: ZONE },
          identity: { ...(limitsOf(me)?{limits:[...(limitsOf(me)??[])],profileName:profileFor(roles,me.id)?.name}:{}), sales: salesFor(me), name: business.name, logo: business.logo, color: business.color, blocked: profileOperations(blocking(restrictions, me.role, me.departmentId, me.id), limitsOf(me)) },
          role: me.role,
          ...(me.teamName !== undefined ? { teamName: me.teamName } : {}),
          ...(manager !== undefined ? { manager: view(manager) } : {}),
          modules: visibleModules(s, now()),
          widgets: homeWidgets(s, now()),
          payPolicy: PH_DEFAULT_PAY_POLICY,
          reports: {
            executive: authorize(s, 'reports.team', { organizationId: ORG_ID, departmentId: me.departmentId }, now()).allowed,
            organization: hasOrgReports(me),
          },
          capabilities: {
            manageDeals: authorize(s, 'crm.manage', { organizationId: ORG_ID }, now()).allowed,
            manageSettings: authorize(s, 'admin.settings', { organizationId: ORG_ID }, now()).allowed,
            managePeople: authorize(s, 'people.manage', { organizationId: ORG_ID }, now()).allowed,
            offboard: authorize(s, 'people.offboard', { organizationId: ORG_ID }, now()).allowed,
            assignableRoles: assignableRoles(s, now()),
            approveAnything: isOwner(me),
            teamSchedule: grantScope(s, 'schedule.view', now()) !== 'self' && grantScope(s, 'schedule.view', now()) !== undefined,
          },
        };
      }),

    attendance: () =>
      respond(() => {
        const me = actor();
        ensure('attendance.view', me);
        return snapshot(me);
      }),

    pendingClock: async () => null,
    appendClock: async () => { throw new ApiError('not_found','No interrupted clock action.'); },
    resolveClock: async () => { throw new ApiError('not_found','No interrupted clock action.'); },
    clock: (type, idempotencyKey) =>
      respond(() => {
        hourData.checkKey(actor().id,idempotencyKey);
        recordPunch(type,idempotencyKey,now().toISOString());
        return snapshot(actor());
      }),

    shifts: (from, to) =>
      respond(() => {
        const me = actor();
        ensure('schedule.view', me);
        return dateRange(from, to).flatMap((d): Shift[] => {
          const w=dutyFor(me,d,true);
          if(!w.scheduled)return [];
          const holiday = HOLIDAYS[d];
          const crew = people().filter((p) => p.id !== me.id && p.teamId !== undefined && p.teamId === me.teamId && isScheduled(p, d)).slice(0, 4);
          return [
            {
              id: `shift_${me.id}_${d}`,
              date: d,
              start: w.start,
              end: w.end,
              breakMinutes:w.breakMinutes,unpaidMinutes:w.unpaid,
              role: w.assignment?.role??me.teamName ?? me.title,
              location: w.assignment?.location??me.location,
              night: localDateKey(new Date(w.end),ZONE)!==d,
              ...(holiday !== undefined ? { holiday } : {}),
              teammates: crew.map(view),
            },
          ];
        });
      }),

    teamSchedule: (from, to) =>
      respond(() => {
        const me = actor();
        ensure('schedule.view', me);
        const days = dateRange(from, to);
        if (days.length > 62) throw new ApiError('invalid', 'Choose a range of at most 62 days.');
        const visible = people().filter((p) => p.id === me.id || can('schedule.view', p));
        const rows = visible.map((p): RosterRow => {
          const cells = days.map((d) => {
            const holiday = HOLIDAYS[d];
            const w=dutyFor(p,d,true);
            let cell: RosterCell;
            if (onLeave.has(`${p.id}|${d}`)) cell = { kind: 'leave' };
            else if (holiday?.kind === 'regular' && !w.rest) cell = { kind: 'holiday', name: holiday.name };
            else if (!w.scheduled) cell = { kind: 'off' };
            else cell = {kind:'shift',start:w.start,end:w.end,night:localDateKey(new Date(w.end),ZONE)!==d,minutes:w.minutes,mealMinutes:w.breakMinutes};
            return {date:d,cell,paidLunch:paidLunchOn(d)};
          });
          return {
            person: view(p),
            role: p.role,
            ...(p.teamName !== undefined ? { teamName: p.teamName } : {}),
            isMe: p.id === me.id,
            days: cells,
            minutes: cells.reduce((n, c) => n + (c.cell.kind === 'shift' ? c.cell.minutes : 0), 0),
          };
        });
        return rows.sort((a, b) => Number(b.isMe) - Number(a.isMe) || (a.teamName ?? '~').localeCompare(b.teamName ?? '~') || a.person.name.localeCompare(b.person.name));
      }),

    tasks: (id) =>
      respond(() => {
        const me = actor();
        if(id && id!==me.id) return tasksOf(assignmentTarget(id)).filter(task=>task.createdById===me.id);
        ensure('work.view', me);
        return tasksOf(me);
      }),

    createTask: (input) =>
      respond(() => {
        const me = actor();
        const target=input.assigneeId && input.assigneeId!==me.id?assignmentTarget(input.assigneeId):me;
        if(target===me)ensure('work.create', me);
        const title = input.title.trim();
        if (title.length === 0) throw new ApiError('invalid', 'Give the task a title.');
        const task: Task = { id: nextId('task'), title, status: 'todo', priority: input.priority, assigneeId: target.id, createdById: me.id, ...(input.due !== undefined ? { due: input.due } : {}) };
        tasks.set(target.id, [task, ...tasksOf(target)]);
        return task;
      }),

    reassignTask:(id,from,to)=>respond(()=>{
      const previous=assignmentTarget(from);
      const next=assignmentTarget(to);
      const task=tasksOf(previous).find(item=>item.id===id&&item.createdById===actor().id);
      if(!task||task.status==='done'||from===to)throw new ApiError('forbidden','Task unavailable.');
      const updated={...task,assigneeId:to};
      tasks.set(from,tasksOf(previous).filter(item=>item.id!==id));
      tasks.set(to,[updated,...tasksOf(next)]);
      audit(actor().id,'task.reassigned',id);
      return updated;
    }),

    setTaskDone: (id, done) =>
      respond(() => {
        const me = actor();
        ensure('work.view', me);
        checkControl('work.edit');
        const list = tasksOf(me);
        const task = list.find((t) => t.id === id);
        if (task === undefined) throw new ApiError('not_found', 'That task no longer exists.');
        const updated: Task = { ...task, status: done ? 'done' : 'todo' };
        tasks.set(me.id, list.map((t) => (t.id === id ? updated : t)));
        return updated;
      }),

    balances: () =>
      respond(() => {
        const me = actor();
        ensure('timeoff.view', me);
        return balancesOf(me);
      }),

    leaveTypes: () => respond(() => LEAVE_POLICIES.map((p) => ({ id: p.leaveTypeId, name: p.name, allowHalfDays: p.allowHalfDays }))),

    myRequests: () =>
      respond(() => {
        const me = actor();
        return requests
          .filter((r) => r.state.requesterId === me.id)
          .map(toMyRequest)
          .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      }),

    previewTimeOff: (input) => respond(() => evaluate(actor(), input)),

    requestClockOut: input=>respond(()=>{
      const me=actor();
      ensure('attendance.clock',me);
      const {date,requestedAt,note}=input;
      const shift=sessionsIn(me,date,date).find(s=>!s.clockOut);
      const end=Date.parse(requestedAt);
      if(!shift||!Number.isFinite(end)||end<=Date.parse(shift.clockIn)||end>Date.parse(shift.clockIn)+86400000||end>now().getTime()
        ||note.trim().length<3||note.trim().length>500||stateOf(me.id,weekStart(date)).status==='locked'
        ||requests.some(r=>r.state.requesterId===me.id&&r.payload.kind==='correction'&&r.payload.date===date&&r.state.status==='pending')){
        throw new ApiError('invalid','Check the missing clock-out, date and reason.');
      }
      submit(me,{kind:'correction',date,requestedAt,note:note.trim()},now().toISOString());
    }),

    requestTimeOff: (input) =>
      respond(() => {
        const me = actor();
        ensure('timeoff.request', me);
        const evaluation = evaluate(me, input);
        const note = input.note?.trim();
        const withNote = note !== undefined && note.length > 0 ? { note } : {};
        const payload: RequestPayload =
          input.kind === 'day_off'
            ? { kind: 'day_off', start: input.start, end: input.end, days: evaluation.days, ...withNote }
            : {
                kind: 'leave',
                leaveTypeId: input.leaveTypeId ?? '',
                leaveType: LEAVE_POLICIES.find((p) => p.leaveTypeId === input.leaveTypeId)?.name ?? '',
                start: input.start,
                end: input.end,
                days: evaluation.days,
                ...(input.halfDay ? {halfDay:input.halfDay}:{}),
                ...withNote,
              };
        return toMyRequest(submit(me, payload, now().toISOString()));
      }),

    requestOvertime: (input) =>
      respond(() => {
        const me = actor();
        ensure('timesheet.submit', me);
        const reason = input.reason.trim();
        if (!Number.isInteger(input.minutes) || input.minutes < 15 || input.minutes > 720) {
          throw new ApiError('invalid', 'Overtime must be between 15 minutes and 12 hours.');
        }
        if (input.date > today()) throw new ApiError('invalid', 'File overtime after it is worked.');
        if (reason.length === 0) throw new ApiError('reason_required', 'Add a short reason for the overtime.');
        return toMyRequest(submit(me, { kind: 'overtime', date: input.date, minutes: input.minutes, reason }, now().toISOString()));
      }),

    approvalRouting:()=>respond(()=>readRouting(routing)),
    saveApprovalRouting:(input)=>respond(()=>{
      settings();
      const next=readRouting(input);
      if(next.version!==routing.version)throw new ApiError('conflict','Refresh the approval routes.');
      routing={...next,version:next.version+1};
      audit(actor().id,'approval.routing_changed',String(routing.version));
      return readRouting(routing);
    }),
    approverPreview: (kind='leave') =>
      respond(() => {
        const chain = buildApprovalChain(actor().id, orgMembers,routing.rules[kind].route);
        if (!chain.ok) throw new ApiError(chain.error.code, chain.error.message);
        return stepViews(chain.value);
      }),

    approvals: () =>
      respond(() => {
        const me = actor();
        return requests
          .filter((r) => {
            if (r.state.requesterId === me.id) return false;
            const inChain = r.state.steps.some((s) => s.approverId === me.id);
            const requester = person(r.state.requesterId);
            return can(VIEW_PERMISSION[r.kind], requester) || (inChain && can(DECIDE_PERMISSION[r.kind], requester));
          })
          .map((r) => toItem(r, me));
      }),

    decide:(id,decision,reason)=>respond(()=>decideOne(id,decision,reason)),
    decideBatch:(entries,decision,reason)=>respond(()=>{
      const reviewer=actor().id;
      const items=checkBatch(entries,decision,reason).map(entry=>{
        const request=requests.find(r=>r.id===entry.id);
        const pending=request?.state.steps.find(step=>step.status==='pending');
        if(!request||request.state.status!=='pending'||request.state.requesterId!==entry.requesterId
          ||pending?.approverId!==reviewer||pending.level!==entry.level||!canDecideRecord(request,actor()))
          throw new ApiError('conflict','Refresh the selected requests.');
        return request;
      });
      // Demo decisions are synchronous. Keep rollback copies of every affected
      // record so a failed final approval cannot leave a partial decision.
      const before=items.map(r=>r.state),auditLength=auditLog.length;
      const leaves=new Set(onLeave);
      const backup=<K,V>(map:Map<K,V>)=>{
        const saved=new Map(map);
        return ()=>{map.clear();saved.forEach((x,k)=>map.set(k,x));};
      };
      const restore=[backup(halves),backup(sheetState),backup(balances),backup(events)];
      try{ for(const request of items)decideOne(request.id,decision,reason); }
      catch(error){
        restore.forEach(undo=>undo());auditLog.length=auditLength;
        onLeave.clear();leaves.forEach(key=>onLeave.add(key));
        items.forEach((r,index)=>{r.state=before[index]!;});
        throw error;
      }
    }),

    findReports:query=>respond(()=>{
      const me=actor();
      if(!hasTeamTab(me.role))return [];
      return matchReports(people().filter(p=>p.managerId&&p.scheduleAvailable!==false&&chainOf(p).includes(me.id))
        .map(p=>({userId:p.id,name:p.name,title:p.title??null,team:p.teamName??null,department:DEPARTMENTS[p.departmentId]??null})),query);
    }),
    myTeam: start => respond(():TeamReport[]=>{
      requireWeek(start);
      const me=actor();
      if(!hasTeamTab(me.role)) return [];
      return people().flatMap(p=>{
        const depth=chainOf(p).indexOf(me.id)+1;
        if(!depth || !p.managerId || p.scheduleAvailable===false)return [];
        return [{userId:p.id,name:p.name,title:p.title,manager:person(p.managerId).name,depth,
          department:DEPARTMENTS[p.departmentId]??null,team:p.teamName??null,
          days:dateRange(start,addDays(start,6)).map(date=>{
            const w=dutyFor(p,date);
            const kind=w.holiday==='regular'?'holiday':w.leave?'leave':w.rest?'rest':'shift';
            return {date,kind,start:w.scheduled?w.start:null,end:w.scheduled?w.end:null};
          })}];
      });
    }),
    workforceWeek: start => respond(() => workforce.week(start)),
    adjustments: () => respond(() => workforce.list()),
    issueAdjustment: input => respond(() => workforce.issue(input)),
    decideAdjustment: (id, decision, reason) => respond(() => workforce.decide(id, decision, reason)),

    timesheet: (params = {}) =>
      respond((): TimesheetView => {
        const me = actor();
        const target = person(params.userId ?? me.id);
        if (me.role === 'supervisor' || me.role === 'manager') {
          if (!workforce.scope(me, target.id)) throw new ApiError('forbidden', 'This employee is outside your reporting line.');
        } else ensure('timesheet.view', target);
        let start = params.periodStart ?? weekStart(today());
        requireWeek(start);
        // A week that just started has nothing payable yet: open last week instead.
        if (params.periodStart === undefined && classify(target, start).length === 0) start = addDays(start, -7);
        const days = classify(target, start);
        const sheet = sheetFor(target, start);
        const actions = target.id === me.id && readyForSubmission(me, start)
          ? availableTimesheetActions(sheet, subjectOf(me), now()).filter(a => a === 'submit')
          : [];
        const summary = summarizePayLines(days);
        const sum = (f: (d: TimesheetDay) => number) => days.reduce((n, d) => n + f(d), 0);
        return {
          person: view(target),
          isMine: target.id === me.id,
          periodStart: start,
          periodEnd: addDays(start, 6),
          status: lockedPeriods.has(start) ? 'locked' : sheet.status,
          actions,
          days,
          summary,
          totals: {
            worked: sum((d) => d.workedMinutes) + unplacedDelta(target.id,start),
            regular: sum((d) => d.regularMinutes),
            overtime: sum((d) => d.overtimeMinutes),
            approvedOvertime: sum((d) => d.overtime.approvedMinutes),
            night: sum((d) => d.nightMinutes),
            restDay: sum((d) => (d.restDay ? d.workedMinutes : 0)),
            holiday: sum((d) => (d.holiday !== undefined ? d.workedMinutes : 0)),
            weighted: weightedMinutes(summary),
          },
          history: sheet.history,
        };
      }),

    timesheetAction: (action, periodStart, reason) =>
      respond(() => {
        const me = actor();
        if (action !== 'submit') throw new ApiError('invalid', 'Timesheets are approved from the Approvals inbox.');
        requireWeek(periodStart);
        if (!readyForSubmission(me, periodStart)) {
          throw new ApiError('not_ready', 'Choose a completed week with recorded hours, closed shifts and no pending adjustments.');
        }
        const result = transitionTimesheet(sheetFor(me, periodStart), 'submit', subjectOf(me), { now: now(), ...(reason !== undefined ? { reason } : {}) });
        if (!result.ok) throw new ApiError(result.error.code, result.error.message);
        submit(me, { kind: 'timesheet', periodStart, ...sheetTotals(me, periodStart) }, now().toISOString());
        sheetState.set(sheetKey(me.id, periodStart), { status: result.value.status, history: [...result.value.history], version: result.value.version });
      }),


    attendanceReport: ({ scope, weeks = 4 }) =>
      respond((): AttendanceReport => {
        const me = actor();
        ensure('attendance.view', me);
        const scoped = scopedPeople(me);
        if (ds && scope==='org' && me.role==='executive') throw new ApiError('forbidden','Use the server organization summary.');
        const orgAllowed = hasOrgReports(me) || grantScope(subjectOf(me), 'attendance.view', now()) === 'organization';
        const availableScopes: ReportScope[] = ['me', ...(scoped.length > 0 ? (['team'] as const) : []), ...(orgAllowed ? (['org'] as const) : [])];
        if (!availableScopes.includes(scope)) throw new ApiError('forbidden', "You don't have access to that report scope.");
        const subjects = scope === 'me' ? [me] : scope === 'team' ? scoped : people();
        const personLevel = subjects.every((p) => p.id === me.id || can('attendance.view', p));

        const { from, to, prevFrom, prevTo } = periodFor(weeks);
        const starts = trendStarts();
        const rangeFrom = [prevFrom, starts[0] ?? prevFrom].sort()[0] ?? prevFrom;
        const all = subjects.flatMap((p) => recordsFor(p, rangeFrom, to));
        const inRange = (a: DateKey, b: DateKey) => all.filter((r) => r.date >= a && r.date <= b);
        const current = inRange(from, to);
        const personById = new Map(subjects.map((p) => [p.id as string, p]));

        const exceptions: AttendanceFlag[] = personLevel
          ? current
              .flatMap((r): AttendanceFlag[] => {
                const who = personById.get(r.userId);
                if (who === undefined) return [];
                const base = { date: r.date, person: view(who) };
                if (r.missedPunch) return [{ ...base, kind: 'missed_punch' }];
                if (r.scheduled && !r.present) return [{ ...base, kind: 'absent' }];
                if (r.lateMinutes > 0) return [{ ...base, kind: 'late', minutes: r.lateMinutes }];
                return [];
              })
              .sort((a, b) => b.date.localeCompare(a.date))
              .slice(0, 40)
          : [];

        return {
          scope,
          from,
          to,
          personLevel,
          metrics: summarizeAttendance(current),
          previous: summarizeAttendance(inRange(prevFrom, prevTo)),
          trend: weeklyTrend(inRange(starts[0] ?? from, to), starts),
          daily: dailyRates(current),
          groups: scope === 'me' ? [] : summarizeBy(current, (r) => groupName(personById.get(r.userId) ?? me)).map((g) => ({ name: g.key, metrics: g.metrics })),
          people:
            personLevel && scope !== 'me'
              ? summarizeBy(current, (r) => r.userId).flatMap((g) => {
                  const who = personById.get(g.key);
                  return who === undefined ? [] : [{ person: view(who), ...(who.teamName !== undefined ? { teamName: who.teamName } : {}), metrics: g.metrics }];
                })
              : [],
          exceptions,
          availableScopes,
        };
      }),

    executiveReport: ({ weeks = 4 } = {}) =>
      respond((): ExecutiveReport => {
        const me = actor();
        if (!authorize(subjectOf(me), 'reports.team', { organizationId: ORG_ID, departmentId: me.departmentId }, now()).allowed) {
          throw new ApiError('forbidden', "You don't have access to executive reports.");
        }
        if (ds && me.role==='executive') throw new ApiError('forbidden','Use the server organization summary.');
        const org = hasOrgReports(me);
        const subjects = org ? people() : [me, ...scopedPeople(me)];
        const { from, to, prevFrom, prevTo } = periodFor(weeks);
        const starts = trendStarts();
        const rangeFrom = [prevFrom, starts[0] ?? prevFrom].sort()[0] ?? prevFrom;
        const all = subjects.flatMap((p) => recordsFor(p, rangeFrom, to));
        const inRange = (a: DateKey, b: DateKey) => all.filter((r) => r.date >= a && r.date <= b);
        const current = inRange(from, to);
        const previous = inRange(prevFrom, prevTo);
        const byUser = new Map(subjects.map((p) => [p.id as string, p]));
        const groupOf = (r: DayRecord) => groupName(byUser.get(r.userId) ?? me);

        const laborMix = summarizePayLines(subjects.flatMap((p) => classifyWork(p,effectiveSessions(p, from, to))));
        const teams = summarizeBy(current, groupOf).map((g) => ({
          name: g.key,
          headcount: subjects.filter((p) => groupName(p) === g.key).length,
          metrics: g.metrics,
        }));
        const sla = approvalSla(approvalRecords(subjects), now());
        const balances = subjects.flatMap((p) => balancesOf(p));
        const register = payrollFor(subjects, lastWeek);
        const cur = summarizeAttendance(current);
        const prev = summarizeAttendance(previous);

        const risks: ExecutiveReport['risks'][number][] = [
          ...teams.filter((t) => t.metrics.attendanceRate < 0.95).map((t) => ({ key: 'low_attendance' as const, subject: t.name, value: t.metrics.attendanceRate })),
          ...teams.filter((t) => t.metrics.overtimeShare > 0.06).map((t) => ({ key: 'high_overtime' as const, subject: t.name, value: t.metrics.overtimeShare })),
          ...(cur.punctualityRate < prev.punctualityRate - 0.02 ? [{ key: 'late_trend' as const, subject: '', value: cur.punctualityRate - prev.punctualityRate }] : []),
          ...(sla.overdue > 0 ? [{ key: 'approvals_overdue' as const, subject: '', value: sla.overdue }] : []),
          ...(cur.missedPunches > 0 ? [{ key: 'missed_punches' as const, subject: '', value: cur.missedPunches }] : []),
        ];

        return {
          from,
          to,
          scopeLabel: org ? 'organization' : me.role === 'supervisor' ? 'team' : 'department',
          current: cur,
          previous: prev,
          trend: weeklyTrend(inRange(starts[0] ?? from, to), starts),
          laborMix,
          weightedMinutes: weightedMinutes(laborMix),
          teams,
          approvals: sla,
          leave: {
            entitled: balances.reduce((n, b) => n + b.entitled, 0),
            available: balances.reduce((n, b) => n + b.available, 0),
            takenDays: current.reduce((n,r)=> n + (r.onLeave ? 1 : halves.has(r.userId+'|'+r.date) ? 0.5 : 0),0),
          },
          payroll: { periodStart: lastWeek, ready: register.ready, blockers: register.blockers, unapprovedOvertimeMinutes: register.totals.unapprovedOvertimeMinutes },
          risks,
        };
      }),

    directory: () =>
      respond(() => {
        const me = actor();
        if (!authorize(subjectOf(me), 'people.directory', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', "You don't have access to the directory.");
        return people().map(directoryEntry);
      }),


    employeeUnits: () =>
      respond(() => {
        if (!authorize(subjectOf(actor()), 'people.manage', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', 'Cannot edit assignments.');
        return units;
      }),

    publishSchedule: (id, pattern) =>
      respond(() => {
        const target = person(id);
        if (!memberAccess(actor(), target).canSchedule) throw new ApiError('forbidden', 'Cannot change this schedule.');
        const last=target.patterns?.at(-1);
        const saved=scheduleForSave(pattern,today(),last?.effectiveFrom);
        const {start,end,restDays}=saved;
        const effectiveFrom=saved.effectiveFrom??addDays(today(),1);
        const hm = (v: string): [number, number] => [Number(v.slice(0, 2)), Number(v.slice(3))];
        const shift = { start: hm(start), end: hm(end), ...(start > end ? { night: true } : {}) };
        const patterns=[...(target.patterns??[ordinaryPattern(target)]),{...saved,effectiveFrom}];
        const next={...target,shift,restDays,patterns};
        const preceding=dutyFor(target,addDays(effectiveFrom,-1)), upcoming=dutyFor(next,effectiveFrom);
        if(preceding.scheduled&&upcoming.scheduled&&Date.parse(preceding.end)>Date.parse(upcoming.start))
          throw new ApiError('invalid','The new pattern overlaps the previous shift.');
        replacePerson(next);
        audit(actor().id, 'schedule.updated', target.name);
      }),

    createEmployee: (input) =>
      respond(() => {
        checkControl('people.create');
        const me = actor();
        const s = subjectOf(me);
        if (!authorize(s, 'people.manage', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', "You can't add employees.");
        const assign = canAssignRole(s, input.role, { now: now() });
        if (!assign.allowed) throw new ApiError(assign.reason, 'You can only assign roles whose permissions you hold.');
        const name = input.name?.trim() ?? '';
        const title = input.title.trim();
        if (name.length < 2 || title.length < 2) throw new ApiError('invalid', 'Name and title are required.');
        const manager = person(input.managerId);
        if (offboarded.has(manager.id)) throw new ApiError('invalid', 'Choose an active manager.');
        const assignment = stageAssignment(input, units, { departmentId: null }, nextId);
        const { team } = assignment;
        const p = mk(`u_${nextId('emp')}`, name, title, input.role, Math.abs(hash(name)) % 360, {
          departmentId: DepartmentId(assignment.departmentId ?? 'unassigned'),
          managerId: manager.id,
          ...(team ? { teamId: TeamId(team.id), teamName: team.name } : {}),
        });
        updateDemoRecord(p.id,input.record);
        commitAssignment(assignment);
        replacePerson(p);
        balances.set(p.id, LEAVE_POLICIES.filter(l=>l.annualDays>0).map((l,i)=>({
          leaveTypeId:l.leaveTypeId,name:l.name,available:l.annualDays,entitled:l.annualDays,hue:[225,150,285][i]??225,
        })));
        audit(me.id, 'member.added', `${name} · ${input.role}`);
        return directoryEntry(p);
      }),

    updateEmployee: (id, patch) =>
      respond(() => {
        const me = actor();
        const s = subjectOf(me);
        const target = person(id);
        if (offboarded.has(id)) throw new ApiError('already_inactive', 'This person has been offboarded.');
        const deny = (reason: string) => {
          const messages: Record<string, string> = {
            self_management: "You can't change your own role or reporting line. Ask HR or an owner.",
            protected_member: 'Only an organization owner can manage an owner.',
            escalation: 'You can only change roles when you hold all of the access involved.',
          };
          throw new ApiError(reason === 'missing_permission' || reason === 'out_of_scope' ? 'forbidden' : reason, messages[reason] ?? "You can't edit this employee.");
        };
        const edit = canManageMember(s, memberTarget(target), 'edit', { now: now() });
        if (!edit.allowed) deny(edit.reason);
        if (patch.role !== undefined && patch.role !== target.role) {
          const change = canManageMember(s, memberTarget(target), 'change_role', { newRole: patch.role, now: now() });
          if (!change.allowed) deny(change.reason);
          if (target.role === 'owner' && people().filter((p) => p.role === 'owner').length <= 1) throw new ApiError('last_owner', 'An organization must keep at least one owner.');
        }
        const assignment = stageAssignment(patch, units, { departmentId: target.departmentId === 'unassigned' ? null : target.departmentId, teamId: target.teamId }, nextId);
        const { teamId: _teamId, teamName: _teamName, ...base } = target;
        let next: DirectoryPerson = {
          ...base, title: patch.title?.trim() ?? target.title, role: patch.role ?? target.role,
          departmentId: DepartmentId(assignment.departmentId ?? 'unassigned'),
          ...(assignment.team ? { teamId: TeamId(assignment.team.id), teamName: assignment.team.name } : {}),
        };
        if (patch.managerId !== undefined && patch.managerId !== target.managerId) {
          if (patch.managerId === id) throw new ApiError('invalid', 'Someone cannot report to themselves.');
          if (!byId.has(patch.managerId) || offboarded.has(patch.managerId)) throw new ApiError('invalid', 'Choose an active manager.');
          next = { ...next, managerId: patch.managerId };
          const proposed = new Map(orgMembers);
          proposed.set(id, { id, managerId: patch.managerId, roles: [next.role] });
          const chain = managerChain(id, proposed);
          if (!chain.ok) {
            throw new ApiError(chain.error.code, 'That change would create a reporting loop.');
          }
        }
        updateDemoRecord(id,patch.record);
        commitAssignment(assignment);
        replacePerson(next);
        if(next.role==='owner' && profileFor(roles,id)) roles={...roles,version:roles.version+1,assignments:roles.assignments.filter(a=>a.userId!==id)};
        reroutePending();
        audit(me.id, 'member.updated', `${target.name}${patch.role !== undefined && patch.role !== target.role ? ` · ${patch.role}` : ''}`);
        return directoryEntry(next);
      }),

    offboardEmployee: (id) =>
      respond(() => {
        const me = actor();
        const target = person(id);
        const allowed = canManageMember(subjectOf(me), memberTarget(target), 'offboard', { now: now() });
        if (!allowed.allowed) {
          if (allowed.reason === 'self_management') throw new ApiError('self_offboarding', 'You cannot offboard yourself.');
          if (allowed.reason === 'protected_member') throw new ApiError('protected_member', 'Only an organization owner can offboard an owner.');
          throw new ApiError('forbidden', "You can't offboard this employee.");
        }
        const plan = planOffboarding(
          me.id,
          id,
          allPeople.map((p) => ({ id: p.id, roles: [p.role], active: !offboarded.has(p.id), ...(p.managerId !== undefined ? { managerId: p.managerId } : {}) })),
        );
        if (!plan.ok) throw new ApiError(plan.error.code, plan.error.message);
        for (const r of plan.value.reassignments) {
          const report = person(r.userId);
          const { managerId: _old, ...rest } = report;
          replacePerson(r.newManagerId !== undefined ? { ...rest, managerId: r.newManagerId } : rest);
        }
        structure={...structure,version:structure.version+1};
        sales.offboard(id);
        offboarded.add(id);
        restrictions = restrictions.filter(r => r.scope !== 'employee' || r.id !== id);
        if (profileFor(roles,id)) roles = {...roles,version:roles.version+1,assignments:roles.assignments.filter(a=>a.userId!==id)};
        rebuildOrg();
        reroutePending();
        audit(me.id, 'member.offboarded', target.name);
      }),

    profile: (userId) =>
      respond((): PersonProfile => {
        const me = actor();
        if (!authorize(subjectOf(me), 'people.directory', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', "You don't have access to the directory.");
        const p = person(userId);
        const isMe = p.id === me.id;
        const sees = (permission: Permission) => isMe || can(permission, p);
        const sensitive = !offboarded.has(p.id) && (isMe || authorize(subjectOf(me), 'people.view', { ...resourceOf(p), sensitive: true }, now()).allowed);
        const h = Math.abs(hash(p.id));
        const fmt = (hm: readonly [number, number]) => `${String(hm[0]).padStart(2, '0')}:${String(hm[1]).padStart(2, '0')}`;
        const [first = '', ...rest] = p.name.toLowerCase().split(' ');
        const workEmail = `${first}.${rest.join('') || 'member'}@northwind.ph`;

        // Leave credits and history (time-off access).
        const leaveVisible = sees('timeoff.view');
        const pendingDays = (type: string) =>
          requests
            .filter((r) => r.state.requesterId === p.id && r.state.status === 'pending' && r.payload.kind === 'leave' && r.payload.leaveTypeId === type)
            .reduce((n, r) => n + (r.payload.kind === 'leave' ? r.payload.days : 0), 0);
        const leaveCredits = balancesOf(p).map((b) => ({ ...b, used: Math.max(0, Math.round((b.entitled - b.available) * 2) / 2), pending: pendingDays(b.leaveTypeId) }));
        const leaveHistory = requests
          .filter((r) => r.state.requesterId === p.id && (r.kind === 'leave' || r.kind === 'day_off'))
          .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
          .slice(0, 6)
          .map(toMyRequest);

        // Last 30 completed days of attendance (attendance access).
        const yesterday = addDays(today(), -1);
        const from = addDays(yesterday, -29);
        const attendance = sees('attendance.view') ? { from, to: yesterday, metrics: summarizeAttendance(recordsFor(p, from, yesterday)) } : undefined;

        // Overtime this month (timesheet access).
        const monthStart = `${today().slice(0, 8)}01` as DateKey;
        const overtime = sees('timesheet.view')
          ? classifyWork(p,effectiveSessions(p, monthStart, today())).reduce(
              (acc, day) => {
                const rs = overtimeRequests(p, day.date);
                return {
                  workedMinutes: acc.workedMinutes + day.overtimeMinutes,
                  approvedMinutes: acc.approvedMinutes + authorizeOvertime(day, evidenceFor(p.id,day.date)?.day.locked
                    ? day.overtimeMinutes : otMinutes(rs, 'approved')).approvedMinutes,
                  pendingMinutes: acc.pendingMinutes + otMinutes(rs, 'pending'),
                };
              },
              { workedMinutes: 0, approvedMinutes: 0, pendingMinutes: 0 },
            )
          : undefined;

        const hireDate = addDays('2019-03-04', h % 2400);
        const probationary = h % 11 === 0;
        const digits = (n: number, len: number) => String(Math.abs(hash(`${p.id}${n}`)) % 10 ** len).padStart(len, '0');
        const profile:PersonProfile={
          ...directoryEntry(p),
          chain: seesHierarchy(p) ? chainOf(p).map((id) => view(person(id))) : [],
          directReports: people()
            .filter((x) => x.managerId === p.id && seesHierarchy(x))
            .map((x) => ({ person: view(x), role: x.role, ...(x.teamName !== undefined ? { teamName: x.teamName } : {}), reports: people().filter((y) => y.managerId === x.id).length })),
          access: memberAccess(me, p),
          canViewRecord: sensitive,
          ...(seesSchedule(p) ? { pattern: p.patterns?.at(-1)??ordinaryPattern(p) } : {}),
          location: isMe || sees('people.view') || seesSchedule(p) ? p.location : '',
          shift: seesSchedule(p) ? `${fmt(p.shift.start)}–${fmt(p.shift.end)}` : '—',
          restDays: seesSchedule(p) ? p.restDays : [],
          workEmail: ds === undefined ? workEmail : '—',
          ...(leaveVisible ? { leaveCredits, leaveHistory } : {}),
          ...(attendance !== undefined ? { attendance } : {}),
          ...(overtime !== undefined ? { overtime } : {}),
          ...(sensitive && ds === undefined
            ? {
                sensitive: {
                  employeeId: structure.records.find(r=>r.userId===p.id)?.employeeId,
                  hireDate,
                  tenureMonths: Math.max(0, Math.floor((Date.parse(today()) - Date.parse(hireDate)) / (30.4375 * 86_400_000))),
                  employmentType: probationary ? ('probationary' as const) : ('regular' as const),
                  ...(probationary ? {} : { regularizedOn: addDays(hireDate, 182) }),
                  workArrangement: p.location === 'Remote' ? ('remote' as const) : h % 3 === 0 ? ('hybrid' as const) : ('onsite' as const),
                  payGrade: p.role === 'staff' ? 'P2' : p.role === 'supervisor' ? 'M1' : p.role === 'manager' ? 'M2' : 'E1',
                  birthday: addDays('1986-01-15', h % 5000),
                  mobile: `+63 9${digits(1, 2)} ${digits(2, 3)} ${digits(3, 4)}`,
                  personalEmail: `${first}${digits(4, 2)}@mail.ph`,
                  address: ['Makati City, Metro Manila', 'Quezon City, Metro Manila', 'Pasig City, Metro Manila', 'Cebu City, Cebu', 'Taguig City, Metro Manila'][h % 5] ?? '',
                  emergencyContact: {
                    name: ['Maria', 'Jose', 'Ana', 'Carlo', 'Liza'][h % 5] + ' ' + (p.name.split(' ').at(-1) ?? ''),
                    relationship: ['Spouse', 'Parent', 'Sibling', 'Parent', 'Spouse'][h % 5] ?? 'Family',
                    phone: `+63 9${digits(5, 2)} ${digits(6, 3)} ${digits(7, 4)}`,
                  },
                  governmentIds: [
                    { kind: 'sss' as const, masked: `••-•••••${digits(8, 2)}-${digits(9, 1)}` },
                    { kind: 'philhealth' as const, masked: `••-•••••••${digits(10, 2)}-${digits(11, 1)}` },
                    { kind: 'pagibig' as const, masked: `••••-••••-${digits(12, 4)}` },
                    { kind: 'tin' as const, masked: `•••-•••-${digits(13, 3)}-000` },
                  ],
                },
              }
            : {}),
        };
        if(!profile.sensitive || !privateChanges.has(p.id))return profile;
        const updated=Object.fromEntries(Object.entries({...privateDraft(profile),...privateChanges.get(p.id)}).filter(([,v])=>v!==null&&v!==undefined));
        const result=withPrivateRecord(profile,updated,today());
        return {...result,...(result.sensitive?{sensitive:{...result.sensitive,governmentIds:profile.sensitive.governmentIds}}:{})};
      }),

    payroll: (periodStart) =>
      respond((): PayrollView => {
        const me = actor();
        if (!authorize(subjectOf(me), 'payroll.view', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', "You don't have access to payroll.");
        const start = periodStart ?? lastWeek;
        const register = payrollFor(people(), start);
        const locked = lockedPeriods.has(start);
        const canPrepare = authorize(subjectOf(me), 'payroll.prepare', { organizationId: ORG_ID }, now()).allowed;
        return { ...register, periodStart: start, periodEnd: addDays(start, 6), locked, canLock: canPrepare && register.ready && !locked };
      }),

    lockPayroll: (periodStart) =>
      respond(() => {
        const me = actor();
        if (!authorize(subjectOf(me), 'payroll.prepare', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', "You can't lock payroll periods.");
        if (lockedPeriods.has(periodStart)) throw new ApiError('closed', 'This period is already locked.');
        const register = payrollFor(people(), periodStart);
        if (!register.ready) throw new ApiError('not_ready', `${register.blockers} employee(s) still block this period.`);
        const updates: [UserId, SheetState][] = [];
        for (const p of people()) {
          if (stateOf(p.id, periodStart).status !== 'approved') continue;
          const t = transitionTimesheet(sheetFor(p, periodStart), 'lock', subjectOf(me), { now: now() });
          if (!t.ok) throw new ApiError(t.error.code, t.error.message);
          updates.push([p.id, { status: t.value.status, history: [...t.value.history], version: t.value.version }]);
        }
        for (const [id, st] of updates) sheetState.set(sheetKey(id, periodStart), st);
        for(const p of people())hourData.freeze(p,periodStart);
        lockedPeriods.add(periodStart);
        audit(me.id, 'payroll.locked', periodStart);
      }),

    payrollReadiness: (params) => respond(() => {
      const me = actor();
      if (ds || me.role !== 'payroll' || !authorize(subjectOf(me),'payroll.prepare',{organizationId:ORG_ID},now()).allowed ||
          !authorize(subjectOf(me),'timesheet.lock',{organizationId:ORG_ID},now()).allowed)
        throw new ApiError('forbidden','Review unavailable.');
      return sampleReadiness(params,{organizationId:ORG_ID,actor:me.id},HOLIDAYS);
    }),
    admin: () =>
      respond((): AdminOverview => {
        const me = actor();
        const s = subjectOf(me);
        if (!authorize(s, 'admin.roles', { organizationId: ORG_ID }, now()).allowed && !authorize(s, 'admin.audit', { organizationId: ORG_ID }, now()).allowed) {
          throw new ApiError('forbidden', "You don't have access to administration.");
        }
        return {
          members: people().map(directoryEntry),
          audit: [...auditLog]
            .sort((a, b) => b.at.localeCompare(a.at))
            .slice(0, 150)
            .map((e): AuditEntry => ({ id: e.id, at: e.at, actor: byId.has(e.actorId) ? view(person(e.actorId)) :
              {id:e.actorId,name:e.actorId==='system'?'System':'—',title:'',initials:'—',hue:0}, action: e.action, detail: e.detail })),
          policies: LEAVE_POLICIES.map(p=>({id:p.leaveTypeId,name:p.name,annualDays:p.annualDays,allowHalfDays:p.allowHalfDays,
            minNoticeDays:p.minNoticeDays,maxConsecutiveDays:p.maxConsecutiveDays,version:p.version})),
          holidays: Object.entries(HOLIDAYS).map(([date, h]) => ({ date: date as DateKey, kind: h.kind, name: h.name })),
          payPolicy: PH_DEFAULT_PAY_POLICY,
        };
      }),

    saveLeavePolicy: (p) => respond(() => {
      const me=actor();
      if (!authorize(subjectOf(me),'admin.settings',{ organizationId: ORG_ID },now()).allowed)
        throw new ApiError('forbidden','Cannot edit leave policies.');
      const i=LEAVE_POLICIES.findIndex(l=>l.leaveTypeId===p.id);
      const prior=LEAVE_POLICIES[i];
      if (!prior || prior.version!==p.version) throw new ApiError('conflict','Reopen the current policy before saving.');
      if (!Number.isInteger(p.annualDays*2) || !Number.isInteger(p.maxConsecutiveDays) || !Number.isInteger(p.minNoticeDays)
          || p.annualDays<0 || p.annualDays>366 || p.maxConsecutiveDays<1 || p.maxConsecutiveDays>366 || p.minNoticeDays<0 || p.minNoticeDays>366)
        throw new ApiError('invalid','Check the day limits.');
      if (requests.some(r=>r.state.status==='pending' && r.payload.kind==='leave' && r.payload.leaveTypeId===p.id &&
          ((!p.allowHalfDays && r.payload.halfDay) || r.payload.end >= addDays(r.payload.start,p.maxConsecutiveDays))))
        throw new ApiError('conflict','Resolve outstanding requests affected by this rule first.');
      LEAVE_POLICIES[i]={...prior,annualDays:p.annualDays,allowHalfDays:p.allowHalfDays,minNoticeDays:p.minNoticeDays,
        maxConsecutiveDays:p.maxConsecutiveDays,version:p.version+1};
      audit(me.id,'leave.policy_updated',prior.name);
    }),
    saveHoliday: (h, prior) => respond(() => {
      const me = actor();
      if (!authorize(subjectOf(me), 'admin.settings', { organizationId: ORG_ID }, now()).allowed)
        throw new ApiError('forbidden', 'Cannot change holidays.');
      if (!isDateKey(h.date) || h.date <= today() || !h.name.trim() || h.name.trim().length > 120)
        throw new ApiError('invalid', 'Choose a future date and holiday name.');
      const current = HOLIDAYS[h.date];
      if (current?.name !== prior?.name || current?.kind !== prior?.kind)
        throw new ApiError('conflict', 'Calendar changed. Reopen the date before saving.');
      if ((current?.kind==='regular') !== (h.kind==='regular') && requests.some(r=>r.payload.kind==='leave' &&
        (r.state.status==='pending'||r.state.status==='approved') && h.date>=r.payload.start && h.date<=r.payload.end))
        throw new ApiError('conflict','Reconcile leave on this date before changing the calendar.');
      HOLIDAYS[h.date] = { name: h.name.trim(), kind: h.kind };
      audit(me.id, 'calendar.holiday_saved', h.date);
    }),
    dealActivity: (id) => respond(() => {
      if (!authorize(subjectOf(actor()), 'crm.view', { organizationId: ORG_ID }, now()).allowed)
        throw new ApiError('forbidden', 'Cannot view CRM.');
      if(!deals.some(deal=>deal.id===id&&sales.visible(deal.account)))throw new ApiError('forbidden','Deal unavailable.');
      return [...(history.get(id) ?? [])];
    }),
    saveDeal: (input) => respond(() => {
      checkControl(input.id===undefined?'crm.create':'crm.edit');
      const me = actor();
      if (!authorize(subjectOf(me), 'crm.manage', { organizationId: ORG_ID }, now()).allowed)
        throw new ApiError('forbidden', 'Cannot edit deals.');
      const name = input.name.trim(), account = input.account.trim();
      if (!name || !account || name.length > 200 || account.length > 200 || !isDateKey(input.closeDate)
          || !Number.isSafeInteger(input.amountMinor) || input.amountMinor < 0)
        throw new ApiError('invalid', 'Check the deal, account, amount and close date.');
      const i = deals.findIndex((d) => d.id === input.id);
      const prior = deals[i];
      if(!salesVisible(me)||!sales.visible(account)||(prior&&!sales.visible(prior.account)))throw new ApiError('forbidden','Account unavailable.');
      if (input.id && (!prior || (prior.version ?? 1) !== input.version))
        throw new ApiError('conflict', 'Deal changed. Reopen it before saving.');
      const result = moveDealRule({
        id: prior?.id ?? nextId('dealNew'), version: prior ? (prior.version ?? 1)+1 : 1,
        name, account, stage: prior?.stage ?? 'lead', ownerName: prior?.ownerName ?? me.name,
        currency: prior?.currency ?? 'PHP', amountMinor: input.amountMinor, closeDate: input.closeDate,
      }, input.stage, input.reason);
      if (!result.ok) throw new ApiError(result.error.code, result.error.message);
      if (prior) deals[i] = result.value;
      else deals.push(result.value);
      logDeal(result.value, prior ? 'deal_updated' : 'deal_created');
      return result.value.id;
    }),
    deals: () =>
      respond(() => {
        const me = actor();
        if (!authorize(subjectOf(me), 'crm.view', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', "You don't have access to CRM.");
        return deals.filter(d=>sales.visible(d.account)).map(d=>({...d}));
      }),

    moveDeal: (id, stage, reason) =>
      respond(() => {
        checkControl('crm.edit');
        const me = actor();
        if (!authorize(subjectOf(me), 'crm.manage', { organizationId: ORG_ID }, now()).allowed) throw new ApiError('forbidden', 'You can view the pipeline but not change it.');
        const i = deals.findIndex((d) => d.id === id);
        const deal = deals[i];
        if (deal === undefined) throw new ApiError('not_found', 'That deal no longer exists.');
        if(!salesVisible(me)||!sales.visible(deal.account))throw new ApiError('forbidden','Account unavailable.');
        const r = moveDealRule(deal, stage, reason);
        if (!r.ok) throw new ApiError(r.error.code, r.error.message);
        const moved = { ...r.value, version: (deal.version ?? 1) + 1 };
        deals[i] = moved;
        logDeal(moved, 'deal_moved');
        return moved;
      }),

    notifications: () =>
      respond(() => {
        const me = actor();
        const out: NotificationItem[] = [];
        const mine = requests.filter((r) => currentApprovers(r.state).includes(me.id) && can(DECIDE_PERMISSION[r.kind], person(r.state.requesterId)));
        const pending = workforce.list().filter(c=>c.canDecide);
        const due=requests.filter(r=>{
          if(r.state.status!=='pending'||!can(DECIDE_PERMISSION[r.kind],person(r.state.requesterId)))return false;
          const step=r.state.steps.find(s=>s.approverId===me.id);
          const hours=(now().getTime()-Date.parse(r.submittedAt))/3_600_000;
          return (step?.status==='pending'&&hours>=(r.rule?.remind??24))||
            (step?.status==='waiting'&&step.level==='manager'&&hours>=(r.rule?.escalate??48));
        });
        const count = new Set([...mine, ...due].map(r=>r.id)).size + pending.length;
        if (count > 0) {
          const escalated=due.filter(r=>r.state.steps.some(s=>s.approverId===me.id&&s.status==='waiting')).length;
          const newest = [...mine.map(r=>r.submittedAt), ...pending.map(c=>c.issuedAt)].sort().at(-1) ?? now().toISOString();
          out.push({id:'appr_'+me.id+'_'+count+'_'+newest+(due.length?'_'+today():''),
            kind:'approval_needed',at:due.length?now().toISOString():newest,read:false,
            params:{count:String(count),...(escalated?{escalated:String(escalated)}:{})},href:'/more/approvals'});
        }
        const cutoff = now().getTime() - 14 * 86_400_000;
        for (const r of requests) {
          if (r.state.requesterId !== me.id || r.state.status === 'pending') continue;
          const decided = [...r.state.steps].reverse().find((x) => x.decidedAt !== undefined);
          if (decided?.decidedAt === undefined || Date.parse(decided.decidedAt) < cutoff) continue;
          out.push({ id: `dec_${r.id}`, kind: 'request_decided', at: decided.decidedAt, read: false, params: { kind: r.kind, status: r.state.status, by: person(decided.approverId).name }, href: '/more/timeoff' });
        }
        const sheet = stateOf(me.id, lastWeek);
        if ((sheet.status === 'draft' || sheet.status === 'returned') && classify(me, lastWeek).length > 0) {
          out.push({ id: `ts_${lastWeek}`, kind: 'timesheet_due', at: at(weekStart(today()), 8, 0), read: false, params: { period: lastWeek }, href: '/more/timesheets' });
        }
        const missed = replayOf(me.id).exceptions.filter((x) => x.kind === 'missed_clock_out');
        for (const x of missed) out.push({ id: `miss_${x.at}`, kind: 'missed_punch', at: x.at, read: false, params: { at: x.at }, href: '/clock' });
        if (authorize(subjectOf(me), 'payroll.prepare', { organizationId: ORG_ID }, now()).allowed) {
          const reg = payrollFor(people(), lastWeek);
          if (!lockedPeriods.has(lastWeek)) out.push({ id: `pay_${lastWeek}_${reg.blockers}`, kind: 'payroll_ready', at: at(weekStart(today()), 7, 0), read: false, params: { blockers: String(reg.blockers), period: lastWeek }, href: '/more/payroll' });
        }
        return out.map((n) => ({ ...n, read: readNotifications.has(me.id + ':' + n.id) })).sort((a, b) => b.at.localeCompare(a.at));
      }),

    markNotificationsRead: (ids) =>
      respond(() => {
        for (const id of ids) readNotifications.add(actor().id + ':' + id);
      }),

    team: () => respond(() => teamOf(actor())),

    teamPulse: () =>
      respond(() => {
        const me = actor();
        if (!authorize(subjectOf(me), 'reports.team', { organizationId: ORG_ID, departmentId: me.departmentId }, now()).allowed) {
          throw new ApiError('forbidden', "You don't have access to team reports.");
        }
        // Person-level scope when granted; otherwise an org-wide aggregate (counts only).
        const scoped = teamOf(me);
        // Org-wide counts only for people holding team reports organization-wide (e.g. executives).
        const orgWide = grantScope(subjectOf(me), 'reports.team', now()) === 'organization';
        const statuses =
          scoped.length > 0 || !orgWide ? scoped.map((m) => m.status) : people().filter((p) => p.id !== me.id).map((p) => memberStatus(p).status);
        const count = (...xs: MemberStatus[]) => statuses.filter((x) => xs.includes(x)).length;
        return {
          onShift: count('working'),
          // Missed punches need a correction; surface them with late/absent.
          onBreak: count('on_break'),
          late: count('late', 'absent', 'missed_punch'),
          off: count('off', 'not_started', 'done'),
          scheduled: statuses.length - count('off'),
        };
      }),
  };
  lookupDuty=(id,d)=>publishedShift(api,id,d);
  if(!ds)for(const start of lockedPeriods)for(const p of people())hourData.freeze(p,start);
  return api;
}

/** Exposed for UI copy that needs the policy list (e.g. the request form). */
export const LEAVE_TYPES = POLICIES.map((p) => ({ id: p.leaveTypeId, name: p.name, allowHalfDays: p.allowHalfDays }));
