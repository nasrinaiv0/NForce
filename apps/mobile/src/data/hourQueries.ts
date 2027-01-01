import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type Activity, type HourQuery, type WorkThresholds, type HoursRule } from './hourLedger';
import { api, keys, workspaceCall } from './queries';
import { useViewerKey } from './workforceQueries';
import { ApiError } from './types';

export function useHourRoster(enabled: boolean) {
  const viewer = useViewerKey();
  return useQuery({
    queryKey: [...keys.all, 'working-hours-people', ...viewer],
    queryFn: async () => {
      const result = await api.hourRoster();
      if (result.viewerId !== viewer[2] || result.organizationId !== viewer[1])
        throw new ApiError('forbidden', 'Workspace changed.');
      return result;
    },
    enabled: enabled && !!viewer[2],
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30000,
  });
}

export function useHours(q: HourQuery, enabled = true) {
  const viewer = useViewerKey();
  return useQuery({
    queryKey: [...keys.all, 'working-hours', ...viewer, q],
    queryFn: async () => {
      const result = await api.workingHours(q);
      if (result.viewerId !== viewer[2] || result.organizationId !== viewer[1])
        throw new ApiError('forbidden', 'Workspace changed.');
      return result;
    },
    enabled: enabled && !!viewer[2] && !!q.userId,
    staleTime: 0,
    refetchInterval: q.revision ? 60000 : 30000,
    gcTime: 0,
    retry: false,
  });
}
export function useActivityHistory(active: boolean) {
  const viewer = useViewerKey();
  return useQuery({
    queryKey: [...keys.all, 'clock-activities', ...viewer],
    queryFn: async () => {
      const result = await api.clockActivities();
      if (result.userId !== viewer[2] || result.organizationId !== viewer[1])
        throw new ApiError('forbidden', 'Workspace changed.');
      return result;
    },
    enabled: !!viewer[2] && active,
    refetchInterval: 20000,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}
export function useActivity() {
  const call = workspaceCall(useViewerKey());
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    mutationFn: async ({
      tag,
      key,
      clockInId,
      policyVersion,
    }: {
      tag: Activity;
      key: string;
      clockInId: string;
      policyVersion: number;
    }) => {
      await call((backend) => backend.tagActivity(tag, key, clockInId, policyVersion));
    },
    onSettled: () =>
      Promise.all(
        ['pending-clock', 'clock-activities', 'working-hours', 'weekly-time', 'attendance', 'timesheet'].map((name) =>
          client.invalidateQueries({ queryKey: [...keys.all, name] }),
        ),
      ),
  });
}
export function useHoursPolicy() {
  const viewer = useViewerKey();
  const qc = useQueryClient();
  const call = workspaceCall(viewer);
  const key = [...keys.all, 'hours-policy', ...viewer];
  const query = useQuery({
    queryKey: key,
    queryFn: () => call((backend) => backend.hoursSettings()),
    enabled: !!viewer[2],
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (draft: { version: number; rule: HoursRule } | { version: number; thresholds: WorkThresholds }) =>
      call((backend) =>
        'rule' in draft
          ? backend.saveHoursSettings(draft.version, draft.rule)
          : backend.saveWorkThresholds(draft.version, draft.thresholds),
      ),
    onSuccess: (next) => {
      if (!qc.getQueryState(key)) return;
      qc.setQueryData(key, next);
      return Promise.all(
        [
          'clock-activities',
          'working-hours',
          'working-hours-people',
          'attendance',
          'shifts',
          'my-team',
          'rosterPlanner',
          'roster',
        ].map((k) => qc.invalidateQueries({ queryKey: [...keys.all, k] })),
      );
    },
    retry: false,
    gcTime: 0,
  });
  return { query, save, workspace: JSON.stringify(viewer) };
}
