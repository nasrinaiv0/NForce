import type { DateKey } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { usePreference } from '@/state/preferences';
import { keys, useApprovals, useSession, workspaceCall } from './queries';
import type { AdjustmentInput } from './workforce';

/** Ensure a late response can never be rendered under a different profile. */
export function useViewerKey() {
  const backend = usePreference('backend');
  const { data } = useSession();
  return [backend, data?.organization.id, data?.user.id, data?.role] as const;
}

export function useWorkforceWeek(start: DateKey) {
  const viewer = useViewerKey(),
    call = workspaceCall(viewer);
  return useQuery({
    queryKey: [...keys.all, 'weekly-time', ...viewer, start],
    queryFn: () => call((api) => api.workforceWeek(start)),
    enabled: !!viewer[2],
    gcTime: 0,
    refetchInterval: 30000,
    staleTime: 5000,
    retry: false,
  });
}

export function useAdjustments(enabled = true) {
  const viewer = useViewerKey(),
    call = workspaceCall(viewer);
  return useQuery({
    queryKey: [...keys.all, 'time-adjustments', ...viewer],
    queryFn: () => call((api) => api.adjustments()),
    enabled: enabled && !!viewer[2],
    gcTime: 0,
    refetchInterval: 30000,
    staleTime: 5000,
    retry: false,
  });
}

export function usePendingCount(enabled: boolean) {
  const approvals = useApprovals(enabled);
  const adjustments = useAdjustments(enabled);
  if (!enabled) return 0;
  return (
    (approvals.isError ? 0 : (approvals.data?.filter((x) => x.canDecide).length ?? 0)) +
    (adjustments.isError ? 0 : (adjustments.data?.filter((x) => x.canDecide).length ?? 0))
  );
}

function useRefreshTime() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'weekly-time',
        'time-adjustments',
        'profile',
        'my-team',
        'working-hours',
        'payroll-audits',
        'timesheet',
        'attendance',
        'attendance-report',
        'team-pulse',
        'executive-report',
        'team',
        'payroll',
        'notifications',
        'admin',
      ].map((key) => qc.invalidateQueries({ queryKey: [...keys.all, key] })),
    );
}

export function useIssueAdjustment() {
  const refresh = useRefreshTime(),
    call = workspaceCall(useViewerKey());
  return useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: (input: AdjustmentInput) => call((api) => api.issueAdjustment(input)),
    onSettled: refresh,
  });
}

export function useAdjustmentDecision() {
  const refresh = useRefreshTime(),
    call = workspaceCall(useViewerKey());
  return useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: ({ id, decision, reason }: { id: string; decision: 'approve' | 'return'; reason?: string }) =>
      call((api) => api.decideAdjustment(id, decision, reason)),
    onSettled: refresh,
  });
}
