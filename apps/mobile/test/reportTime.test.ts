import { UserId, buildDayRecord, type WorkSession } from '@nforce/core';
import { describe, expect, it } from 'vitest';

import { computeHourDay, defaultHoursRule, type HourDay } from '@/data/hourLedger';
import { lockedClassification, readReportInputs, verifiedSessions, type ReportScopeKeys } from '@/data/reportTime';

const date = '2026-11-29',
  zone = 'Asia/Manila',
  at = '2026-12-01T00:00:00Z';
const scope: ReportScopeKeys = { organizationId: 'org', actor: 'boss', subject: 'user', from: date, to: date };
const start = '2026-11-29T14:00:00Z',
  end = '2026-11-29T18:00:00Z',
  midnight = '2026-11-29T16:00:00Z';
const raw: WorkSession = { clockIn: start, clockOut: end, workDate: date, overnight: true, breaks: [] };
const snapshot: HourDay = {
  date,
  open: false,
  pending: false,
  locked: true,
  approvedOT: 0,
  tagsKnown: false,
  tags: [],
  adjustments: [],
  rule: defaultHoursRule(),
  schedule: { start, end, source: 'snapshot', rest: true, holiday: null, leave: 'none', unpaid: 0, pto: 0 },
  work: [
    { start, end: midnight, final: { seconds: 7200, night: true, ot: false, rest: true, holiday: null } },
    {
      start: midnight,
      end: '2026-11-29T17:00:00Z',
      final: { seconds: 3600, night: true, ot: false, rest: false, holiday: 'regular' },
    },
    { start: '2026-11-29T17:00:00Z', end, final: { seconds: 3600, night: true, ot: false, rest: false, holiday: 'regular' } },
  ],
};
const row = {
  organization_id: 'org',
  actor_id: 'boss',
  user_id: 'user',
  work_date: date,
  zone,
  sampled_at: at,
  evidence: snapshot,
};
function inputs(patch: Partial<HourDay> = {}) {
  return readReportInputs([{ ...row, evidence: { ...snapshot, ...patch } }], scope, new Set(['user'])).days.get('user')!;
}

describe('report evidence', () => {
  it('retains the frozen premium split across midnight after the calendar changes', () => {
    const day = inputs().get(date)!.day;
    const classified = lockedClassification(day)!;
    expect(classified.lines.map((l) => [l.code, l.minutes])).toEqual([
      ['RD_ND', 120],
      ['RH_ND', 120],
    ]);
    const record = buildDayRecord({ userId: UserId('user'), date, classified, clockIn: start });
    const hours = computeHourDay(day, zone, at).values;
    expect(record).toMatchObject({ workedMinutes: 240, restDayMinutes: 120, holidayMinutes: 120, nightMinutes: 240 });
    expect(record.restDayMinutes).toBe(hours.rdot);
    expect(record.holidayMinutes).toBe(hours.regularHoliday);
  });

  it('preserves actual open punches and does not invent a clock-out at sampling time', () => {
    const open: WorkSession = { clockIn: start, workDate: date, overnight: true, breaks: [] };
    const days = inputs({ open: true, locked: false, work: [{ start, end }] });
    expect(verifiedSessions([open], days, date, date)).toEqual([open]);
    expect(lockedClassification(days.get(date)!.day)).toBeUndefined();
  });

  it('does not place a legacy addition onto a premium or invent presence', () => {
    const days = inputs({ unplaced: 30, work: [] });
    expect(verifiedSessions([raw], days, date, date)).toEqual([]);
    expect(lockedClassification(days.get(date)!.day)).toBeUndefined();
  });

  it('rejects unexpected tags, other employees, duplicate dates and invalid time zones', () => {
    for (const rows of [
      [{ ...row, evidence: { ...snapshot, tagsKnown: true } }],
      [{ ...row, user_id: 'peer' }],
      [row, row],
      [{ ...row, zone: 'Invalid/Zone' }],
    ])
      expect(() => readReportInputs(rows, scope, new Set(['user', 'peer']))).toThrow();
  });
});
