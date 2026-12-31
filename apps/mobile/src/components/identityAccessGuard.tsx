import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState, View } from 'react-native';

import type { IdentityAdapter, IdentityStatus, IdentityViewer } from '@/data/identityAccess';
import { createIdentityDemo } from '@/data/identityAccessDemo';
import { createIdentityLive } from '@/data/identityAccessLive';
import { keys, useSession } from '@/data/queries';
import { liveConfigured, supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { identityText, type IdentityLabel } from '@/i18n/identityAccess';
import { activeWorkspace, backendStore, isLive, reloadWorkspaces, useBackend } from '@/state/backend';
import { preferencesStore, setPreference, usePreference } from '@/state/preferences';

import { AuthLayout } from './AuthLayout';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { ErrorState, LoadingBlock, Screen } from './Screen';
import { Text } from './Text';
import { IdentityAccessChallenge, identityFailure } from './identityAccessChallenge';

export type IdentityAccess = { api: IdentityAdapter; name: string; queryKey: readonly string[]; refresh: () => Promise<void> };
type Render = (access: IdentityAccess) => ReactNode;
const Context = createContext<IdentityAccess | null>(null);
const demo = createIdentityDemo();

export function IdentityAccessGuard({ enabled = true, children }: { enabled?: boolean; children: ReactNode }) {
  if (!enabled) return <>{children}</>;
  return <IdentityAccessBoundary>{() => children}</IdentityAccessBoundary>;
}

/** May wrap the app before any live useSession() or other protected data request. */
export function IdentityAccessBoundary({ children }: { children: Render }) {
  const inherited = useContext(Context);
  const backend = usePreference('backend');
  if (inherited) return <>{children(inherited)}</>;
  return backend === 'demo' ? <Demo>{children}</Demo> : <Live>{children}</Live>;
}

function Demo({ children }: { children: Render }) {
  const session = useSession();
  const persona = usePreference('persona');
  const data = session.data;
  if (session.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void session.refetch()} />
      </Screen>
    );
  if (!data || data.role !== persona)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  return (
    <Gate
      key={JSON.stringify(['demo', data.organization.id, data.user.id, persona])}
      viewer={{ backend: 'demo', organizationId: data.organization.id, userId: data.user.id, role: data.role }}
      name={data.organization.name}
    >
      {children}
    </Gate>
  );
}

function Live({ children }: { children: Render }) {
  const userId = useBackend((s) => s.userId);
  const auth = useBackend((s) => s.auth);
  const selected = usePreference('workspaceId');
  const workspaces = useBackend((s) => s.workspaces);
  const workspace = workspaces?.find((w) => w.organizationId === selected) ?? workspaces?.[0];
  if (!liveConfigured || auth !== 'signed_in' || !workspace || !userId)
    return (
      <Screen>
        <ErrorState
          onRetry={() => {
            if (liveConfigured) void reloadWorkspaces();
          }}
        />
      </Screen>
    );
  const { organizationId, role, name } = workspace;
  return (
    <Gate
      key={JSON.stringify(['live', organizationId, userId, role])}
      name={name}
      viewer={{ backend: 'live', organizationId, userId, role }}
    >
      {children}
    </Gate>
  );
}

