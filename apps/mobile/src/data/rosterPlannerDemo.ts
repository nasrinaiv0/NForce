import { recordPublishedShift } from './publishedRoster';
import { addDays, dateRange, daysBetween, localDateKey, minutesBetween, type DateKey } from '@nforce/core';

import { DEMO_HOLIDAYS } from './mockApi';
import {
  bounds,
  checkRange,
  editable,
  expandPattern,
  fail,
  guard,
  moveDays,
  onDay,
  override,
  parseCommand,
  parseSnapshot,
  plannerViewer,
  protectedDay,
  swapDays,
  validateChanges,
  wallClock,
  windowDays,
  type ChangeDay,
  type PlannerApi,
  type PlannerDay,
  type PlannerItem,
  type PlannerPerson,
  type PlannerRange,
  type PlannerSnapshot,
  type PlannerViewer,
  type Submission,
} from './rosterPlanner';
import type { DirectoryEntry, NForceApi, RosterCell } from './types';

type Entry = {
  authorId: string;
  item: PlannerItem;
  before: string;
};
type Patch = { patch: ChangeDay; source: PlannerDay['source']; revision: number };
type Tenant = { entries: Entry[]; patches: Patch[]; version: number };
type Source = Pick<NForceApi, 'directory' | 'teamSchedule' | 'session' | 'myRequests' | 'approvals' | 'approverPreview'>;
const tag = (s: string | undefined) =>
  s
    ?.trim()
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .slice(0, 80)
    .trim() || '—';

function baseline(
  row: DirectoryEntry,
  date: DateKey,
  cell: RosterCell,
  zone: string,
  partial: boolean,
  paidLunch = false,
): PlannerDay {
  const base = { date, source: 'default', revision: 0, paidLunch } as const;
  if (cell.kind !== 'shift') return { ...base, kind: cell.kind, start: null, end: null, shift: null };
  const { start, end } = cell;
  return {
    ...base,
    kind: partial ? 'partial' : 'shift',
    start,
    end,
    shift: {
      start: wallClock(start, zone),
      end: wallClock(end, zone),
      breakMinutes: partial ? 0 : (cell.mealMinutes ?? (minutesBetween(start, end) <= 60 ? 0 : 60)),
      role: tag(row.teamName || row.person.title),
      location: '—',
    },
  };
}
function chain(row: DirectoryEntry, directory: DirectoryEntry[]) {
  const ids: string[] = [row.person.id];
  let id = row.manager?.id;
  while (id && !ids.includes(id)) {
    ids.push(id);
    id = directory.find((r) => r.person.id === id)?.manager?.id;
  }
  return ids.slice(1);
}

