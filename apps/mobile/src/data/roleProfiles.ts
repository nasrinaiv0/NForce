import { ROLE_TEMPLATES, isPermission, type Permission } from '@nforce/core';
import { z } from 'zod';
import type { Control } from './organization';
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
export const selectionLimit = 250;
const selected = (min: number) => z.array(id).min(min).max(selectionLimit).refine((ids) => new Set(ids).size === ids.length);

export const roleCatalogSchema = z.object({
  version: z.number().int().nonnegative(),
  profiles: z.array(role),
  assignments: z.array(z.object({ id, userId: id })),
}).refine(({profiles, assignments})=>{
  const known = new Set(profiles.map(p=>p.id));
  if(known.size !== profiles.length) return false;
  const links = new Map<string,Set<string>>();
  for(const {id,userId} of assignments) {
    const ids=links.get(userId) ?? new Set<string>();
    if(!known.has(id) || ids.has(id) || ids.size>=selectionLimit) return false;
    ids.add(id);
    links.set(userId,ids);
  }
  return true;
});
export const roleChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('save'), id: id.nullable(), profile: rule }).strict(),
  // Legacy clients replace the entire selection with one profile or clear it.
  z.object({ kind: z.literal('assign'), id: id.nullable(), users: selected(1) }).strict(),
  z.object({ kind: z.literal('add'), id, users: selected(1) }).strict(),
  z.object({ kind: z.literal('remove'), id, users: selected(1) }).strict(),
  z.object({ kind: z.literal('set'), userId: id, ids: selected(0) }).strict(),
  z.object({ kind: z.literal('delete'), id }).strict(),
]);
export type AccessProfile = z.infer<typeof role>;
export type RoleCatalog = z.infer<typeof roleCatalogSchema>;
export type ProfileChange = z.infer<typeof roleChangeSchema>;
type CombinedProfile = z.infer<typeof rule> & { id?: string };

/** Keep the existing session shape. No individual id can stand for a combination. */
export function combineProfiles(profiles:readonly AccessProfile[]): CombinedProfile | undefined {
  if(profiles.length<=1) return profiles[0];
  const ordered=[...profiles].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const title=ordered.map(p=>p.name).join(' · ');
  const blocked=new Set(ordered.flatMap(p=>p.blocked));
  return {
    name:title.length<=64?title:'× '+profiles.length,
    sales:profiles.some(p=>p.sales==='edit')?'edit':profiles.some(p=>p.sales==='view')?'view':'inherit',
    blocked:profileControls.filter(k=>blocked.has(k)),
  };
}
export function profileFor(catalog:RoleCatalog,userId:string) {
  const ids=new Set(catalog.assignments.filter(a=>a.userId===userId).map(a=>a.id));
  return ids.size ? combineProfiles(catalog.profiles.filter(p=>ids.has(p.id))) : undefined;
}
export function profileRestrictions(blocked: readonly ProfileControl[]): Permission[] {
  const restrictions = new Set<Permission>(blocked.filter((v): v is Extract<ProfileControl, Permission> => isPermission(v)));
  if (restrictions.has('crm.view') || (blocked.includes('crm.create') && blocked.includes('crm.edit')))
    restrictions.add('crm.manage');
  return [...restrictions];
}
// Some screens consult the six workspace controls directly. Include the corresponding
// profile restrictions there as well as in the fine-grained identity limits.
export function profileOperations(workspace:readonly Control[], blocked:readonly ProfileControl[]=[]): Control[] {
  const operations=new Set(workspace);
  for (const key of profileRestrictions(blocked)) {
    if(key==='work.create'||key==='work.assign'||key==='schedule.manage'||key==='people.manage'||key==='people.offboard'||key==='crm.manage') operations.add(key);
  }
  return [...operations];
}
export function salesAccess(profile: CombinedProfile | undefined, direct?: 'edit' | 'view', workspace:readonly Control[] = []) {
  if (profile?.blocked.includes('crm.view')) return undefined;
  if (profile?.sales === 'edit' || direct === 'edit')
    return profileOperations(workspace,profile?.blocked).includes('crm.manage') ? 'view' : 'edit';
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
  const ids=input.kind==='set'? input.ids: input.id===null?[]:[input.id];
  const known=new Set(state.profiles.map(p=>p.id));
  if (ids.some(id=>!known.has(id))) throw new ApiError('not_found', 'Unknown role.');
  const next = { ...state, version: version + 1 };
  if (input.kind === 'save') {
    if (state.profiles.some((p) => p.id !== input.id && p.name.toLowerCase() === input.profile.name.toLowerCase()))
      throw new ApiError('conflict', 'That role name is already used.');
    next.profiles = [...state.profiles.filter((p) => p.id !== input.id), { ...input.profile, id: input.id ?? makeId() }];
  } else if (input.kind === 'delete') {
    if (state.assignments.some((a) => a.id === input.id)) throw new ApiError('conflict', 'Unassign the role before deleting it.');
    next.profiles = state.profiles.filter((p) => p.id !== input.id);
  } else {
    const users=input.kind==='set'?[input.userId]:input.users;
    const active=new Set(eligible);
    if (users.some(u=>!active.has(u))) throw new ApiError('forbidden', 'Choose active non-owner employees.');
    const targets=new Set(users);
    const counts=new Map<string,number>();
    const matching=new Set<string>();
    for(const link of state.assignments){
      if(!targets.has(link.userId)) continue;
      counts.set(link.userId,(counts.get(link.userId)??0)+1);
      if(link.id===ids[0])matching.add(link.userId);
    }
    if((input.kind==='add'&&matching.size)||(input.kind==='remove'&&matching.size!==users.length))
      throw new ApiError('conflict', 'Check the selected employees and reload access.');
    if(input.kind==='add'&&users.some(u=>(counts.get(u)??0)>=selectionLimit))
      throw new ApiError('invalid','Too many custom roles.');
    const keep=state.assignments.filter(a=>!targets.has(a.userId)|| input.kind==='add' || (input.kind==='remove'&&a.id!==input.id));
    next.assignments = input.kind==='remove'?keep:[...keep,...users.flatMap(userId=>ids.map(id=>({id,userId})))];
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