function Gate({ viewer, name, children }: { viewer: IdentityViewer; name: string; children: Render }) {
  const qc = useQueryClient();
  const { backend, organizationId, userId, role } = viewer;
  const api = useMemo(() => {
    const key = { backend, organizationId, userId, role };
    if (backend === 'demo')
      return demo(key, () => preferencesStore.get().backend === 'demo' && preferencesStore.get().persona === role);
    return createIdentityLive(supabase(), key, () => {
      const state = backendStore.get();
      const workspace = activeWorkspace(state);
      return (
        isLive() &&
        state.auth === 'signed_in' &&
        state.userId === userId &&
        !state.recovery &&
        workspace?.organizationId === organizationId &&
        workspace.role === role
      );
    });
  }, [backend, organizationId, userId, role]);
  const queryKey = useMemo(
    () => [...keys.all, 'identityAccess', backend, organizationId, userId, role],
    [backend, organizationId, userId, role],
  );
  const gate = useQuery({
    queryKey: [...queryKey, 'status'],
    queryFn: api.status,
    retry: false,
    networkMode: 'always',
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: 30000,
  });
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey });
  };
  const expiry = gate.data?.access === 'ready' ? gate.data.expiresAt : null;
  useEffect(() => {
    const recheck = () => {
      void qc.invalidateQueries({ queryKey });
    };
    const active = AppState.addEventListener('change', (value) => {
      if (value === 'active') recheck();
    });
    const timeout = expiry
      ? setTimeout(recheck, Math.min(2147483647, Math.max(10, Date.parse(expiry) - Date.now() + 10)))
      : undefined;
    return () => {
      active.remove();
      clearTimeout(timeout);
    };
  }, [expiry, qc, queryKey]);

  if (!gate.isError && !gate.data)
    return (
      <Screen>
        <LoadingBlock rows={2} />
      </Screen>
    );
  if (gate.isError || gate.data?.access !== 'ready')
    return <Blocked name={name} api={api} refresh={refresh} gate={gate.isError ? undefined : gate.data} />;
  const access = { api, queryKey, name, refresh };
  return <Context.Provider value={access}>{children(access)}</Context.Provider>;
}

function Blocked({
  api,
  gate,
  name,
  refresh,
}: {
  api: IdentityAdapter;
  gate?: IdentityStatus;
  name: string;
  refresh: () => Promise<void>;
}) {
  const i = useI18n();
  const c = identityText(i.locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<IdentityLabel>();
  const list = useBackend((s) => s.workspaces);
  const live = api.viewer.backend === 'live';
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await work();
      await refresh();
    } catch (e) {
      setError(identityFailure(e));
    } finally {
      setBusy(false);
    }
  };
  const challenge = gate?.access === 'verify';
  return (
    <AuthLayout title={c(challenge ? 'challenge' : 'security')} subtitle={name}>
      {!live && (
        <Text variant="footnote" color="textSecondary">
          {c('fictional')}
        </Text>
      )}
      <Text variant="subhead" accessibilityRole="alert">
        {c(
          challenge
            ? gate.enrolled
              ? 'verify'
              : 'enrollRequired'
            : gate?.access === 'expired'
              ? 'expired'
              : gate?.access === 'sso'
                ? 'sso'
                : 'unavailable',
        )}
      </Text>
      {challenge && <IdentityAccessChallenge api={api} enrolled={gate.enrolled} complete={refresh} onBusy={setBusy} />}
      {error && (
        <Text color="danger" accessibilityRole="alert">
          {c(error)}
        </Text>
      )}
      {!challenge && (
        <Button
          title={i.t('common.retry')}
          variant="tonal"
          disabled={busy}
          onPress={() =>
            void run(async () => {
              if (live && !gate) await reloadWorkspaces();
            })
          }
        />
      )}
      {live && list && list.length > 1 && (
        <DeskSelect
          label={i.t('more.switchWorkspace')}
          disabled={busy}
          value={api.viewer.organizationId}
          options={list.map((w) => ({ id: w.organizationId, label: w.name }))}
          onChange={(id) => setPreference('workspaceId', id)}
        />
      )}
      {live ? (
        <Button
          title={c('local')}
          variant="plain"
          icon="logout"
          disabled={busy}
          onPress={() => void run(() => api.signOut('local'))}
        />
      ) : (
        !challenge && (
          <View style={{ gap: 10 }}>
            {gate?.access !== 'sso' && (
              <Button
                title={c('simulate')}
                variant="tonal"
                disabled={busy}
                onPress={() => void run(() => api.simulateSignIn!(false))}
              />
            )}
            <Button title={c('simulateSSO')} disabled={busy} onPress={() => void run(() => api.simulateSignIn!(true))} />
          </View>
        )
      )}
    </AuthLayout>
  );
}
