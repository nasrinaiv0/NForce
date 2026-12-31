import { z } from 'zod';
import { ApiError } from './types';

export const nodeKinds = ['subsidiary', 'branch', 'site'] as const;
export const fieldKinds = ['text', 'number', 'date', 'choice'] as const;
export const audiences = ['private', 'self', 'chain'] as const;
const identifier = z.string().min(1).max(100);
const clean = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
const label = clean(80).refine((v) => v.length >= 2);
const node = z
  .object({
    kind: z.enum(nodeKinds),
    name: label,
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/),
    parentId: identifier.nullable(),
    address: clean(200),
  })
  .strict();
const field = z
  .object({
    label,
    kind: z.enum(fieldKinds),
    audience: z.enum(audiences),
    options: z.array(clean(64).refine((v) => v.length > 0)).max(30),
  })
  .strict();
const numbering = z
  .object({
    prefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_-]{0,16}$/),
    width: z.number().int().min(2).max(10),
    next: z.number().int().min(1).max(999999999),
  })
  .strict();
const details = z.object({
  userId: identifier,
  nodeId: identifier.nullable(),
  employeeId: clean(200).optional(),
  values: z.record(identifier, clean(200)),
});
export const structureSchema = z.object({
  version: z.number().int().nonnegative(),
  nodes: z.array(node.extend({ id: identifier })),
  fields: z.array(field.extend({ id: identifier })),
  numbering: numbering.nullable(),
  records: z.array(details),
});
const patch = z
  .object({
    nodeId: identifier.nullable().optional(),
    employeeId: clean(200).nullable().optional(),
    generate: z.literal(true).optional(),
    values: z.record(identifier, clean(200).nullable()).optional(),
  })
  .strict()
  .refine((r) => Object.keys(r).length > 0 && !(r.generate && r.employeeId !== undefined));
export const structureChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('node'), id: identifier.nullable(), data: node }).strict(),
  z.object({ kind: z.literal('field'), id: identifier.nullable(), data: field }).strict(),
  z.object({ kind: z.literal('remove'), target: z.enum(['node', 'field']), id: identifier }).strict(),
  z.object({ kind: z.literal('numbering'), data: numbering }).strict(),
  z
    .object({
      kind: z.literal('edit'),
      users: z
        .array(identifier)
        .min(1)
        .max(250)
        .refine((ids) => new Set(ids).size === ids.length),
      patch,
    })
    .strict(),
]);
export type Structure = z.infer<typeof structureSchema>;
export type StructureChange = z.infer<typeof structureChange>;
export type CompanyNode = Structure['nodes'][number];
export type CustomField = Structure['fields'][number];
export type ExtraDetails = Structure['records'][number];
export function nodePath(nodes: readonly CompanyNode[], id?: string | null) {
  const labels: string[] = [];
  for (let level = 0; id && level < nodeKinds.length; level++) {
    const current = nodes.find((n) => n.id === id);
    if (!current) break;
    labels.unshift(current.name);
    id = current.parentId;
  }
  return labels.join(' / ');
}
export function numberPreview(s: NonNullable<Structure['numbering']>) {
  return s.prefix + String(s.next).padStart(s.width, '0');
}
export function validField(f: Omit<CustomField, 'id'>) {
  return f.kind === 'choice'
    ? f.options.length >= 2 && new Set(f.options.map((o) => o.toLowerCase())).size === f.options.length
    : f.options.length === 0;
}
export function validValue(f: CustomField, v: string) {
  if (!v.trim() || !clean(200).safeParse(v).success) return false;
  switch (f.kind) {
    case 'text':
      return true;
    case 'choice':
      return f.options.includes(v);
    case 'date':
      return z.iso.date().safeParse(v).success && v.slice(0, 4) !== '0000';
    case 'number':
      return /^-?(0|[1-9]\d{0,11})(\.\d{1,4})?$/.test(v);
  }
}
const bad = (message: string): never => {
  throw new ApiError('invalid', message);
};
const forbidden = (): never => {
  throw new ApiError('forbidden', 'That action is unavailable for this employee.');
};
export const emptyStructure = (): Structure => ({
  version: 0,
  nodes: [],
  fields: [],
  records: [],
  numbering: { prefix: 'NF-', width: 5, next: 1 },
});
type Visibility = {
  admin: boolean;
  private: boolean;
  viewer: string;
  reports: (id: string) => boolean;
  active: (id: string) => boolean;
};
export function visibleStructure(state: Structure, actor: Visibility): Structure {
  return structureSchema.parse({
    ...state,
    numbering: actor.admin || actor.private ? state.numbering : null,
    fields: state.fields.filter((f) => actor.admin || actor.private || f.audience !== 'private'),
    records: state.records.flatMap((row) => {
      if (!actor.active(row.userId)) return [];
      const self = row.userId === actor.viewer;
      const team = actor.reports(row.userId);
      if (!actor.private && !self && !team) return [];
      const values = Object.fromEntries(
        Object.entries(row.values).filter(([key]) => {
          const f = state.fields.find((t) => t.id === key);
          return f && (actor.private || (self && f.audience !== 'private') || (team && f.audience === 'chain'));
        }),
      );
      return [
        {
          userId: row.userId,
          nodeId: row.nodeId,
          ...(row.employeeId && (self || actor.private) ? { employeeId: row.employeeId } : {}),
          values,
        },
      ];
    }),
  });
}

