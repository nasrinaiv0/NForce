import { localDateKey, UserId } from '@nforce/core';

import {
  availableCredit,
  canChangeTask,
  canManage,
  detailRef,
  eligibilityFor,
  fail,
  firstOfMonth,
  followingMonth,
  guardCommand,
  isVisibleDocument,
  offsetDate as addDays,
  nextStage,
  parseChange,
  parseSnapshot,
  peopleOpsViewer,
  retentionDays,
  tasksFor,
  type Checklist,
  type DetailRef,
  type Employee,
  type PeopleOpsApi,
  type PeopleOpsCommand,
  type PeopleOpsDetail,
  type PeopleOpsSnapshot,
  type Viewer,
} from './peopleOps';
import type { LeaveBalance, NForceApi, SessionInfo } from './types';

type LeaveType = PeopleOpsSnapshot['leaveTypes'][number];
type Data = Pick<
  PeopleOpsSnapshot,
  'candidates' | 'checklists' | 'documents' | 'cases' | 'plans' | 'enrollments' | 'schedules' | 'credits'
>;
type Note = Extract<PeopleOpsDetail, { kind: 'case' }>['notes'][number];
type Audit = {
  viewer: string;
  action: PeopleOpsCommand['kind'] | 'documentRead' | 'caseRead';
  id: string;
  version: number;
  at: string;
};
type Context = Viewer & {
  people: Employee[];
  leaveTypes: LeaveType[];
  today: string;
  now: string;
  balance: (employee: string, type: string) => number;
  post?: (employee: string, type: string, days: number) => void;
};

function fixtures(today: string): Data {
  const employee = 'u_jordan';
  return {
    candidates: [
      {
        id: 'c1',
        name: 'Tala Flores',
        position: 'Support specialist',
        contact: 'tala@example.test',
        stage: 'offer',
        updated: today,
        employee: null,
        version: 1,
      },
      {
        id: 'c2',
        name: 'Amir Blake',
        position: 'Dispatch coordinator',
        contact: 'amir@example.test',
        stage: 'interview',
        updated: addDays(today, -1),
        employee: null,
        version: 1,
      },
      {
        id: 'c3',
        name: 'Remy Tan',
        position: 'Quality analyst',
        contact: 'remy@example.test',
        stage: 'applied',
        updated: addDays(today, -2),
        employee: null,
        version: 1,
      },
    ],
    checklists: [
      {
        id: 'f1',
        employee,
        direction: 'onboarding',
        due: addDays(today, 4),
        closed: null,
        version: 1,
        tasks: tasksFor('onboarding').map((t) => ({ ...t, done: t.key === 'provision' })),
      },
      {
        id: 'f2',
        employee: 'u_omar',
        direction: 'offboarding',
        due: addDays(today, -1),
        closed: null,
        version: 1,
        tasks: tasksFor('offboarding').map((t) => ({ ...t, done: t.owner === 'employee' })),
      },
    ],
    documents: [
      {
        id: 'd1',
        employee,
        title: 'Visitor safety handbook',
        category: 'policy',
        shared: true,
        issued: today,
        retainUntil: addDays(today, 365),
        acknowledged: null,
        archived: false,
        version: 1,
      },
      {
        id: 'd2',
        employee,
        title: 'Training certificate',
        category: 'certificate',
        shared: false,
        issued: addDays(today, -730),
        retainUntil: today,
        acknowledged: null,
        archived: false,
        version: 1,
      },
    ],
    cases: [
      {
        id: 'i1',
        employee: 'u_diego',
        category: 'attendance',
        occurred: addDays(today, -4),
        updated: addDays(today, -2),
        state: 'open',
        version: 1,
      },
    ],
    plans: [
      {
        id: 'b1',
        name: 'Learning allowance',
        description: 'Access to the internal course library.',
        eligibility: 'all',
        wait: 0,
        open: true,
        version: 1,
      },
      {
        id: 'b2',
        name: 'Family care',
        description: 'Optional family support program.',
        eligibility: 'regular',
        wait: 90,
        open: true,
        version: 1,
      },
    ],
    enrollments: [{ id: 'e1', employee: 'u_priya', plan: 'b1', state: 'requested', updated: today, note: '', version: 1 }],
    schedules: [
      {
        id: 's1',
        employee,
        leaveType: 'vacation',
        next: firstOfMonth(today),
        amount: 1,
        cap: 15,
        active: true,
        version: 1,
        balance: 0,
      },
    ],
    credits: [],
  };
}

