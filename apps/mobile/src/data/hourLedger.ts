import {
  addDays,
  compareInstants,
  utcInstant,
  daysBetween,
  instantFromZoned,
  isDateKey,
  localDateKey,
  zonedParts,
  type DateKey,
} from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

export const standardActivities = [
  'work',
  'break',
  'lunch',
  'special_project',
  'coaching',
  'meeting',
  'training',
  'admin',
  'system_issue',
] as const;
export const customActivities = [
  'custom_01',
  'custom_02',
  'custom_03',
  'custom_04',
  'custom_05',
  'custom_06',
  'custom_07',
  'custom_08',
  'custom_09',
  'custom_10',
  'custom_11',
  'custom_12',
  'custom_13',
  'custom_14',
  'custom_15',
  'custom_16',
  'custom_17',
  'custom_18',
  'custom_19',
  'custom_20',
  'custom_21',
  'custom_22',
  'custom_23',
  'custom_24',
] as const;
export const activities = [...standardActivities, ...customActivities] as const;
export type StandardActivity = (typeof standardActivities)[number];
export type Activity = (typeof activities)[number];
export const customActivity = (key: string): key is (typeof customActivities)[number] =>
  key.startsWith('custom_') && (customActivities as readonly string[]).includes(key);
const reservedNames: Record<StandardActivity, readonly string[]> = {
  work: ['regular work', 'trabajo habitual', 'regular na trabaho'],
  break: ['break', 'descanso', 'pahinga'],
  lunch: ['lunch', 'almuerzo', 'tanghalian'],
  special_project: ['special project', 'proyecto especial', 'espesyal na proyekto'],
  coaching: ['coaching', 'orientación'],
  meeting: ['meeting', 'reunión', 'pulong'],
  training: ['training', 'capacitación', 'pagsasanay'],
  admin: ['admin work', 'administración', 'administrasyon'],
  system_issue: ['system issue', 'fallo de sistema', 'problema sa sistema'],
};
const activityLabel = z
  .string()
  .normalize('NFC')
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} .&'’()\/-]*$/u)
  .refine((s) => s === s.trim() && !s.includes('  '));
const catalog = z.partialRecord(z.enum(activities), activityLabel).refine((labels) => {
  const used = new Set<string>();
  for (const [id, label] of Object.entries(labels)) {
    const name = label.toLowerCase();
    if (id === 'work' || used.has(name) || standardActivities.some((k) => k !== id && reservedNames[k].includes(name)))
      return false;
    used.add(name);
  }
  return true;
});
export type ActivityLabels = z.infer<typeof catalog>;
const date = z
  .string()
  .refine(isDateKey)
  .transform((x) => x as DateKey);
const instant = z.iso.datetime({ offset: true });
const min = z.number().int().min(0).max(1440);
export const workThresholds = z
  .strictObject({ nightStart: min.max(1439), nightEnd: min.max(1439), minimumOT: min.max(960), regular: min.min(1).max(960) })
  .refine((r) => r.nightStart !== r.nightEnd && r.regular + r.minimumOT <= 1440);
export type WorkThresholds = z.infer<typeof workThresholds>;
export const thresholdsFor = ({ regular, minimumOT, nightStart, nightEnd }: WorkThresholds): WorkThresholds => ({
  regular,
  minimumOT,
  nightStart,
  nightEnd,
});
export const hoursRule = z
  .strictObject({
    labels: catalog.optional(),
    unpaid: z
      .array(z.enum(activities))
      .max(activities.length - 1)
      .refine((a) => !a.includes('work') && new Set(a).size === a.length),
    deduction: z.literal('late_undertime'),
    nightStart: min.max(1439),
    nightEnd: min.max(1439),
    minimumOT: min.max(960),
    regular: min.min(1).max(960),
    enabled: z
      .array(z.enum(activities))
      .max(activities.length)
      .refine((a) => a.includes('work') && new Set(a).size === a.length),
  })
  .refine((r) => r.nightStart !== r.nightEnd && r.regular + r.minimumOT <= 1440 && [...r.enabled, ...r.unpaid].every((k) => !customActivity(k) || !!r.labels?.[k]));
