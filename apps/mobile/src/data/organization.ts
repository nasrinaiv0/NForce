import { ROLE_TEMPLATES, type RoleTemplate } from '@nforce/core';
import { profileControls } from './roleProfiles';
import { z } from 'zod';

export const colors = { navy: '#102336', teal: '#083F42', plum: '#392743', forest: '#183D31', slate: '#283548' };
export const controls = [
  'work.create',
  'work.assign',
  'schedule.manage',
  'people.manage',
  'people.offboard',
  'crm.manage',
] as const;
export const targets = ['organization', 'role', 'department', 'employee'] as const;
const sales = z.enum(['view', 'edit']).optional();
export type Sales = z.infer<typeof sales>;
const operation = z.enum(controls);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/\p{Cc}/u.test(v));
const name = z
  .string()
  .trim()
  .min(2)
  .max(96)
  .refine((v) => !/\p{Cc}/u.test(v));
const id = z.string().min(1).max(100);
const logo = z
  .string()
  .max(135000)
  .refine(
    (v) =>
      !v ||
      /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(v) ||
      /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(v),
  );
const brand = z.object({ name: text(200), logo, color: z.enum(['navy', 'teal', 'plum', 'forest', 'slate']) }).strict();
export const identitySchema = brand.extend({ sales, blocked: z.array(operation), profileName: text(64).optional(), limits:z.array(z.enum(profileControls)).optional() });
export const profileSchema = brand.extend({
  name,
  legalName: text(150),
  industry: text(80),
  address: text(240),
  phone: text(40),
  email: text(150).refine((s) => !s || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)),
  website: text(180).refine((s) => !s || /^https:\/\/[^/\s@?#]+(?:\/[^\s]*)?$/.test(s)),
});
const ruleSchema = z
  .object({
    scope: z.enum(targets),
    sales,
    id,
    blocked: z
      .array(operation)
      .max(controls.length)
      .refine((list) => new Set(list).size === list.length),
  })
  .strict()
  .refine((r) => !r.sales || r.scope === 'employee');
export const settingsSchema = z.object({
  version: z.number().int().nonnegative(),
  profile: profileSchema.extend({ name: text(200) }),
  departments: z.array(z.object({ id, name: text(120) })),
  rules: z.array(ruleSchema),
});
export const changeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('profile'), profile: profileSchema }).strict(),
  z.object({ kind: z.literal('department'), id: id.nullable(), name }).strict(),
  z.object({ kind: z.literal('access'), rule: ruleSchema }).strict(),
]);
export type Control = (typeof controls)[number];
export type Scope = (typeof targets)[number];
export type Rule = z.infer<typeof ruleSchema>;
export type Business = z.infer<typeof profileSchema>;
export type OrgChange = z.infer<typeof changeSchema>;
export type OrgSettings = z.infer<typeof settingsSchema>;
export type Identity = z.infer<typeof identitySchema>;
export const emptyBusiness = (name: string): Business => ({
  name,
  logo: '',
  color: 'navy',
  legalName: '',
  industry: '',
  address: '',
  email: '',
  phone: '',
  website: '',
});
export const blocking = (rules: readonly Rule[], role: RoleTemplate, dept: string, employee: string) => {
  const ids = { organization: 'all', role, department: dept, employee };
  return [...new Set(rules.flatMap((r) => (ids[r.scope] === r.id ? r.blocked : [])))];
};
export function validTarget(rule: Rule, departments: readonly { id: string }[], employees: readonly { id: string }[]) {
  switch (rule.scope) {
    case 'organization':
      return rule.id === 'all';
    case 'role':
      return ROLE_TEMPLATES.some((r) => r === rule.id);
    case 'department':
      return departments.some((d) => d.id === rule.id);
    case 'employee':
      return employees.some((e) => e.id === rule.id);
  }
}
