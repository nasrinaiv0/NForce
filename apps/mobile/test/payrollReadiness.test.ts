import { describe, it, expect } from 'vitest';
import { createMockApi } from '../src/data/mockApi';
import { compareCalendar, readReadiness, readinessRange, ruleFamilies } from '../src/data/payrollReadiness';

const p = { site: 'NCR-shop-A', from: '2026-12-01', to: '2026-12-31' };
const viewer = { organizationId: 'org', actor: 'payroll' };
const report = () => ({
  ...viewer,
  ...p,
  held: true,
  legacyWindow: false,
  rules: ruleFamilies.map((family) => ({ family, state: 'missing', days: 31, first: p.from })),
  holidays: [{ date: '2026-12-25', kind: 'regular' }],
});
describe('payroll rule and holiday checks', () => {
  it('binds a held result to all parameters and checks every rule and date', () => {
    const r = report();
    expect(readReadiness(r, p, viewer)).toEqual(r);
    for (const patch of [
      { organizationId: 'other' },
      { actor: 'other' },
      { site: 'ncr-shop-A' },
      { to: '2026-12-30' },
      { held: false },
      { legacyWindow: true },
      { private: 'should be absent' },
      { rules: r.rules.slice(1) },
      { rules: r.rules.map(() => r.rules[0]) },
      ...[
        { first: null },
        { state: 'reviewed' },
        { first: '2026-12-02' },
        { days: 32 },
        { first: '2026-12-32' },
        { days: 0 },
        { wage: 755 },
      ].map((value) => ({ rules: [{ ...r.rules[0], ...value }, ...r.rules.slice(1)] })),
      { holidays: [...r.holidays, ...r.holidays] },
      { holidays: [{ date: '2027-01-01', kind: 'special' }] },
      { holidays: [{ date: '2026-12-24', kind: 'working' }] },
    ])
      expect(() => readReadiness({ ...r, ...patch }, p, viewer)).toThrow();
  });
  it('validates explicit sites and dates, including short months', () => {
    expect(readinessRange('SHOP-1', '2027', '02')).toEqual({ site: 'SHOP-1', from: '2027-02-01', to: '2027-02-28' });
    expect(readinessRange('A', '2026', 'all')).toEqual({ site: 'A', from: '2026-01-01', to: '2026-12-31' });
    for (const invalid of ['', '@tenant', 'all sites', 'A\n', 'a'.repeat(65)])
      expect(readinessRange(invalid, '2027', '01')).toBeUndefined();
    expect(readinessRange('A', '2028', '01')).toBeUndefined();
    expect(readinessRange('A', '2026', '13')).toBeUndefined();
  });
  it('flags national holidays, retains local dates and treats the February working day as ordinary', () => {
    const feb = compareCalendar({
      from: '2027-02-01',
      to: '2027-02-28',
      holidays: [
        { date: '2027-02-05', kind: 'special' },
        { date: '2027-02-06', kind: 'regular' },
        { date: '2027-02-25', kind: 'special' },
      ],
    });
    expect(feb.map((d) => [d.date, d.expected, d.status])).toEqual([
      ['2027-02-05', null, 'local'],
      ['2027-02-06', 'special', 'different'],
      ['2027-02-25', 'ordinary', 'different'],
    ]);
    const all = (year: number) => compareCalendar({ from: year + '-01-01', to: year + '-12-31', holidays: [] });
    expect(all(2027).filter((d) => d.status === 'missing')).toHaveLength(18);
    expect(all(2026).filter((d) => d.status === 'missing')).toHaveLength(20);
    expect(
      all(2026)
        .filter((d) => ['2026-03-20', '2026-05-27'].includes(d.date))
        .every((d) => d.expected === 'regular'),
    ).toBe(true);
    expect(all(2027).find((d) => d.date === '2027-02-25')?.status).toBe('match');
  });
  it('reads current fictional calendar settings, never offers posting or access to managers', async () => {
    let role: 'payroll' | 'owner' | 'manager' = 'payroll';
    const api = createMockApi({ getPersona: () => role, latencyMs: 0, now: () => new Date('2026-11-15T04:00Z') });
    const r = await api.payrollReadiness(p);
    expect(r.held).toBe(true);
    expect(r.rules.every((item) => item.state === 'missing')).toBe(true);
    expect(
      compareCalendar(r)
        .filter((item) => item.status === 'missing')
        .map((d) => d.date),
    ).toEqual(['2026-12-24', '2026-12-31']);
    role = 'owner';
    await api.saveHoliday({ date: '2026-12-24', name: 'Holiday', kind: 'special' });
    role = 'payroll';
    expect(compareCalendar(await api.payrollReadiness(p)).find((d) => d.date === '2026-12-24')?.status).toBe('match');
    role = 'manager';
    await expect(api.payrollReadiness(p)).rejects.toMatchObject({ code: 'forbidden' });
  });
});
