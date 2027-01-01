import { MutationCache, QueryCache, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addDays, type AttendanceEventType, type DateKey, type TimesheetAction, type UserId } from '@nforce/core';
import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';

import { activeWorkspace, backendStore, isLive } from '@/state/backend';
import { preferencesStore } from '@/state/preferences';
import { bindClockSession } from './clockRecovery';
import { createLiveApi } from './liveApi';
import { createMockApi, PERSONA_USER } from './mockApi';
import { failureKind, sessionOperation, type ActiveView, type SessionView } from './sessionOperation';
import { supabase } from './supabase';
import { ApiError, type AttendanceSnapshot, type EmployeeInput, type NForceApi, type NewTaskInput, type OvertimeInput, type ReportScope, type TimeOffInput } from './types';

/**
 * Server-state layer (TanStack Query).
 *
 * - One query-key factory so invalidation is precise and typo-proof.
 * - Business errors (`ApiError`) are never retried; transient errors retry
 *   with exponential backoff.
 * - Every attendance mutation carries a client-generated idempotency key, so a
 *   retry after a timeout can never double-clock.
 */

let scopeVersion = 0;
const demoApi = createMockApi({
  getPersona: () => preferencesStore.get().persona,
  sessionGeneration: () => scopeVersion,
});
let live: { key: string; api: NForceApi; close:()=>void } | undefined;
function liveKey(){
  const state=backendStore.get(),workspace=activeWorkspace(state);
  if(isLive()&&state.auth==='signed_in'&&!state.recovery&&state.userId&&workspace)
    return [state.userId,workspace.organizationId,workspace.membershipId,workspace.role].join('|');
  return undefined;
}
const keyForScope=()=>preferencesStore.get().backend==='demo'?'demo:'+preferencesStore.get().persona:liveKey();
let previousScope=keyForScope();
function closeOldWorkspace(){
  const next=keyForScope();
  if(previousScope!==next){scopeVersion++;previousScope=next;}
  if(live&&live.key!==liveKey()){live.close();live=undefined;}
}
backendStore.subscribe(closeOldWorkspace);
preferencesStore.subscribe(closeOldWorkspace);

/**
 * The backend in use right now: the signed-in person's live workspace, or the
 * demo organization. Screens never know which one they are talking to.
 */
export function currentApi(): NForceApi {
  const state = backendStore.get();
  const workspace = activeWorkspace(state);
  if (preferencesStore.get().backend === 'demo') {
    closeOldWorkspace();
    return demoApi;
  }
  const key=liveKey();
  if (!key || state.userId === undefined || workspace === undefined) {
    closeOldWorkspace();
    // Return asynchronous failures; query hooks must not throw while rendering.
    return new Proxy({} as NForceApi, {
      get: () => async () => { throw new ApiError('forbidden', 'Live workspace unavailable. Sign in or restore your connection.'); },
    });
  }
  if (live?.key !== key) {
    live?.close();
    const api=createLiveApi({ client: supabase(), workspace, userId: state.userId, source: Platform.OS === 'web' ? 'web' : 'mobile' });
    const close=bindClockSession(workspace.organizationId,state.userId,()=>live?.api===api&&liveKey()===key);
    live={key,api,close};
  }
  return live.api;
}

export const api: NForceApi = new Proxy({} as NForceApi, {
  get: (_target, property) => Reflect.get(currentApi(), property),
});

function activeView():ActiveView {
  const prefs=preferencesStore.get();
  if(prefs.backend==='demo')return {generation:scopeVersion, view:['demo','org_northwind',PERSONA_USER[prefs.persona],prefs.persona]};
  const state=backendStore.get(), w=liveKey()?activeWorkspace(state):undefined;
  return {generation:scopeVersion,view:['live',w?.organizationId,state.userId,w?.role],...(w?{membership:w.membershipId}:{})};
}
export const workspaceCall = (viewer?:SessionView) => sessionOperation(viewer,activeView,currentApi);

