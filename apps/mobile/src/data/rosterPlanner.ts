import {
  addDays,
  dateRange,
  daysBetween,
  instantFromZoned,
  isDateKey,
  isoWeekday,
  localDateKey,
  minutesBetween,
  ROLE_TEMPLATES,
  zonedParts,
  type DateKey,
} from '@nforce/core';
import { z } from 'zod';

import { ApiError, type SessionInfo } from './types';

/** A wall time always belongs to the organization, never the device. */
const day = z
  .string()
  .refine(isDateKey)
  .transform((v) => v as DateKey);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
const stamp = z.iso.datetime({ offset: true });
const shortText = z
  .string()
  .min(1)
  .max(80)
  .refine((v) => v === v.trim() && !/[\p{Cc}\p{Cf}]/u.test(v));
const shift = z
  .strictObject({
    start: hhmm,
    end: hhmm,
    breakMinutes: z.int().min(0).max(180),
    role: shortText,
    location: shortText,
  })
  .refine((d) => d.start !== d.end);
const personDay = { userId: id, date: day };
const week = z.array(shift.nullable()).length(7);
const need = z
  .strictObject({
    kind: z.literal('need'),
    teamId: id,
    date: day,
    start: hhmm,
    end: hhmm,
    minimum: z.int().min(0).max(999),
    volume: z.int().min(0).max(999999),
    rate: z.int().min(1).max(9999),
  })
  .refine((n) => n.start !== n.end);
const submission = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('assign'), ...personDay, shift: z.union([shift.nullable(), z.literal('default')]) }),
  z.strictObject({ kind: z.literal('move'), ...personDay, toId: id, toDate: day }),
  z.strictObject({ kind: z.literal('pattern'), ...personDay, until: day, weeks: z.array(week).min(1).max(4) }),
  z.strictObject({ kind: z.literal('swap'), ...personDay, wanted: day }),
  need,
]);
const resolution = z.enum(['approved', 'coverage', 'conflict', 'revised']);
export const plannerCommand = z.union([
  submission,
  z.strictObject({ kind: z.literal('decide'), id, outcome: resolution, partner: id.nullable() }),
]);
const cell = z.strictObject({
  date: day,
  kind: z.enum(['off', 'shift', 'leave', 'holiday', 'partial']),
  shift: shift.nullable(),
  paidLunch: z.boolean().optional(),
  start: stamp.nullable(),
  end: stamp.nullable(),
  source: z.enum(['default', 'pattern', 'assign', 'move', 'swap']),
  revision: z.int().nonnegative(),
});
const person = z.strictObject({
  id,
  name: z.string(),
  title: z.string(),
  role: z.enum(ROLE_TEMPLATES),
  teamId: id.nullable(),
  team: z.string().nullable(),
  department: z.string().nullable(),
  departmentId: id.nullable(),
  mode: z.enum(['self', 'view', 'propose', 'publish']),
  days: z.array(cell),
});
const item = z.strictObject({
  id,
  version: z.int().positive(),
  author: z.string(),
  at: stamp,
  change: submission,
  outcome: z.union([resolution, z.enum(['pending', 'published'])]),
  decidedAt: stamp.nullable(),
  decider: z.string().nullable(),
  canDecide: z.boolean(),
});
const snapshot = z.strictObject({
  organization: id,
  viewer: id,
  role: z.enum(ROLE_TEMPLATES),
  zone: z.string(),
  today: day,
  version: z.int().nonnegative(),
  basis: z.string().min(1).max(128),
  from: day,
  days: z.int().min(1).max(62),
  people: z.array(person),
  history: z.array(item),
  needs: z.array(need),
  canSwap: z.boolean(),
});

export type Duty = z.output<typeof shift>;
export type CoverageNeed = z.output<typeof need>;
export type Submission = z.output<typeof submission>;
export type PlannerCommand = z.output<typeof plannerCommand>;
export type PlannerItem = z.output<typeof item>;
export type PlannerDay = z.output<typeof cell>;
export type PlannerPerson = z.output<typeof person>;
export type PlannerSnapshot = z.output<typeof snapshot>;
export type PlannerViewer = Pick<PlannerSnapshot, 'organization' | 'viewer' | 'role' | 'zone'> & { blocked: boolean };
export type PlannerRange = Pick<PlannerSnapshot, 'from' | 'days'>;
export type PlannerEdit = PlannerRange & Pick<PlannerSnapshot, 'version' | 'basis'>;
export type Swap = Extract<Submission, { kind: 'swap' }>;
export type PlannerIssue =
  | 'invalid'
  | 'forbidden'
  | 'stale'
  | 'unavailable'
  | 'future'
  | 'timezone'
  | 'rest'
  | 'overlap'
  | 'absence'
  | 'duplicate'
  | 'partner';
