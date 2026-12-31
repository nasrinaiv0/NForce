import type { RoleTemplate } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import {
  identityDomain,
  IdentityError,
  parseIdentityLogin,
  parseIdentityOverview,
  parseIdentityStatus,
  requireReady,
  validateIdentityChange,
  type IdentityAdapter,
  type IdentityChallenge,
  type IdentityFailure,
  type IdentityLogin,
  type IdentityStatus,
  type IdentityViewer,
} from './identityAccess';

// Prevent transport errors, SDK payloads and validation details reaching query logs or UI.
async function safe<T>(work: () => PromiseLike<T>, fallback: IdentityFailure = 'unavailable'): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw e instanceof IdentityError ? e : new IdentityError(fallback);
  }
}

async function rpc(client: SupabaseClient, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await safe(() => client.rpc(name, args));
  if (error)
    throw new IdentityError(
      error.code === '40001'
        ? 'stale'
        : error.code === '42501'
          ? 'forbidden'
          : error.code === '22023'
            ? 'invalid'
            : 'unavailable',
    );
  return data;
}

export async function discoverIdentityLogin(client: SupabaseClient, value: string): Promise<IdentityLogin | null> {
  const domain = identityDomain(value);
  if (!domain) return null;
  return parseIdentityLogin(domain, await rpc(client, 'identity_access_login', { p_domain: domain }));
}

/** Return only a checked IdP redirect. Caller chooses the platform-specific opener. */
export async function startIdentitySSO(
  client: SupabaseClient,
  previous: IdentityLogin,
  appOrigin: string,
  current = () => true,
): Promise<string> {
  const login = await discoverIdentityLogin(client, previous.domain);
  const route = login?.sso;
  if (
    !route ||
    !previous.sso ||
    login.domain !== previous.domain ||
    route.providerId !== previous.sso.providerId ||
    route.idpOrigin !== previous.sso.idpOrigin ||
    route.webOrigin !== previous.sso.webOrigin ||
    route.required !== previous.sso.required
  )
    throw new IdentityError('stale');
  if (!current() || (appOrigin !== 'native' && appOrigin !== route.webOrigin)) throw new IdentityError('forbidden');
  const options = {
    skipBrowserRedirect: true,
    redirectTo: appOrigin === 'native' ? 'nforce://confirm-account' : route.webOrigin,
  };
  const { data, error } = await safe(() =>
    client.auth.signInWithSSO(route.providerId ? { providerId: route.providerId, options } : { domain: login.domain, options }),
  );
  if (error || !data?.url) throw new IdentityError('unavailable');
  const url = await safe(async () => new URL(data.url), 'forbidden');
  if (
    !current() ||
    url.protocol !== 'https:' ||
    url.origin !== route.idpOrigin ||
    url.username ||
    url.password ||
    url.hash ||
    !data.url.startsWith(route.idpOrigin + '/') ||
    /[\s\\]/.test(data.url)
  )
    throw new IdentityError('forbidden');
  return url.href;
}

function args(viewer: IdentityViewer) {
  if (
    viewer.backend !== 'live' ||
    !z.uuid().safeParse(viewer.userId).success ||
    !z.uuid().safeParse(viewer.organizationId).success
  )
    throw new IdentityError('forbidden');
  return { p_organization_id: viewer.organizationId, p_actor: viewer.userId };
}

async function readStatus(client: SupabaseClient, viewer: IdentityViewer) {
  return parseIdentityStatus(viewer, await rpc(client, 'identity_access_status', args(viewer)));
}

/** Coordinator's preflight before live workspace reads. Never call via currentApi/useSession. */
export async function requireIdentityAccess(client: SupabaseClient, organizationId: string, userId: string, role: RoleTemplate) {
  return requireReady(await readStatus(client, { backend: 'live', organizationId, userId, role }));
}

function uuid(value: string): string {
  if (!z.uuid().safeParse(value).success) throw new IdentityError('unavailable');
  return value;
}

