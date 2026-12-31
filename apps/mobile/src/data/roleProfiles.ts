import { ROLE_TEMPLATES, isPermission, type Permission } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

export const exportAreas = ['people', 'time', 'work', 'sales', 'approvals', 'payroll', 'reports'] as const;
export type ExportArea = (typeof exportAreas)[number];
export type ExportFormat = 'xlsx' | 'pdf' | 'csv';
export const profileControls = [
  'people.view.sensitive',
  'people.create',
  'people.manage',
  'people.offboard',
  'people.export',
  'work.create',
  'work.assign',
  'work.edit',
  'work.export',
  'schedule.manage',
  'time.export',
  'timeoff.request',
  'crm.view',
  'crm.create',
  'crm.edit',
  'sales.export',
  'reports.export',
  'approvals.export',
  'payroll.export',
] as const;
export type ProfileControl = (typeof profileControls)[number];
const id = z.string().min(1).max(100);
const name = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s) && !ROLE_TEMPLATES.some((t) => t === s.toLowerCase().replace(/ +/g, '_')));
const rule = z
  .object({
    name,
    sales: z.enum(['inherit', 'view', 'edit']),
    blocked: z
      .array(z.enum(profileControls))
      .max(profileControls.length)
      .refine((list) => new Set(list).size === list.length),
  })
  .strict();
const role = rule.extend({ id });
export const roleCatalogSchema = z.object({
  version: z.number().int().nonnegative(),
  profiles: z.array(role),
  assignments: z.array(z.object({ id, userId: id })),
});
export const roleChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('save'), id: id.nullable(), profile: rule }).strict(),
  z
    .object({
      kind: z.literal('assign'),
      id: id.nullable(),
      users: z
        .array(id)
        .min(1)
        .max(250)
        .refine((a) => new Set(a).size === a.length),
    })
    .strict(),
  z.object({ kind: z.literal('delete'), id }).strict(),
]);
export type AccessProfile = z.infer<typeof role>;
export type RoleCatalog = z.infer<typeof roleCatalogSchema>;
export type ProfileChange = z.infer<typeof roleChangeSchema>;
export const profileFor = (catalog: RoleCatalog, userId: string) =>
  catalog.profiles.find((p) => p.id === catalog.assignments.find((a) => a.userId === userId)?.id);
export function profileRestrictions(blocked: readonly ProfileControl[]): Permission[] {
  const restrictions = new Set<Permission>(blocked.filter((v): v is Extract<ProfileControl, Permission> => isPermission(v)));
  if (restrictions.has('crm.view') || (blocked.includes('crm.create') && blocked.includes('crm.edit')))
    restrictions.add('crm.manage');
  return [...restrictions];
}
export function salesAccess(profile: AccessProfile | undefined, direct?: 'edit' | 'view') {
  if (profile?.blocked.includes('crm.view')) return undefined;
  if (profile?.sales === 'edit' || direct === 'edit') return 'edit';
  return profile?.sales === 'view' ? 'view' : direct;
}

export function applyRoleChange(
  state: RoleCatalog,
  version: number,
  change: ProfileChange,
  eligible: readonly string[],
  makeId: () => string,
): RoleCatalog {
  if (version !== state.version) throw new ApiError('conflict', 'Access changed. Reload the latest revision.');
  const parsed = roleChangeSchema.safeParse(change);
  if (!parsed.success) throw new ApiError('invalid', 'Check the role details.');
  const input = parsed.data;
  if (input.id !== null && !state.profiles.some((p) => p.id === input.id)) throw new ApiError('not_found', 'Unknown role.');
  const next = { ...state, version: version + 1 };
  if (input.kind === 'save') {
    if (state.profiles.some((p) => p.id !== input.id && p.name.toLowerCase() === input.profile.name.toLowerCase()))
      throw new ApiError('conflict', 'That role name is already used.');
    next.profiles = [...state.profiles.filter((p) => p.id !== input.id), { ...input.profile, id: input.id ?? makeId() }];
  } else if (input.kind === 'delete') {
    if (state.assignments.some((a) => a.id === input.id)) throw new ApiError('conflict', 'Unassign the role before deleting it.');
    next.profiles = state.profiles.filter((p) => p.id !== input.id);
  } else {
    if (input.users.some((u) => !eligible.includes(u))) throw new ApiError('forbidden', 'Choose active non-owner employees.');
    const id = input.id;
    next.assignments = [
      ...state.assignments.filter((a) => !input.users.includes(a.userId)),
      ...(id ? input.users.map((userId) => ({ id, userId })) : []),
    ];
  }
  return roleCatalogSchema.parse(next);
}
export function validateExport(
  blocked: readonly ProfileControl[] | undefined,
  area: ExportArea,
  format: ExportFormat,
  count: number,
) {
  if (
    !exportAreas.includes(area) ||
    !['xlsx', 'pdf', 'csv'].includes(format) ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 50000
  )
    throw new ApiError('invalid', 'Choose 1 to 50,000 rows.');
  if (blocked?.includes(`${area}.export`)) throw new ApiError('forbidden', 'Export is disabled for this role.');
}