export interface PlannerApi {
  read(range: PlannerRange): Promise<PlannerSnapshot>;
  save(edit: PlannerEdit, change: PlannerCommand): Promise<number>;
}
export function fail(code: PlannerIssue): never {
  throw new ApiError(code, 'Roster planner');
}
export const plannerViewer = (s: SessionInfo): PlannerViewer => ({
  organization: s.organization.id,
  viewer: s.user.id,
  role: s.role,
  zone: s.organization.timeZone,
  blocked: !!(s.identity?.blocked.includes('schedule.manage') || s.identity?.limits?.includes('schedule.manage')),
});
export const monday = (date: DateKey) => addDays(date, 1 - isoWeekday(date));
export const windowDays = ({ from, days }: PlannerRange) => dateRange(addDays(from, -6), addDays(from, days + 5));
export const editable = (p: PlannerPerson) => p.mode === 'publish' || p.mode === 'propose';
export const onDay = (p: PlannerPerson, date: DateKey) => p.days.find((d) => d.date === date);
export const protectedDay = (d: PlannerDay) => d.kind === 'holiday' || d.kind === 'leave' || d.kind === 'partial';
export const planned = (d: PlannerDay) => d.source !== 'default' && !protectedDay(d);
export const unpaidMeal = (d: PlannerDay) => (d.paidLunch ? 0 : (d.shift?.breakMinutes ?? 0));
export const paidMinutes = (d: PlannerDay) =>
  d.start && d.end && d.shift ? Math.max(0, minutesBetween(d.start, d.end) - unpaidMeal(d)) : 0;

export function parseCommand(raw: unknown): PlannerCommand {
  const result = plannerCommand.safeParse(raw);
  if (!result.success) fail('invalid');
  const c = result.data;
  if (
    (c.kind === 'pattern' && (c.until < c.date || daysBetween(c.date, c.until) >= 84)) ||
    (c.kind === 'move' && (monday(c.date) !== monday(c.toDate) || (c.userId === c.toId && c.date === c.toDate))) ||
    (c.kind === 'swap' && monday(c.date) !== monday(c.wanted)) ||
    (c.kind === 'decide' && c.outcome !== 'approved' && c.partner !== null)
  )
    fail('invalid');
  return c;
}

export function checkRange(range: PlannerRange) {
  if (
    !day.safeParse(range.from).success ||
    !Number.isInteger(range.days) ||
    range.days < 1 ||
    range.days > 62 ||
    range.from < '1900-01-01' ||
    range.from > '9998-12-31'
  )
    fail('invalid');
}
export function guard(viewer: PlannerViewer, c: PlannerCommand) {
  const leader = viewer.role === 'manager' || viewer.role === 'supervisor';
  if (c.kind === 'swap') {
    if (c.userId !== viewer.viewer) fail('forbidden');
    return;
  }
  if (
    viewer.blocked ||
    !leader ||
    ((c.kind === 'decide' || c.kind === 'need') && viewer.role !== 'manager') ||
    ('userId' in c && c.userId === viewer.viewer) ||
    (c.kind === 'move' && c.toId === viewer.viewer)
  )
    fail('forbidden');
}
export function parseSnapshot(raw: unknown, v: PlannerViewer, r: PlannerRange): PlannerSnapshot {
  const result = snapshot.safeParse(raw);
  if (!result.success) fail('unavailable');
  const s = result.data;
  if (
    s.organization !== v.organization ||
    s.viewer !== v.viewer ||
    s.role !== v.role ||
    s.zone !== v.zone ||
    s.from !== r.from ||
    s.days !== r.days
  )
    fail('forbidden');
  const dates = windowDays(r);
  const people = new Map(s.people.map((p) => [p.id, p]));
  const canLead = v.role === 'manager' || v.role === 'supervisor';
  if (people.size !== s.people.length || people.get(v.viewer)?.role !== v.role) fail('unavailable');
  for (const p of s.people) {
    if (
      (p.mode === 'self') !== (p.id === v.viewer) ||
      (!canLead && p.id !== v.viewer) ||
      (editable(p) && v.blocked) ||
      (p.mode === 'publish' && v.role !== 'manager') ||
      (p.mode === 'propose' && v.role !== 'supervisor')
    )
      fail('forbidden');
    if (p.days.length !== dates.length) fail('unavailable');
    for (const [index, d] of p.days.entries()) {
      const active = d.kind === 'shift' || d.kind === 'partial';
      if (
        d.date !== dates[index] ||
        active !== !!d.shift ||
        active !== !!d.start ||
        active !== !!d.end ||
        (d.start &&
          d.end &&
          (Date.parse(d.end) <= Date.parse(d.start) ||
            (localDateKey(new Date(d.start), v.zone) !== d.date &&
              !(d.kind === 'partial' && localDateKey(new Date(d.start), v.zone) === addDays(d.date, 1))))) ||
        d.revision > s.version ||
        (d.source !== 'default' && d.revision === 0)
      )
        fail('unavailable');
    }
  }
  const ownsTeam = (teamId: string) => v.role === 'manager' && s.people.some((p) => p.mode === 'publish' && p.teamId === teamId);
  if (s.needs.some((n) => !ownsTeam(n.teamId))) fail('forbidden');
  for (const h of s.history) {
    const c = h.change;
    const selfSwap = c.kind === 'swap' && c.userId === v.viewer;
    if (
      h.version > s.version ||
      (h.canDecide && (h.outcome !== 'pending' || v.role !== 'manager' || v.blocked || selfSwap)) ||
      (c.kind === 'need'
        ? !ownsTeam(c.teamId)
        : !selfSwap &&
          (!canLead ||
            c.userId === v.viewer ||
            !people.has(c.userId) ||
            (c.kind === 'move' && (!people.has(c.toId) || c.toId === v.viewer)) ||
            (c.kind === 'swap' && v.role !== 'manager')))
    )
      fail('forbidden');
  }
  return s;
}

