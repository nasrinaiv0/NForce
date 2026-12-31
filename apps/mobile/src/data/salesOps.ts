import { daysBetween, isDateKey, type DateKey } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

const id = z.string().min(1),
  revision = z.int().nonnegative(),
  minor = z.int().nonnegative(),
  pct = z.int().min(0).max(10000);
const date = z
  .string()
  .refine(isDateKey)
  .transform((s) => s as DateKey);
const entry = { id, version: revision };
const terms = {
  name: z.string().trim().min(2).max(80),
  userId: id.nullable(),
  from: date,
  to: date,
  quotaMinor: z.int().positive(),
  rateBps: pct,
};
const windowOk = (x: { from: DateKey; to: DateKey }) =>
  x.from >= '1900-01-01' && x.from <= x.to && daysBetween(x.from, x.to) < 366;
const plan = z.strictObject({ ...entry, ...terms }).refine(windowOk);
const account = z.strictObject({ ...entry, name: z.string(), planId: id.nullable() });
const member = z.strictObject({ ...entry, name: z.string(), limited: z.boolean(), enabled: z.boolean() });
const reason = z.string().trim().min(8).max(500);
const credit = z.strictObject({
  id,
  planId: id,
  dealName: z.string().nullable(),
  planName: z.string(),
  planVersion: z.int().positive(),
  userId: id,
  rep: z.string(),
  baseMinor: minor,
  rateBps: pct,
  creditMinor: minor,
  date,
  reversed: z.boolean(),
  reason: reason.nullable(),
});
const cmd = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('plan'), ...entry, id: id.nullable(), ...terms }),
  z.strictObject({ action: z.literal('scope'), ...entry, limited: z.boolean() }),
  z.strictObject({ action: z.literal('account'), ...entry, planId: id.nullable(), planVersion: z.int().positive().nullable() }),
  z.strictObject({ action: z.literal('reverse'), id, reason }),
]);
const workspace = z.strictObject({
  organizationId: id,
  userId: id,
  manage: z.boolean(),
  limited: z.boolean(),
  plans: z.array(plan),
  accounts: z.array(account),
  members: z.array(member),
  credits: z.array(credit),
});
export type SalesWorkspace = z.infer<typeof workspace>;
export type SalesPlan = z.infer<typeof plan>;
export type SalesMember = z.infer<typeof member>;
export type SalesAccount = z.infer<typeof account>;
export type SalesCredit = z.infer<typeof credit>;
export type SalesCommand = z.infer<typeof cmd>;
export type SalesApi = {
  salesWorkspace(): Promise<SalesWorkspace>;
  salesChange(input: SalesCommand, receipt: string): Promise<string>;
};

// Apply integer basis points to centavos, then round once at half a centavo.
export function commissionMinor(base: number, bps: number) {
  if (!minor.safeParse(base).success || !pct.safeParse(bps).success) throw new ApiError('invalid', 'Invalid sale or rate.');
  return Number((BigInt(base) * BigInt(bps) + BigInt(5000)) / BigInt(10000));
}
export function salesInput(input: unknown, receipt: string): SalesCommand {
  const result = cmd.safeParse(input);
  if (!result.success || typeof receipt !== 'string' || receipt.trim().length < 8 || receipt.trim().length > 128)
    throw new ApiError('invalid', 'Check the territory and values.');
  const c = result.data;
  if (
    (c.action === 'plan' && (!windowOk(c) || (c.id === null) !== (c.version === 0))) ||
    (c.action === 'account' && (c.planId === null) !== (c.planVersion === null))
  )
    throw new ApiError('invalid', 'Check the period or refresh the selected territory.');
  return c;
}
const duplicate = (rows: readonly { id: string }[]) => new Set(rows.map((r) => r.id)).size !== rows.length;
export function readSales(raw: unknown, org: string, actor: string): SalesWorkspace {
  const deny = (): never => {
    throw new ApiError('forbidden', 'Sales workspace unavailable.');
  };
  const parsed = workspace.safeParse(raw);
  if (!parsed.success) return deny();
  const s = parsed.data,
    ids = new Set(s.plans.map((p) => p.id));
  if (
    s.organizationId !== org ||
    s.userId !== actor ||
    (s.manage && s.limited) ||
    [s.members, s.plans, s.accounts, s.credits].some(duplicate) ||
    s.plans.some((p) => p.version < 1) ||
    s.accounts.some((a) => a.planId && !ids.has(a.planId)) ||
    s.credits.some((c) => commissionMinor(c.baseMinor, c.rateBps) !== c.creditMinor || (!c.reversed && c.reason)) ||
    (!s.manage &&
      (s.members.length ||
        s.plans.some((p) => p.userId !== actor) ||
        s.accounts.some((a) => !a.planId) ||
        s.credits.some((c) => c.userId !== actor || c.reason !== null)))
  )
    return deny();
  return s;
}
export function decimalMinor(raw: string) {
  const [whole, fraction = ''] = raw.trim().split('.');
  const result = Number(whole + fraction.padEnd(2, '0'));
  return /^\d+(?:\.\d{1,2})?$/.test(raw.trim()) && Number.isSafeInteger(result) ? result : NaN;
}
export const decimalText = (minor: number) => String(Math.floor(minor / 100)) + '.' + String(minor % 100).padStart(2, '0');
export function quotaProgress(plan: SalesPlan, credits: SalesCredit[]) {
  const total = credits
    .filter((c) => c.planId === plan.id && c.userId === plan.userId && !c.reversed && c.date >= plan.from && c.date <= plan.to)
    .reduce((n, c) => n + BigInt(c.baseMinor), BigInt(0));
  const quota = BigInt(plan.quotaMinor);
  const rate = (total * BigInt(10000) + quota / BigInt(2)) / quota;
  return (rate / BigInt(100)).toString() + '.' + (rate % BigInt(100)).toString().padStart(2, '0') + '%';
}