export type HoursRule = z.infer<typeof hoursRule>;
export const defaultHoursRule = (): HoursRule => ({
  unpaid: ['lunch'],
  deduction: 'late_undertime',
  nightStart: 1320,
  nightEnd: 360,
  minimumOT: 30,
  regular: 480,
  enabled: [...standardActivities],
});
// Threshold edits have their own command. A tag can be hidden or renamed, never recycled.
export function validActivityChange(previous: HoursRule, next: HoursRule) {
  return (
    JSON.stringify(thresholdsFor(previous)) === JSON.stringify(thresholdsFor(next)) &&
    customActivities.every((id) => !previous.labels?.[id] || !!next.labels?.[id])
  );
}
export const hoursConfig = z.strictObject({
  version: z.number().int().nonnegative(),
  rule: hoursRule,
  effective: date.nullable(),
});
export type HoursConfig = z.infer<typeof hoursConfig>;
export function isPaid(a: Activity, rule: HoursRule) {
  return !rule.unpaid.includes(a);
}
export const tagHistory = z.strictObject({
  version: z.number().int().nonnegative(),
  userId: z.string().min(1),
  organizationId: z.string().min(1),
  rule: hoursRule,
  schedule: z.strictObject({ date, minutes: z.int().min(0).max(1500) }).nullish(),
  active: z.enum(activities).nullable(),
  since: instant.nullable(),
  items: z.array(
    z
      .strictObject({ at: instant, tag: z.enum(activities), paid: z.boolean(), label: activityLabel.optional() })
      .refine((x) => !customActivity(x.tag) || !!x.label),
  ),
});
export type TagHistory = z.infer<typeof tagHistory>;
const span = z.strictObject({ start: instant, end: instant });
export type TimeSpan = z.infer<typeof span>;
const rangeOK = (s: TimeSpan) => compareInstants(s.start, s.end) < 0 && Date.parse(s.end) - Date.parse(s.start) <= 86400000;
export const correctionRanges = z.array(span.refine(rangeOK)).min(1).max(32);
const work = span
  .extend({
    final: z
      .strictObject({
        seconds: z.number().positive().max(86400),
        night: z.boolean(),
        ot: z.boolean(),
        rest: z.boolean(),
        holiday: z.enum(['special', 'regular']).nullable(),
      })
      .optional(),
  })
  .refine(rangeOK);
const tag = span
  .extend({ tag: z.enum(activities), paid: z.boolean(), label: activityLabel.optional() })
  .refine(rangeOK)
  .refine((x) => !customActivity(x.tag) || !!x.label);
const schedule = z
  .strictObject({
    start: instant.nullable(),
    end: instant.nullable(),
    unpaid: min,
    mealStart: instant.optional(),
    pto: min,
    rest: z.boolean(),
    holiday: z.enum(['regular', 'special']).nullable(),
    leave: z.enum(['none', 'half', 'full', 'day_off']),
    source: z.enum(['weekly', 'planner', 'snapshot']),
  })
  .refine((s) =>
    s.start && s.end
      ? Date.parse(s.end) > Date.parse(s.start) &&
        Date.parse(s.end) - Date.parse(s.start) <= 90000000 &&
        s.unpaid <= (Date.parse(s.end) - Date.parse(s.start)) / 60000 &&
        (!s.mealStart ||
          (Date.parse(s.mealStart) >= Date.parse(s.start) && Date.parse(s.mealStart) + s.unpaid * 60000 <= Date.parse(s.end)))
      : s.start === null && s.end === null && s.unpaid === 0,
  );