export const wallClock = (instant: string, zone: string) => {
  const { hour, minute } = zonedParts(new Date(instant), zone);
  return [hour, minute].map((n) => String(n).padStart(2, '0')).join(':');
};

/** Reject gaps and folds instead of letting JS and PostgreSQL choose different offsets. */
function instant(date: DateKey, time: string, zone: string) {
  if (!hhmm.safeParse(time).success) fail('invalid');
  const target = Date.parse(date + 'T' + time + ':00Z');
  const at = instantFromZoned(date, Number(time.slice(0, 2)), Number(time.slice(3)), zone).getTime();
  const wall = (ms: number) => {
    const p = zonedParts(new Date(ms), zone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  if (wall(at) !== target) fail('timezone');
  for (const delta of [-86400000, 86400000]) {
    const other = at + delta + target - wall(at + delta);
    if (other !== at && wall(other) === target) fail('timezone');
  }
  return new Date(at).toISOString();
}
export function bounds(date: DateKey, d: Pick<Duty, 'start' | 'end'>, zone: string) {
  if (d.start === d.end) fail('invalid');
  const start = instant(date, d.start, zone);
  const end = instant(d.end < d.start ? addDays(date, 1) : date, d.end, zone);
  const minutes = minutesBetween(start, end);
  if (minutes <= 0) fail('timezone');
  return { start, end, minutes };
}

export type ChangeDay = { userId: string; date: DateKey; shift: Duty | null | 'default' };
export function expandPattern(c: Extract<Submission, { kind: 'pattern' }>): ChangeDay[] {
  return dateRange(c.date, c.until).map((date) => {
    const cycle = Math.floor(daysBetween(monday(c.date), date) / 7) % c.weeks.length;
    return { userId: c.userId, date, shift: c.weeks[cycle]![isoWeekday(date) - 1]! };
  });
}
function available(p: PlannerPerson, date: DateKey) {
  const d = onDay(p, date);
  if (!d) fail('stale');
  if (protectedDay(d)) fail('absence');
  return d.shift;
}

/** A drop exchanges the two cells, including a day off. Never discard an occupied destination. */
export function moveDays(src: PlannerPerson, date: DateKey, dst: PlannerPerson, toDate: DateKey): ChangeDay[] {
  const duty = available(src, date);
  const other = available(dst, toDate);
  if (!duty || JSON.stringify(duty) === JSON.stringify(other)) fail('invalid');
  return [
    { userId: src.id, date, shift: other },
    { userId: dst.id, date: toDate, shift: duty },
  ];
}
export function swapDays(c: Swap, a: PlannerPerson, b: PlannerPerson): ChangeDay[] {
  if (
    !a.teamId ||
    a.teamId !== b.teamId ||
    a.departmentId !== b.departmentId ||
    a.role !== b.role ||
    a.id === b.id ||
    c.userId !== a.id ||
    a.mode !== 'publish' ||
    b.mode !== 'publish'
  )
    fail('partner');
  const offered = available(a, c.date);
  const requested = available(b, c.wanted);
  if (!offered || !requested) fail('partner');
  if (c.date === c.wanted) {
    if (offered.start === requested.start && offered.end === requested.end) fail('partner');
    return moveDays(a, c.date, b, c.date);
  }
  if (available(a, c.wanted) || available(b, c.date)) fail('partner');
  return [...moveDays(a, c.date, b, c.date), ...moveDays(b, c.wanted, a, c.wanted)];
}

export function override(
  day: PlannerDay,
  patch: ChangeDay,
  zone: string,
  source: PlannerDay['source'],
  revision: number,
): PlannerDay {
  if (protectedDay(day)) return day;
  if (patch.shift === 'default') return { ...day, revision, source: 'default' };
  const d = patch.shift;
  const times = d ? bounds(day.date, d, zone) : null;
  if (d && times && (times.minutes > 960 || d.breakMinutes >= times.minutes)) fail('invalid');
  return {
    date: day.date,
    kind: d ? 'shift' : 'off',
    shift: d,
    paidLunch: day.paidLunch ?? false,
    start: times?.start ?? null,
    end: times?.end ?? null,
    source,
    revision,
  };
}

/** Call with six adjacent dates either side. Only changes participate in new violations. */
export function checkRest(days: PlannerDay[], changed: ReadonlySet<DateKey>, zone: string) {
  let last: PlannerDay | undefined;
  let run = 0;
  for (const [i, d] of days.entries()) {
    if (!d.start || !d.end) {
      run = 0;
      continue;
    }
    if (changed.has(d.date)) {
      const next = days[i + 1];
      if (next && protectedDay(next) && localDateKey(new Date(Date.parse(d.end) - 1), zone) !== d.date) fail('absence');
    }
    if (last?.end && (changed.has(d.date) || changed.has(last.date))) {
      const gap = minutesBetween(last.end, d.start);
      if (gap < 0) fail('overlap');
      if (gap < 660) fail('rest');
    }
    if (++run >= 7 && days.slice(i - 6, i + 1).some((x) => changed.has(x.date))) fail('rest');
    last = d;
  }
}

export function validateChanges(people: PlannerPerson[], patches: ChangeDay[], zone: string, defaults?: PlannerPerson[]) {
  for (const userId of new Set(patches.map((d) => d.userId))) {
    const p = people.find((row) => row.id === userId);
    if (!p || !editable(p)) fail('forbidden');
    const changes = new Map(patches.filter((d) => d.userId === userId).map((d) => [d.date, d]));
    const days = p.days.map((d) => {
      const change = changes.get(d.date);
      if (!change) return d;
      if (protectedDay(d) && change.shift !== null) fail('absence');
      if (change.shift === 'default') return defaults?.find((r) => r.id === userId)?.days.find((x) => x.date === d.date) ?? d;
      return override(d, change, zone, 'assign', 1);
    });
    if ([...changes.keys()].some((d) => !onDay(p, d))) fail('stale');
    checkRest(days, new Set(changes.keys()), zone);
  }
}
export function swapPartners(c: Swap, s: PlannerSnapshot) {
  const a = s.people.find((p) => p.id === c.userId);
  if (!a) return [];
  return s.people.filter((b) => {
    try {
      validateChanges([a, b], swapDays(c, a, b), s.zone);
      return true;
    } catch {
      return false;
    }
  });
}

/** Sweep elapsed time, including carry-in shifts. Count each employee at most once. */
export function forecast(n: CoverageNeed, people: PlannerPerson[], zone: string) {
  const { start, end, minutes } = bounds(n.date, n, zone);
  const required = Math.max(n.minimum, Math.ceil((n.volume * 60) / (minutes * n.rate)));
  const from = Date.parse(start),
    to = Date.parse(end);
  const events = new Map<number, number>([
    [from, 0],
    [to, 0],
  ]);
  const bump = (t: number, delta: number) => events.set(t, (events.get(t) ?? 0) + delta);
  for (const p of people) {
    if (p.teamId !== n.teamId || p.mode === 'self') continue;
    let covered = from;
    for (const d of p.days) {
      if (!d.start || !d.end) continue;
      const a = Math.max(covered, Date.parse(d.start)),
        b = Math.min(to, Date.parse(d.end));
      if (a >= b) continue;
      bump(a, 1);
      bump(b, -1);
      covered = b;
    }
  }
  const times = [...events.keys()].sort((a, b) => a - b);
  let count = 0,
    lowest = Infinity,
    shortMinutes = 0,
    missingMinutes = 0,
    firstGap: string | null = null;
  for (const [index, t] of times.slice(0, -1).entries()) {
    count += events.get(t)!;
    lowest = Math.min(lowest, count);
    if (count < required) {
      const span = (times[index + 1]! - t) / 60000;
      shortMinutes += span;
      missingMinutes += span * (required - count);
      firstGap ??= new Date(t).toISOString();
    }
  }
  return { required, lowest, gap: Math.max(0, required - lowest), shortMinutes, missingMinutes, firstGap };
}
