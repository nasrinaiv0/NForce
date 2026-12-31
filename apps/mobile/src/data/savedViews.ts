import type { Condition, MatchMode, SortSpec } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

export interface ListView {
  readonly sort?: SortSpec;
  readonly conditions: readonly Condition[];
  readonly match: MatchMode;
  /** Selected quick filter, when the list has one. */
  readonly quick?: string;
}

const OPERATOR = z.enum([
  'contains',
  'not_contains',
  'is',
  'is_not',
  'starts_with',
  'any_of',
  'none_of',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'on',
  'before',
  'after',
  'on_or_before',
  'on_or_after',
  'is_true',
  'is_false',
  'is_empty',
  'not_empty',
]);
export const ViewSchema = z.object({
  sort: z.object({ key: z.string().max(64), direction: z.enum(['asc', 'desc']) }).optional(),
  conditions: z
    .array(
      z.object({
        id: z.string().max(64),
        field: z.string().max(64),
        op: OPERATOR,
        value: z.union([z.string().max(200), z.number(), z.array(z.string().max(100)).max(50)]).optional(),
        value2: z.union([z.string().max(200), z.number()]).optional(),
      }),
    )
    .max(20),
  match: z.enum(['all', 'any']),
  quick: z.string().max(64).optional(),
});

export const widgetKeys = ['clock', 'next_shift', 'my_work', 'balances', 'team_pulse', 'approvals', 'org_metrics'] as const;
const widgets = z
  .array(z.enum(widgetKeys))
  .max(widgetKeys.length)
  .refine((a) => a.length === new Set(a).size);
const dashboard = z.object({ order: widgets, hidden: widgets }).strict();
const columnKeys = z.array(z.string().min(1).max(96)).max(128);
const active = z
  .object({
    list: ViewSchema.optional(),
    hidden: columnKeys.optional(),
    order: columnKeys.optional(),
    dashboard: dashboard.optional(),
  })
  .strict();
// A subset of facets is valid on each table.
const filters = z.partialRecord(
  z.enum(['team', 'department', 'status', 'kind', 'finding', 'level', 'from', 'to', 'name', 'manager']),
  z.string().max(200),
);
const activeView = active.extend({ filters: filters.optional() });
const title = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
const saved = z.object({ name: title, value: activeView }).strict();
export const preferenceSchema = z.object({ active: activeView, presets: z.array(saved).max(10) }).strict();
export const pageKey = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/);
export const preferenceRecord = z.object({ version: z.number().int().min(0), value: preferenceSchema });
export const preferenceSet = z.object({ pages: z.record(pageKey, preferenceRecord), defaults: dashboard.nullable() });
export const dashboards = z.object({
  version: z.number().int().nonnegative(),
  rows: z.array(z.object({ id: z.string(), layout: dashboard })),
});
export const dashboardChange = z.object({ id: z.string().min(1), layout: dashboard.nullable() }).strict();
export type DashboardChange = z.infer<typeof dashboardChange>;
export type DashboardList = z.infer<typeof dashboards>;
export type PreferenceSet = z.infer<typeof preferenceSet>;
export type PagePreferences = z.infer<typeof preferenceSchema>;
export type PageEntry = z.infer<typeof preferenceRecord>;
export const blankPage: PageEntry = { version: 0, value: { active: {}, presets: [] } };
export const emptyView: ListView = { conditions: [], match: 'all' };
export function pageSave(prior: PageEntry | undefined, version: number, value: PagePreferences): PageEntry {
  if (version !== (prior?.version ?? 0)) throw new ApiError('conflict', 'View changed. Reload the latest view.');
  const payload = preferenceSchema.safeParse(value);
  if (!payload.success || JSON.stringify(value).length > 24000) throw new ApiError('invalid', 'Check the saved view.');
  return { version: version + 1, value: payload.data };
}
export function preset(page: PagePreferences, name: string): PagePreferences {
  const valid = title.safeParse(name);
  if (!valid.success || page.presets.some((p) => p.name.toLowerCase() === valid.data.toLowerCase()) || page.presets.length >= 10)
    throw new ApiError('invalid', 'Use a unique view name. Save up to ten views.');
  return preferenceSchema.parse({ ...page, presets: [...page.presets, { name: valid.data, value: page.active }] });
}
export function arrangeColumns<T extends { key: string; title: string }>(
  all: readonly T[],
  view: PagePreferences['active'],
): T[] {
  const order = view.order ?? [];
  const shown = all.filter((c, i) => i === 0 || !c.title.trim() || !view.hidden?.includes(c.key));
  const pos = (k: string) => (order.indexOf(k) < 0 ? Number.MAX_SAFE_INTEGER : order.indexOf(k));
  return shown.sort((a, b) => pos(a.key) - pos(b.key));
}

