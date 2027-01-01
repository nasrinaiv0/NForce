import { addDays, daysBetween, isDateKey, type DateKey } from '@nforce/core';
import {
  computeLedger,
  ledgerLabels,
  matchesHourDay,
  minuteKeys,
  readHourRoster,
  readLedger,
  validHourPeriod,
  type ActivityLabels,
  type HourFilters,
  type HourLedger,
  type HourRoster,
  type HourRow,
  type MinuteKey,
} from './hourLedger';
import { ApiError } from './types';
import type { ExportTable } from './workbook';

export const maxTeamDays = 50000;
type Period = { from: DateKey; to: DateKey };
type Member = HourRoster['people'][number];
export type TeamPlan = Period & { roster: HourRoster; ids: readonly string[] };
export type TeamPage = Period & { userIds: string[] };
type Day = Pick<HourRow, 'date' | 'status' | 'values'>;
export type TeamReport = Period & {
  labels: ActivityLabels;
  people: { person: Member; days: Day[] }[];
};
export type ReportMode = 'days' | 'totals';
export type TeamRow = { person: Member; date: DateKey; status?: Day['status']; values: Day['values']; count: number };
const invalid = (): never => {
  throw new ApiError('invalid', 'Choose a smaller team or a valid date range.');
};
const changed = (): never => {
  throw new ApiError('forbidden', 'The team or workspace changed. Refresh access.');
};
export const validTeamRange = ({ from, to }: Period) =>
  isDateKey(from) && isDateKey(to) && from >= '1900-01-01' && to <= '9998-12-31' && to >= from && daysBetween(from, to) <= 365;
export function teamWindows(range: Period) {
  if (!validTeamRange(range)) return invalid();
  const windows: Period[] = [];
  let from = range.from;
  for (;;) {
    const to = daysBetween(from, range.to) <= 30 ? range.to : addDays(from, 30);
    windows.push({ from, to });
    if (to === range.to) return windows;
    from = addDays(to, 1);
  }
}