async function context(api: Source, expected: PlannerViewer, r: PlannerRange, tenant: Tenant, now: Date) {
  const dates = windowDays(r);
  const chunks = Array.from({ length: Math.ceil(dates.length / 62) }, (_, i) =>
    api.teamSchedule(dates[62 * i]!, dates[Math.min(dates.length - 1, 62 * i + 61)]!),
  );
  const leader = expected.role === 'manager' || expected.role === 'supervisor';
  const [session, directory, rosters, mine, approvals, preview] = await Promise.all([
    api.session(),
    api.directory(),
    Promise.all(chunks),
    api.myRequests(),
    leader ? api.approvals() : [],
    api.approverPreview().catch(() => []),
  ]);
  const viewer = plannerViewer(session);
  if (
    viewer.viewer !== expected.viewer ||
    viewer.organization !== expected.organization ||
    viewer.role !== expected.role ||
    viewer.zone !== expected.zone ||
    viewer.blocked !== expected.blocked
  )
    fail('forbidden');
  const { viewer: me, role, zone } = viewer;
  const today = localDateKey(now, zone);
  const halves = new Set<string>();
  for (const request of [...mine.map((r) => ({ ...r, requester: session.user })), ...approvals]) {
    if (request.status === 'approved' && request.payload.kind === 'leave' && request.payload.halfDay) {
      halves.add(request.requester.id + '|' + request.payload.start);
    }
  }
  const regular = new Set(
    rosters.flatMap((rows) => rows.flatMap((row) => row.days.filter((x) => x.cell.kind === 'holiday').map((x) => x.date))),
  );
  const paths = new Map<string, string[]>();
  const boss = preview.find((s) => s.level === 'manager')?.approver.id;
  const hasManager = !!boss && directory.some((p) => p.person.id === boss && p.role === 'manager');
  const defaults = directory.flatMap((row): PlannerPerson[] => {
    const id = row.person.id;
    const path = chain(row, directory);
    if (id !== me && (!leader || !path.includes(me))) return [];
    const cells = rosters.flatMap((rows) => rows.find((p) => p.person.id === id)?.days ?? []);
    if (cells.length !== dates.length) return [];
    paths.set(id, path);
    const mode =
      id === me
        ? 'self'
        : viewer.blocked || row.role === 'owner'
          ? 'view'
          : role === 'manager'
            ? 'publish'
            : hasManager
              ? 'propose'
              : 'view';
    return [
      {
        id,
        mode,
        name: row.person.name,
        title: row.person.title,
        role: row.role,
        teamId: row.teamId ?? null,
        team: row.teamName ?? null,
        department: row.department,
        departmentId: row.departmentKey ?? null,
        days: cells.map(({ date, cell, paidLunch }) =>
          baseline(
            row,
            date,
            cell.kind === 'off' && (regular.has(date) || DEMO_HOLIDAYS[date]?.kind === 'regular')
              ? { kind: 'holiday', name: '' }
              : cell,
            zone,
            halves.has(id + '|' + date),
            paidLunch,
          ),
        ),
      },
    ];
  });
  const patches = new Map(tenant.patches.map((p) => [p.patch.userId + '|' + p.patch.date, p]));
  const people = defaults.map((p) => ({
    ...p,
    days: p.days.map((d) => {
      const rec = patches.get(p.id + '|' + d.date);
      return rec ? override(d, rec.patch, zone, rec.source, rec.revision) : d;
    }),
  }));
  const get = (id: string) => people.find((p) => p.id === id) ?? fail('forbidden');
  const inScope = (id: string) => people.some((p) => p.id === id && p.mode !== 'self');
  const published = (id: string) => people.some((p) => p.id === id && p.mode === 'publish');
  const ownsTeam = (teamId: string) => people.some((p) => p.mode === 'publish' && p.teamId === teamId);
  const visible = tenant.entries.filter(({ authorId, item: { change: c } }) => {
    if (c.kind === 'need') return authorId === me && ownsTeam(c.teamId);
    if (c.kind === 'swap' && authorId === me) return true;
    return (
      (role === 'manager' || (role === 'supervisor' && authorId === me)) &&
      inScope(c.userId) &&
      (c.kind !== 'move' || inScope(c.toId))
    );
  });
  const history = visible
    .map(({ authorId, item }) => {
      const c = item.change;
      const canDecide =
        item.outcome === 'pending' &&
        authorId !== me &&
        c.kind !== 'need' &&
        published(c.userId) &&
        (c.kind !== 'move' || published(c.toId));
      return { ...item, canDecide };
    })
    .reverse();
  const needs = [
    ...new Map(
      visible.flatMap(({ item: { change: c } }) =>
        c.kind === 'need' && dates.includes(c.date) ? [[c.teamId + '|' + c.date, c] as const] : [],
      ),
    ).values(),
  ];
  const canSwap = !!get(me).teamId && hasManager;
  return { defaults, people, paths, get, history, needs, canSwap, today, zone, author: session.user.name, directory };
}

function signature(c: Submission, ctx: Awaited<ReturnType<typeof context>>) {
  if (c.kind === 'need') return '';
  const subjects = c.kind === 'move' ? [c.userId, c.toId] : [c.userId];
  const dates =
    c.kind === 'pattern'
      ? dateRange(c.date, c.until)
      : c.kind === 'move'
        ? [c.date, c.toDate]
        : c.kind === 'swap'
          ? [c.date, c.wanted]
          : [c.date];
  return JSON.stringify(
    subjects.map((id) => {
      const p = ctx.get(id);
      const path = ctx.paths.get(id) ?? [];
      // A worker's directory may redact the chain above their own immediate lead.
      const manager = path.findIndex((u) => ctx.directory.some((r) => r.person.id === u && r.role === 'manager'));
      return [
        p.id,
        p.role,
        p.departmentId,
        p.teamId,
        c.kind === 'swap' ? path[0] : path.slice(0, manager + 1),
        dates.map((d) => onDay(p, d)),
      ];
    }),
  );
}

