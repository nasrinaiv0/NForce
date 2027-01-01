import type { DateKey } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { activeWorkspace, backendStore, isLive, useBackend } from '@/state/backend';
import { preferencesStore, usePreference } from '@/state/preferences';
import { overlayShifts, overlayRoster } from './rosterPlannerOverlay';
import { currentApi, keys, useSession, useShifts, useTeamSchedule } from './queries';
import { fail, plannerViewer, type PlannerCommand, type PlannerEdit, type PlannerViewer } from './rosterPlanner';
import { createRosterDemo } from './rosterPlannerDemo';
import { liveRosterPlanner } from './rosterPlannerLive';
import { supabase } from './supabase';
import { useViewerKey } from './workforceQueries';

const demo = createRosterDemo();
function planner(backend: 'live' | 'demo', viewer: PlannerViewer) {
  const current = () => {
    const prefs = preferencesStore.get();
    if (prefs.backend !== backend) return false;
    if (backend === 'demo') return prefs.persona === viewer.role;
    const state = backendStore.get();
    const workspace = activeWorkspace(state);
    return (
      isLive() &&
      state.auth === 'signed_in' &&
      state.userId === viewer.viewer &&
      workspace?.organizationId === viewer.organization &&
      workspace.role === viewer.role
    );
  };
  if (!current()) fail('forbidden');
  return backend === 'demo' ? demo(currentApi(), viewer, current) : liveRosterPlanner(supabase(), viewer, current);
}
export function useRosterPlanner(from: DateKey, days = 7, enabled = true) {
  const key = useViewerKey();
  const session = useSession();
  const viewer = session.data && plannerViewer(session.data);
  const persona = usePreference('persona');
  const workspace = usePreference('workspaceId');
  const state = useBackend((s) => s);
  const active = activeWorkspace(state);
  const ready =
    !!viewer &&
    !session.isError &&
    (key[0] === 'demo'
      ? viewer.role === persona
      : state.auth === 'signed_in' &&
        state.userId === viewer.viewer &&
        active?.organizationId === viewer.organization &&
        active.role === viewer.role);
  return useQuery({
    queryKey: [...keys.all, 'rosterPlanner', ...key, viewer?.zone, viewer?.blocked, workspace, ready, from, days],
    queryFn: () => planner(key[0], viewer ?? fail('forbidden')).read({ from, days }),
    enabled: enabled && ready,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 30000,
    retry: false,
  });
}

export function useRosterSave() {
  const key = useViewerKey();
  const session = useSession();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['rosterPlanner', ...key],
    gcTime: 0,
    retry: false,
    mutationFn: ({ edit, change }: { edit: PlannerEdit; change: PlannerCommand }) => {
      if (!session.data || session.isError) fail('forbidden');
      return planner(key[0], plannerViewer(session.data)).save(edit, change);
    },
    onSuccess: async () => {
      await Promise.all(
        ['rosterPlanner', 'roster', 'shifts', 'my-team', 'working-hours', 'clock-activities', 'attendance'].map((name) =>
          qc.invalidateQueries({ queryKey: [...keys.all, name] }),
        ),
      );
    },
  });
}

/** Never present the default pattern as an employee's verified assignment
 * when the published schedule failed to load. Retry both scoped reads. */
export function useScheduledShifts(from: DateKey, days: number) {
  const base = useShifts(from, days);
  const plan = useRosterPlanner(from, days);
  return { ...base, isError:base.isError||plan.isError,refetch:()=>Promise.all([base.refetch(),plan.refetch()]),
     data: base.data && plan.data && !plan.isError && !base.isError ? overlayShifts(base.data, plan.data) : undefined };
}
export function useScheduledTeam(from: DateKey, days: number) {
  const base = useTeamSchedule(from, days);
  const plan = useRosterPlanner(from, days);
  return { ...base, isError:base.isError||plan.isError,refetch:()=>Promise.all([base.refetch(),plan.refetch()]),
     data: base.data && plan.data && !plan.isError && !base.isError ? overlayRoster(base.data, plan.data) : undefined };
}