const hourDay = z.strictObject({
  nextCalendar: z.strictObject({ holiday: z.enum(['regular', 'special']).nullable(), rest: z.boolean() }).optional(),
  date,
  rule: hoursRule,
  schedule: schedule.nullable(),
  work: z.array(work),
  tags: z.array(tag),
  adjustments: z.array(z.strictObject({ minutes: z.number().int().min(-1440).max(1440), ranges: z.array(span.refine(rangeOK)) })),
  open: z.boolean(),
  locked: z.boolean(),
  pending: z.boolean(),
  approvedOT: min,
  tagsKnown: z.boolean().optional(),
  lockedAdjustment: z.number().int().min(-1440).max(1440).optional(),
  unplaced: min.optional(),
});
export type HourDay = z.infer<typeof hourDay>;
export type ShiftPlan = NonNullable<HourDay['schedule']>;
const payload = z.strictObject({
  organizationId: z.string().min(1),
  viewerId: z.string().min(1),
  userId: z.string().min(1),
  from: date,
  to: date,
  zone: z.string().min(1).max(96),
  mode: z.enum(['view', 'submit', 'direct']),
  at: instant,
  revision: z.number().int().positive().nullable(),
  days: z.array(hourDay).min(1).max(31),
});
export type HourLedger = z.infer<typeof payload>;
export type HourQuery = { userId: string; from: DateKey; to: DateKey; revision?: number };
const hourRoster = z.strictObject({
  labels: catalog.optional(),
  organizationId: z.string().min(1),
  viewerId: z.string().min(1),
  people: z.array(
    z.strictObject({
      userId: z.string().min(1),
      name: z.string(),
      team: z.string().nullable(),
      department: z.string().nullable(),
      managers: z.array(z.string()),
    }),
  ),
});
export type HourRoster = z.infer<typeof hourRoster>;
export function readHourRoster(raw: unknown, org: string, viewer: string): HourRoster {
  const parsed = hourRoster.safeParse(raw);
  if (!parsed.success || parsed.data.organizationId !== org || parsed.data.viewerId !== viewer) return invalid();
  const ids = parsed.data.people.map((p) => p.userId);
  if (ids.includes(viewer) || new Set(ids).size !== ids.length) return invalid();
  return parsed.data;
}
export interface HoursApi {
  workingHours(query: HourQuery): Promise<HourLedger>;
  tagActivity(tag: Activity, key: string, clockInId?: string, policyVersion?: number): Promise<void>;
  clockActivities(): Promise<TagHistory>;
  hoursSettings(): Promise<HoursConfig>;
  saveHoursSettings(version: number, rule: HoursRule): Promise<HoursConfig>;
  saveWorkThresholds(version: number, thresholds: WorkThresholds): Promise<HoursConfig>;
}
export function validHourPeriod({ from, to }: Pick<HourQuery, 'from' | 'to'>) {
  return (
    isDateKey(from) && isDateKey(to) && from >= '1900-01-01' && to <= '9998-12-31' && to >= from && daysBetween(from, to) <= 30
  );
}
export function checkPeriod(q: HourQuery) {
  if (!q.userId || !validHourPeriod(q) || (q.revision !== undefined && (!Number.isInteger(q.revision) || q.revision < 1)))
    throw new ApiError('invalid', 'Choose a period of up to 31 days.');
}
const invalid = (): never => {
  throw new ApiError('invalid', 'Time data unavailable. Refresh this period.');
};
export function readLedger(raw: unknown, q: HourQuery, org: string, viewer: string): HourLedger {
  checkPeriod(q);
  const value = payload.safeParse(raw);
  if (!value.success) return invalid();
  const result = value.data;
  if (
    result.organizationId !== org ||
    result.viewerId !== viewer ||
    result.userId !== q.userId ||
    result.from !== q.from ||
    result.to !== q.to ||
    result.revision !== (q.revision ?? null) ||
    ((viewer === q.userId || !!q.revision) && result.mode !== 'view') ||
    result.days.length !== daysBetween(q.from, q.to) + 1
  )
    return invalid();
  try {
    localDateKey(new Date(result.at), result.zone);
  } catch {
    return invalid();
  }
  for (const [i, d] of result.days.entries()) {
    if (
      d.date !== addDays(q.from, i) ||
      (q.revision && !d.locked) ||
      (d.locked && (d.open || d.adjustments.length || d.pending)) ||
      (!d.locked && d.work.some((w) => w.final)) ||
      (d.schedule?.start &&
        localDateKey(new Date(d.schedule.start), result.zone) !== d.date &&
        !(d.schedule.leave === 'half' && localDateKey(new Date(d.schedule.start), result.zone) === addDays(d.date, 1)))
    )
      return invalid();
    if (d.work.some((w) => !!w.final) && d.work.some((w) => !w.final)) return invalid();
    // Reject stale or conflicting intervals at the API boundary. A rendering
    // error in a single row must not take down the whole audit workspace.
    effectiveSpans(d);
    for (const ranges of [d.work, d.tags])
      for (let j = 1; j < ranges.length; j++) if (compareInstants(ranges[j]!.start, ranges[j - 1]!.end) < 0) return invalid();
  }
  return result;
}
export function readTags(raw: unknown, org: string, user: string) {
  const parsed = tagHistory.safeParse(raw);
  if (!parsed.success || parsed.data.organizationId !== org || parsed.data.userId !== user) return invalid();
  return parsed.data;
}
export const ms = 60000;
// Keep the submillisecond component provided by PostgreSQL when moving a
// boundary. The signed change must be an exact number of whole minutes.
export const shiftMinutes = utcInstant;
const elapsed = (s: TimeSpan) => (Date.parse(s.end) - Date.parse(s.start)) / ms;
export const spanMinutes = (ranges: readonly TimeSpan[]) => ranges.reduce((n, r) => n + elapsed(r), 0);
const iso = (time: number) => new Date(time).toISOString();
export function subtractSpans(source: readonly TimeSpan[], remove: readonly TimeSpan[]): TimeSpan[] {
  let result = source.map(({ start, end }) => ({ start, end }));
  for (const range of remove) {
    const start = Date.parse(range.start),
      end = Date.parse(range.end);
    result = result.flatMap((part) => {
      const a = Date.parse(part.start),
        b = Date.parse(part.end);
      if (end <= a || start >= b) return [part];
      return [
        ...(start > a ? [{ start: part.start, end: range.start }] : []),
        ...(end < b ? [{ start: range.end, end: part.end }] : []),
      ];
    });
  }
  return result;
}
export const byTime = (a: TimeSpan, b: TimeSpan) => compareInstants(a.start, b.start);
export function correctSpans(work: readonly TimeSpan[], ranges: TimeSpan[], minutes: number) {
  const sorted = correctionRanges.safeParse(ranges);
  if (!sorted.success || !Number.isInteger(minutes) || !minutes || Math.abs(minutes) > 1440) return invalid();
  const ordered = sorted.data.sort(byTime);
  if (
    ordered.some((v, i) => i > 0 && compareInstants(v.start, ordered[i - 1]!.end) < 0) ||
    Math.abs(spanMinutes(ordered) - Math.abs(minutes)) > 0.000001
  )
    return invalid();
  const changes = subtractSpans(ordered, work);
  if (minutes < 0 ? changes.length > 0 : Math.abs(spanMinutes(changes) - minutes) > 0.000001) return invalid();
  return minutes > 0 ? [...work, ...ordered].sort(byTime) : subtractSpans(work, ordered);
}
export function effectiveSpans(d: HourDay) {
  let periods: TimeSpan[] = d.work;
  for (const c of d.adjustments) if (c.ranges.length) periods = correctSpans(periods, c.ranges, c.minutes);
  return periods;
}
export function validateCorrection(d: HourDay, intervals: TimeSpan[], delta: number, zone: string, at: Date) {
  if (d.locked || d.open || d.pending) throw new ApiError('closed', 'The day cannot be changed.');
  const startDate = (instant: string) => localDateKey(new Date(instant), zone);
  const next = correctSpans(effectiveSpans(d), intervals, delta);
  const overnight = d.schedule?.end && startDate(d.schedule.end) > d.date;
  if (!d.work.length && next[0] && startDate(next[0].start) !== d.date && !overnight) return invalid();
  if (
    intervals.some(
      (s) =>
        Date.parse(s.end) > at.getTime() ||
        startDate(s.start) < d.date ||
        startDate(s.start) > addDays(d.date, 1) ||
        startDate(iso(Date.parse(s.end) - 1)) > addDays(d.date, 1),
    ) ||
    (next.length && Date.parse(next.at(-1)!.end) - Date.parse(next[0]!.start) > 86400000)
  )
    return invalid();
  return next;
}

