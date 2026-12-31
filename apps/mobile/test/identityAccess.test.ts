import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { identityDomain, identityPolicySchema, parseIdentityLogin, type IdentityViewer } from '@/data/identityAccess';
import { createIdentityDemo } from '@/data/identityAccessDemo';
import { createIdentityLive, discoverIdentityLogin, requireIdentityAccess, startIdentitySSO } from '@/data/identityAccessLive';

const id = (n: number) => 'ac040000-0000-4000-8000-' + String(n).padStart(12, '0');
const owner: IdentityViewer = { backend: 'live', userId: id(1), organizationId: id(10), role: 'owner' };
const demo: IdentityViewer = { ...owner, backend: 'demo' };
const staff: IdentityViewer = { ...demo, userId: id(2), role: 'staff' };
const policy = { mfa: 'all', hours: 8, sso: 'optional', branding: true } as const;
const login = {
  domain: 'atlas.example.test',
  brand: { name: 'Atlas Dispatch', color: 'navy' as const },
  sso: { providerId: id(4), webOrigin: 'https://app.example.test', idpOrigin: 'https://login.example.test', required: false },
};
const status = {
  organizationId: owner.organizationId,
  userId: owner.userId,
  role: 'owner',
  access: 'ready',
  level: 'aal1',
  enrolled: false,
  sso: false,
  requiresMfa: false,
  expiresAt: null,
};
const upgraded = { ...status, enrolled: true, requiresMfa: true, level: 'aal2' };
const reply = <T>(data: T) => ({ data, error: null });
const rpcOnly = (rpc: unknown) => ({ rpc }) as SupabaseClient;