export const keys = {
  all: ['nforce'] as const,
  session: () => [...keys.all, 'session'] as const,
  attendance: () => [...keys.all, 'attendance'] as const,
  shifts: (from: DateKey, to: DateKey) => [...keys.all, 'shifts', from, to] as const,
  roster: (from: DateKey, to: DateKey) => [...keys.all, 'roster', from, to] as const,
  tasks: () => [...keys.all, 'tasks'] as const,
  balances: () => [...keys.all, 'balances'] as const,
  requests: () => [...keys.all, 'my-requests'] as const,
  approverPreview: () => [...keys.all, 'approver-preview'] as const,
  approvals: () => [...keys.all, 'approvals'] as const,
  timesheet: (userId?: UserId, periodStart?: DateKey) => [...keys.all, 'timesheet', userId ?? 'me', periodStart ?? 'current'] as const,
  timesheets: () => [...keys.all, 'timesheet'] as const,
  team: () => [...keys.all, 'team'] as const,
  attendanceReport: (scope: ReportScope, weeks: number) => [...keys.all, 'attendance-report', scope, weeks] as const,
  executiveReport: (weeks: number) => [...keys.all, 'executive-report', weeks] as const,
  directory: () => [...keys.all, 'directory'] as const,
  profile: (id: UserId) => [...keys.all, 'profile', id] as const,
  payroll: (start?: DateKey) => [...keys.all, 'payroll', start ?? 'latest'] as const,
  admin: () => [...keys.all, 'admin'] as const,
  deals: () => [...keys.all, 'deals'] as const,
  notifications: () => [...keys.all, 'notifications'] as const,
  teamPulse: () => [...keys.all, 'team-pulse'] as const,
};

const isBusinessError = (e: unknown) => e instanceof ApiError;

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      const kind=failureKind(error);
      if(kind)console.warn('[query]',kind);
    },
  }),
  mutationCache: new MutationCache({
    onError: (error) => {
      const kind=failureKind(error);
      if(kind)console.warn('[mutation]',kind);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: (count, error) => !isBusinessError(error) && count < 3,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
      refetchOnWindowFocus: true,
    },
    // Fail an offline edit in its original session. Only the explicit clock
    // recovery queue may persist or replay an action after a reconnect.
    mutations: { retry: 0, networkMode: 'always', gcTime: 0 },
  },
});

/** Reset all server state, e.g. after switching workspace/persona. */
export function resetSession(): Promise<void> {
  return queryClient.resetQueries({ queryKey: keys.all });
}

// ------------------------------------------------------------------ queries

export const useSession = () => useQuery({ queryKey: keys.session(), queryFn: () => api.session(), staleTime: 30000, refetchInterval: 60000 });
export const useAttendance = () => useQuery({ queryKey: keys.attendance(), queryFn: () => api.attendance() });
export const useTasks = () => useQuery({ queryKey: keys.tasks(), queryFn: () => api.tasks(), refetchInterval: 60000 });
export const useBalances = () => useQuery({ queryKey: keys.balances(), queryFn: () => api.balances(), refetchInterval: 60000 });
export const useMyRequests = () => useQuery({ queryKey: keys.requests(), queryFn: () => api.myRequests(), refetchInterval: 60000 });
export const useApproverPreview = (kind:import('./types').RequestKind='leave') => useQuery({
  queryKey: [...keys.approverPreview(),kind],queryFn:()=>api.approverPreview(kind),staleTime:0,refetchInterval:30000,retry:false,
});
export const useTimesheet = (userId?: UserId, periodStart?: DateKey, enabled = true) =>
  useQuery({
    enabled, queryKey: keys.timesheet(userId, periodStart), staleTime: 0, gcTime: 0, refetchInterval: 60000,
    queryFn: () => api.timesheet({ ...(userId !== undefined ? { userId } : {}), ...(periodStart !== undefined ? { periodStart } : {}) }),
  });
export const useAttendanceReport = (scope: ReportScope, weeks: number, enabled=true) =>
  useQuery({ enabled, queryKey: keys.attendanceReport(scope, weeks), queryFn: () => api.attendanceReport({ scope, weeks }), staleTime: 0, gcTime: 0, refetchInterval: 60000 });
export const useExecutiveReport = (weeks: number, enabled = true) =>
  useQuery({ queryKey: keys.executiveReport(weeks), queryFn: () => api.executiveReport({ weeks }), staleTime: 30000, refetchInterval: 60000, enabled });