export const minuteKeys = [
  'schedule',
  'worked',
  'lunch',
  'break',
  'pto',
  'preOT',
  'postOT',
  'totalOT',
  'rdot',
  'night',
  'nightOT',
  'nightRD',
  'undertime',
  'late',
  'deductible',
  'special',
  'regularHoliday',
  'otherOT',
  'authorizedOT',
  'reviewOT',
  'excess',
  'absence',
  'unpaidExcess',
  'adjusted',
  'special_project',
  'coaching',
  'meeting',
  'training',
  'admin',
  'system_issue',
  ...customActivities,
] as const;
export type MinuteKey = (typeof minuteKeys)[number];
export type HourRow = {
  date: DateKey;
  firstIn: string | null;
  lastOut: string | null;
  status: 'locked' | 'open' | 'pending' | 'future' | 'review' | 'scheduled' | 'complete';
  inputs: HourDay;
  values: Record<MinuteKey, number | null>;
};
export const reviewMetrics = [
  'late',
  'undertime',
  'absence',
  'unpaidExcess',
  'adjusted',
  'totalOT',
  'reviewOT',
  'rdot',
  'night',
  'pto',
  'special',
  'regularHoliday',
] as const satisfies readonly MinuteKey[];
export const trackedActivities = activities.filter((a) => a !== 'work');
export function ledgerLabels(days: readonly HourDay[]): ActivityLabels {
  const labels: ActivityLabels = {};
  for (const day of days) {
    Object.assign(labels, day.rule.labels);
    for (const t of day.tags) if (t.label) labels[t.tag] = t.label;
  }
  return labels;
}
export function matchingColumns(labels: ActivityLabels = {}, keys: readonly MinuteKey[] = minuteKeys) {
  return keys.filter((k) => !customActivity(k) || !!labels[k]);
}
export function visibleActivities(labels: ActivityLabels = {}) {
  return trackedActivities.filter((k) => !customActivity(k) || !!labels[k]);
}
export interface HourFilters {
  status?: string | undefined;
  metric?: string | undefined;
  activity?: string | undefined;
}
export function matchesHourDay(row: Pick<HourRow,'status'|'values'>, filter: HourFilters) {
  if (filter.status && row.status !== filter.status) return false;
  const metric = reviewMetrics.find((k) => k === filter.metric);
  if (filter.metric && (!metric || !row.values[metric])) return false;
  const activity = trackedActivities.find((k) => k === filter.activity);
  return !filter.activity || !!(activity && row.values[activity]);
}
const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c)) / ms;
const clip = (v: number, max: number) => Math.min(Math.max(v, 0), Math.max(0, max));
// Recheck the zone at half-hour boundaries for clock changes, splitting at
// actual minute boundaries to preserve partial minutes at punches.
function nightMinutes(s: number, e: number, zone: string, r: HoursRule) {
  let total = 0;
  while (s < e) {
    const t = zonedParts(new Date(s), zone);
    let mins = t.hour * 60 + t.minute;
    const boundary = Math.min(e, (Math.floor(s / (30 * ms)) + 1) * 30 * ms);
    while (s < boundary) {
      const until = Math.min(boundary, (Math.floor(s / ms) + 1) * ms);
      if (r.nightStart < r.nightEnd ? mins >= r.nightStart && mins < r.nightEnd : mins >= r.nightStart || mins < r.nightEnd)
        total += (until - s) / ms;
      mins = (mins + 1) % 1440;
      s = until;
    }
  }
  return total;
}
// The roster records the meal length, not its wall-clock placement. Use
// the middle of the shift only for an unobserved part of the scheduled
// meal. Actual unpaid time and corrected work always take precedence.
function plannedMeal(start: number, end: number, unpaid: number, mealStart?: string) {
  const from = mealStart ? Date.parse(mealStart) : (start + end - unpaid * ms) / 2;
  return { from, to: from + unpaid * ms };
}
export function computeHourDay(day: HourDay, zone: string, at: string): HourRow {
  const plan = day.schedule,
    rule = day.rule;
  const periods = effectiveSpans(day);
  const firstIn = periods[0]?.start ?? null,
    lastOut = periods.at(-1)?.end ?? null;
  const start = plan?.start ? Date.parse(plan.start) : null,
    end = plan?.end ? Date.parse(plan.end) : null;
  const scheduled = start !== null && end !== null ? (end - start) / ms - (plan?.unpaid ?? 0) : 0;
  const adjusted = day.locked ? (day.lockedAdjustment ?? 0) : day.adjustments.reduce((n, a) => n + a.minutes, 0);
  const unplaced = (day.unplaced ?? 0) + day.adjustments.reduce((n, a) => n + (a.ranges.length ? 0 : a.minutes), 0);
  const exact = day.locked && day.work.every((p) => p.final !== undefined);
  const base = exact ? day.work.reduce((n, p) => n + p.final!.seconds / 60, 0) : spanMinutes(periods);
  const worked = Math.max(0, base + unplaced);
  const tagged = (a: Activity) =>
    day.tagsKnown === false || future
      ? null
      : day.tags
          .filter((t) => t.tag === a)
          .reduce(
            (n, t) =>
              n +
              (t.paid
                ? periods.reduce(
                    (acc, p) => acc + overlap(Date.parse(p.start), Date.parse(p.end), Date.parse(t.start), Date.parse(t.end)),
                    0,
                  )
                : spanMinutes(subtractSpans([t], periods))),
            0,
          );
  const effectiveNow = Date.parse(at);
  const today = localDateKey(new Date(at), zone);
  const future = day.date > today;
  const finished = day.locked || (!day.open && !future && (end !== null ? end <= effectiveNow : day.date < today));
  const review = unplaced !== 0 || day.adjustments.some((a) => !a.ranges.length) || (!plan && !exact);
  const threshold = Math.max(0, worked - rule.regular);
  const exactSum = (match: (v: NonNullable<HourDay['work'][number]['final']>) => boolean) =>
    day.work.reduce((n, p) => n + (p.final && match(p.final) ? p.final.seconds / 60 : 0), 0);
  const totalOT = exact ? exactSum((x) => x.ot) : threshold + 1e-6 >= rule.minimumOT ? threshold : 0;
  const excess = totalOT ? 0 : threshold;
  let night = 0,
    nightOT = 0,
    consumed = 0,
    pre = 0,
    post = 0;
  let rdot = 0,
    nightRD = 0,
    special = 0,
    regularHoliday = 0;
  const midnight = day.nextCalendar && !exact ? instantFromZoned(addDays(day.date, 1), 0, 0, zone).getTime() : Infinity;
  const bounds: { from: number; to: number }[] = [];
  for (const p of periods) {
    const a = Date.parse(p.start),
      b = Date.parse(p.end);
    if (!exact) {
      const otFrom = Math.min(b, a + Math.max(0, rule.regular - consumed) * ms);
      // A shift and its overtime threshold stay on the work date. Holiday,
      // rest and night hours follow the actual local date of each interval.
      for (let lo = a; lo < b; ) {
        const hi = lo < midnight ? Math.min(midnight, b) : b;
        const calendar = lo < midnight ? plan : day.nextCalendar;
        const duration = (hi - lo) / ms;
        const split = clip(otFrom - lo, hi - lo) + lo;
        const extra = nightMinutes(split, hi, zone, rule);
        const dark = nightMinutes(lo, split, zone, rule) + extra;
        night += dark;
        if (totalOT) nightOT += extra;
        if (calendar?.rest) {
          rdot += duration;
          nightRD += dark;
        }
        if (calendar?.holiday === 'special') special += duration;
        if (calendar?.holiday === 'regular') regularHoliday += duration;
        lo = hi;
      }
    }
    consumed += (b - a) / ms;
    if (start !== null && end !== null) {
      pre += Math.max(0, Math.min(start, b) - a) / ms;
      post += Math.max(0, b - Math.max(end, a)) / ms;
      if (a < end && b > start) bounds.push({ from: Math.max(start, a), to: Math.min(b, end) });
    }
  }
  if (exact) {
    night = exactSum((x) => x.night);
    nightOT = exactSum((x) => x.night && x.ot);
    rdot = exactSum((x) => x.rest);
    nightRD = exactSum((x) => x.rest && x.night);
    special = exactSum((x) => x.holiday === 'special');
    regularHoliday = exactSum((x) => x.holiday === 'regular');
  }
  // Pre/post are portions of earned overtime outside the roster window. Do
  // not pay a minute twice, or call an early clock-in an approved OT request.
  const preOT = Math.min(pre, totalOT),
    postOT = Math.min(post, Math.max(0, totalOT - preOT));
  let late = 0,
    undertime = 0,
    absence = 0,
    unpaidExcess = 0;
  if (finished && scheduled > 0 && start !== null && end !== null) {
    const pauses = day.tags.flatMap((tag) => {
      if (tag.paid) return [];
      const from = Math.max(start, Date.parse(tag.start)),
        to = Math.min(end, Date.parse(tag.end));
      return from < to ? [{ from, to }] : [];
    });
    // A clocked pause touching either edge is still a pause. Count that
    // time once in the gap between arrival and departure, never as a fine.
    const presence = [...bounds, ...pauses];
    if (!presence.length) absence = scheduled;
    else {
      const first = presence.reduce((a, p) => Math.min(a, p.from), end);
      const last = presence.reduce((a, p) => Math.max(a, p.to), start);
      const inside = bounds.reduce((n, p) => n + (p.to - p.from) / ms, 0);
      const gaps = Math.max(0, (last - first) / ms - inside);
      const unpaid = plan?.unpaid ?? 0;
      const meal = plannedMeal(start, end, unpaid, plan?.mealStart);
      const remaining = Math.max(0, unpaid - gaps);
      const before = Math.min(remaining, overlap(start, first, meal.from, meal.to));
      const after = Math.min(remaining - before, overlap(last, end, meal.from, meal.to));
      late = clip((first - start) / ms - before, scheduled);
      undertime = clip((end - last) / ms - after, scheduled - late);
      unpaidExcess = clip(gaps - unpaid, scheduled - late - undertime);
    }
  }
  const deductible = clip(late + undertime, scheduled);
  const figures = (n: number) => (review || future || day.open ? null : n);
  const scheduledValue = (n: number) => (!plan || review || !finished ? null : n);
  const approved = day.locked ? totalOT : Math.min(totalOT, day.approvedOT);
  const values: HourRow['values'] = {
    schedule: plan ? scheduled + plan.pto : null,
    worked: future ? null : worked,
    lunch: tagged('lunch'),
    break: tagged('break'),
    pto: plan ? plan.pto : null,
    preOT: plan ? figures(preOT) : null,
    postOT: plan ? figures(postOT) : null,
    totalOT: figures(totalOT),
    rdot: figures(rdot),
    night: figures(night),
    nightOT: figures(nightOT),
    nightRD: figures(nightRD),
    undertime: scheduledValue(undertime),
    late: scheduledValue(late),
    deductible: scheduledValue(deductible),
    special: figures(special),
    regularHoliday: figures(regularHoliday),
    otherOT: plan ? figures(Math.max(0, totalOT - preOT - postOT)) : null,
    authorizedOT: figures(approved),
    reviewOT: figures(totalOT - approved),
    excess: figures(excess),
    absence: scheduledValue(absence),
    unpaidExcess: scheduledValue(unpaidExcess),
    adjusted,
    special_project: tagged('special_project'),
    coaching: tagged('coaching'),
    meeting: tagged('meeting'),
    training: tagged('training'),
    admin: tagged('admin'),
    system_issue: tagged('system_issue'),
    ...(Object.fromEntries(customActivities.map((k) => [k, tagged(k)])) as Record<
      (typeof customActivities)[number],
      number | null
    >),
  };
  const status = day.locked
    ? 'locked'
    : day.pending
      ? 'pending'
      : day.open
        ? 'open'
        : future
          ? 'future'
          : review
            ? 'review'
            : !finished && end !== null
              ? 'scheduled'
              : 'complete';
  return { date: day.date, firstIn, lastOut: day.open ? null : lastOut, status, inputs: day, values };
}
export const computeLedger = (input: HourLedger) => input.days.map((day) => computeHourDay(day, input.zone, input.at));
export function totalMinutes(rows: readonly HourRow[], k: MinuteKey) {
  const valid = rows.flatMap((r) => (r.values[k] === null ? [] : [r.values[k]!]));
  return valid.length ? valid.reduce((n, v) => n + v, 0) : null;
}
/** Fill actual schedule gaps. A day without punches keeps the published unpaid
 * meal interval at the midpoint. Never assume missing time includes a taken break. */
