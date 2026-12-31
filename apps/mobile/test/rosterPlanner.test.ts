import { addDays, UserId, type DateKey, type RoleTemplate } from '@nforce/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { createMockApi } from '@/data/mockApi';
import {
  bounds,
  expandPattern,
  forecast,
  onDay,
  paidMinutes,
  parseCommand,
  parseSnapshot,
  plannerViewer,
  swapPartners,
  type Duty,
  type PlannerCommand,
  type PlannerSnapshot,
  type Swap,
} from '@/data/rosterPlanner';
import { createRosterDemo } from '@/data/rosterPlannerDemo';
import { liveRosterPlanner } from '@/data/rosterPlannerLive';
import { overlayReports, overlayRoster, overlayShifts } from '@/data/rosterPlannerOverlay';

const now = () => new Date('2027-02-02T17:00:00Z');
const from: DateKey = '2027-02-08';
const sat = addDays(from, 5);
const range = { from, days: 7 };
const userId = 'u_jordan';
const shift: Duty = { start: '10:00', end: '18:00', breakMinutes: 30, role: 'Dispatch', location: 'Desk 4' };
const assign = { kind: 'assign', userId, date: from, shift } as const;
const swap: Swap = { kind: 'swap', userId, date: from, wanted: sat };
const need = {
  kind: 'need',
  teamId: 'team_cx',
  date: from,
  start: '09:00',
  end: '18:00',
  minimum: 2,
  volume: 144,
  rate: 4,
} as const;
const day = (s: PlannerSnapshot, id = userId, d = from) => onDay(s.people.find((p) => p.id === id)!, d)!;
const approve = (s: PlannerSnapshot, partner: string | null = null): PlannerCommand => ({
  kind: 'decide',
  id: s.history.find((h) => h.canDecide)!.id,
  outcome: 'approved',
  partner,
});
function setup() {
  let persona: RoleTemplate = 'staff';
  const api = createMockApi({ now, getPersona: () => persona, latencyMs: 0 });
  const demo = createRosterDemo(now);
  async function as(role: RoleTemplate) {
    persona = role;
    const viewer = plannerViewer(await api.session());
    const planner = demo(api, viewer, () => persona === role);
    const data = await planner.read(range);
    return { viewer, planner, data, save: (cmd: PlannerCommand) => planner.save(data, cmd) };
  }
  return { api, as };
}

