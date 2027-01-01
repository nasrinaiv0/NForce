import { UserId, addDays, type RoleTemplate } from '@nforce/core';
import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { previewEdit } from '@/data/hourEdits';
import { createMockApi } from '@/data/mockApi';
import { createLiveApi } from '@/data/liveApi';
import {
  computeHourDay,
  computeLedger,
  correctSpans,
  defaultHoursRule,
  readLedger,
  readHourRoster,
  suggestedGaps,
  totalMinutes,
  matchesHourDay,
  validateCorrection,
  type HourDay,
  type HourLedger,
} from '@/data/hourLedger';

const date = '2026-11-16',
  zone = 'Asia/Manila',
  worker = UserId('u_jordan');
const at = (hhmm: string, next = false) => new Date((next ? addDays(date, 1) : date) + 'T' + hhmm + ':00+08:00').toISOString();
const range = (s: string, e: string, after = false) => ({ start: at(s, after), end: at(e, after || s > e) });
const agenda = {
  ...range('09:00', '18:00'),
  unpaid: 60,
  pto: 0,
  rest: false,
  holiday: null,
  leave: 'none',
  source: 'weekly',
} as const;
const day = (patch: Partial<HourDay> = {}): HourDay => ({
  date,
  rule: defaultHoursRule(),
  schedule: agenda,
  open: false,
  pending: false,
  locked: false,
  approvedOT: 60,
  work: [range('09:15', '12:00'), range('13:20', '17:30')],
  adjustments: [],
  tags: [
    { ...range('10:00', '10:15'), tag: 'break', paid: true },
    { ...range('12:00', '13:20'), tag: 'lunch', paid: false },
  ],
  ...patch,
});
const now = at('16:00', true);
const calc = (patch: Partial<HourDay> = {}) => computeHourDay(day(patch), zone, now).values;
const query = { from: date, to: date, userId: worker } as const;
const source: HourLedger = {
  ...query,
  organizationId: 'test',
  viewerId: 'm',
  revision: null,
  mode: 'submit',
  zone,
  at: now,
  days: [day()],
};
describe('daily working hours', () => {
  it('filters whole days and totals by clock activity, work status and adjustments of either sign', () => {
    const row = computeHourDay(day(), zone, at('21:00'));
    const other = {
      ...row,
      date: addDays(row.date, 1),
      status: 'pending' as const,
      values: { ...row.values, adjusted: -15, break: 0, night: null },
    };
    const keep = [row, other].filter((item) => matchesHourDay(item, { status: 'pending', metric: 'adjusted' }));
    expect(keep).toEqual([other]);
    expect(totalMinutes(keep, 'adjusted')).toBe(-15);
    expect(matchesHourDay(other, { metric: 'night' })).toBe(false);
    expect(matchesHourDay(row, { activity: 'break' })).toBe(true);
    expect(matchesHourDay(other, { activity: 'break' })).toBe(false);
    expect(matchesHourDay(row, { activity: 'salary' })).toBe(false);
    expect(matchesHourDay(row, {})).toBe(true);
  });
  it('keeps paid time and separates late, early departure, extra gaps and absence', () => {
    expect(calc()).toMatchObject({
      schedule: 480,
      worked: 415,
      lunch: 80,
      break: 15,
      late: 15,
      undertime: 30,
      unpaidExcess: 20,
      deductible: 45,
      absence: 0,
      totalOT: 0,
    });
    expect(calc({ work: [], tags: [] })).toMatchObject({ absence: 480, late: 0, undertime: 0, deductible: 0 });
    expect(() =>
      readLedger(
        { ...source, days: [day({ rule: { ...defaultHoursRule(), deduction: 'missed' as never } })] },
        query,
        'test',
        'm',
      ),
    ).toThrow();
    expect(
      calc({
        schedule: { ...agenda, leave: 'half', start: at('14:00'), pto: 240, unpaid: 0 },
        work: [range('14:00', '18:00')],
        tags: [],
      }),
    ).toMatchObject({ schedule: 480, pto: 240, late: 0, undertime: 0, deductible: 0 });
    expect(
      calc({ schedule: { ...agenda, start: null, end: null, leave: 'full', unpaid: 0, pto: 480 }, work: [], tags: [] }),
    ).toMatchObject({ schedule: 480, pto: 480, deductible: 0, absence: 0 });
    expect(calc({ open: true })).toMatchObject({ late: null, undertime: null, deductible: null, night: null, totalOT: null });
    expect(computeHourDay(day(), zone, at('08:00')).values.deductible).toBeNull();
  });
  it('leaves an unworked scheduled meal out of late time, undertime and automatic gap fills', () => {
    const morning = day({ work: [range('09:00', '12:00')], tags: [] });
    expect(calc(morning)).toMatchObject({ worked: 180, late: 0, undertime: 300, deductible: 300, unpaidExcess: 0 });
    expect(suggestedGaps(morning, now)).toEqual([range('12:00', '13:00'), range('14:00', '18:00')]);
    const evening = day({ work: [range('14:00', '18:00')], tags: [] });
    expect(calc(evening)).toMatchObject({ late: 240, undertime: 0, deductible: 240, worked: 240 });
    expect(suggestedGaps(evening, now)).toEqual([range('09:00', '13:00')]);
    const paid = day({ schedule: { ...agenda, unpaid: 0 }, work: [range('09:00', '12:00')], tags: [] });
    expect(calc(paid)).toMatchObject({ schedule: 540, worked: 180, undertime: 360, deductible: 360 });
    expect(suggestedGaps(paid, now)).toEqual([range('12:00', '18:00')]);
    const night = day({ schedule: { ...agenda, ...range('21:00', '06:00') }, work: [range('21:00', '00:00')], tags: [] });
    expect(calc(night)).toMatchObject({ worked: 180, undertime: 300, deductible: 300 });
    const proposal = previewEdit(
      night,
      { mode: 'gaps', minutes: '', negative: false, tomorrow: false, from: '', to: '' },
      zone,
      now,
    );
    expect(proposal?.row.values).toMatchObject({ worked: 480, late: 0, undertime: 0, totalOT: 0 });
  });
  it('keeps a tagged unpaid pause separate even when it touches a shift boundary', () => {
    const paused = day({ work: [range('09:00', '16:00')], tags: [{ ...range('16:00', '18:00'), tag: 'lunch', paid: false }] });
    expect(calc(paused)).toMatchObject({ worked: 420, lunch: 120, undertime: 0, deductible: 0, unpaidExcess: 60 });
    expect(suggestedGaps(paused, now)).toEqual([]);
    const late = day({ work: [range('11:00', '18:00')], tags: [{ ...range('09:15', '11:00'), tag: 'break', paid: false }] });
    expect(calc(late)).toMatchObject({ worked: 420, late: 15, break: 105, deductible: 15, unpaidExcess: 45 });
    expect(suggestedGaps(late, now)).toEqual([range('09:00', '09:15')]);
    const actual = day({
      work: [range('09:00', '11:00'), range('12:00', '13:00')],
      tags: [{ ...range('11:00', '12:00'), tag: 'lunch', paid: false }],
    });
    expect(calc(actual)).toMatchObject({ worked: 180, undertime: 300, unpaidExcess: 0 });
    expect(suggestedGaps(actual, now)).toEqual([range('13:00', '18:00')]);
  });
  it('computes overtime across midnight by the work date, plus overlapping night, rest and holiday categories', () => {
    const work = [range('20:30', '00:00'), range('01:00', '07:00', true)];
    expect(calc({ schedule: { ...agenda, ...range('21:00', '06:00') }, work, tags: [] })).toMatchObject({
      schedule: 480,
      worked: 570,
      preOT: 30,
      postOT: 60,
      night: 420,
      nightOT: 30,
      totalOT: 90,
      authorizedOT: 60,
      reviewOT: 30,
      otherOT: 0,
    });
    expect(
      calc({ schedule: { ...agenda, start: null, end: null, unpaid: 0, rest: true, holiday: 'special' }, work, tags: [] }),
    ).toMatchObject({
      rdot: 570,
      nightRD: 420,
      night: 420,
      special: 570,
      deductible: 0,
      preOT: 0,
      postOT: 0,
      totalOT: 90,
      otherOT: 90,
    });
    expect(calc({ work: [range('09:00', '12:00'), range('13:00', '18:23')] })).toMatchObject({
      excess: 23,
      postOT: 0,
      totalOT: 0,
    });
    expect(calc({ work: [range('08:00', '17:00')], tags: [], schedule: { ...agenda, holiday: 'regular' } })).toMatchObject({
      regularHoliday: 540,
      totalOT: 60,
      preOT: 60,
    });
  });
  it('attributes rest, holiday and night minutes to their local calendar date without moving the workday', () => {
    const work = [range('20:30', '00:00'), range('01:00', '07:00', true)];
    const schedule = { ...agenda, ...range('21:00', '06:00'), holiday: 'regular' as const };
    expect(calc({ work, schedule, nextCalendar: { holiday: 'special', rest: true }, tags: [] })).toMatchObject({
      worked: 570,
      preOT: 30,
      postOT: 60,
      night: 420,
      nightOT: 30,
      totalOT: 90,
      rdot: 360,
      nightRD: 300,
      special: 360,
      regularHoliday: 210,
    });
    expect(
      calc({
        work: [range('22:00', '01:20')],
        schedule: { ...schedule, rest: true },
        nextCalendar: { holiday: null, rest: false },
        tags: [],
      }),
    ).toMatchObject({
      worked: 200,
      night: 200,
      nightOT: 0,
      rdot: 120,
      nightRD: 120,
      special: 0,
      regularHoliday: 120,
    });
  });
  it('preserves fractional seconds when adjusting, and requires a matching overnight shift for after-midnight work', () => {
    const end = '2026-11-16T10:00:00.123456+00:00';
    const row = day({ work: [{ start: at('11:00'), end }], tags: [] });
    const draft = { mode: 'end', negative: false, minutes: '60', tomorrow: false, from: '00:00', to: '01:00' } as const;
    const edit = previewEdit(row, draft, zone, now);
    expect(edit?.ranges).toEqual([{ start: end, end: '2026-11-16T11:00:00.123456Z' }]);
    expect(edit?.delta).toBe(60);
    expect(previewEdit(day({ work: [], tags: [] }), { ...draft, mode: 'add', tomorrow: true }, zone, now)).toBeUndefined();
    expect(
      previewEdit(
        day({ work: [], tags: [], schedule: { ...agenda, ...range('22:00', '07:00') } }),
        { ...draft, mode: 'add', tomorrow: true },
        zone,
        now,
      )?.delta,
    ).toBe(60);
    expect(() =>
      readLedger(
        { ...source, days: [day({ adjustments: [{ minutes: 45, ranges: [range('09:00', '09:15')] }] })] },
        query,
        'test',
        'm',
      ),
    ).toThrow();
  });
  it('does not turn open, future, unplaced or unverified hours into deductions and premiums', () => {
    expect(calc({ adjustments: [{ minutes: 30, ranges: [] }] })).toMatchObject({
      worked: 445,
      night: null,
      late: null,
      totalOT: null,
      deductible: null,
    });
    expect(calc({ schedule: null })).toMatchObject({ worked: 415, schedule: null, late: null, totalOT: null });
    const future = computeHourDay(day({ date: '2026-11-20', tags: [], work: [] }), zone, now);
    expect(future.status).toBe('future');
    expect(future.values).toMatchObject({ worked: null, absence: null, deductible: null, totalOT: null });
    expect(totalMinutes([future], 'worked')).toBeNull();
    expect(totalMinutes([future, ...computeLedger(source)], 'worked')).toBe(415);
  });
  it('uses the exact confirmed splits when a locked plan is unavailable', () => {
    const locked = calc({
      locked: true,
      schedule: null,
      tags: [],
      work: [{ ...range('21:15', '21:45'), final: { seconds: 1800, night: true, rest: true, ot: true, holiday: 'special' } }],
    });
    expect(locked).toMatchObject({
      schedule: null,
      late: null,
      worked: 30,
      night: 30,
      nightOT: 30,
      rdot: 30,
      nightRD: 30,
      totalOT: 30,
      special: 30,
      preOT: null,
    });
  });
  it('validates and applies actual intervals, never silently assigning prior totals', () => {
    const gaps = suggestedGaps(day(), now);
    expect(gaps).toEqual([range('09:00', '09:15'), range('17:30', '18:00')]);
    expect(suggestedGaps(day({ work: [], tags: [] }), now)).toEqual([range('09:00', '13:00'), range('14:00', '18:00')]);
    const fill = { minutes: 45, ranges: gaps };
    expect(calc({ adjustments: [fill] })).toMatchObject({
      worked: 460,
      late: 0,
      undertime: 0,
      adjusted: 45,
      deductible: 0,
      unpaidExcess: 20,
    });
    expect(calc({ adjustments: [fill, { minutes: -15, ranges: [range('09:00', '09:15')] }] })).toMatchObject({
      worked: 445,
      late: 15,
      deductible: 15,
    });
    expect(() => correctSpans(day().work, [range('09:00', '10:00')], 60)).toThrow();
    expect(() => correctSpans(day().work, [range('09:00', '10:00')], -60)).toThrow();
    expect(() => correctSpans(day().work, gaps, 44)).toThrow();
    expect(() => validateCorrection(day(), gaps, 45, zone, new Date(at('17:45')))).toThrow();
    expect(() => validateCorrection(day({ locked: true }), gaps, 45, zone, new Date(now))).toThrow();
  });
  it('rejects foreign employees, extra fields, impossible periods, incomplete and misordered rows', () => {
    const read = (patch: object) => readLedger({ ...source, ...patch }, query, 'test', 'm');
    expect(read({})).toEqual(source);
    for (const patch of [
      { viewerId: 'x' },
      { userId: 'another' },
      { organizationId: 'tenant' },
      { days: [] },
      { zone: 'Invalid/Zone' },
      { amounts: null },
      { days: [{ ...day(), grossPay: 12 }] },
      { days: [day({ date: addDays(date, 1) })] },
      { days: [day({ work: [range('10:00', '12:00'), range('11:50', '13:00')] })] },
    ])
      expect(() => read(patch)).toThrow();
    expect(() => readLedger(source, { ...query, to: addDays(date, 31) }, 'test', 'm')).toThrow();
  });
});
function demo() {
  let persona: RoleTemplate = 'supervisor';
  let time = new Date('2026-11-24T02:00:00Z');
  const app = createMockApi({ getPersona: () => persona, now: () => time, latencyMs: 0 });
  return {
    app,
    as: (role: RoleTemplate) => {
      persona = role;
    },
    tick: (n: number) => {
      time = new Date(time.getTime() + n * 60000);
    },
  };
}
describe('time and activity workflows', () => {
  it('returns only the names and team fields needed by the hours picker', async () => {
    const { app, as } = demo();
    const direct = await app.hourRoster();
    expect(direct.people.find((p) => p.userId === worker)).toMatchObject({ name: 'Jordan Lee', managers: ['Maya Santos'] });
    expect(direct.people.some((p) => p.userId === 'u_lea' || p.userId === direct.viewerId)).toBe(false);
    as('manager');
    const reports = await app.hourRoster();
    const jordan = reports.people.find((p) => p.userId === worker)!;
    expect(Object.keys(jordan).sort()).toEqual(['department', 'managers', 'name', 'team', 'userId']);
    expect(jordan.managers).toEqual(['Maya Santos', (await app.session()).user.name]);
    as('staff');
    expect((await app.hourRoster()).people).toEqual([]);
    as('payroll');
    expect((await app.hourRoster()).people.length).toBeGreaterThan(reports.people.length);
  });
  it('proposes, approves and automatically recomputes the schedule for only in-chain managers', async () => {
    const { app, as } = demo();
    const get = async () => computeLedger(await app.workingHours(query))[0]!;
    const old = await get();
    const sheet = () => app.timesheet({ userId: worker, periodStart: date });
    const prior = await sheet();
    const attendance = async () => (await app.attendanceReport({scope:'team'})).people.find((x)=>x.person.id===worker)!.metrics;
    const beforeReview = await attendance();
    expect(old.values.lunch).toBe(60);
    const after = new Date(Date.parse(old.lastOut!) + 60 * 60000).toISOString();
    const input = {
      userId: worker,
      workDate: query.from,
      reason: 'Approved project time',
      key: 'proposal-1',
      deltaMinutes: 60,
      ranges: [{ start: old.lastOut!, end: after }],
    };
    const id = await app.issueAdjustment(input);
    expect(await app.issueAdjustment(input)).toBe(id);
    await expect(app.issueAdjustment({ ...input, ranges: [range('22:00', '23:00')] })).rejects.toThrow();
    expect((await get()).status).toBe('pending');
    expect(await attendance()).toEqual(beforeReview);
    expect((await get()).values.worked).toBe(old.values.worked);
    as('manager');
    expect((await app.adjustments()).find((c) => c.id === id)?.ranges).toEqual(input.ranges);
    await app.decideAdjustment(id, 'approve');
    const updated = await get();
    expect(updated.values.worked).toBe(old.values.worked! + 60);
    expect(updated.values.postOT).toBeGreaterThan(0);
    expect((await attendance()).workedMinutes).toBe(beforeReview.workedMinutes + 60);
    const changed = await sheet();
    expect(changed.totals.worked).toBe(prior.totals.worked + 60);
    expect(changed.days.find((d) => d.date === date)).toMatchObject({
      workedMinutes: updated.values.worked,
      lastOut: after,
      breakMinutes: 60,
    });
    const weekly = (await app.workforceWeek(date)).find((w) => w.userId === worker)!.days[0]!;
    expect(weekly.lastOut).toBe(after);
    expect(weekly.workedMinutes + weekly.adjustmentMinutes).toBe(updated.values.worked);
    await expect(app.issueAdjustment({ ...input, key: 'duplicate-1' })).rejects.toThrow();
    await app.issueAdjustment({ ...input, key: 'reversal-1', deltaMinutes: -60 });
    expect((await get()).values).toEqual(old.values);
    expect((await sheet()).totals).toEqual(prior.totals);
    as('supervisor');
    await expect(app.workingHours({ ...query, userId: UserId('u_lea') })).rejects.toThrow();
    as('staff');
    expect((await app.workingHours(query)).mode).toBe('view');
    await expect(app.workingHours({ ...query, userId: UserId('u_maya') })).rejects.toThrow();
  });
  it('protects the completed revision and never discloses private fields', async () => {
    const { app } = demo();
    const q = { userId: worker, from: addDays(date, -7), to: addDays(date, -1), revision: 1 };
    const rows = await app.workingHours(q);
    expect(rows.days.every((d) => d.locked && d.schedule?.source === 'snapshot')).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/gross|payroll|amount|privateNote|netCents|salary/i);
    await expect(app.workingHours({ ...q, userId: UserId('u_priya') })).rejects.toThrow();
    await expect(app.workingHours({ ...q, revision: 2 })).rejects.toThrow();
    await expect(app.workingHours({ ...q, to: q.from })).rejects.toThrow();
  });
  it('books paid tags within work, pauses unpaid time, handles retries and freezes the flag on each punch', async () => {
    const { app, as, tick } = demo();
    as('staff');
    expect((await app.attendance()).status).toBe('working');
    await app.tagActivity('break', 'paid-break-001');
    tick(10);
    await app.tagActivity('break', 'paid-break-001');
    await expect(app.tagActivity('coaching', 'paid-break-001')).rejects.toThrow();
    await app.tagActivity('meeting', 'staff-meeting-001');
    tick(20);
    await app.tagActivity('coaching', 'staff-coaching-001');
    tick(5);
    await app.tagActivity('special_project', 'project-001');
    tick(5);
    await app.tagActivity('lunch', 'meal-001');
    expect((await app.attendance()).status).toBe('on_break');
    await expect(app.tagActivity('meeting', 'meeting-overlap')).rejects.toThrow();
    await expect(app.hoursSettings()).rejects.toThrow();
    tick(10);
    as('owner');
    const settings = await app.hoursSettings();
    for (const forbidden of [{ regular: 300 }, { nightStart: 1200 }, { nightEnd: 540 }, { minimumOT: 10 }]) {
      await expect(app.saveHoursSettings(0, { ...settings.rule, ...forbidden })).rejects.toMatchObject({ code: 'invalid' });
    }
    const custom = {
      ...settings.rule,
      unpaid: ['meeting', 'coaching', 'break'] as ('meeting' | 'coaching' | 'break')[],
      enabled: settings.rule.enabled.filter((a) => a !== 'admin'),
    };
    await app.saveHoursSettings(0, custom);
    await expect(app.saveHoursSettings(0, settings.rule)).rejects.toThrow();
    as('staff');
    expect((await app.clockActivities()).items.at(-1)).toMatchObject({ paid: false, tag: 'lunch' });
    await app.clock('break_end', 'resume-001');
    tick(1);
    await expect(app.tagActivity('admin', 'disabled-tag')).rejects.toThrow();
    await expect(app.tagActivity('coaching', 'old-rule-coaching', undefined, 0)).rejects.toMatchObject({
      code: 'policy_changed',
    });
    expect((await app.clockActivities()).version).toBe(1);
    expect((await app.clockActivities()).schedule).toEqual({ date: '2026-11-24', minutes: 480 });
    expect((await app.attendance()).scheduledTodayMinutes).toBe(480);
    await app.tagActivity('coaching', 'unpaid-coaching');
    tick(5);
    expect((await app.attendance()).status).toBe('on_break');
    await app.clock('break_end', 'resume-002');
    tick(1);
    await app.tagActivity('lunch', 'paid-lunch');
    tick(5);
    expect((await app.attendance()).status).toBe('working');
    await app.clock('clock_out', 'final-out-001');
    as('supervisor');
    const d = computeLedger(await app.workingHours({ userId: worker, from: '2026-11-24', to: '2026-11-24' }))[0]!;
    expect(d.values).toMatchObject({ break: 10, lunch: 15, meeting: 20, coaching: 10, special_project: 5 });
    expect(d.values.worked).toBe((Date.parse(d.lastOut!) - Date.parse(d.firstIn!)) / 60000 - 15);
  });
  it('binds a picker response to the active viewer and rejects extra fields, self and repeated records', () => {
    const person = { userId: 'x', name: 'Agent', department: 'Support', team: null, managers: ['Lead'] };
    const data = { organizationId: 'office', viewerId: 'lead', people: [person] };
    expect(readHourRoster(data, 'office', 'lead')).toEqual(data);
    for (const patch of [
      { viewerId: 'other' },
      { organizationId: 'other' },
      { people: [{ ...person, salary: 0 }] },
      { people: [{ ...person, userId: 'lead' }] },
      { people: [person, person] },
    ]) {
      expect(() => readHourRoster({ ...data, ...patch }, 'office', 'lead')).toThrow();
    }
  });
  it('requests a strict server projection and sends no client time on clock tags', async () => {
    const rpc = vi.fn(async (name: string, _args: unknown) => ({ data: name === 'working_hours' ? source : null, error: null }));
    const app = createLiveApi({
      client: { rpc } as unknown as SupabaseClient,
      workspace: { organizationId: 'test', membershipId: 'm1', name: 'Org', role: 'manager', timeZone: zone },
      userId: 'm',
      source: 'web',
    });
    expect(await app.workingHours(query)).toEqual(source);
    await app.tagActivity('coaching', 'live-tag-0001', 'session', 3);
    expect(rpc).toHaveBeenCalledWith('tag_clock_activity', {
      p_organization_id: 'test',
      p_actor: 'm',
      p_key: 'live-tag-0001',
      p_activity: 'coaching',
      p_source: 'web',
      p_clock_in: 'session',
      p_version: 3,
    });
  });
});