export function suggestedGaps(d: HourDay, at: string): TimeSpan[] {
  const p = d.schedule;
  if (
    !p?.start ||
    !p.end ||
    Date.parse(p.end) > Date.parse(at) ||
    d.open ||
    d.locked ||
    d.pending ||
    d.adjustments.some((c) => !c.ranges.length)
  )
    return [];
  const work = effectiveSpans(d);
  const schedule = { start: p.start, end: p.end };
  const pauses = subtractSpans(
    d.tags.filter((t) => !t.paid),
    work,
  );
  const blocked = [...work, ...pauses];
  const a = Date.parse(schedule.start),
    b = Date.parse(schedule.end);
  let reserved = p.unpaid - pauses.reduce((sum, pause) => sum + overlap(a, b, Date.parse(pause.start), Date.parse(pause.end)), 0);
  if (reserved > 0) {
    const { from, to } = plannedMeal(a, b, p.unpaid, p.mealStart);
    for (const gap of subtractSpans([{ start: iso(from), end: iso(to) }], blocked)) {
      if (reserved <= 0) break;
      const keep = Math.min(reserved, elapsed(gap));
      blocked.push({ start: gap.start, end: iso(Date.parse(gap.start) + keep * ms) });
      reserved -= keep;
    }
  }
  const gaps = subtractSpans([schedule], blocked);
  return gaps.filter((g) => elapsed(g) >= 1).map((g) => ({ start: g.start, end: shiftMinutes(g.start, Math.floor(elapsed(g))) }));
}
