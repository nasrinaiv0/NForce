import { Linking, Platform } from 'react-native';
import { nativeRecovery, recoveryRedirect } from '@/data/recovery';
import type { Session } from '@supabase/supabase-js';

import { fetchWorkspaces, toApiError, type Workspace } from '@/data/liveDataset';
import { liveConfigured, supabase } from '@/data/supabase';

import { preferencesStore, setPreference } from './preferences';
import { createStore, useStore } from './store';

/**
 * Live-mode session: who is signed in and which workspaces they belong to.
 * In demo mode (or when Supabase is not configured) this stays signed out and
 * the app uses the sample organization.
 */
export interface BackendState {
  readonly auth: 'unknown' | 'signed_out' | 'signed_in';
  readonly userId?: string;
  readonly email?: string;
  /** undefined while loading. */
  readonly workspaces?: readonly Workspace[];
  readonly error?: string;
  readonly recovery?: string;
}

export const backendStore = createStore<BackendState>({ auth: liveConfigured ? 'unknown' : 'signed_out' });
export const useBackend = <T>(selector: (s: BackendState) => T): T => useStore(backendStore, selector);

/** True when the app should talk to Supabase rather than the demo. */
export const isLive = (): boolean => liveConfigured && preferencesStore.get().backend === 'live';

/** The workspace in use: the saved choice when still valid, else the first. */
export function activeWorkspace(state: BackendState = backendStore.get()): Workspace | undefined {
  const list = state.workspaces ?? [];
  const saved = preferencesStore.get().workspaceId;
  return list.find((w) => w.organizationId === saved) ?? list[0];
}

let started = false;
let sessionGeneration = 0;
let workspaceRequest = 0;

function enterRecovery(recovery: string) {
  sessionGeneration++;
  workspaceRequest++;
  backendStore.set({ recovery, auth: 'signed_out', userId: undefined, email: undefined, workspaces: undefined, error: undefined });
}

async function applySession(session: Session | null): Promise<void> {
  if (backendStore.get().recovery) return;
  sessionGeneration++;
  if (session === null) {
    backendStore.set({ auth: 'signed_out', userId: undefined, email: undefined, workspaces: undefined, error: undefined });
    return;
  }
  backendStore.set({
    auth: 'signed_in',
    userId: session.user.id,
    email: session.user.email ?? '',
    workspaces: undefined,
    error: undefined,
  });
  await reloadWorkspaces();
}

export async function reloadWorkspaces(): Promise<void> {
  const generation = sessionGeneration;
  const user = backendStore.get().userId;
  if (user === undefined || backendStore.get().recovery) return;
  const request = ++workspaceRequest;
  const stillCurrent = () => request === workspaceRequest && generation === sessionGeneration && backendStore.get().userId === user;
  try {
    const workspaces = await fetchWorkspaces(supabase());
    if (stillCurrent()) backendStore.set({ workspaces, error: undefined });
  } catch (error) {
    if (stillCurrent()) backendStore.set({ workspaces: [], error: error instanceof Error ? error.message : String(error) });
  }
}

