import { ROLE_TEMPLATES, type RoleTemplate } from '@nforce/core';
import { z } from 'zod';
import { validEmail } from './personnel';
import type { DirectoryEntry, EmployeeUnits } from './types';

const id = z.string().min(1).max(100);
const label = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s));
const placement = z.object({ departmentId: id.nullable(), teamId: id.nullable() }).strict();
const invite = placement.extend({
  name: label,
  email: z.string().trim().toLowerCase().refine(validEmail),
  role: z.enum(ROLE_TEMPLATES).refine((r) => r !== 'owner'),
  title: label,
  managerId: id,
});
export const batchSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('invite'),
      rows: z
        .array(invite)
        .min(1)
        .max(100)
        .refine((rows) => new Set(rows.map((r) => r.email)).size === rows.length),
    })
    .strict(),
  z
    .object({
      kind: z.literal('transfer'),
      users: z
        .array(id)
        .min(1)
        .max(100)
        .refine((ids) => ids.length === new Set(ids).size),
      change: z
        .object({ managerId: id.optional(), title: label.optional(), placement: placement.optional() })
        .strict()
        .refine((x) => !!x.managerId || !!x.title || !!x.placement),
    })
    .strict(),
]);
export type DirectoryBatch = z.infer<typeof batchSchema>;
export type HireRow = z.infer<typeof invite>;
export const csvHeaders = ['name', 'email', 'title', 'role', 'manager', 'department', 'team'] as const;

/** Parse UTF-8 CSV with RFC 4180 quoting. Never executes spreadsheet expressions. */
export function parseCsv(input: string): string[][] {
  if (input.length > 512000) throw new Error('size');
  const text = input.replace(/^\uFEFF/, '');
  let row: string[] = [],
    cell = '',
    quoted = false,
    ended = false;
  const out: string[][] = [];
  const add = () => {
    row.push(cell.trim());
    cell = '';
    ended = false;
    if (row.length > 32) throw new Error('columns');
  };
  const line = () => {
    add();
    if (row.some((c) => c)) out.push(row);
    row = [];
    if (out.length > 101) throw new Error('size');
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
          ended = true;
        }
      } else cell += ch;
    } else if (ch === ',') add();
    else if (ch === '\n' || ch === '\r') {
      line();
      if (ch === '\r' && text[i + 1] === '\n') i++;
    } else if (ch === '"' && !cell && !ended) quoted = true;
    else if (ended || ch === '"') throw new Error('quotes');
    else cell += ch;
  }
  if (quoted) throw new Error('quotes');
  line();
  return out;
}
export type RowIssue =
  | 'file'
  | 'header'
  | 'size'
  | 'name'
  | 'email'
  | 'duplicate'
  | 'title'
  | 'role'
  | 'manager'
  | 'department'
  | 'team'
  | 'columns';
export type Preview = { rows: HireRow[]; issues: { row: number; key: RowIssue }[] };
export function previewImport(
  text: string,
  staff: readonly DirectoryEntry[],
  units: EmployeeUnits,
  allowed: readonly RoleTemplate[],
): Preview {
  const result: Preview = { rows: [], issues: [] };
  const fail = (key: RowIssue, row: number) => {
    result.issues.push({ key, row });
    return result;
  };
  let lines: string[][];
  try {
    lines = parseCsv(text);
  } catch (e) {
    return fail(e instanceof Error && e.message === 'size' ? 'size' : 'file', 1);
  }
  const head = lines.shift()?.map((s) => s.toLowerCase());
  if (!head || head.length !== csvHeaders.length || csvHeaders.some((col) => !head.includes(col))) return fail('header', 1);
  if (!lines.length) return fail('size', 1);
  const seen = new Set<string>();
  const resolve = (key: string, options: readonly { id: string; name: string }[]) => {
    const matches = options.filter((o) => o.id === key || o.name.toLowerCase() === key.toLowerCase());
    return matches.length === 1 ? matches[0]!.id : undefined;
  };
  for (const [index, values] of lines.entries()) {
    const row = index + 2;
    if (values.length !== head.length) {
      fail('columns', row);
      continue;
    }
    const pick = (key: (typeof csvHeaders)[number]) => values[head.indexOf(key)]!;
    const email = pick('email').toLowerCase(),
      title = pick('title'),
      role = pick('role').toLowerCase() as RoleTemplate,
      name = pick('name');
    const managerId = resolve(
        pick('manager'),
        staff.map((p) => p.person),
      ),
      departmentId = pick('department') ? resolve(pick('department'), units.departments) : null;
    const teamId = pick('team')
      ? resolve(
          pick('team'),
          units.teams.filter((t) => t.departmentId === departmentId),
        )
      : null;
    const initial = result.issues.length;
    if (!label.safeParse(name).success) fail('name', row);
    if (!validEmail(email)) fail('email', row);
    if (seen.has(email)) fail('duplicate', row);
    seen.add(email);
    if (!label.safeParse(title).success) fail('title', row);
    if (role === 'owner' || !allowed.includes(role)) fail('role', row);
    if (!managerId) fail('manager', row);
    if (departmentId === undefined) fail('department', row);
    if (teamId === undefined) fail('team', row);
    if (role !== 'owner' && initial === result.issues.length && managerId && departmentId !== undefined && teamId !== undefined)
      result.rows.push({ email, name, title, role, managerId, departmentId, teamId });
  }
  return result;
}
