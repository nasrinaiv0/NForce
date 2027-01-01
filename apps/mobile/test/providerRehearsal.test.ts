import { describe, it, expect } from 'vitest';
import {
  demoProviderReview,
  parseProviderReview,
  providerReviewArgs,
  confirmProviderReview,
} from '../src/data/providerRehearsal';

describe('payroll-only synthetic test review', () => {
  it('verifies each channel, status, totals and actor and refuses real execution', () => {
    const demo = demoProviderReview(),
      request = demo.viewer('maker');
    const result = demo.board(request);
    expect(parseProviderReview(result, request)).toEqual(result);
    const first = result.channels[0]!;
    for (const patch of [
      { external: true },
      { environment: 'live' },
      { actor: demo.viewer('reviewer').actor },
      { month: '2026-01-01' },
      { organizationId: request.actor },
      { channels: result.channels.slice(1) },
      { channels: result.channels.map(() => first) },
      ...[
        { records: -1 },
        { canApprove: true },
        { working: 10 },
        { total: 500 },
        { total: '001' },
        { state: 'matched' },
        { version: null },
        { route: 'private' },
      ].map((x) => ({ channels: [{ ...first, ...x }, ...result.channels.slice(1)] })),
    ])
      expect(() => parseProviderReview({ ...result, ...patch }, request)).toThrow();
    expect(() => providerReviewArgs(request, first, 'approve')).toThrow();
    expect(() => providerReviewArgs({ ...request, month: '2026-12-01' }, first, 'prepare')).toThrow();
  });
  it('requires another reviewer, rejects stale approvals, and explicitly recovers an uncertain transaction', () => {
    const demo = demoProviderReview(),
      maker = demo.viewer('maker'),
      other = demo.viewer('reviewer');
    const bank = demo.board(maker).channels[0]!;
    expect(providerReviewArgs(maker, bank, 'prepare')).toMatchObject({
      p_actor: maker.actor,
      p_month: '2026-02-01',
      p_channel: 'bank',
      p_op: 'prepare',
      p_version: bank.version,
    });
    const prepared = demo.apply(maker, bank, 'prepare');
    expect(prepared.canApprove).toBe(false);
    expect(() => demo.apply(maker, bank, 'prepare')).toThrow();
    expect(() => demo.apply(maker, prepared, 'approve')).toThrow();
    const pending = demo.board(other).channels[0]!;
    expect(pending.canApprove).toBe(true);
    const queued = demo.apply(other, pending, 'approve');
    expect(() => confirmProviderReview({ ...queued, total: '99999' }, pending, 'approve')).toThrow();
    expect(queued.state).toBe('queued');
    expect(demo.step(other, queued).state).toBe('recovery');
    expect(() => demo.step(other, queued)).toThrow();
    const done = demo.step(other, demo.board(other).channels[0]!);
    expect(done.matched).toBe(done.records);
    expect(() => demo.step(other, done)).toThrow();
  });
  it('keeps successful tests while a remaining filing retries and the ledger checks balance', () => {
    const demo = demoProviderReview(),
      maker = demo.viewer('maker'),
      reviewer = demo.viewer('reviewer');
    for (const i of [1, 2]) {
      demo.apply(maker, demo.board(maker).channels[i]!, 'prepare');
      const queued = demo.apply(reviewer, demo.board(reviewer).channels[i]!, 'approve');
      const next = demo.step(reviewer, queued);
      if (i === 1) {
        expect(next).toMatchObject({ records: 4, retry: 1, matched: 3 });
        expect(demo.step(reviewer, next)).toMatchObject({ state: 'matched', matched: 4 });
      } else expect(next).toMatchObject({ state: 'matched', matched: 1 });
    }
  });
});