export const useDirectory = (enabled=true) => useQuery({ queryKey: keys.directory(), enabled, queryFn: () => api.directory(), staleTime: 30_000, refetchInterval: 60_000 });
export const useProfile = (id: UserId, enabled = true) => useQuery({ queryKey: keys.profile(id), queryFn: () => api.profile(id), enabled, staleTime: 0, gcTime: 0, refetchInterval: 60000 });
export const useEmployeeUnits = (enabled: boolean) =>
  useQuery({ queryKey: [...keys.all, 'employee-units'], queryFn: () => api.employeeUnits(), enabled });
export const usePayroll = (start?: DateKey) => useQuery({ queryKey: keys.payroll(start), queryFn: () => api.payroll(start) });
export const useAdmin = () => useQuery({ queryKey: keys.admin(), queryFn: () => api.admin() });
function useDealKey(){
  const {data}=useSession();
  return [...keys.deals(),data?.organization.id,data?.user.id,data?.role] as const;
}
export const useDealActivity = (id?: string) => {
  const viewer=useDealKey();
  return useQuery({
    queryKey: [...viewer,'activity',id], queryFn: () => api.dealActivity(id ?? ''), enabled: !!id, staleTime: 0, gcTime:0, retry:false, refetchInterval:30000,
  });
};
export const useSaveDeal = () => usePeopleMutation((input: Parameters<NForceApi['saveDeal']>[0]) => api.saveDeal(input));
export const useSaveLeavePolicy = () => usePeopleMutation((input: Parameters<NForceApi['saveLeavePolicy']>[0]) => api.saveLeavePolicy(input));
export const useSaveHoliday = () => usePeopleMutation((args: Parameters<NForceApi['saveHoliday']>) => api.saveHoliday(...args));
export const useDeals = () => {
  const viewer=useDealKey();
  return useQuery({queryKey:viewer,queryFn:()=>api.deals(),staleTime:0,gcTime:0,retry:false,refetchInterval:30000});
};
export const useNotifications = () => useQuery({ queryKey: keys.notifications(), queryFn: () => api.notifications(), refetchInterval: 60_000 });

export function useLockPayroll() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: (start: DateKey) => call((client) => client.lockPayroll(start)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [...keys.all, 'payroll'] });
      void qc.invalidateQueries({ queryKey: keys.timesheets() });
    },
  });
}

/** Employee management invalidates everything that depends on the org chart. */
function usePeopleMutation<TArgs>(fn: (args: TArgs) => Promise<unknown>) {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({ mutationFn: (input:TArgs) => call(() => fn(input)), gcTime: 0, onSettled: () => qc.invalidateQueries({ queryKey: keys.all }) });
}
export const useCreateEmployee = () => usePeopleMutation((input: EmployeeInput) => api.createEmployee(input));
export const useUpdateEmployee = () =>
  usePeopleMutation(({ id, patch }: { id: UserId; patch: Partial<Omit<EmployeeInput, 'name'>> }) => api.updateEmployee(id, patch));
export const useOffboardEmployee = () => usePeopleMutation((id: UserId) => api.offboardEmployee(id));
export const usePublishSchedule = () =>
  usePeopleMutation(({ id, pattern }: { id: UserId; pattern: Parameters<NForceApi['publishSchedule']>[1] }) => api.publishSchedule(id, pattern));

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: (ids: readonly string[]) => call((client) => client.markNotificationsRead(ids)),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.notifications() }),
  });
}

export const useTeam = (enabled = true) => useQuery({ queryKey: keys.team(), queryFn: () => api.team(), enabled, refetchInterval: 60_000 });

export const useTeamSchedule = (from: DateKey, days: number, enabled = true) => {
  const to = addDays(from, days - 1);
  return useQuery({ queryKey: keys.roster(from, to), queryFn: () => api.teamSchedule(from, to), staleTime: 30000, refetchInterval: 60000, enabled });
};
export const useLeaveTypes = () => useQuery({ queryKey: [...keys.all, 'leave-types'] as const, queryFn: () => api.leaveTypes(), staleTime: Infinity });
export const useShifts = (from: DateKey, days: number) => {
  const to = addDays(from, days - 1);
  return useQuery({ queryKey: keys.shifts(from, to), queryFn: () => api.shifts(from, to), staleTime: 30000, refetchInterval: 60000 });
};

export const useApprovals = (enabled = true) =>
  useQuery({ queryKey: keys.approvals(), queryFn: () => api.approvals(), enabled, refetchInterval: 30000 });