describe('roster planner scope and revisions', () => {
  it.each([true, false])(
    'aligns a 30 minute assignment and half-day leave across the schedule and hours when lunch paid is %s',
    async (paid) => {
      const { api, as } = setup();
      await as('owner');
      const config = await api.hoursSettings();
      if (paid) await api.saveHoursSettings(config.version, { ...config.rule, unpaid: [] });
      const next = addDays(from, 1);
      await as('staff');
      const leave = await api.requestTimeOff({ kind: 'leave', leaveTypeId: 'vacation', start: next, end: next, halfDay: 'am' });
      await as('supervisor');
      await api.decide(leave.id, 'approve');
      await as('manager');
      await api.decide(leave.id, 'approve');
      await (await as('manager')).save(assign);
      const worker = (await as('staff')).data;
      const expected = paid ? 480 : 450,
        half = paid ? 270 : 240;
      expect(day(worker).shift!.breakMinutes).toBe(30);
      expect(paidMinutes(day(worker))).toBe(expected);
      expect(day(worker, userId, next).kind).toBe('partial');
      expect(paidMinutes(day(worker, userId, next))).toBe(half);
      const roster = overlayRoster(await api.teamSchedule(from, next), worker);
      expect(roster.find((r) => r.isMe)?.minutes).toBe(expected + half);
      const self = overlayShifts(await api.shifts(from, next), worker);
      expect(self[0]).toMatchObject({ breakMinutes: 30, unpaidMinutes: paid ? 0 : 30 });
      expect(self[1]).toMatchObject({ breakMinutes: 0, unpaidMinutes: 0 });
      const hours = await api.workingHours({ userId, from, to: next });
      expect(hours.days[0]!.schedule).toMatchObject({ unpaid: paid ? 0 : 30, start: self[0]!.start, end: self[0]!.end });
      expect(hours.days[1]!.schedule).toMatchObject({
        pto: half,
        unpaid: 0,
        leave: 'half',
        start: self[1]!.start,
        end: self[1]!.end,
      });
      await as('manager');
      const labels = overlayReports(await api.myTeam(from), (await as('manager')).data).find((r) => r.userId === userId)!;
      expect(labels.days.slice(0, 2).map((d) => d.start)).toEqual(self.map((d) => d.start));
    },
  );
  it('retains an assigned shift and its 30 minute meal for approved half and full PTO', async () => {
    const { api, as } = setup();
    const next = addDays(from, 1);
    await (await as('manager')).save(assign);
    await (await as('manager')).save({ ...assign, date: next });
    for (const date of [from, next]) {
      await as('staff');
      const r = await api.requestTimeOff({
        kind: 'leave',
        leaveTypeId: 'vacation',
        start: date,
        end: date,
        ...(date === from ? { halfDay: 'am' as const } : {}),
      });
      await as('supervisor');
      await api.decide(r.id, 'approve');
      await as('manager');
      await api.decide(r.id, 'approve');
    }
    const start = from + 'T06:15:00.000Z',
      end = from + 'T10:00:00.000Z';
    const manager = (await as('manager')).data;
    expect(day(manager)).toMatchObject({ kind: 'partial', start, end });
    expect((await api.myTeam(from)).find((r) => r.userId === userId)!.days[0]).toMatchObject({ kind: 'shift', start, end });
    const schedules = (await api.workingHours({ userId, from, to: next })).days.map((d) => d.schedule);
    expect(schedules[0]).toMatchObject({ start, end, unpaid: 0, pto: 225, leave: 'half', source: 'planner' });
    expect(schedules[1]).toMatchObject({ start: null, end: null, unpaid: 0, pto: 450, leave: 'full', source: 'planner' });
    const mine = (await as('staff')).data;
    expect(overlayShifts(await api.shifts(from, next), mine)[0]).toMatchObject({ start, end, unpaidMinutes: 0 });
  });
  it('holds a supervisor proposal for a fixed in-chain manager and limits the staff projection', async () => {
    const { as } = setup();
    const sup = await as('supervisor');
    expect(sup.data.people.filter((p) => p.mode === 'propose')).toHaveLength(5);
    expect(sup.data.people.some((p) => p.id === 'u_lea')).toBe(false);
    await expect(sup.save({ ...assign, userId: 'u_lea' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(sup.save({ ...assign, userId: sup.viewer.viewer })).rejects.toMatchObject({ code: 'forbidden' });
    await sup.save(assign);
    const pending = await as('supervisor');
    expect(day(pending.data).source).toBe('default');
    expect(pending.data.history[0]).toMatchObject({ canDecide: false, outcome: 'pending' });
    await expect(pending.save(assign)).rejects.toMatchObject({ code: 'duplicate' });
    const staff = await as('staff');
    expect(staff.data.people).toHaveLength(1);
    expect(staff.data.history).toEqual([]);
    await expect(staff.save(assign)).rejects.toMatchObject({ code: 'forbidden' });
    for (const role of ['owner', 'hr', 'operations', 'org_admin', 'payroll', 'executive'] as const) {
      const { data, save } = await as(role);
      expect(data.people).toHaveLength(1);
      expect(data.history).toEqual([]);
      await expect(save(assign)).rejects.toMatchObject({ code: 'forbidden' });
    }
    const manager = await as('manager');
    expect(JSON.stringify(manager.data)).not.toMatch(/payGrade|salary|personalEmail|wage|leaveType|mobileNumber|governmentIds/);
    await manager.save(approve(manager.data));
    expect(day((await as('staff')).data)).toMatchObject({ source: 'assign', revision: 2, shift });
    expect((await as('supervisor')).data.history[0]).toMatchObject({ outcome: 'approved', decider: 'Elena Cruz' });
  });
  it('commits once, detects an old form, a changed default and a stale persona', async () => {
    const { api, as } = setup();
    const manager = await as('manager');
    const attempts = await Promise.allSettled([manager.save(assign), manager.save(assign)]);
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(manager.save(assign)).rejects.toMatchObject({ code: 'stale' });
    const fresh = await as('manager');
    await api.publishSchedule(UserId(userId), { start: '09:30', end: '18:30', restDays: [6, 7] });
    await expect(fresh.save(assign)).rejects.toMatchObject({ code: 'stale' });
    await as('staff');
    await expect(fresh.save(assign)).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('blocks approvals after the offered assignment changed but permits a recorded return', async () => {
    const { as } = setup();
    await (await as('staff')).save(swap);
    await (await as('manager')).save(assign);
    const manager = await as('manager');
    await expect(manager.save(approve(manager.data, 'u_aiko'))).rejects.toMatchObject({ code: 'stale' });
    await manager.save({
      kind: 'decide',
      outcome: 'revised',
      id: manager.data.history.find((h) => h.canDecide)!.id,
      partner: null,
    });
    const worker = await as('staff');
    expect(worker.data.history).toHaveLength(1);
    expect(worker.data.history[0]?.outcome).toBe('revised');
  });
  it('exchanges two days atomically, with no peer roster or peer ID in the employee view', async () => {
    const { as } = setup();
    const worker = await as('staff');
    expect(worker.data.canSwap).toBe(true);
    await expect(worker.save({ ...swap, userId: 'u_priya' })).rejects.toMatchObject({ code: 'forbidden' });
    await worker.save(swap);
    expect((await as('supervisor')).data.history).toEqual([]);
    const manager = await as('manager');
    expect(swapPartners(swap, manager.data).map((p) => p.id)).toEqual(['u_aiko']);
    await expect(manager.save(approve(manager.data, 'u_lea'))).rejects.toMatchObject({ code: 'partner' });
    await manager.save(approve(manager.data, 'u_aiko'));
    const result = (await as('manager')).data;
    expect([
      day(result).kind,
      day(result, userId, sat).kind,
      day(result, 'u_aiko').kind,
      day(result, 'u_aiko', sat).kind,
    ]).toEqual(['off', 'shift', 'shift', 'off']);
    const mine = (await as('staff')).data;
    expect(mine.history[0]?.outcome).toBe('approved');
    expect(JSON.stringify(mine)).not.toMatch(/u_aiko|Aiko Tanaka/);
  });
  it('uses a bounded, Monday-anchored pattern with a partial first week, then returns to defaults', async () => {
    const { as } = setup();
    const manager = await as('manager');
    const early = { ...shift, start: '08:00', end: '16:00' };
    const week = (d: Duty) => [d, d, d, d, d, null, null];
    const pattern = {
      ...assign,
      kind: 'pattern' as const,
      date: addDays(from, 2),
      until: addDays(from, 18),
      weeks: [week(shift), week(early)],
    };
    const { date, until, weeks, kind } = pattern;
    const c = { kind, date, userId, until, weeks };
    expect(expandPattern(c)).toHaveLength(17);
    await manager.save(c);
    const expanded = await manager.planner.read({ from, days: 26 });
    expect([0, 2, 7, 14, 21].map((i) => day(expanded, userId, addDays(from, i)).shift?.start)).toEqual([
      '09:00',
      '10:00',
      '08:00',
      '10:00',
      '09:00',
    ]);
    await manager.planner.save(expanded, { ...assign, date: addDays(from, 2), shift: 'default' });
    const result = await manager.planner.read(range);
    expect(day(result, userId, addDays(from, 2))).toMatchObject({ source: 'default', revision: 2, shift: { start: '09:00' } });
    expect(day(result, userId, addDays(from, 3)).source).toBe('pattern');
  });
  it('moves a shift to an off day and leaves both cells unchanged after a conflicting drop', async () => {
    const { as } = setup();
    const manager = await as('manager');
    const move = { kind: 'move' as const, userId, date: from, toId: userId, toDate: sat };
    await expect(manager.save({ ...move, toId: 'u_diego', toDate: addDays(from, 2) })).rejects.toMatchObject({ code: 'rest' });
    await manager.save(move);
    const result = (await as('manager')).data;
    expect(day(result).kind).toBe('off');
    expect(day(result, userId, sat)).toMatchObject({ source: 'move', kind: 'shift' });
    expect(result.version).toBe(1);
  });
});

describe('planner rules and schedule projections', () => {
  it('rejects unrecognized input, DST gaps and folds and measures actual elapsed time overnight', () => {
    expect(() => parseCommand({ ...assign, actor: 'u_elena' })).toThrow();
    expect(() => parseCommand({ ...assign, shift: { ...shift, start: '9:00' } })).toThrow();
    expect(() => parseCommand({ ...assign, shift: { ...shift, location: ' x\ny' } })).toThrow();
    expect(() => parseCommand({ ...swap, wanted: addDays(from, 7) })).toThrow();
    const zone = 'America/New_York';
    expect(() => bounds('2027-03-14', { start: '02:30', end: '06:30' }, zone)).toThrow();
    expect(() => bounds('2027-11-07', { start: '01:30', end: '07:00' }, zone)).toThrow();
    expect(bounds('2027-03-13', { start: '22:00', end: '07:00' }, zone).minutes).toBe(480);
    expect(bounds('2027-11-06', { start: '22:00', end: '07:00' }, zone).minutes).toBe(600);
  });
  it('checks overlap, elapsed rest and rolling days on both sides of a week', async () => {
    const { as } = setup();
    const manager = await as('manager');
    expect(manager.data.today).toBe('2027-02-03');
    await expect(manager.save({ ...assign, shift: { ...shift, start: '21:00', end: '10:00' } })).rejects.toMatchObject({
      code: 'overlap',
    });
    await expect(manager.save({ ...assign, shift: { ...shift, start: '22:00', end: '06:00' } })).rejects.toMatchObject({
      code: 'rest',
    });
    await expect(manager.save({ ...assign, shift: { ...shift, start: '00:30', end: '22:00' } })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      manager.save({ ...assign, date: addDays(from, 6), shift: { ...shift, start: '22:00', end: '06:00' } }),
    ).rejects.toMatchObject({ code: 'rest' });
    await manager.save({ ...assign, date: sat });
    const newer = await as('manager');
    await expect(newer.save({ ...assign, date: addDays(from, 6) })).rejects.toMatchObject({ code: 'rest' });
    const past = await manager.planner.read({ from: '2027-02-01', days: 7 });
    await expect(manager.planner.save(past, { ...assign, date: '2027-02-03' })).rejects.toMatchObject({ code: 'future' });
  });
  it('uses minimum concurrent cover, expected workload and prior-day carry, scoped to the manager', async () => {
    const { as } = setup();
    const manager = await as('manager');
    await expect(manager.save({ ...need, teamId: 'external' })).rejects.toMatchObject({ code: 'forbidden' });
    await manager.save(need);
    const saved = await as('manager');
    expect(saved.data.needs).toEqual([need]);
    const { people, zone } = saved.data;
    expect(forecast(need, people, zone)).toMatchObject({ required: 4, lowest: 4, gap: 0, shortMinutes: 0 });
    const next = { ...need, date: addDays(from, 1), start: '05:00', end: '10:00', minimum: 1, volume: 0 };
    expect(forecast(next, people, zone)).toMatchObject({
      required: 1,
      lowest: 0,
      gap: 1,
      shortMinutes: 120,
      missingMinutes: 120,
    });
    expect((await as('staff')).data.needs).toEqual([]);
  });
  it('preserves base schedules, unrelated days and employee defaults including leave and holiday cells', async () => {
    const { as, api } = setup();
    const manager = await as('manager');
    const defaults = await api.teamSchedule(from, addDays(from, 6));
    const reports = await api.myTeam(from);
    await manager.save(assign);
    const next = await as('manager');
    await next.save({ ...assign, date: addDays(from, 1), shift: null });
    const s = (await as('manager')).data;
    const rows = overlayRoster(defaults, s);
    const old = defaults.find((r) => r.person.id === userId)!;
    const row = rows.find((r) => r.person.id === userId)!;
    expect(old.minutes).toBe(2400);
    expect(row.minutes).toBe(1890);
    expect(row.days[0]?.cell).toMatchObject({ kind: 'shift', minutes: 450 });
    expect(row.days[1]?.cell.kind).toBe('off');
    expect(overlayReports(reports, s).find((r) => r.userId === userId)?.days[1]?.kind).toBe('rest');
    expect(
      overlayRoster(
        [
          {
            ...old,
            days: [
              { date: from, cell: { kind: 'leave' } },
              { date: addDays(from, 1), cell: { kind: 'holiday', name: 'A' } },
            ],
          },
        ],
        s,
      )[0]?.days.map((d) => d.cell.kind),
    ).toEqual(['leave', 'holiday']);
    const worker = await as('staff');
    const base = await api.shifts(from, addDays(from, 6));
    const shifts = overlayShifts(base, worker.data);
    expect(shifts).toHaveLength(4);
    expect(shifts[0]).toMatchObject({ role: 'Dispatch', location: 'Desk 4', breakMinutes: 30, teammates: [] });
    expect(await api.shifts(from, addDays(from, 6))).toEqual(base);
    expect(shifts[1]).toBe(base[2]);
  });
  it('validates the live tenant RPC contract, forbids invalid payloads and masks remote failures', async () => {
    const { as } = setup();
    const { viewer, data } = await as('manager');
    let active = true;
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data, error: null })
      .mockResolvedValueOnce({ data: 1, error: null })
      .mockResolvedValueOnce({ error: { code: '40001', message: 'private detail' } })
      .mockResolvedValueOnce({ error: { code: 'PGRST202', message: 'private detail' } })
      .mockResolvedValueOnce({ data: { ...data, viewer: 'someone_else' }, error: null });
    const client = { rpc } as unknown as SupabaseClient;
    const live = liveRosterPlanner(client, viewer, () => active);
    expect(await live.read(range)).toEqual(data);
    await live.save(data, assign);
    expect(rpc).toHaveBeenLastCalledWith('save_roster_plan', {
      p_organization_id: viewer.organization,
      p_viewer: viewer.viewer,
      p_role: 'manager',
      p_from: from,
      p_days: 7,
      p_version: 0,
      p_basis: data.basis,
      p_change: assign,
    });
    await expect(live.save(data, assign)).rejects.toMatchObject({ code: 'stale', message: 'Roster planner' });
    await expect(live.read(range)).rejects.toMatchObject({ code: 'unavailable', message: 'Roster planner' });
    await expect(live.read(range)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(live.save(data, { ...assign, unknown: true } as PlannerCommand)).rejects.toMatchObject({ code: 'invalid' });
    active = false;
    await expect(live.read(range)).rejects.toMatchObject({ code: 'forbidden' });
    expect(rpc).toHaveBeenCalledTimes(5);
    expect(() => parseSnapshot({ ...data, pay: 200 }, viewer, range)).toThrow();
    expect(() => parseSnapshot({ ...data, people: [...data.people, data.people[0]] }, viewer, range)).toThrow();
    expect(() => parseSnapshot({ ...data, role: 'staff' }, { ...viewer, role: 'staff' }, range)).toThrow();
  });
});
