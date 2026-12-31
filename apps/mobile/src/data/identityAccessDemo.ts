import {
  IdentityError,
  parseIdentityOverview,
  requireReady,
  validateIdentityChange,
  type IdentityAdapter,
  type IdentityManagement,
  type IdentityStatus,
  type IdentityViewer,
} from './identityAccess';

interface FictionalWorkspace {
  version: number;
  policy: IdentityManagement['policy'];
  history: IdentityManagement['history'];
  people: Map<string, { enrolled: boolean; verified: boolean; sso: boolean; started: number; active: boolean; other: boolean }>;
}

/** Process memory only. No real email, TOTP, device, provider or auth client. */
export function createIdentityDemo(now: () => number = Date.now) {
  const workspaces = new Map<string, FictionalWorkspace>();
  const iso = (ms: number) => new Date(ms).toISOString();
  return (viewer: IdentityViewer, current = () => true): IdentityAdapter => {
    const { userId, organizationId, role } = viewer;
    const check = () => {
      if (viewer.backend !== 'demo' || !current() || !organizationId || !userId) throw new IdentityError('forbidden');
    };
    check();
    const workspace: FictionalWorkspace = workspaces.get(organizationId) ?? {
      version: 0,
      policy: { mfa: 'optional', hours: 0, branding: false, sso: 'off' },
      history: [],
      people: new Map(),
    };
    workspaces.set(organizationId, workspace);
    const person = workspace.people.get(userId) ?? {
      enrolled: false,
      verified: false,
      sso: false,
      started: now(),
      active: true,
      other: true,
    };
    workspace.people.set(userId, person);
    const admin = role === 'owner' || role === 'org_admin';
    let started = false;
    function status(): IdentityStatus {
      check();
      const { hours, mfa, sso } = workspace.policy;
      const expires = hours ? person.started + hours * 3600000 : null;
      const requiresMfa = person.enrolled || mfa === 'all' || (admin && mfa === 'admins');
      return {
        userId,
        organizationId,
        role,
        level: person.verified ? 'aal2' : 'aal1',
        enrolled: person.enrolled,
        requiresMfa,
        sso: person.sso,
        expiresAt: expires ? iso(expires) : null,
        access:
          !person.active || (expires !== null && now() >= expires)
            ? 'expired'
            : sso === 'required' && !person.sso
              ? 'sso'
              : requiresMfa && !person.verified
                ? 'verify'
                : 'ready',
      };
    }
    const overview = () => {
      const gate = requireReady(status());
      const sessions = [
        { current: true, started: iso(person.started), updated: iso(now()), platform: 'windows', browser: 'edge' },
      ];
      if (person.other)
        sessions.push({
          current: false,
          started: iso(person.started - 86400000),
          updated: iso(person.started - 3600000),
          platform: 'ios',
          browser: 'safari',
        });
      return parseIdentityOverview(viewer, {
        status: gate,
        sessions,
        sessionCount: sessions.length,
        admin: admin
          ? {
              canEdit: role === 'owner',
              version: workspace.version,
              policy: workspace.policy,
              history: workspace.history,
              domain: {
                domain: 'northwind.example.test',
                name: 'Northwind Logistics',
                color: 'navy',
                provider: true,
                validUntil: iso(now() + 90 * 86400000),
              },
            }
          : null,
      });
    };
    return {
      viewer,
      status: async () => status(),
      overview: async () => overview(),
      async save(version, policy) {
        const gate = requireReady(status());
        const change = validateIdentityChange(version, policy);
        if (
          role !== 'owner' ||
          gate.level !== 'aal2' ||
          (change.sso === 'required' && !gate.sso) ||
          (change.hours && person.started + change.hours * 3600000 <= now())
        )
          throw new IdentityError('forbidden');
        if (version !== workspace.version) throw new IdentityError('stale');
        workspace.policy = change;
        workspace.version++;
        workspace.history = [{ ...change, at: iso(now()), version: workspace.version }, ...workspace.history].slice(0, 5);
        return overview();
      },
      async start() {
        const gate = status();
        if (gate.access === 'sso' || gate.access === 'expired' || gate.level === 'aal2') throw new IdentityError('forbidden');
        started = true;
        return { kind: 'demo', enrolling: !gate.enrolled, factors: [{ id: 'fictional' }] };
      },
      async verify(factorId, code) {
        const gate = status();
        if (!started || factorId !== 'fictional' || gate.access === 'sso' || gate.access === 'expired')
          throw new IdentityError('forbidden');
        if (code !== '123456') throw new IdentityError('code');
        started = false;
        person.enrolled = person.verified = true;
        return status();
      },
      async cancel() {
        started = false;
      },
      async signOut(scope) {
        check();
        if (scope === 'others') {
          requireReady(status());
          person.other = false;
        } else if (scope === 'local') {
          started = false;
          person.active = person.verified = person.sso = false;
        } else throw new IdentityError('invalid');
      },
      async simulateSignIn(sso) {
        check();
        started = false;
        person.active = true;
        person.started = now();
        person.sso = sso;
        person.verified = false;
      },
    };
  };
}