/** One process-local ledger shared across personas. No storage API, background service or live fallback. */
export function createRosterDemo(now = () => new Date()) {
  const ledgers = new Map<string, Tenant>();
  const reads = new Map<string, { token: string; content: string }>();
  let nextToken = 0;
  return (api: Source, viewer: PlannerViewer, current: () => boolean): PlannerApi => {
    const tenant = ledgers.get(viewer.organization) ?? { entries: [], patches: [], version: 0 };
    ledgers.set(viewer.organization, tenant);
    const inspect = async (r: PlannerRange) => {
      checkRange(r);
      if (!current()) fail('forbidden');
      const ctx = await context(api, viewer, r, tenant, now());
      if (!current()) fail('forbidden');
      const { people, history, needs, canSwap, today, paths } = ctx;
      const { organization, viewer: me, role, zone } = viewer;
      const key = [organization, me, role, r.from, r.days].join('|');
      const content = JSON.stringify([today, zone, people, [...paths], canSwap]);
      if (reads.get(key)?.content !== content) {
        if (reads.size >= 32) reads.delete(reads.keys().next().value!);
        reads.set(key, { content, token: String(++nextToken) });
      }
      const data: PlannerSnapshot = {
        organization,
        viewer: me,
        role,
        zone,
        today,
        version: tenant.version,
        basis: reads.get(key)!.token,
        from: r.from,
        days: r.days,
        people,
        history,
        needs,
        canSwap,
      };
      return { ctx, data: parseSnapshot(data, viewer, r) };
    };
    return {
      read: async (r) => (await inspect(r)).data,
      async save(edit, raw) {
        const cmd = parseCommand(raw);
        guard(viewer, cmd);
        const initial = await inspect(edit);
        if (initial.data.version !== edit.version || initial.data.basis !== edit.basis) fail('stale');
        const decision = cmd.kind === 'decide' ? cmd : null;
        const entry = decision ? tenant.entries.find((e) => e.item.id === decision.id) : undefined;
        if (decision && !initial.data.history.some((h) => h.id === decision.id && h.canDecide)) fail('forbidden');
        const c = cmd.kind === 'decide' ? (entry?.item.change ?? fail('forbidden')) : cmd;
        if (!decision && (c.date < edit.from || c.date >= addDays(edit.from, edit.days))) fail('invalid');
        const until = c.kind === 'pattern' ? c.until : c.date;
        const days = daysBetween(c.date, until) + 1;
        const ctx =
          c.date >= edit.from && until < addDays(edit.from, edit.days)
            ? initial.ctx
            : await context(api, viewer, { from: c.date, days }, tenant, now());
        if (!current()) fail('forbidden');
        if (tenant.version !== edit.version) fail('stale');
        const { get, zone, today, canSwap, people, defaults, author } = ctx;
        const at = now().toISOString();
        const authorId = viewer.viewer;
        const before = signature(c, ctx);
        const pending = !decision && (c.kind === 'swap' || viewer.role === 'supervisor');
        const version = edit.version + 1;
        const approve = !decision || decision.outcome === 'approved';
        let changes: ChangeDay[] = [];
        if (decision?.partner && c.kind !== 'swap') fail('invalid');
        if (approve) {
          if (entry) {
            if (entry.before !== before) fail('stale');
            if (
              c.kind !== 'swap' &&
              c.kind !== 'need' &&
              (!ctx.directory.some((d) => d.person.id === entry.authorId && d.role === 'supervisor') ||
                !ctx.paths.get(c.userId)?.includes(entry.authorId) ||
                (c.kind === 'move' && !ctx.paths.get(c.toId)?.includes(entry.authorId)))
            )
              fail('forbidden');
          }
          const extra = c.kind === 'move' ? c.toDate : c.kind === 'swap' ? c.wanted : until;
          if ([c.date, extra].some((d) => d <= today || d > addDays(today, 366))) fail('future');
          if (c.kind === 'need') {
            if (!people.some((p) => p.teamId === c.teamId && p.mode === 'publish')) fail('forbidden');
            bounds(c.date, c, zone);
          } else {
            const target = get(c.userId);
            if (c.kind === 'swap' && !decision) {
              if (!canSwap || target.id !== viewer.viewer) fail('forbidden');
              const offered = onDay(target, c.date),
                wanted = onDay(target, c.wanted);
              if (
                !offered?.shift ||
                !wanted ||
                protectedDay(offered) ||
                protectedDay(wanted) ||
                (c.date !== c.wanted && wanted.shift)
              )
                fail('invalid');
            } else {
              if (!editable(target)) fail('forbidden');
              if (c.kind === 'assign') changes = [c];
              if (c.kind === 'pattern') changes = expandPattern(c);
              if (c.kind === 'move') changes = moveDays(target, c.date, get(c.toId), c.toDate);
              if (c.kind === 'swap') changes = swapDays(c, target, get(decision?.partner ?? fail('partner')));
              validateChanges(people, changes, zone, defaults);
            }
            if (
              pending &&
              tenant.entries.some(
                ({ item }) =>
                  item.outcome === 'pending' &&
                  item.change.kind !== 'need' &&
                  item.change.userId === c.userId &&
                  item.change.date === c.date,
              )
            )
              fail('duplicate');
          }
        }
        // No await past the fresh version check. Validate everything before making a single ledger change.
        if (entry && decision) {
          entry.item = { ...entry.item, outcome: decision.outcome, decider: author, decidedAt: at };
        } else {
          tenant.entries.push({
            authorId,
            before,
            item: {
              id: 'plan_' + version,
              version,
              author,
              at,
              change: c,
              outcome: pending ? 'pending' : 'published',
              decider: null,
              decidedAt: null,
              canDecide: false,
            },
          });
        }
        if (!pending && approve && c.kind !== 'need')
          for (const patch of changes) {
            tenant.patches.push({ patch, revision: version, source: c.kind });
            recordPublishedShift(api, patch);
          }
        tenant.version = version;
        return version;
      },
    };
  };
}