const empty = (): Data => ({
  candidates: [],
  checklists: [],
  documents: [],
  cases: [],
  plans: [],
  enrollments: [],
  schedules: [],
  credits: [],
});

function current<T extends { id: string; version: number }>(rows: T[], ref: { id: string; version: number }) {
  const row = rows.find((r) => r.id === ref.id);
  if (!row) fail('forbidden');
  if (row.version !== ref.version) fail('stale');
  return row;
}

/** Synchronous transactions. All checks precede the first mutation, including the linked hiring handoff. */
export function createPeopleOpsDemo(organization: string, today: string, seed = false) {
  const data = seed ? fixtures(today) : empty();
  const bodies = new Map(
    seed
      ? [
          ['d1', 'Welcome visitors at reception. Record the visit with security and escort your guests throughout the site.'],
          ['d2', 'Internal training was completed at the orientation workshop.'],
        ]
      : [],
  );
  const notes = new Map<string, Note[]>();
  if (seed)
    notes.set('i1', [
      {
        state: 'open',
        body: 'Check the shift roster before reviewing two reported absences.',
        at: addDays(today, -2) + 'T09:00:00Z',
        author: 'Hana Yusuf',
      },
    ]);
  let serial = 0;
  const next = () => 'ops_' + ++serial;
  const audit: Audit[] = [];
  const receipts = new Map<string, { version: number; balance: number }>();
  function actor(ctx: Context) {
    const me = ctx.people.find((p) => p.id === ctx.viewer && p.active);
    if (!me || ctx.organization !== organization) fail('forbidden');
    return me;
  }
  function log(ctx: Context, action: Audit['action'], record: { id: string; version: number }) {
    audit.push({ viewer: ctx.viewer, action, id: record.id, version: record.version, at: ctx.now });
  }
  function balance(ctx: Context, id: string, type: string) {
    const raw = ctx.balance(id, type);
    if (!Number.isFinite(raw)) fail('unavailable');
    if (ctx.post) return raw;
    // Standalone demo, before the optional shared mock balance bridge is registered.
    const rule = data.schedules.find((s) => s.employee === id && s.leaveType === type);
    return raw + data.credits.reduce((sum, c) => (c.rule === rule?.id ? sum + c.days : sum), 0);
  }
  function read(ctx: Context) {
    actor(ctx);
    const all = ctx.access !== 'self';
    const visible = (row: { employee: string }) => all || row.employee === ctx.viewer;
    const schedules = data.schedules.filter(visible).map((s) => ({ ...s, balance: balance(ctx, s.employee, s.leaveType) }));
    const enrollments = data.enrollments.filter(visible);
    return parseSnapshot(
      {
        organization,
        viewer: ctx.viewer,
        access: ctx.access,
        canExit: ctx.canExit,
        today: ctx.today,
        people: ctx.people.filter((p) => all || p.id === ctx.viewer),
        candidates: all ? data.candidates : [],
        checklists: data.checklists
          .filter(visible)
          .map((c) => ({ ...c, tasks: c.tasks.filter((t) => c.employee !== ctx.viewer || t.owner === 'employee') })),
        documents: data.documents.filter((d) => isVisibleDocument(d, ctx, ctx.today)),
        cases: ctx.access === 'hr' ? data.cases.filter((i) => i.employee !== ctx.viewer) : [],
        plans: data.plans.filter((p) => all || p.open || enrollments.some((e) => e.plan === p.id)),
        enrollments,
        leaveTypes: ctx.leaveTypes,
        schedules,
        credits: data.credits.filter((c) => schedules.some((s) => s.id === c.rule)),
      },
      ctx,
    );
  }
  function detail(ctx: Context, request: DetailRef): PeopleOpsDetail {
    actor(ctx);
    if (!detailRef.safeParse(request).success) fail('invalid');
    if (request.kind === 'document') {
      const row = current(
        data.documents.filter((d) => isVisibleDocument(d, ctx, ctx.today)),
        request,
      );
      const body = bodies.get(row.id);
      if (!body) fail('unavailable');
      log(ctx, 'documentRead', row);
      return { ...request, kind: 'document', body };
    }
    if (ctx.access !== 'hr') fail('forbidden');
    const row = current(
      data.cases.filter((c) => c.employee !== ctx.viewer),
      request,
    );
    const timeline = notes.get(row.id);
    if (!timeline) fail('unavailable');
    log(ctx, 'caseRead', row);
    return { ...request, kind: 'case', notes: timeline.map((n) => ({ ...n })) };
  }
  function save(ctx: Context, input: PeopleOpsCommand) {
    const me = actor(ctx);
    const c = parseChange(input);
    guardCommand(ctx, c);
    const find = (id: string) => ctx.people.find((p) => p.id === id);
    const manage = (id: string) => {
      const p = find(id);
      if (!p || !canManage(ctx, p)) fail('forbidden');
      return p;
    };
    const open = (employee: string, direction: Checklist['direction'], due: string) => {
      manage(employee);
      if (due < ctx.today || due > addDays(ctx.today, 730)) fail('invalid');
      if (data.checklists.some((r) => r.employee === employee && !r.closed)) fail('duplicate');
      const list: Checklist = { id: next(), employee, direction, due, tasks: tasksFor(direction), closed: null, version: 1 };
      data.checklists.unshift(list);
      log(ctx, 'start', list);
    };
    const bump = (row: { id: string; version: number }) => {
      row.version++;
      log(ctx, c.kind, row);
    };
    switch (c.kind) {
      case 'apply': {
        if (
          data.candidates.some(
            (p) => p.contact.toLowerCase() === c.contact.toLowerCase() && !['rejected', 'hired'].includes(p.stage),
          )
        )
          fail('duplicate');
        const row = {
          id: next(),
          name: c.name,
          position: c.position,
          contact: c.contact,
          stage: 'applied' as const,
          employee: null,
          version: 1,
          updated: ctx.today,
        };
        data.candidates.unshift(row);
        log(ctx, c.kind, row);
        break;
      }
      case 'advance': {
        const row = current(data.candidates, c);
        if (
          row.stage === 'hired' ||
          row.stage === 'rejected' ||
          (c.stage !== 'rejected' && (row.stage === 'offer' || nextStage[row.stage] !== c.stage))
        )
          fail('invalid');
        row.stage = c.stage;
        row.updated = ctx.today;
        bump(row);
        break;
      }
      case 'hire': {
        const row = current(data.candidates, c);
        if (row.stage !== 'offer') fail('invalid');
        if (data.candidates.some((p) => p.employee === c.employee)) fail('duplicate');
        open(c.employee, 'onboarding', c.due);
        row.employee = c.employee;
        row.stage = 'hired';
        row.updated = ctx.today;
        bump(row);
        break;
      }
      case 'start':
        open(c.employee, c.direction, c.due);
        break;
      case 'task':
      case 'clear': {
        const list = current(
          data.checklists.filter((r) => ctx.access !== 'self' || r.employee === ctx.viewer),
          c,
        );
        if (list.closed) fail('invalid');
        if (c.kind === 'task') {
          const item = list.tasks.find((t) => t.key === c.task);
          if (!item || !canChangeTask(ctx, list, c.task, find(list.employee))) fail('forbidden');
          if (item.done === c.done) fail('invalid');
          item.done = c.done;
        } else {
          manage(list.employee);
          if (list.direction === 'offboarding' && !ctx.canExit) fail('forbidden');
          if (!list.tasks.every((t) => t.done)) fail('incomplete');
          list.closed = ctx.today;
        }
        bump(list);
        break;
      }
      case 'issue': {
        manage(c.employee);
        const row = {
          id: next(),
          employee: c.employee,
          title: c.title,
          category: c.category,
          shared: c.shared,
          issued: ctx.today,
          retainUntil: addDays(ctx.today, retentionDays[c.category]),
          acknowledged: null,
          archived: false,
          version: 1,
        };
        bodies.set(row.id, c.body);
        data.documents.unshift(row);
        log(ctx, c.kind, row);
        break;
      }
      case 'acknowledge':
      case 'archive': {
        const row = current(
          data.documents.filter((d) => isVisibleDocument(d, ctx, ctx.today)),
          c,
        );
        if (c.kind === 'acknowledge') {
          if (row.employee !== ctx.viewer || row.acknowledged) fail('forbidden');
          if (
            !audit.some(
              (a) => a.action === 'documentRead' && a.id === row.id && a.viewer === ctx.viewer && a.version === row.version,
            )
          )
            fail('unread');
          row.acknowledged = ctx.now;
        } else {
          const person = find(row.employee);
          if (row.employee === ctx.viewer || (person?.protected && ctx.access !== 'owner')) fail('forbidden');
          if (row.archived) fail('invalid');
          row.archived = true;
        }
        bump(row);
        break;
      }
      case 'openCase': {
        manage(c.employee);
        if (c.occurred > ctx.today) fail('invalid');
        const row = {
          id: next(),
          employee: c.employee,
          category: c.category,
          occurred: c.occurred,
          state: 'open' as const,
          updated: ctx.today,
          version: 1,
        };
        notes.set(row.id, [{ state: 'open', author: me.name, body: c.note, at: ctx.now }]);
        data.cases.unshift(row);
        log(ctx, c.kind, row);
        break;
      }
      case 'recordCase': {
        const row = current(
          data.cases.filter((i) => i.employee !== ctx.viewer),
          c,
        );
        if (find(row.employee)?.protected) fail('forbidden');
        if (row.state === 'closed' || (row.state === 'open' && c.state !== 'investigating')) fail('invalid');
        notes.get(row.id)!.push({ state: c.state, author: me.name, body: c.note, at: ctx.now });
        row.state = c.state;
        row.updated = ctx.today;
        bump(row);
        break;
      }
      case 'plan': {
        if (data.plans.some((p) => p.name.toLowerCase() === c.name.toLowerCase())) fail('duplicate');
        const row = {
          id: next(),
          name: c.name,
          description: c.description,
          eligibility: c.eligibility,
          wait: c.wait,
          open: true,
          version: 1,
        };
        data.plans.unshift(row);
        log(ctx, c.kind, row);
        break;
      }
      case 'availability': {
        const p = current(data.plans, c);
        if (p.open === c.open) fail('invalid');
        p.open = c.open;
        bump(p);
        break;
      }
      case 'elect': {
        const p = current(data.plans, c);
        const row = data.enrollments.find((e) => e.employee === ctx.viewer && e.plan === p.id);
        if ((row?.version ?? 0) !== c.enrollmentVersion) fail('stale');
        const pending = row?.state === 'requested' || row?.state === 'enrolled';
        if (pending !== (c.state === 'withdrawn')) fail('invalid');
        if (!pending && eligibilityFor(p, me, ctx.today) !== 'eligible') fail('ineligible');
        if (row) {
          row.state = c.state;
          row.note = '';
          row.updated = ctx.today;
          bump(row);
        } else {
          const entry = {
            id: next(),
            employee: ctx.viewer,
            plan: p.id,
            state: c.state,
            note: '',
            updated: ctx.today,
            version: 1,
          };
          data.enrollments.unshift(entry);
          log(ctx, c.kind, entry);
        }
        break;
      }
      case 'review': {
        const row = current(data.enrollments, c);
        const p = current(data.plans, { id: row.plan, version: c.planVersion });
        const employee = manage(row.employee);
        if (row.state !== (c.state === 'ended' ? 'enrolled' : 'requested')) fail('invalid');
        if (c.state === 'enrolled' && eligibilityFor(p, employee, ctx.today) !== 'eligible') fail('ineligible');
        row.state = c.state;
        row.note = c.note;
        row.updated = ctx.today;
        bump(row);
        break;
      }
      case 'schedule': {
        const employee = manage(c.employee);
        const type = ctx.leaveTypes.find((t) => t.id === c.leaveType);
        if (
          !type ||
          (!type.half && (!Number.isInteger(c.amount) || !Number.isInteger(c.cap))) ||
          ![firstOfMonth(ctx.today), followingMonth(ctx.today)].includes(c.next) ||
          !employee.start ||
          employee.start > ctx.today
        )
          fail('invalid');
        if (data.schedules.some((s) => s.employee === c.employee && s.leaveType === c.leaveType)) fail('duplicate');
        const row = {
          id: next(),
          employee: c.employee,
          leaveType: c.leaveType,
          amount: c.amount,
          cap: c.cap,
          next: c.next,
          active: true,
          version: 1,
          balance: 0,
        };
        data.schedules.unshift(row);
        log(ctx, c.kind, row);
        break;
      }
      case 'pause': {
        const row = current(data.schedules, c);
        manage(row.employee);
        if (row.active === c.active) fail('invalid');
        row.active = c.active;
        if (c.active && row.next < firstOfMonth(ctx.today)) row.next = firstOfMonth(ctx.today);
        bump(row);
        break;
      }
      case 'accrue': {
        const row = data.schedules.find((s) => s.id === c.id);
        if (!row) fail('forbidden');
        const p = manage(row.employee);
        const receiptKey = c.id + '|' + c.period;
        const receipt = receipts.get(receiptKey);
        if (receipt) {
          if (receipt.version !== c.version || receipt.balance !== c.balance) fail('stale');
          break;
        }
        const type = ctx.leaveTypes.find((t) => t.id === row.leaveType);
        if (
          !type ||
          !row.active ||
          row.next !== c.period ||
          c.period > ctx.today ||
          !p.start ||
          p.start > ctx.today ||
          (!type.half && (!Number.isInteger(row.amount) || !Number.isInteger(row.cap)))
        )
          fail('invalid');
        const previous = balance(ctx, row.employee, row.leaveType);
        if (previous !== c.balance || row.version !== c.version) fail('stale');
        const days = availableCredit({ ...row, balance: previous }, type.half);
        if (days > 0) ctx.post?.(row.employee, row.leaveType, days);
        receipts.set(receiptKey, { version: c.version, balance: c.balance });
        data.credits.unshift({ rule: c.id, period: c.period, days, posted: ctx.today });
        row.next = followingMonth(c.period);
        bump(row);
        break;
      }
    }
    return read(ctx);
  }
  return { read, save, detail };
}

