import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { activeWorkspace, backendStore, isLive, useBackend } from '@/state/backend';
import { preferencesStore, usePreference } from '@/state/preferences';
import { currentApi, keys, useSession } from './queries';
import { PERSONA_USER } from './mockApi';
import {
  fail,
  hasPeopleOpsLimit,
  peopleOpsViewer,
  type DetailRef,
  type PeopleOpsCommand,
  type PeopleOpsSnapshot,
} from './peopleOps';
import { demoPeopleOps } from './peopleOpsDemo';
import { livePeopleOps } from './peopleOpsLive';
import { supabase } from './supabase';
import { ApiError, type SessionInfo } from './types';

function sameSession(session: SessionInfo, backend: 'demo' | 'live') {
  const state = backendStore.get();
  const prefs = preferencesStore.get();
  const workspace = activeWorkspace(state);
  if (prefs.backend !== backend) return false;
  return backend === 'demo'
    ? session.organization.id === 'org_northwind' && PERSONA_USER[prefs.persona] === session.user.id
    : isLive() &&
        state.auth === 'signed_in' &&
        state.userId === session.user.id &&
        workspace?.organizationId === session.organization.id &&
        workspace.role === session.role;
}

export function usePeopleOpsSession() {
  const session = useSession();
  const backend = usePreference('backend');
  const persona = usePreference('persona');
  const selected = usePreference('workspaceId');
  const state = useBackend((s) => s);
  const s = session.data;
  const current = s && !session.isError && sameSession(s, backend) ? s : undefined;
  const v = current && peopleOpsViewer(current);
  return {
    session,
    current,
    backend,
    scope: [
      backend,
      backend === 'demo' ? persona : state.userId,
      selected,
      v?.organization,
      v?.viewer,
      current?.role,
      v?.access,
      v?.canExit,
    ].join('|'),
  };
}

export type PeopleOpsProblem =
  | 'invalid'
  | 'duplicate'
  | 'forbidden'
  | 'stale'
  | 'unread'
  | 'unavailable'
  | 'ineligible'
  | 'incomplete';
const problem = (e: unknown): PeopleOpsProblem => {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'invalid':
      case 'duplicate':
      case 'forbidden':
      case 'stale':
      case 'unread':
      case 'ineligible':
      case 'incomplete':
        return e.code;
    }
  }
  return 'unavailable';
};

export function usePeopleOps(session: SessionInfo, backend: 'demo' | 'live') {
  const qc = useQueryClient();
  const viewer = peopleOpsViewer(session);
  const key = [
    ...keys.all,
    'peopleOps',
    backend,
    viewer.organization,
    viewer.viewer,
    session.role,
    viewer.access,
    viewer.canExit,
  ] as const;
  const current = () => {
    const latest = qc.getQueryData<SessionInfo>(keys.session());
    if (
      !latest ||
      !sameSession(session, backend) ||
      latest.organization.id !== viewer.organization ||
      latest.user.id !== viewer.viewer ||
      latest.role !== session.role
    )
      return false;
    const actual = peopleOpsViewer(latest);
    return actual.access === viewer.access && actual.canExit === viewer.canExit;
  };
  const api = () => {
    if (!current()) fail('forbidden');
    return backend === 'demo' ? demoPeopleOps(currentApi(), session, current) : livePeopleOps(supabase(), viewer, current);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PeopleOpsProblem>();
  const [saved, setSaved] = useState(false);
  const submitting = useRef(false);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      try {
        return await api().read();
      } catch (e) {
        fail(problem(e));
      }
    },
    retry: false,
    gcTime: 0,
    staleTime: 0,
    networkMode: 'always',
    refetchInterval: busy ? false : 60000,
  });
  const reset = () => {
    setError(undefined);
    setSaved(false);
  };
  // Keep form values out of mutation history. A timeout requires an explicit reload before retry.
  const save = async (change: PeopleOpsCommand): Promise<PeopleOpsSnapshot | undefined> => {
    if (submitting.current || !current()) return;
    submitting.current = true;
    reset();
    setBusy(true);
    try {
      await qc.cancelQueries({ queryKey: key, exact: true });
      const result = await api().save(change);
      if (!current()) return;
      await qc.cancelQueries({ queryKey: key, exact: true });
      if (!current()) return;
      qc.setQueryData(key, result);
      if (change.kind === 'accrue') {
        for (const name of ['balances', 'profile', 'executive-report']) {
          void qc.invalidateQueries({ queryKey: [...keys.all, name] });
        }
      }
      setSaved(true);
      return result;
    } catch (e) {
      const code = problem(e);
      setError(code);
      if (code === 'forbidden') {
        void qc.invalidateQueries({ queryKey: keys.session() });
        void query.refetch();
      }
      return;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const reload = async () => {
    reset();
    await query.refetch();
  };
  const readDetail = async (r: DetailRef) => {
    try {
      return await api().detail(r);
    } catch (e) {
      fail(problem(e));
    }
  };
  return {
    key,
    query,
    save,
    readDetail,
    busy,
    error,
    saved,
    reset,
    reload,
    canCreateEmployee: viewer.access !== 'self' && !hasPeopleOpsLimit(session, 'people.create'),
  };
}

export type PeopleOpsController = ReturnType<typeof usePeopleOps>;

export function usePeopleOpsDetail(controller: PeopleOpsController, ref: DetailRef) {
  return useQuery({
    queryKey: [...controller.key, 'detail', ref.kind, ref.id, ref.version],
    queryFn: () => controller.readDetail(ref),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    networkMode: 'always',
  });
}