describe('pre-auth workspace discovery', () => {
  it.each([
    'a..test',
    'localhost',
    '.example.test',
    'https://mail.test',
    '*.mail.test',
    'foo.-bar.test',
    'a@b@mail.test',
    'evil.test?next=x',
    '127.0.0.1',
    'mail.test.',
    'mail.test\nother.test',
    'me@mañana.test',
    'a'.repeat(64) + '.test',
  ])('rejects %s before any RPC', async (value) => {
    const rpc = vi.fn();
    expect(identityDomain(value)).toBeUndefined();
    expect(await discoverIdentityLogin(rpcOnly(rpc), value)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
  it('sends only the canonical domain and rejects wrong-domain, injected or overbroad results', async () => {
    const rpc = vi.fn().mockResolvedValue(reply(login));
    expect(await discoverIdentityLogin(rpcOnly(rpc), '  mira@ATLAS.Example.Test  ')).toEqual(login);
    expect(rpc).toHaveBeenCalledWith('identity_access_login', { p_domain: login.domain });
    for (const input of [
      { ...login, domain: 'else.test' },
      { ...login, organizationId: id(1) },
      { ...login, brand: { ...login.brand, logo: 'https://tracking.test' } },
      { ...login, brand: { ...login.brand, name: 'X\u202eMore' } },
      { ...login, sso: { ...login.sso, idpOrigin: 'https://login.example.test@fake.test' } },
      { ...login, sso: { ...login.sso, webOrigin: 'javascript:alert(1)' } },
    ])
      expect(() => parseIdentityLogin(login.domain, input)).toThrow();
    expect(parseIdentityLogin(login.domain, null)).toBeNull();
  });
  it('rechecks the binding before an explicit SSO attempt and supplies only approved SDK arguments', async () => {
    const target = login.sso.idpOrigin + '/saml?request=fictional';
    const signInWithSSO = vi.fn().mockResolvedValue(reply({ url: target }));
    const rpc = vi.fn().mockResolvedValue(reply(login));
    const client = { rpc, auth: { signInWithSSO } } as unknown as SupabaseClient;
    expect(await startIdentitySSO(client, login, login.sso.webOrigin)).toBe(target);
    expect(signInWithSSO).toHaveBeenCalledWith({
      providerId: id(4),
      options: { redirectTo: login.sso.webOrigin, skipBrowserRedirect: true },
    });
    const domainLogin = { ...login, sso: { ...login.sso, providerId: null } };
    rpc.mockResolvedValue(reply(domainLogin));
    await expect(startIdentitySSO(client, login, login.sso.webOrigin)).rejects.toMatchObject({ code: 'stale' });
    await expect(startIdentitySSO(client, domainLogin, 'https://different.test')).rejects.toMatchObject({ code: 'forbidden' });
    expect(signInWithSSO).toHaveBeenCalledTimes(1);
    expect(await startIdentitySSO(client, domainLogin, 'native')).toBe(target);
    expect(signInWithSSO).toHaveBeenLastCalledWith({
      domain: login.domain,
      options: { redirectTo: 'nforce://confirm-account', skipBrowserRedirect: true },
    });
    for (const url of [
      'javascript:alert(1)',
      'http://login.example.test',
      'https://login.example.test@other.test',
      'https://me@login.example.test/sso',
      'https://login.example.test.another.test',
      'https://login.example.test/#token',
    ]) {
      signInWithSSO.mockResolvedValue(reply({ url }));
      await expect(startIdentitySSO(client, domainLogin, 'native')).rejects.toMatchObject({ code: 'forbidden' });
    }
  });
});

describe('tenant assurance guard', () => {
  it('rejects a challenge, a different tenant or role, an expired response and missing evidence', async () => {
    const check = (data: unknown) =>
      requireIdentityAccess(
        rpcOnly(async () => reply(data)),
        owner.organizationId,
        owner.userId,
        owner.role,
      );
    await expect(check(status)).resolves.toEqual(status);
    for (const value of [
      null,
      {},
      { ...status, userId: id(2) },
      { ...status, organizationId: id(2) },
      { ...status, role: 'manager' },
      { ...status, requiresMfa: true },
      { ...status, enrolled: true },
      { ...status, access: 'verify' },
      { ...status, access: 'sso' },
      { ...status, access: 'expired' },
      { ...status, expiresAt: '2000-01-01T00:00:00Z' },
      { ...status, session_id: id(1) },
    ]) {
      await expect(check(value)).rejects.toThrow();
    }
  });
  it('keeps RPC and thrown provider errors out of error messages', async () => {
    for (const rpc of [
      async () => {
        throw Error('sensitive reply');
      },
      async () => ({ error: { message: 'sensitive reply' }, data: null }),
    ]) {
      await expect(requireIdentityAccess(rpcOnly(rpc), id(10), id(1), 'owner')).rejects.toMatchObject({
        code: 'unavailable',
        message: 'unavailable',
      });
    }
  });
  it('accepts only complete and bounded policy changes', () => {
    for (const invalid of [
      { ...policy, verified: true },
      { ...policy, hours: 1 },
      { ...policy, hours: '8' },
      { ...policy, sso: 'custom' },
      { ...policy, mfa: 'some' },
      { ...policy, branding: null },
      {},
    ])
      expect(identityPolicySchema.safeParse(invalid).success).toBe(false);
  });
});

describe('fictional security workspace', () => {
  it('shares policy across personas, separates accounts and tenants and refuses stale and unauthorized edits', async () => {
    const open = createIdentityDemo();
    const admin = open(demo);
    const worker = open(staff);
    expect((await worker.overview()).admin).toBeNull();
    expect((await open({ ...staff, role: 'org_admin' }).overview()).admin?.canEdit).toBe(false);
    await expect(admin.save(0, policy)).rejects.toMatchObject({ code: 'forbidden' });
    const setup = await admin.start();
    expect(setup).toMatchObject({ kind: 'demo', enrolling: true });
    await expect(admin.verify(setup.factors[0]!.id, '111111')).rejects.toMatchObject({ code: 'code' });
    await admin.verify(setup.factors[0]!.id, '123456');
    expect((await admin.save(0, policy)).admin).toMatchObject({ version: 1, policy, history: [{ ...policy, version: 1 }] });
    await expect(admin.save(0, policy)).rejects.toMatchObject({ code: 'stale' });
    expect((await worker.status()).access).toBe('verify');
    await expect(worker.overview()).rejects.toMatchObject({ code: 'verify' });
    expect((await open({ ...staff, organizationId: id(22) }).status()).access).toBe('ready');
    expect((await open(demo).status()).level).toBe('aal2');
    const other = await worker.start();
    await worker.verify(other.factors[0]!.id, '123456');
    await expect(worker.save(1, policy)).rejects.toMatchObject({ code: 'forbidden' });
    await worker.signOut('others');
    expect((await open(staff).overview()).sessionCount).toBe(1);
    expect((await admin.overview()).sessionCount).toBe(2);
    expect(() => open(owner)).toThrow();
  });
  it('requires simulated SSO proof, rechecks future sign-ins and expires old sessions', async () => {
    let time = Date.parse('2026-11-02T12:00:00Z');
    const open = createIdentityDemo(() => time);
    const admin = open(demo);
    await admin.verify((await admin.start()).factors[0]!.id, '123456');
    const strict = { ...policy, sso: 'required' } as const;
    await expect(admin.save(0, strict)).rejects.toMatchObject({ code: 'forbidden' });
    await admin.signOut('local');
    expect((await admin.status()).access).toBe('expired');
    await admin.simulateSignIn!(true);
    const next = await admin.start();
    expect(next).toMatchObject({ enrolling: false });
    await admin.verify(next.factors[0]!.id, '123456');
    await admin.save(0, strict);
    const employee = open(staff);
    expect((await employee.status()).access).toBe('sso');
    await employee.simulateSignIn!(true);
    expect((await employee.status()).access).toBe('verify');
    time += 8 * 3600000;
    expect((await employee.status()).access).toBe('expired');
  });
});

function hostedFixture() {
  let current = true;
  let gate = { ...status };
  const factor = {
    id: id(30),
    factor_type: 'totp',
    status: 'verified',
    created_at: '2026-10-10T12:00:00Z',
    friendly_name: 'untrusted',
  };
  const rpc = vi.fn(async (name: string) =>
    name === 'identity_access_status' ? reply(gate) : { error: { code: '40001', message: 'sensitive details' }, data: null },
  );
  const auth = {
    getSession: vi.fn(async () => reply({ session: { user: { id: owner.userId } } })),
    signOut: vi.fn(async () => ({ error: null })),
    mfa: {
      listFactors: vi.fn(async () =>
        reply({
          all: gate.enrolled ? [factor] : [],
          totp: gate.enrolled ? [factor] : [],
          phone: [],
          webauthn: [],
          recovery_code: [],
        }),
      ),
      getAuthenticatorAssuranceLevel: vi.fn(async () =>
        reply({ currentLevel: gate.level, nextLevel: gate.enrolled ? 'aal2' : 'aal1' }),
      ),
      enroll: vi.fn(async () =>
        reply({
          type: 'totp',
          id: factor.id,
          totp: { secret: 'EXAMPLEEXAMPLEEXAMPLE', uri: 'never-display', qr_code: 'never-render' },
        }),
      ),
      challenge: vi.fn(async () => reply({ id: id(40), type: 'totp' })),
      verify: vi.fn(async () => {
        gate = { ...upgraded };
        return reply({ user: { id: owner.userId } });
      }),
      unenroll: vi.fn(async () => reply({ id: factor.id })),
    },
  };
  const client = { rpc, auth } as unknown as SupabaseClient;
  const api = createIdentityLive(client, owner, () => current);
  return {
    client,
    api,
    rpc,
    auth,
    factor,
    change: () => {
      current = false;
    },
    setGate: (next: typeof status) => {
      gate = next;
    },
  };
}

describe('Supabase integration without network', () => {
  it('enrolls TOTP, challenges and verifies through Auth, then requires fresh server assurance', async () => {
    const { api, auth, rpc, factor } = hostedFixture();
    const start = await api.start();
    expect(start).toMatchObject({ kind: 'setup', secret: 'EXAMPLEEXAMPLEEXAMPLE' });
    expect(JSON.stringify(start)).not.toContain('never-');
    expect(auth.mfa.enroll).toHaveBeenCalledWith({ factorType: 'totp', issuer: 'NForce' });
    await expect(api.verify(factor.id, '12not6')).rejects.toMatchObject({ code: 'code' });
    await expect(api.verify(id(31), '321456')).rejects.toThrow();
    expect(auth.mfa.challenge).not.toHaveBeenCalled();
    await expect(api.verify(factor.id, '321456')).resolves.toMatchObject({ level: 'aal2', access: 'ready' });
    expect(auth.mfa.challenge).toHaveBeenCalledWith({ factorId: factor.id });
    expect(auth.mfa.verify).toHaveBeenCalledWith({ factorId: factor.id, challengeId: id(40), code: '321456' });
    await expect(api.save(2, policy)).rejects.toMatchObject({ code: 'stale' });
    expect(rpc).toHaveBeenCalledWith('identity_access_save', {
      p_organization_id: owner.organizationId,
      p_actor: owner.userId,
      p_policy: policy,
      p_version: 2,
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(/EXAMPLE|321456/);
  });
  it('uses existing verified factors, excludes metadata and never treats a nominal verify response as sufficient', async () => {
    const { api, setGate, auth, factor } = hostedFixture();
    setGate({ ...upgraded, level: 'aal1', access: 'verify' });
    auth.mfa.verify.mockResolvedValue(reply({ user: { id: owner.userId } }));
    const start = await api.start();
    expect(start.kind).toBe('challenge');
    expect(JSON.stringify(start)).not.toContain('untrusted');
    expect(auth.mfa.enroll).not.toHaveBeenCalled();
    await expect(api.verify(factor.id, '123456')).rejects.toThrow();
    await api.cancel();
    expect(auth.mfa.unenroll).not.toHaveBeenCalled();
  });
  it('cancels only a pending enrollment created by this adapter and guards changed viewers between calls', async () => {
    const { api, auth, change, factor } = hostedFixture();
    await api.start();
    auth.mfa.listFactors.mockResolvedValue(
      reply({ all: [{ ...factor, status: 'unverified' }], totp: [], phone: [], webauthn: [], recovery_code: [] }),
    );
    await api.cancel();
    expect(auth.mfa.unenroll).toHaveBeenCalledWith({ factorId: factor.id });
    await api.start();
    auth.mfa.challenge.mockImplementation(async () => {
      change();
      return reply({ id: id(40), type: 'totp' });
    });
    await expect(api.verify(factor.id, '123456')).rejects.toThrow();
    expect(auth.mfa.verify).not.toHaveBeenCalled();
    await expect(api.signOut('local')).rejects.toThrow();
    expect(auth.signOut).not.toHaveBeenCalled();
  });
  it('checks policy before revoking other sessions, retains local sign-out on service failure and never defaults to global', async () => {
    const { api, auth, setGate, rpc } = hostedFixture();
    setGate({ ...status, access: 'sso' });
    await expect(api.signOut('others')).rejects.toThrow();
    expect(auth.signOut).not.toHaveBeenCalled();
    setGate(status);
    await api.signOut('others');
    rpc.mockRejectedValue(Error('offline'));
    await api.signOut('local');
    expect(auth.signOut.mock.calls).toEqual([[{ scope: 'others' }], [{ scope: 'local' }]]);
  });
});
