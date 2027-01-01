import { describe, it, expect, vi } from 'vitest';
import { dateRange, type DateKey, type RoleTemplate } from '@nforce/core';
import { createMockApi } from '@/data/mockApi';
import { defaultHoursRule, type HourLedger, type HourRoster } from '@/data/hourLedger';
import {
  teamWindows,
  teamPages,
  readTeamPage,
  validTeamRange,
  loadTeamHours,
  teamRows,
  checkTeamScope,
  teamExport,
  type TeamPage,
} from '@/data/teamHours';
const from = '2026-01-01',
  to = '2026-03-04';
const people = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((userId) => ({
  userId,
  name: 'Worker ' + userId,
  team: 'One',
  managers: ['Lead'],
  department: 'Ops',
}));
const roster: HourRoster = { viewerId: 'viewer', organizationId: 'org', people };
const ids = people.map((p) => p.userId);
const ledger = (id: string, p: { from: DateKey; to: DateKey }): HourLedger => ({
  organizationId: 'org',
  viewerId: 'viewer',
  userId: id,
  mode: 'submit',
  from: p.from,
  to: p.to,
  zone: 'UTC',
  at: '2026-04-01T00:00:00Z',
  revision: null,
  days: dateRange(p.from, p.to).map((date) => ({
    date,
    rule: defaultHoursRule(),
    open: false,
    pending: false,
    locked: false,
    approvedOT: 0,
    schedule: {
      start: date + 'T08:00:00Z',
      end: date + 'T17:00:00Z',
      unpaid: 60,
      pto: 0,
      rest: false,
      holiday: null,
      leave: 'none',
      source: 'weekly',
    },
    work: [
      { start: date + (date === from ? 'T08:05:00Z' : 'T08:00:00Z'), end: date + 'T12:00:00Z' },
      { start: date + 'T13:00:00Z', end: date + 'T17:00:00Z' },
    ],
    tags: [{ start: date + 'T12:00:00Z', end: date + 'T13:00:00Z', tag: 'lunch', paid: false }],
    adjustments: [],
  })),
});
const page = async (p: TeamPage) => p.userIds.map((id) => ledger(id, p));
const source = { hourRoster: async () => roster, workingHoursPage: page };
const plan = { from, to, roster, ids } as const;
const load = (api = source, signal?: AbortSignal) => loadTeamHours(plan, api, { current: () => true, signal });
describe('team comparison', () => {
  it('splits inclusive periods with no dropped dates and bounds batch sizes', () => {
    expect(teamWindows({ from, to })).toEqual([
      { from, to: '2026-01-31' },
      { from: '2026-02-01', to: '2026-03-03' },
      { from: '2026-03-04', to },
    ]);
    expect(validTeamRange({ from: '2024-01-01', to: '2024-12-31' })).toBe(true);
    for (const window of [
      { from, to: '2027-01-02' },
      { from: to, to: from },
      { from: '2025-02-29', to },
    ] as const)
      expect(validTeamRange(window)).toBe(false);
    const jobs = teamPages(plan);
    expect(jobs.every((p) => p.userIds.length <= 12 && p.userIds.length * dateRange(p.from, p.to).length <= 93)).toBe(true);
    for (const id of ids)
      expect(jobs.filter((p) => p.userIds.includes(id)).flatMap((p) => dateRange(p.from, p.to))).toEqual(dateRange(from, to));
    for (const bad of [['a', 'a'], ['viewer'], [], ['unknown']]) expect(() => teamPages({ ...plan, ids: bad })).toThrow();
  });
  it('rejects partial, reordered, duplicate and oversized responses, extra fields, wrong periods or viewer', async () => {
    const p = teamPages(plan)[0]!,
      raw = await page(p);
    expect(readTeamPage(raw, p, 'org', 'viewer')).toEqual(raw);
    for (const bad of [
      [raw[0]],
      raw.slice().reverse(),
      [raw[0], raw[0], raw[2]],
      raw.concat(raw),
      ...[{ netPay: 2 }, { to: from }, { viewerId: 'other' }, { organizationId: 'tenant' }, { revision: 1 }].map((x) => [
        { ...raw[0], ...x },
        ...raw.slice(1),
      ]),
    ])
      expect(() => readTeamPage(bad, p, 'org', 'viewer')).toThrow();
  });
  it('aggregates day filters, preserves zero and excludes private data and hidden columns from the export', async () => {
    const report = await load();
    const rows = teamRows(report, {}, 'totals');
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({
      count: 63,
      values: { schedule: 63 * 480, worked: 63 * 480 - 5, lunch: 63 * 60, deductible: 5, absence: 0 },
    });
    const filtered = teamRows(report, { metric: 'late', activity: 'lunch' }, 'days');
    expect(filtered.map((x) => x.date)).toEqual(ids.map(() => from));
    const output = teamExport(filtered, ['person', 'date', 'worked', 'gross', 'salary', 'actor', 'manager', 'payroll', 'late'], {
      title: 'Team hours',
      label: (k) => k,
      status: (k) => k,
    });
    expect(output.headers).toEqual(['person', 'date', 'worked', 'manager', 'late']);
    expect(output.rows[0]).toEqual(['Worker a', from, 7.9167, 'Lead', 0.0833]);
    expect(JSON.stringify(output)).not.toMatch(/gross|salary|payroll|reviewer|viewer|userId|tags|unpaid|clock_in|employeeId/);
  });
  it('cancels pending reads and checks access before, during and after collection', async () => {
    const abort = new AbortController();
    const read = vi.fn(async (p: TeamPage) => {
      abort.abort();
      return page(p);
    });
    await expect(load({ ...source, workingHoursPage: read }, abort.signal)).rejects.toThrow();
    expect(read.mock.calls.length).toBeLessThanOrEqual(2);
    const revoked = { ...roster, people: people.slice(0, -1) };
    expect(() => checkTeamScope(plan, revoked)).toThrow();
    expect(() => checkTeamScope(plan, { ...roster, people: people.map((p) => ({ ...p, managers: ['Other'] })) })).toThrow();
    const hourRoster = vi.fn().mockResolvedValueOnce(roster).mockResolvedValue(revoked);
    await expect(load({ ...source, hourRoster })).rejects.toThrow();
    await expect(loadTeamHours(plan, source, { current: () => false })).rejects.toThrow();
    await expect(load({ ...source, workingHoursPage: async (p) => (await page(p)).slice(0, 1) })).rejects.toThrow();
  });
  it('loads multiple employees in the demonstration and never allows a staff member to request a peer', async () => {
    let role: RoleTemplate = 'manager';
    const api = createMockApi({ latencyMs: 0, getPersona: () => role, now: () => new Date('2026-11-24T12:00:00Z') });
    const roster = await api.hourRoster(),
      ids = roster.people.slice(0, 3).map((p) => p.userId);
    expect(ids.length).toBeGreaterThan(1);
    const p = { from: '2026-10-21', to: '2026-11-24', ids, roster } as const;
    const report = await loadTeamHours(p, api, { current: () => true });
    expect(teamRows(report, {}, 'days')).toHaveLength(ids.length * 35);
    role = 'staff';
    await expect(api.workingHoursPage(teamPages(p)[0]!)).rejects.toThrow();
  });
});