export function checkTeamScope(plan: TeamPlan, raw: HourRoster) {
  const { viewerId, organizationId } = plan.roster;
  const actual = readHourRoster(raw, organizationId, viewerId);
  const current = new Map(actual.people.map((p) => [p.userId, p]));
  const expected = new Map(plan.roster.people.map((p) => [p.userId, p]));
  for (const id of plan.ids) {
    const a = current.get(id),
      b = expected.get(id);
    if (
      !a ||
      !b ||
      a.name !== b.name ||
      a.department !== b.department ||
      a.team !== b.team ||
      JSON.stringify(a.managers) !== JSON.stringify(b.managers)
    )
      return changed();
  }
  const names = (v: HourRoster) => JSON.stringify(Object.entries(v.labels ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  if (names(plan.roster) !== names(actual)) return changed();
}
export function checkTeamPage(p: TeamPage, viewer: string) {
  if (
    !validHourPeriod(p) ||
    !p.userIds.length ||
    p.userIds.length > 12 ||
    p.userIds.length * (daysBetween(p.from, p.to) + 1) > 93 ||
    p.userIds.includes(viewer) ||
    p.userIds.some((x) => !x) ||
    new Set(p.userIds).size !== p.userIds.length
  )
    return invalid();
}
export function teamPages(plan: TeamPlan) {
  const { ids, roster } = plan;
  if (
    !validTeamRange(plan) ||
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.length * (daysBetween(plan.from, plan.to) + 1) > maxTeamDays
  )
    return invalid();
  checkTeamScope(plan, roster);
  const pages: TeamPage[] = [];
  for (const window of teamWindows(plan)) {
    const count = Math.min(12, Math.floor(93 / (daysBetween(window.from, window.to) + 1)));
    for (let index = 0; index < ids.length; index += count) pages.push({ ...window, userIds: ids.slice(index, index + count) });
  }
  return pages;
}
export function readTeamPage(raw: unknown, p: TeamPage, org: string, viewer: string) {
  checkTeamPage(p, viewer);
  if (!Array.isArray(raw) || raw.length !== p.userIds.length) return changed();
  return p.userIds.map((userId, i) => readLedger(raw[i], { userId, from: p.from, to: p.to }, org, viewer));
}

/** Keep a report private until all pages validate and the server confirms the reporting chain again.
 * Only daily numbers and the roster projection survive. No punches, notes or financial fields. */
export async function loadTeamHours(
  plan: TeamPlan,
  api: { hourRoster(): Promise<HourRoster>; workingHoursPage(p: TeamPage): Promise<HourLedger[]> },
  options: { current: () => boolean; signal?: AbortSignal; progress?: (count: number, total: number) => void },
): Promise<TeamReport> {
  const pages = teamPages(plan),
    { ids, roster, from, to } = plan;
  const expected = daysBetween(from, to) + 1,
    total = expected * ids.length;
  const people = new Map(roster.people.map((p) => [p.userId, p]));
  const rows = new Map(ids.map((id) => [id, [] as Day[]]));
  const catalog = new Map<string, { date: DateKey; name: string }>();
  let failed = false,
    done = 0,
    index = 0;
  const guard = () => {
    if (failed || options.signal?.aborted || !options.current()) return changed();
  };
  const recheck = async () => {
    guard();
    checkTeamScope(plan, await api.hourRoster());
    guard();
  };
  await recheck();
  const collect = async () => {
    try {
      for (;;) {
        guard();
        const page = pages[index++];
        if (!page) return;
        const result = await api.workingHoursPage(page);
        guard();
        const ledgers = readTeamPage(result, page, roster.organizationId, roster.viewerId);
        for (const ledger of ledgers) {
          const list = rows.get(ledger.userId)!;
          for (const day of ledger.days) {
            for (const [code, name] of Object.entries(ledgerLabels([day]))) {
              const prior = catalog.get(code);
              if (!prior || prior.date < day.date) catalog.set(code, { date: day.date, name });
            }
          }
          for (const { date, status, values } of computeLedger(ledger)) list.push({ date, status, values });
          done += ledger.days.length;
        }
        options.progress?.(done, total);
        // Yield between batches on-device, including when the demo resolves synchronously.
        if (index % 4 === 0 && index < pages.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, pages.length) }, collect));
  if (done !== total) return changed();
  await recheck();
  const labels: ActivityLabels = {
    ...Object.fromEntries([...catalog].map(([code, value]) => [code, value.name])),
    ...roster.labels,
  };
  return {
    from,
    to,
    labels,
    people: ids.map((id) => {
      const days = rows.get(id)!.sort((a, b) => a.date.localeCompare(b.date));
      if (
        days.length !== expected ||
        days[0]?.date !== from ||
        days.at(-1)?.date !== to ||
        days.some((x, n) => n > 0 && days[n - 1]!.date >= x.date)
      )
        return changed();
      return { person: people.get(id)!, days };
    }),
  };
}
export function sumTeamValues(rows: readonly Pick<Day, 'values'>[]) {
  const totals = Object.fromEntries(minuteKeys.map((k) => [k, null])) as Day['values'];
  for (const row of rows)
    for (const key of minuteKeys) {
      const n = row.values[key];
      if (n !== null) totals[key] = (totals[key] ?? 0) + n;
    }
  return totals;
}
export function teamRows(report: TeamReport, filter: HourFilters, mode: ReportMode): TeamRow[] {
  const result: TeamRow[] = [];
  for (const { person, days } of report.people) {
    const matched = days.filter((day) => matchesHourDay(day, filter));
    if (!matched.length) continue;
    if (mode === 'totals') result.push({ person, date: matched[0]!.date, values: sumTeamValues(matched), count: matched.length });
    else for (const day of matched) result.push({ person, ...day, count: 1 });
  }
  return result;
}
export type TeamColumn = 'person' | 'team' | 'department' | 'manager' | 'date' | 'status' | 'count' | MinuteKey;
const permitted = new Set<string>(['person', 'team', 'department', 'manager', 'date', 'status', 'count', ...minuteKeys]);
export function teamExport(
  rows: readonly TeamRow[],
  shown: readonly string[],
  format: {
    title: string;
    label: (key: TeamColumn) => string;
    status: (status: Day['status']) => string;
  },
): ExportTable {
  const keys = [...new Set(shown)].filter((k): k is TeamColumn => permitted.has(k));
  return {
    title: format.title,
    headers: keys.map(format.label),
    rows: rows.map((r) =>
      keys.map((k) => {
        switch (k) {
          case 'person':
            return r.person.name;
          case 'date':
            return r.date;
          case 'status':
            return r.status ? format.status(r.status) : '';
          case 'count':
            return r.count;
          case 'team':
          case 'department':
            return r.person[k] ?? '';
          case 'manager':
            return r.person.managers.join(' / ');
          default:
            return r.values[k] === null ? '' : Math.round((r.values[k] * 10000) / 60) / 10000;
        }
      }),
    ),
  };
}
