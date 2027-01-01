import { daysBetween, isDateKey } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

export const ruleFamilies = ['withholding', 'annual', 'sss', 'philhealth', 'pagibig', 'wage', 'calendar', 'benefits'] as const;
const siteCode = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .refine((value) => !/\s/.test(value));
const parameters = z.strictObject({ site: siteCode, from: z.iso.date(), to: z.iso.date() });
export type ReadinessRequest = z.infer<typeof parameters>;
export function readinessRange(site: string, year: string, month: string): ReadinessRequest | undefined {
  if (!siteCode.safeParse(site).success || !['2026', '2027'].includes(year)) return;
  if (month === 'all') return { site, from: year + '-01-01', to: year + '-12-31' };
  if (!/^(0[1-9]|1[0-2])$/.test(month) || month.length !== 2) return;
  // UTC month boundaries keep Manila work dates independent of the device zone.
  return {
    site,
    from: year + '-' + month + '-01',
    to: new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10),
  };
}
export function checkReadiness(p: ReadinessRequest) {
  if (
    !parameters.safeParse(p).success ||
    !isDateKey(p.from) ||
    !isDateKey(p.to) ||
    p.from < '2026-01-01' ||
    p.to > '2027-12-31' ||
    p.to < p.from ||
    daysBetween(p.from, p.to) > 365
  )
    throw new ApiError('invalid', 'Select a valid site and period.');
  return daysBetween(p.from, p.to) + 1;
}
const response = parameters.extend({
  organizationId: z.string().min(1),
  actor: z.string().min(1),
  held: z.literal(true),
  legacyWindow: z.boolean(),
  rules: z
    .array(
      z.strictObject({
        family: z.enum(ruleFamilies),
        state: z.enum(['missing', 'reviewed', 'conflict', 'withdrawn', 'expired']),
        days: z.int().min(0).max(366),
        first: z.iso.date().nullable(),
      }),
    )
    .length(ruleFamilies.length),
  holidays: z.array(z.strictObject({ date: z.iso.date(), kind: z.enum(['regular', 'special']) })).max(366),
});
export type ReadinessReport = z.infer<typeof response>;
type Viewer = Pick<ReadinessReport, 'organizationId' | 'actor'>;
const inResearchWindow = (to: string) => to <= '2026-11-24';
export function readReadiness(value: unknown, params: ReadinessRequest, viewer: Viewer): ReadinessReport {
  const days = checkReadiness(params);
  const parsed = response.safeParse(value);
  const data = parsed.data;
  const { from, to, site } = params;
  if (
    !data ||
    data.organizationId !== viewer.organizationId ||
    data.actor !== viewer.actor ||
    data.site !== site ||
    data.from !== from ||
    data.to !== to ||
    data.legacyWindow !== inResearchWindow(to) ||
    new Set(data.rules.map((r) => r.family)).size !== ruleFamilies.length ||
    data.rules.some((r) =>
      r.state === 'reviewed'
        ? r.days !== 0 || r.first !== null
        : r.first === null ||
          !isDateKey(r.first) ||
          !isDateKey(to) ||
          r.first < from ||
          r.first > to ||
          r.days < 1 ||
          r.days > daysBetween(r.first, to) + 1,
    ) ||
    data.holidays.length > days ||
    new Set(data.holidays.map((r) => r.date)).size !== data.holidays.length ||
    data.holidays.some((h) => h.date < from || h.date > to)
  )
    throw new ApiError('invalid', 'Payroll coverage could not be confirmed.');
  return data;
}
export function sampleReadiness(params: ReadinessRequest, viewer: Viewer, holidays: Readonly<Record<string, { kind: string }>>) {
  const days = checkReadiness(params);
  return readReadiness(
    {
      ...params,
      ...viewer,
      held: true,
      legacyWindow: inResearchWindow(params.to),
      rules: ruleFamilies.map((family) => ({ family, state: 'missing', days, first: params.from })),
      holidays: Object.entries(holidays)
        .filter(([date]) => date >= params.from && date <= params.to)
        .map(([date, h]) => ({ date, kind: h.kind })),
    },
    params,
    viewer,
  );
}

// Comparison only. See docs/release/ph-readiness.md for the dated source
// register. Never insert presumed dates or change the employer's pay rules.
const national = {
  2026: {
    regular: ['01-01', '03-20', '04-02', '04-03', '04-09', '05-01', '05-27', '06-12', '08-31', '11-30', '12-25', '12-30'],
    special: ['02-17', '04-04', '08-21', '11-01', '11-02', '12-08', '12-24', '12-31'],
    ordinary: ['02-25'],
  },
  2027: {
    regular: ['01-01', '03-25', '03-26', '04-09', '05-01', '06-12', '08-30', '11-30', '12-25', '12-30'],
    special: ['02-06', '03-27', '08-21', '11-01', '11-02', '12-08', '12-24', '12-31'],
    ordinary: ['02-25'],
  },
} as const;
const kinds = ['regular', 'special', 'ordinary'] as const;
type Kind = (typeof kinds)[number];
export type CalendarRow = {
  date: string;
  expected: Kind | null;
  configured: Kind | null;
  status: 'match' | 'missing' | 'different' | 'local';
};
export function compareCalendar(report: Pick<ReadinessReport, 'from' | 'to' | 'holidays'>): CalendarRow[] {
  const actual = new Map(report.holidays.map((r) => [r.date, r.kind]));
  const expected = new Map<string, Kind>();
  for (const [year, data] of Object.entries(national))
    for (const kind of kinds) for (const md of data[kind]) expected.set(year + '-' + md, kind);
  return [...new Set([...actual.keys(), ...expected.keys()])]
    .filter((date) => date >= report.from && date <= report.to)
    .sort()
    .map((date) => {
      const ref = expected.get(date) ?? null,
        configured = actual.get(date) ?? null;
      return {
        date,
        expected: ref,
        configured,
        status: !ref ? 'local' : ref === (configured ?? 'ordinary') ? 'match' : !configured ? 'missing' : 'different',
      };
    });
}