export const useTeamPulse = (enabled = true) =>
  useQuery({ queryKey: keys.teamPulse(), queryFn: () => api.teamPulse(), enabled, refetchInterval: 60_000 });

// ------------------------------------------------------------------ mutations

export const usePendingClock = (org?: string, user?: string) => useQuery({
  queryKey: [...keys.all, 'pending-clock', org, user], queryFn: () => api.pendingClock(),
  networkMode: 'always', staleTime: 0, gcTime: 0, enabled: !!org && !!user,
});
export function useResolveClock() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    networkMode:'always', gcTime:0,
    mutationFn: ({key,mode}:{key:string;mode:'send'|'discard'}) => call((client) => client.resolveClock(key,mode)),
    onSuccess: () => { void qc.invalidateQueries({queryKey:keys.all}); },
    onError: () => { void qc.invalidateQueries({queryKey:[...keys.all, 'pending-clock']}); },
  });
}
export function useClock() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: async ({ type, key, clockInId }: { type: AttendanceEventType; key: string;clockInId?:string }) => {
      return call(async backend => ({ backend, snapshot: await backend.clock(type, key,clockInId) }));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [...keys.all, 'pending-clock'] });
    },
    onError: () => { void qc.invalidateQueries({ queryKey: keys.attendance() }); },
    onSuccess: ({ backend, snapshot }) => {
      if (backend !== currentApi()) return;
      qc.setQueryData<AttendanceSnapshot>(keys.attendance(), snapshot);
      for (const key of ['weekly-time','working-hours','clock-activities'])void qc.invalidateQueries({queryKey:[...keys.all,key]});
      void qc.invalidateQueries({ queryKey: keys.timesheets() });
    },
  });
}

/** Generates the idempotency key once per user intent (not per retry). */
export const newIdempotencyKey = (): string => randomUUID();

export function useSetTaskDone() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) => call((client) => client.setTaskDone(id, done)),
    onMutate: async ({ id, done }) => {
      const generation = scopeVersion;
      await qc.cancelQueries({ queryKey: keys.tasks() });
      if (generation !== scopeVersion) return;
      const previous = qc.getQueryData<Awaited<ReturnType<typeof api.tasks>>>(keys.tasks());
      qc.setQueryData(keys.tasks(), previous?.map((t) => (t.id === id ? { ...t, status: done ? 'done' : 'todo' } : t)));
      return { previous, generation };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.generation === scopeVersion && ctx.previous !== undefined) qc.setQueryData(keys.tasks(), ctx.previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.tasks() }),
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: (input: NewTaskInput) => call((client) => client.createTask(input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.tasks() }),
  });
}

export function useRequestTimeOff() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: (input: TimeOffInput) => call((client) => client.requestTimeOff(input)),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.requests() }),
  });
}

export function useRequestOvertime() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: (input: OvertimeInput) => call((client) => client.requestOvertime(input)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.requests() });
      void qc.invalidateQueries({ queryKey: keys.timesheets() });
    },
  });
}

export function useDecide() {
  const qc = useQueryClient(), call=workspaceCall();
  return useMutation({
    networkMode:'always',gcTime:0,
    mutationFn: ({ id, decision, reason }: { id: string; decision: 'approve' | 'return'; reason?: string }) =>
      call(client=>client.decide(id, decision, reason)),
    onSettled: () => Promise.all(['approvals','tasks','team','attendance-report','executive-report','profile','team-pulse','timesheet','balances','weekly-time','my-team','notifications','roster','shifts','my-requests','payroll','working-hours','clock-activities','attendance','rosterPlanner'].map(
      key => qc.invalidateQueries({queryKey:[...keys.all,key]}))),
  });
}

export function useTimesheetAction() {
  const qc = useQueryClient();
  const call = workspaceCall();
  return useMutation({
    mutationFn: ({ action, periodStart, reason }: { action: TimesheetAction; periodStart: DateKey; reason?: string }) =>
      call((client) => client.timesheetAction(action, periodStart, reason)),
    onSuccess: () => Promise.all(['timesheet', 'my-requests', 'weekly-time', 'approvals', 'notifications', 'payroll'].map(
      name => qc.invalidateQueries({ queryKey: [...keys.all, name] }),
    )),
  });
}

/** User-safe message for any thrown value. */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}