if (process.env.NFORCE_MEASURE_HOURS === '1') {
  it('measures a 50,000-day fictional comparison and export without network I/O', async () => {
    const start = performance.now();
    const members = Array.from({ length: 1000 }, (_, i) => ({ ...people[0]!, name: 'Test worker ' + i, userId: 'member' + i }));
    const big = { ...roster, people: members };
    const request = { from, to: '2026-02-19', roster: big, ids: members.map((x) => x.userId) } as const;
    const input = await loadTeamHours(request, { ...source, hourRoster: async () => big }, { current: () => true });
    const loaded = performance.now();
    const rows = teamRows(input, {}, 'totals');
    expect(rows).toHaveLength(1000);
    expect(rows.every((r) => r.values.worked === 50 * 480 - 5 && r.values.lunch === 3000 && r.values.deductible === 5)).toBe(
      true,
    );
    expect(teamRows(input, {}, 'days')).toHaveLength(50000);
    const data = teamExport(rows, ['person', 'count', 'schedule', 'worked', 'lunch', 'deductible', 'totalOT', 'manager'], {
      title: 'Hours',
      label: (k) => k,
      status: (k) => k,
    });
    const { workbook } = await import('@/data/workbook');
    const file = workbook(data);
    expect(file.byteLength).toBeGreaterThan(0);
    process.stdout.write(
      JSON.stringify({
        people: members.length,
        days: 50000,
        pages: teamPages(request).length,
        loadMs: Math.round(loaded - start),
        totalMs: Math.round(performance.now() - start),
        bytes: file.byteLength,
        peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      }) + '\n',
    );
  }, 180000);
}