/** Stage the entire batch on a clone. A failing row leaves employees and the number sequence untouched. */
export function changeStructure(
  state: Structure,
  version: number,
  input: StructureChange,
  ctx: {
    admin: boolean;
    canManage: (id: string) => boolean;
    makeId: () => string;
  },
): Structure {
  if (version !== state.version) throw new ApiError('conflict', 'The directory changed. Reload before saving.');
  const parsed = structureChange.safeParse(input);
  if (!parsed.success) return bad('Check the company fields.');
  const c = parsed.data;
  if (c.kind !== 'edit' && !ctx.admin) return forbidden();
  const next = structureSchema.parse({ ...state, version: state.version + 1 });
  if (c.kind === 'node') {
    const old = next.nodes.find((n) => n.id === c.id),
      parent = next.nodes.find((n) => n.id === c.data.parentId);
    if (
      (c.id !== null && (!old || old.kind !== c.data.kind)) ||
      (c.data.parentId !== null && (!parent || nodeKinds.indexOf(parent.kind) >= nodeKinds.indexOf(c.data.kind)))
    )
      return bad('Choose a valid parent location.');
    if (next.nodes.some((n) => n.id !== c.id && n.code === c.data.code)) return bad('That location code is already in use.');
    next.nodes = [...next.nodes.filter((n) => n.id !== c.id), { id: c.id ?? ctx.makeId(), ...c.data }];
  } else if (c.kind === 'field') {
    const old = next.fields.find((f) => f.id === c.id);
    if (!validField(c.data) || (c.id !== null && !old)) return bad('Check the field type and options.');
    if (next.fields.some((f) => f.id !== c.id && f.label.toLowerCase() === c.data.label.toLowerCase()))
      return bad('That field name is already used.');
    if (
      old &&
      next.records.some((r) => r.values[old.id] !== undefined) &&
      (old.kind !== c.data.kind ||
        audiences.indexOf(c.data.audience) > audiences.indexOf(old.audience) ||
        (old.kind === 'choice' && old.options.some((o) => !c.data.options.includes(o))))
    )
      return bad('Clear existing values before changing type, removing options or widening access.');
    next.fields = [...next.fields.filter((f) => f.id !== c.id), { id: c.id ?? ctx.makeId(), ...c.data }];
  } else if (c.kind === 'remove') {
    if (c.target === 'node') {
      if (
        !next.nodes.some((n) => n.id === c.id) ||
        next.nodes.some((n) => n.parentId === c.id) ||
        next.records.some((r) => r.nodeId === c.id)
      )
        return bad('This location is unavailable or still in use.');
      next.nodes = next.nodes.filter((n) => n.id !== c.id);
    } else {
      if (!next.fields.some((f) => f.id === c.id) || next.records.some((r) => r.values[c.id] !== undefined))
        return bad('This field is unavailable or still in use.');
      next.fields = next.fields.filter((f) => f.id !== c.id);
    }
  } else if (c.kind === 'numbering') {
    next.numbering = c.data;
  } else {
    const p = c.patch;
    if (p.nodeId !== null && p.nodeId !== undefined && !next.nodes.some((n) => n.id === p.nodeId)) return bad('Unknown location.');
    if (p.employeeId !== undefined && c.users.length > 1) return bad('Only one employee may use an ID.');
    for (const userId of c.users) {
      if (!ctx.canManage(userId)) return forbidden();
      const record: ExtraDetails = next.records.find((r) => r.userId === userId) ?? { userId, nodeId: null, values: {} };
      if (!next.records.includes(record)) next.records.push(record);
      if (p.nodeId !== undefined) record.nodeId = p.nodeId;
      for (const [id, v] of Object.entries(p.values ?? {})) {
        const f = next.fields.find((field) => field.id === id);
        if (!f || (v !== null && !validValue(f, v))) return bad('Check the custom field values.');
        if (v === null) delete record.values[id];
        else record.values[id] = v;
      }
      if (p.employeeId !== undefined) {
        if (!p.employeeId) delete record.employeeId;
        else record.employeeId = p.employeeId;
      }
      if (p.generate && !record.employeeId && next.numbering) {
        do {
          if (next.numbering.next >= 999999999) return bad('Choose a new numbering sequence.');
          record.employeeId = numberPreview(next.numbering);
          next.numbering.next++;
        } while (next.records.some((r) => r !== record && r.employeeId?.toUpperCase() === record.employeeId?.toUpperCase()));
      }
      if (
        record.employeeId &&
        next.records.some((r) => r !== record && r.employeeId?.toUpperCase() === record.employeeId?.toUpperCase())
      )
        return bad('Employee ID already in use.');
    }
  }
  return next;
}