/** Start listening to Supabase Auth (once). Safe to call in demo mode. */
export function startBackend(): void {
  if (started || !liveConfigured) return;
  started = true;
  const web = Platform.OS === 'web';
  // Let Supabase consume the web fragment. Never persist the reset URL or tokens.
  const webParams = web && typeof window !== 'undefined' ? new URLSearchParams(window.location.hash.slice(1)) : undefined;
  const recovering = webParams?.getAll('type').includes('recovery');
  if (recovering || webParams?.get('error_code') === 'otp_expired') {
    setPreference('backend', 'live');
    enterRecovery(recovering ? 'checking' : 'expired');
  }
  const auth = supabase().auth;
  if (!web) {
    let handling = false;
    const handle = async (url: string | null | undefined) => {
      if (!url || handling) return;
      // Sign-up confirmation also uses PKCE on native.
      if (url.startsWith('nforce://confirm-account?')) {
        const code = new URL(url).searchParams.get('code');
        if (code) await auth.exchangeCodeForSession(code).catch(() => undefined);
        return;
      }
      const parsed = nativeRecovery(url);
      if (!parsed) return;
      handling = true;
      setPreference('backend', 'live');
      enterRecovery('checking');
      try {
        if (!('code' in parsed)) throw new Error();
        const { data, error } = await auth.exchangeCodeForSession(parsed.code);
        // Only the Supabase PASSWORD_RECOVERY event can authorize this form.
        if (error || !data.session || backendStore.get().recovery !== data.session.user.id) throw new Error();
      } catch {
        backendStore.set({ recovery: 'expired' });
      } finally {
        handling = false;
      }
    };
    Linking.addEventListener('url', ({ url }) => void handle(url));
    void Linking.getInitialURL()
      .then(handle)
      .catch(() => undefined);
  }
  const initialGeneration = sessionGeneration;
  void auth
    .getSession()
    .then(({ data, error }) => {
      if (recovering && backendStore.get().recovery === 'checking' && (error || !data.session))
        backendStore.set({ recovery: 'expired' });
      if (initialGeneration !== sessionGeneration) return;
      return applySession(error === null ? data.session : null);
    })
    .catch(() => {
      if (recovering && backendStore.get().recovery === 'checking') backendStore.set({ recovery: 'expired' });
      if (initialGeneration === sessionGeneration) void applySession(null);
    });
  auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' && session) {
      setPreference('backend', 'live');
      enterRecovery(session.user.id);
      return;
    }
    if (event === 'SIGNED_OUT') {
      sessionGeneration++;
      backendStore.set({ recovery: undefined, auth: 'signed_out', userId: undefined, email: undefined, workspaces: undefined, error: undefined });
      return;
    }
    // Supabase can also emit INITIAL_SESSION and USER_UPDATED while resetting.
    // Those sessions only authorize password changes, never workspace reads.
    if (backendStore.get().recovery) return;
    // Token refreshes keep the same user and workspaces.
    if (event === 'TOKEN_REFRESHED' && session?.user.id === backendStore.get().userId) return;
    // Defer: Supabase recommends not awaiting other calls inside this callback.
    // Only the most recent event may attach a workspace after this callback.
    const current = ++sessionGeneration;
    setTimeout(() => {
      if(current===sessionGeneration)void applySession(session);
    }, 0);
  });
}

// ------------------------------------------------------------------ actions

const fail = (error: { message: string; code?: string } | null) => {
  if (error !== null) throw toApiError({ code: error.code ?? '', message: error.message });
};

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await supabase().auth.signInWithPassword({ email: email.trim(), password });
  fail(error);
}

/** Returns true when the account still needs its email confirmed. */
export async function signUp(name: string, email: string, password: string, redirectTo?: string): Promise<boolean> {
  const { data, error } = await supabase().auth.signUp({
    email: email.trim(),
    password,
    options: { data: { full_name: name.trim() }, emailRedirectTo: redirectTo ?? 'nforce://confirm-account' },
  });
  fail(error);
  return data.session === null;
}

export async function sendPasswordReset(email: string, redirectTo?: string): Promise<void> {
  const { error } = await supabase().auth.resetPasswordForEmail(email.trim(), { redirectTo: redirectTo ?? recoveryRedirect });
  fail(error);
}

export async function signOut(): Promise<void> {
  const { error } = await supabase().auth.signOut();
  fail(error);
}

export async function createWorkspace(name: string, timeZone: string, jobTitle: string): Promise<void> {
  const { data, error } = await supabase().rpc('create_organization', {
    p_name: name.trim(),
    p_time_zone: timeZone,
    p_job_title: jobTitle.trim() || 'Owner',
  });
  fail(error);
  if (typeof data === 'string') setPreference('workspaceId', data);
  await reloadWorkspaces();
}

export function switchToDemo(): void {
  setPreference('backend', 'demo');
}

export function switchToLive(): void {
  setPreference('backend', 'live');
}