export function createIdentityLive(client: SupabaseClient, viewer: IdentityViewer, current: () => boolean): IdentityAdapter {
  const actor = args(viewer);
  const auth = client.auth;
  let pending: string | undefined;
  const offered = new Set<string>();
  const check = () => {
    if (!current()) throw new IdentityError('forbidden');
  };
  const account = async () => {
    check();
    const { data, error } = await safe(() => auth.getSession());
    check();
    if (error || data.session?.user.id !== viewer.userId) throw new IdentityError('forbidden');
  };
  const status = async () => {
    check();
    const gate = await readStatus(client, viewer);
    check();
    return gate;
  };
  const allowedChallenge = async () => {
    const gate = await status();
    if (gate.access === 'expired' || gate.access === 'sso') throw new IdentityError(gate.access);
    await account();
    return gate;
  };
  const level = async () => {
    const { data, error } = await safe(() => auth.mfa.getAuthenticatorAssuranceLevel());
    check();
    if (error || !data?.currentLevel) throw new IdentityError('unavailable');
    return data.currentLevel;
  };
  const factors = async () => {
    const { data, error } = await safe(() => auth.mfa.listFactors());
    check();
    if (error || !Array.isArray(data?.all)) throw new IdentityError('unavailable');
    return data.all.filter((f) => f.factor_type === 'totp');
  };
  const readOverview = async (name: string, extra: Record<string, unknown> = {}) => {
    check();
    const data = await rpc(client, name, { ...actor, ...extra });
    check();
    return parseIdentityOverview(viewer, data);
  };

  return {
    viewer,
    status,
    overview: () => readOverview('identity_access_overview'),
    async save(version, policy) {
      const change = validateIdentityChange(version, policy);
      const gate = requireReady(await status());
      if (viewer.role !== 'owner' || gate.level !== 'aal2' || (change.sso === 'required' && !gate.sso))
        throw new IdentityError('forbidden');
      return readOverview('identity_access_save', { p_version: version, p_policy: change });
    },
    async start(): Promise<IdentityChallenge> {
      const gate = await allowedChallenge();
      if (pending || gate.level === 'aal2') throw new IdentityError('stale');
      offered.clear();
      const verified = (await factors()).filter((f) => f.status === 'verified');
      if (gate.enrolled !== !!verified.length) throw new IdentityError('stale');
      if (verified.length) {
        const choices = verified.map((f) => ({ id: uuid(f.id), created: f.created_at }));
        choices.forEach((f) => offered.add(f.id));
        return { kind: 'challenge', factors: choices };
      }
      await account();
      const { data, error } = await safe(() => auth.mfa.enroll({ factorType: 'totp', issuer: 'NForce' }));
      check();
      if (error || data?.type !== 'totp' || !/^[A-Z2-7]{16,128}={0,6}$/.test(data.totp?.secret ?? ''))
        throw new IdentityError('unavailable');
      pending = uuid(data.id);
      offered.add(pending);
      // Never hand raw SVG, an otpauth URL or a complete provider response to React.
      return { kind: 'setup', secret: data.totp.secret, factors: [{ id: pending }] };
    },
    async verify(factorId, code): Promise<IdentityStatus> {
      if (!/^[0-9]{6}$/.test(code)) throw new IdentityError('code');
      if (!offered.has(factorId)) throw new IdentityError('forbidden');
      const gate = await allowedChallenge();
      if (gate.enrolled === !!pending) throw new IdentityError('stale');
      const challenge = await safe(() => auth.mfa.challenge({ factorId }));
      if (challenge.error || !challenge.data?.id) throw new IdentityError('unavailable');
      await account();
      if (!offered.has(factorId)) throw new IdentityError('stale');
      const result = await safe(() => auth.mfa.verify({ factorId, challengeId: uuid(challenge.data.id), code }));
      if (result.error) throw new IdentityError('code');
      pending = undefined;
      offered.clear();
      check();
      if (result.data?.user?.id !== viewer.userId || (await level()) !== 'aal2') throw new IdentityError('verify');
      const confirmed = requireReady(await status());
      if (confirmed.level !== 'aal2') throw new IdentityError('verify');
      return confirmed;
    },
    async cancel() {
      const id = pending;
      offered.clear();
      pending = undefined;
      if (!id) return;
      await account();
      // Never remove verified or pre-existing factors, even after an ambiguous timeout.
      if (!(await factors()).some((f) => f.id === id && f.status === 'unverified')) return;
      await account();
      const { error } = await safe(() => auth.mfa.unenroll({ factorId: id }));
      if (error) throw new IdentityError('unavailable');
    },
    async signOut(scope) {
      if (scope !== 'local' && scope !== 'others') throw new IdentityError('invalid');
      if (scope === 'others') requireReady(await status());
      await account();
      const { error } = await safe(() => auth.signOut({ scope }));
      if (error) throw new IdentityError('unavailable');
      if (scope === 'others') check();
    },
  };
}
