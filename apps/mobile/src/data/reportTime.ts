import {
  dayTypeOf,
  isDateKey,
  localDateKey,
  payLineFor,
  PH_DEFAULT_PAY_POLICY,
  utcInstant,
  type ClassifiedDay,
  type DateKey,
  type PayLine,
  type WorkSession,
} from '@nforce/core';
import { z } from 'zod';

import { effectiveSpans, hoursRule, readLedger, type HourDay, type HoursRule } from './hourLedger';
import { ApiError } from './types';

const rowSchema = z.strictObject({
  organization_id: z.string().min(1),
  actor_id: z.string().min(1),
  user_id: z.string().min(1).nullable(),
  work_date: z
    .string()
    .refine(isDateKey)
    .transform((d) => d as DateKey),
  zone: z.string().min(1).max(96),
  sampled_at: z.iso.datetime({ offset: true }),
  evidence: z.unknown(),
});

export interface ReportScopeKeys {
  organizationId: string;
  actor: string;
  subject?: string;
  from: DateKey;
  to: DateKey;
}

type VerifiedTime = { day: HourDay; zone: string; at: string };
export interface ReportInputs {
  days: ReadonlyMap<string, ReadonlyMap<DateKey, VerifiedTime>>;
  policies: ReadonlyMap<DateKey, HoursRule>;
}

function invalid(): never {
  throw new ApiError('conflict', 'Working hours changed. Refresh this report.');
}

/** Each exception is a day from the same hours projection used by the schedule.
 * Missing exceptions mean normal raw attendance, never a failed read. */
export function readReportInputs(rows: readonly unknown[], scope: ReportScopeKeys, members: ReadonlySet<string>): ReportInputs {
  const days = new Map<string, Map<DateKey, VerifiedTime>>();
  const policies = new Map<DateKey, HoursRule>();
  for (const row of rows) {
    const parsed = rowSchema.safeParse(row);
    if (!parsed.success) return invalid();
    const { organization_id, actor_id, user_id, work_date: date, zone, sampled_at: at, evidence } = parsed.data;
    if (organization_id !== scope.organizationId || actor_id !== scope.actor || date < scope.from || date > scope.to)
      return invalid();
    if (user_id === null) {
      const policy = hoursRule.safeParse(evidence);
      if (!policy.success || policies.has(date)) return invalid();
      policies.set(date, policy.data);
      continue;
    }
    const employee = days.get(user_id) ?? new Map<DateKey, VerifiedTime>();
    if (!members.has(user_id) || (scope.subject !== undefined && scope.subject !== user_id) || employee.has(date))
      return invalid();
    const query = { userId: user_id, from: date, to: date };
    const ledger = readLedger(
      {
        ...query,
        organizationId: organization_id,
        viewerId: actor_id,
        zone,
        at,
        mode: 'view',
        revision: null,
        days: [evidence],
      },
      query,
      scope.organizationId,
      scope.actor,
    );
    const day = ledger.days[0]!;
    if (day.tags.length || day.tagsKnown !== false) return invalid();
    employee.set(date, { day, zone, at });
    days.set(user_id, employee);
  }
  return { days, policies };
}

/** Retain real open sessions for the clock and missed-punch signals. Never
 * synthesize an end time from the evidence sampling timestamp. */
export function verifiedSessions(
  raw: WorkSession[],
  days: ReadonlyMap<DateKey, VerifiedTime> | undefined,
  from: DateKey,
  to: DateKey,
): WorkSession[] {
  if (!days?.size) return raw;
  const kept = raw.filter((s) => {
    const entry = days.get(s.workDate);
    return !entry || entry.day.open;
  });
  for (const [date, { day, zone }] of days) {
    if (date < from || date > to || day.open) continue;
    for (const slot of effectiveSpans(day))
      kept.push({
        workDate: date,
        clockIn: utcInstant(slot.start),
        clockOut: utcInstant(slot.end),
        breaks: [],
        overnight: localDateKey(new Date(slot.end), zone) !== date,
      });
  }
  return kept.sort((a, b) => Date.parse(a.clockIn) - Date.parse(b.clockIn));
}

/** Locked work can span multiple calendar premiums. Its immutable segment
 * classifications take priority over today's reporting thresholds. */
export function lockedClassification(day: HourDay): ClassifiedDay | undefined {
  if (!day.locked || !day.work.length || !day.work.every((w) => w.final)) return undefined;
  const groups = new Map<string, PayLine>();
  for (const slot of day.work) {
    const part = slot.final!;
    const line = payLineFor(
      PH_DEFAULT_PAY_POLICY,
      dayTypeOf(part.rest, part.holiday ?? undefined),
      part.ot,
      part.night,
      part.seconds / 60,
    );
    groups.set(line.code, { ...line, minutes: line.minutes + (groups.get(line.code)?.minutes ?? 0) });
  }
  const lines = Array.from(groups.values());
  const holiday = day.schedule?.holiday ?? undefined;
  const restDay = day.schedule?.rest ?? false;
  const sum = (matches: (l: PayLine) => boolean) => lines.reduce((n, l) => (matches(l) ? n + l.minutes : n), 0);
  return {
    date: day.date,
    dayType: dayTypeOf(restDay, holiday),
    restDay,
    ...(holiday ? { holiday } : {}),
    lines,
    excessMinutes: 0,
    restDayMinutes: sum((line) => line.dayType.endsWith('rest_day')),
    holidayMinutes: sum((line) => line.dayType !== 'ordinary' && line.dayType !== 'rest_day'),
    workedMinutes: sum(() => true),
    regularMinutes: sum((l) => !l.overtime),
    overtimeMinutes: sum((l) => l.overtime),
    nightMinutes: sum((l) => l.night),
  };
}
