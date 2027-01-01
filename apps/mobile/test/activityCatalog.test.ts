import { describe, expect, it } from 'vitest';
import { type RoleTemplate } from '@nforce/core';
import { createMockApi } from '@/data/mockApi';
import {
  defaultHoursRule,
  hoursRule,
  matchingColumns,
  computeLedger,
  matchesHourDay,
  ledgerLabels,
  type HoursRule,
} from '@/data/hourLedger';
import { restoredClock, availableFollowups } from '@/data/clockSequence';
import type { Copy } from '@/i18n/copy';
import { activityName, hourName } from '@/i18n/hours';
const localized =
  (locale: string): Copy =>
  (en, es, fil) =>
    locale === 'en' ? en : locale === 'fil' ? fil : es;

const custom = (): HoursRule => ({
  ...defaultHoursRule(),
  enabled: [...defaultHoursRule().enabled, 'custom_01', 'custom_02'],
  labels: { custom_01: 'Quality review', custom_02: 'Personal time', special_project: 'Client project' },
  unpaid: ['lunch', 'custom_02'],
});
const threshold = { regular: 450, minimumOT: 15, nightStart: 1260, nightEnd: 300 };
function demo() {
  let role: RoleTemplate = 'owner',
    now = new Date('2026-11-24T02:00:00Z');
  const app = createMockApi({ getPersona: () => role, now: () => now, latencyMs: 0 });
  return {
    app,
    as: (r: RoleTemplate) => {
      role = r;
    },
    tick: (n: number) => {
      now = new Date(now.getTime() + n * 60000);
    },
  };
}
describe('organization activity catalog', () => {
  it('keeps defaults compact, disallows unnamed tags and ambiguous or unsafe names', () => {
    expect(defaultHoursRule().enabled).toHaveLength(9);
    expect(hoursRule.parse(custom())).toEqual(custom());
    for (const v of [
      '',
      '   ',
      ' Work ',
      '=IMPORT()',
      'Lunch',
      'pahinga',
      'Personal time',
      'personal time',
      'abc\n',
      'x'.repeat(41),
      'pay@company',
      'a\u202Etxt',
    ]) {
      expect(hoursRule.safeParse({ ...custom(), labels: { ...custom().labels, custom_01: v } }).success, v).toBe(false);
    }
    for (const labels of [
      undefined,
      { work: 'New' },
      { custom_01: 'Test' },
      { custom_25: 'A' },
      { custom_00: 'B' },
      { toString: 'A' },
    ])
      expect(hoursRule.safeParse({ ...custom(), labels }).success).toBe(false);
    expect(activityName(localized('en'), 'special_project', custom().labels)).toBe('Client project');
    expect(activityName(localized('fil'), 'custom_02', custom().labels)).toBe('Personal time');
  });
  it('normalizes pasted names and checks localized reservations and duplicates after normalization',()=>{
    const named=(one:string,two:string)=>({...custom(),labels:{custom_01:one,custom_02:two}});
    expect(hoursRule.safeParse(named('Cafe\u0301','CAFÉ')).success).toBe(false);
    expect(hoursRule.safeParse(named('Reunio\u0301n','A')).success).toBe(false);
    expect(hoursRule.parse(named('Cafe\u0301','Quality')).labels?.custom_01).toBe('Café');
    const historical={custom_01:'Reviews',custom_02:'Reviews',custom_03:'Late'} as const;
    expect(hourName(localized('en'),'custom_01',historical)).toBe('Reviews (Custom activity 01)');
    expect(hourName(localized('en'),'custom_03',historical)).toBe('Late (Custom activity 03)');
  });
  it('preserves the name and paid status of every started tag even after a rename or hiding', async () => {
    const { app, as, tick } = demo();
    await app.saveHoursSettings(0, custom());
    as('staff');
    await app.tagActivity('custom_01', 'test-first-custom');
    tick(10);
    as('owner');
    const next: HoursRule = {
      ...custom(),
      labels: { ...custom().labels, custom_01: 'Quality assurance' },
      unpaid: ['custom_01', 'custom_02', 'lunch'],
    };
    await app.saveHoursSettings(1, next);
    as('staff');
    expect((await app.clockActivities()).items.at(-1)).toMatchObject({ tag: 'custom_01', label: 'Quality review', paid: true });
    await app.tagActivity('work', 'test-work-first');
    tick(1);
    await app.tagActivity('custom_01', 'test-unpaid-custom');
    tick(15);
    expect((await app.attendance()).status).toBe('on_break');
    await app.clock('break_end', 'test-resume-custom');
    tick(1);
    as('owner');
    await expect(app.saveHoursSettings(2, defaultHoursRule())).rejects.toThrow();
    await app.saveHoursSettings(2, { ...next, enabled: ['work', 'lunch'] });
    as('staff');
    await expect(app.tagActivity('custom_01', 'test-hidden-custom')).rejects.toThrow();
    await app.clock('clock_out', 'custom-clock-out');
    as('supervisor');
    const ledger = await app.workingHours({ userId: 'u_jordan', from: '2026-11-24', to: '2026-11-24' });
    const row = computeLedger(ledger)[0]!;
    expect(row.inputs.tags.filter((t) => t.tag === 'custom_01').map((t) => t.label)).toEqual([
      'Quality review',
      'Quality assurance',
    ]);
    expect(row.values.custom_01).toBe(25);
    expect(row.values.worked).toBe((Date.parse(row.lastOut!) - Date.parse(row.firstIn!)) / 60000 - 15);
    expect(matchesHourDay(row, { activity: 'custom_01' })).toBe(true);
    expect(ledgerLabels(ledger.days).custom_01).toBe('Quality assurance');
    expect(matchingColumns(ledgerLabels(ledger.days))).toContain('custom_01');
    expect(matchingColumns({})).not.toContain('custom_01');
    expect((await app.hourRoster()).labels?.custom_01).toBe('Quality assurance');
  });
  it('keeps the threshold editor separate, future dated and private to administrators', async () => {
    const { app, as } = demo();
    for (const bad of [
      { minimumOT: -1 },
      { regular: 0 },
      { nightStart: 1440 },
      { nightEnd: 1260 },
      { regular: 960, minimumOT: 500 },
      { unpaid: [] },
    ])
      await expect(app.saveWorkThresholds(0, { ...threshold, ...bad })).rejects.toThrow();
    as('staff');
    await expect(app.saveWorkThresholds(0, threshold)).rejects.toThrow();
    as('owner');
    expect(await app.saveWorkThresholds(0, threshold)).toMatchObject({ rule: threshold, version: 1, effective: '2026-11-25' });
    await expect(app.saveWorkThresholds(0, threshold)).rejects.toThrow();
    await expect(app.saveHoursSettings(1, custom())).rejects.toThrow();
    await app.saveHoursSettings(1, { ...custom(), ...threshold });
    as('supervisor');
    const ledger = await app.workingHours({ userId: 'u_jordan', from: '2026-11-24', to: '2026-11-25' });
    expect(ledger.days[0]?.rule).toEqual(defaultHoursRule());
    expect(ledger.days[1]?.rule).toEqual({ ...custom(), ...threshold });
  });
  it('resumes only appropriate actions after a paid or unpaid custom tag', () => {
    const restore = (activity: string) =>
      restoredClock({ key: 'interrupted', type: 'activity', clockInId: 'clock', activity, policyVersion: 1 });
    expect(availableFollowups(restore('custom_01'), { version: 1, rule: custom() })).toContain('custom_02');
    expect(availableFollowups(restore('custom_02'), { version: 1, rule: custom() })).toEqual(['break_end', 'clock_out']);
    expect(availableFollowups(restore('custom_02'), { version: 2, rule: custom() })).toEqual(['clock_out']);
    expect(() => restore('custom_00')).toThrow();
  });
});
