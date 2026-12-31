import { addDays, type DateKey } from '@nforce/core';
import { onDay, paidMinutes, planned, unpaidMeal, type PlannerDay, type PlannerSnapshot } from './rosterPlanner';
import type { RosterCell, RosterRow, Shift } from './types';
import type { TeamReport } from './workforce';

function lookup(plan: PlannerSnapshot, userId: string) {
  const person = plan.people.find((p) => p.id === userId);
  const until = addDays(plan.from, plan.days - 1);
  return (date: DateKey) => {
    if (!person || date < plan.from || date > until) return undefined;
    const d = onDay(person, date);
    return d && (planned(d) || d.kind === 'partial' || (d.kind === 'shift' && d.paidLunch)) ? d : undefined;
  };
}
const overnight = (d: PlannerDay) => !!d.shift && d.shift.end < d.shift.start;
const asCell = (d: PlannerDay): RosterCell =>
  d.start && d.end
    ? { kind: 'shift', start: d.start, end: d.end, minutes: paidMinutes(d), night: overnight(d) }
    : { kind: 'off' };

/** Pure display overlays. Never add a report, mutate a base row or apply adjacent validation days. */
export function overlayRoster(rows: readonly RosterRow[], plan: PlannerSnapshot): RosterRow[] {
  return rows.map((row) => {
    const get = lookup(plan, row.person.id);
    let delta = 0,
      changed = false;
    const days = row.days.map((entry) => {
      const d = get(entry.date);
      if (!d || entry.cell.kind === 'leave' || entry.cell.kind === 'holiday') return entry;
      changed = true;
      delta += paidMinutes(d) - (entry.cell.kind === 'shift' ? entry.cell.minutes : 0);
      return { date: entry.date, cell: asCell(d) };
    });
    return changed ? { ...row, days, minutes: row.minutes + delta } : row;
  });
}

export function overlayReports(rows: readonly TeamReport[], plan: PlannerSnapshot): TeamReport[] {
  return rows.map((row) => {
    const get = lookup(plan, row.userId);
    let changed = false;
    const days = row.days.map((day): TeamReport['days'][number] => {
      const d = get(day.date);
      if (!d || day.kind === 'leave' || day.kind === 'holiday') return day;
      changed = true;
      return { date: d.date, kind: d.start ? 'shift' : 'rest', start: d.start, end: d.end };
    });
    return changed ? { ...row, days } : row;
  });
}

export type PlannedShift = Shift & { readonly breakMinutes?: number };
export function overlayShifts(rows: readonly Shift[], plan: PlannerSnapshot): PlannedShift[] {
  const get = lookup(plan, plan.viewer);
  const byDay = new Map<DateKey, PlannedShift>(rows.map((row) => [row.date, row]));
  for (let i = 0; i < plan.days; i++) {
    const date = addDays(plan.from, i);
    const d = get(date);
    if (!d) continue;
    if (!d.start || !d.end || !d.shift) {
      byDay.delete(date);
      continue;
    }
    const base = byDay.get(date);
    if (d.source === 'default') {
      if (!base) continue;
      byDay.set(date, { ...base, start: d.start, end: d.end, breakMinutes: d.shift.breakMinutes, unpaidMinutes: unpaidMeal(d) });
      continue;
    }
    byDay.set(date, {
      id: 'planned_' + plan.viewer + '_' + date + '_' + d.revision,
      date,
      start: d.start,
      end: d.end,
      role: d.shift.role,
      location: d.shift.location === '—' ? (base?.location ?? '—') : d.shift.location,
      breakMinutes: d.shift.breakMinutes,
      unpaidMinutes: unpaidMeal(d),
      night: overnight(d),
      teammates: [],
      ...(base?.holiday ? { holiday: base.holiday } : {}),
    });
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}
