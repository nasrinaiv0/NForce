import { describe, it, expect } from 'vitest';
import {
  parsePhpInput,
  readPostings,
  postingArgs,
  confirmedPosting,
  type PostingScope,
  type PostingItem,
} from '@/data/postingReview';

const v: PostingScope = {
  period: '2026-01-12',
  userId: '00000000-0000-4000-8000-000000000007',
  organizationId: '00000000-0000-4000-8000-000000000001',
};
const row: PostingItem = {
  id: '00000000-0000-4000-8000-000000000003',
  userId: '00000000-0000-4000-8000-000000000002',
  name: 'Test',
  period: v.period,
  kind: 'week',
  action: 'propose',
  state: 'correction',
  itemIndex: 3,
  code: 'commission',
  originalCents: 10000,
  replacementCents: null,
  reference: null,
};
describe('controlled payroll entries', () => {
  it('reads integer centavos without floating point changes or silent rounding', () => {
    for (const [s, cents] of [
      ['0', 0],
      ['1.1', 110],
      ['0.29', 29],
      [' 1.01 ', 101],
      ['1000000000.00', 100000000000],
    ] as const)
      expect(parsePhpInput(s)).toBe(cents);
    for (const s of ['1.005', '12.', '-1', '+1', '1e2', '1000000000.01', '', '00.1', '1,200.00', 'NaN'])
      expect(parsePhpInput(s)).toBeNull();
  });
  it('sends one new amount only for proposing a different value on an authorized dispute', () => {
    const args = postingArgs(v, row, 'propose', ' approved source ', '24.29', 'posting-001');
    expect(args).toEqual({
      p_actor: v.userId,
      p_organization_id: v.organizationId,
      p_attestation_id: row.id,
      p_operation: 'propose',
      p_item_index: 3,
      p_cents: 2429,
      p_reference: 'approved source',
      p_receipt: 'posting-001',
    });
    expect(() => postingArgs(v, row, 'propose', 'approved source', '100', 'posting-002')).toThrow();
    expect(() => postingArgs(v, row, 'replace', 'approved source', '200', 'posting-003')).toThrow();
    const pending = { ...row, state: 'pending', action: 'replace', replacementCents: 2429, reference: 'my review' } as const;
    for (const op of ['replace', 'decline'] as const)
      expect(postingArgs(v, pending, op, 'new decision', '999', 'posting-004').p_cents).toBeNull();
    expect(() => confirmedPosting({ id: row.id, operation: 'replace', revision: 1 }, 'replace')).toThrow();
    expect(confirmedPosting({ id: row.id, operation: 'replace', revision: 2 }, 'replace')).toMatchObject({ revision: 2 });
  });
  it('refuses unsupported items, out-of-scope results, self review and raw evidence', () => {
    for (const data of [
      [row, row],
      [{ ...row, userId: v.userId }],
      [{ ...row, period: '2026-01-21' }],
      [{ ...row, code: 'hourly_rate' }],
      [{ ...row, originalCents: null }],
      [{ ...row, action: 'post' }],
      [{ ...row, kind: 'period' }],
      [{ ...row, payload: {} }],
    ])
      expect(() => readPostings(data, v)).toThrow();
  });
});
