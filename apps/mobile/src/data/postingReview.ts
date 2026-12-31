import { addDays, isDateKey, isoWeekday, type DateKey } from '@nforce/core';
import { z } from 'zod';
import { ApiError } from './types';

const price = z.int().min(0).max(100_000_000_000);
const item = z.strictObject({
  id: z.guid(),
  userId: z.guid(),
  name: z.string(),
  period: z
    .string()
    .refine(isDateKey)
    .transform((v) => v as DateKey),
  kind: z.enum(['week', 'period']),
  state: z.enum(['ready', 'posted', 'correction', 'pending', 'replaced', 'hold']),
  action: z.enum(['post', 'propose', 'replace']).nullable(),
  itemIndex: z.int().min(0).max(9999).nullable(),
  code: z.enum(['commission', 'taxable_allowance', 'other_taxable']).nullable(),
  originalCents: price.nullable(),
  replacementCents: price.nullable(),
  reference: z.string().min(8).max(250).nullable(),
});
export type PostingItem = z.infer<typeof item>;
export type PostingAction = 'post' | 'propose' | 'replace' | 'decline';
export type PostingScope = { organizationId: string; userId: string; period: DateKey };
const denied = (): never => {
  throw new ApiError('forbidden', 'Posting review unavailable.');
};

export function readPostings(raw: unknown, viewer: PostingScope): PostingItem[] {
  const result = z.array(item).safeParse(raw);
  if (!result.success || isoWeekday(viewer.period) !== 1 || new Set(result.data.map((x) => x.id)).size !== result.data.length)
    return denied();
  for (const r of result.data) {
    if (
      r.userId === viewer.userId ||
      r.period < viewer.period ||
      r.period > addDays(viewer.period, 6) ||
      (r.kind === 'week' && isoWeekday(r.period) !== 1) ||
      (r.action && { post: 'ready', propose: 'correction', replace: 'pending' }[r.action] !== r.state)
    )
      return denied();
    if (['correction', 'pending'].includes(r.state)) {
      if (
        r.kind !== 'week' ||
        r.itemIndex === null ||
        r.originalCents === null ||
        r.code === null ||
        (r.state === 'correction' && (r.replacementCents !== null || r.reference !== null)) ||
        (r.state === 'pending' && (!r.reference || r.replacementCents === null || r.originalCents === r.replacementCents))
      )
        return denied();
    } else if (
      r.state !== 'hold' &&
      [r.reference, r.originalCents, r.replacementCents, r.itemIndex, r.code].some((x) => x !== null)
    )
      return denied();
  }
  return result.data;
}

// Keep edits in centavos. Reject trailing decimals, exponent notation,
// negative values, ambiguous separators and silent rounding.
export function parsePhpInput(input: string): number | null {
  const m = /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const amount = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return price.safeParse(amount).success ? amount : null;
}
export function postingArgs(v: PostingScope, r: PostingItem, op: PostingAction, reference: string, amount: string, key: string) {
  readPostings([r], v);
  const ref = reference.trim();
  const cents = op === 'propose' ? parsePhpInput(amount) : null;
  if (
    (op === 'decline' ? 'replace' : op) !== r.action ||
    ref.length < 8 ||
    ref.length > 250 ||
    (op === 'propose' && (cents === null || cents === r.originalCents)) ||
    key.trim().length < 8 ||
    key.length > 128
  )
    return denied();
  return {
    p_organization_id: v.organizationId,
    p_actor: v.userId,
    p_attestation_id: r.id,
    p_operation: op,
    p_item_index: r.itemIndex,
    p_cents: cents,
    p_reference: ref,
    p_receipt: key,
  };
}
export function confirmedPosting(value: unknown, op: PostingAction) {
  const result = z
    .strictObject({ id: z.guid(), operation: z.literal(op), revision: z.literal(op === 'replace' ? 2 : 1) })
    .safeParse(value);
  if (!result.success) throw new ApiError('server_error', 'Refresh to verify the posting.');
  return result.data;
}