export interface PersonalLayoutApi {
  workspaceViews(): Promise<PreferenceSet>;
  saveView(page: string, version: number, value: PagePreferences): Promise<number>;
  dashboardSettings(): Promise<DashboardList>;
  updateDashboards(version: number, input: DashboardChange): Promise<DashboardList>;
}
export function demoViews(
  context: () => { id: string; department: string; admin: boolean; departments: string[]; audit: (id: string) => void },
): PersonalLayoutApi {
  const memory = new Map<string, PreferenceSet['pages']>();
  let board: DashboardList = { version: 0, rows: [] };
  const requireAdmin = () => {
    const ctx = context();
    if (!ctx.admin) throw new ApiError('forbidden', 'Only workspace administrators can change layouts.');
    return ctx;
  };
  return {
    async workspaceViews() {
      const actor = context();
      return preferenceSet.parse({
        pages: memory.get(actor.id) ?? {},
        defaults: board.rows.find((r) => r.id === actor.department)?.layout ?? null,
      });
    },
    async saveView(page, version, value) {
      const actor = context();
      const pages = memory.get(actor.id) ?? {};
      const record = pageSave(pages[page], version, value);
      memory.set(actor.id, { ...pages, [pageKey.parse(page)]: record });
      return record.version;
    },
    async dashboardSettings() {
      requireAdmin();
      return dashboards.parse(board);
    },
    async updateDashboards(version, input) {
      const ctx = requireAdmin();
      const v = dashboardChange.parse(input);
      if (version !== board.version) throw new ApiError('conflict', 'Layout changed. Reload the latest layout.');
      if (!ctx.departments.includes(v.id)) throw new ApiError('invalid', 'Unknown department.');
      board = {
        version: version + 1,
        rows: [...board.rows.filter((r) => r.id !== v.id), ...(v.layout ? [{ id: v.id, layout: v.layout }] : [])],
      };
      ctx.audit(v.id);
      return dashboards.parse(board);
    },
  };
}
export function liveViews(
  org: string,
  rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>,
): PersonalLayoutApi {
  return {
    async workspaceViews() {
      const raw = z
        .object({ pages: z.record(z.string(), z.unknown()), defaults: dashboard.nullable() })
        .parse(await rpc('my_workspace_views', { p_organization_id: org }));
      // A single obsolete saved page must not break any other screen.
      const pages: PreferenceSet['pages'] = {};
      for (const [key, value] of Object.entries(raw.pages)) {
        const item = preferenceRecord.safeParse(value);
        if (pageKey.safeParse(key).success && item.success) pages[key] = item.data;
      }
      return { pages, defaults: raw.defaults };
    },
    async saveView(page, version, value) {
      return z
        .number()
        .int()
        .positive()
        .parse(
          await rpc('save_workspace_view', {
            p_organization_id: org,
            p_page: pageKey.parse(page),
            p_version: version,
            p_value: preferenceSchema.parse(value),
          }),
        );
    },
    async dashboardSettings() {
      return dashboards.parse(await rpc('department_dashboards', { p_organization_id: org }));
    },
    async updateDashboards(version, input) {
      return dashboards.parse(
        await rpc('set_department_dashboard', {
          p_organization_id: org,
          p_version: version,
          p_change: dashboardChange.parse(input),
        }),
      );
    },
  };
}