type Ledger = { get: (user: UserId) => LeaveBalance[]; set: (user: UserId, rows: LeaveBalance[]) => void };
const ledgers = new WeakMap<NForceApi, Ledger>();

/** Optional integration point in createMockApi, never in the dataset-backed live engine. */
export function bindPeopleOpsDemoBalances(api: NForceApi, get: Ledger['get'], set: Ledger['set']): NForceApi {
  ledgers.set(api, { get, set });
  return api;
}

const stores = new WeakMap<NForceApi, Map<string, ReturnType<typeof createPeopleOpsDemo>>>();

/** Capture a particular demo API instance. Persona changes share only that organization's store. */
export function demoPeopleOps(
  api: NForceApi,
  session: SessionInfo,
  isCurrent: () => boolean,
  now = () => new Date(),
): PeopleOpsApi {
  const v = peopleOpsViewer(session);
  const assert = () => {
    if (!isCurrent() || v.organization !== 'org_northwind') fail('forbidden');
  };
  async function run<T>(fn: (store: ReturnType<typeof createPeopleOpsDemo>, ctx: Context) => T): Promise<T> {
    assert();
    const [directory, types] = await Promise.all([api.directory(), api.leaveTypes()]);
    assert();
    const selected = directory.filter((e) => v.access !== 'self' || e.person.id === v.viewer);
    const balances = new Map<string, readonly LeaveBalance[]>();
    const people = await Promise.all(
      selected.map(async (e) => {
        const profile = await api.profile(e.person.id);
        balances.set(e.person.id, profile.leaveCredits ?? []);
        return {
          id: e.person.id,
          name: e.person.name,
          title: e.person.title,
          active: true,
          protected: e.role === 'owner',
          start: profile.sensitive?.hireDate ?? null,
          employment: profile.sensitive?.employmentType ?? 'unknown',
        } satisfies Employee;
      }),
    );
    assert();
    const latest = await api.session();
    assert();
    const currentViewer = peopleOpsViewer(latest);
    if (
      latest.role !== session.role ||
      currentViewer.organization !== v.organization ||
      currentViewer.viewer !== v.viewer ||
      currentViewer.access !== v.access ||
      currentViewer.canExit !== v.canExit
    )
      fail('forbidden');
    const at = now();
    const today = localDateKey(at, session.organization.timeZone);
    const byOrg = stores.get(api) ?? new Map<string, ReturnType<typeof createPeopleOpsDemo>>();
    stores.set(api, byOrg);
    const store = byOrg.get(v.organization) ?? createPeopleOpsDemo(v.organization, today, true);
    byOrg.set(v.organization, store);
    const ledger = ledgers.get(api);
    const leaveTypes = types.map((t) => ({ id: t.id, name: t.name, half: t.allowHalfDays }));
    return fn(store, {
      ...v,
      people,
      leaveTypes,
      today,
      now: at.toISOString(),
      balance: (id, type) => {
        if (!balances.has(id)) return 0;
        return (ledger?.get(UserId(id)) ?? balances.get(id))?.find((b) => b.leaveTypeId === type)?.available ?? 0;
      },
      post: ledger
        ? (id, type, days) => {
            const uid = UserId(id);
            const rows = ledger.get(uid);
            const item = rows.find((b) => b.leaveTypeId === type);
            ledger.set(
              uid,
              item
                ? rows.map((b) => (b === item ? { ...b, available: b.available + days, entitled: b.entitled + days } : b))
                : [
                    ...rows,
                    {
                      leaveTypeId: type,
                      name: leaveTypes.find((t) => t.id === type)!.name,
                      available: days,
                      entitled: days,
                      hue: 225,
                    },
                  ],
            );
          }
        : undefined,
    });
  }
  return {
    read: () => run((s, c) => s.read(c)),
    detail: (r) => run((s, c) => s.detail(c, r)),
    save: (r) => run((s, c) => s.save(c, r)),
  };
}
