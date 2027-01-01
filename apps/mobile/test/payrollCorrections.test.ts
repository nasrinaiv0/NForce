import { describe, expect, it } from 'vitest';
import {
  confirmedCorrection,
  correctionArgs,
  parseCorrectionDelta,
  readCorrectionQueue,
  readCorrectionReview,
  type CorrectionCase,
  type CorrectionItem,
} from '@/data/payrollCorrections';

const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const viewer = { organizationId: id(1), actor: id(4) };
const maker = { ...viewer, actor: id(3) };
const employee = id(2);
const item: CorrectionItem = {
  period: '2026-02-01',
  revision: 1,
  itemIndex: 1,
  payDate: '2026-02-15',
  day: '2026-02-02',
  code: 'REG',
  paid: true,
  filed: true,
  later: true,
  monthReport: true,
  settled: false,
  released: true,
  dispute: false,
  deltaCents: 12001,
};
const item2: CorrectionItem = {
  ...item,
  day: '2026-02-17',
  period: '2026-02-16',
  payDate: '2026-02-28',
  later: false,
  deltaCents: -200,
};
const plan = { reason: 'retroactive', filing: 'multiple', items: [item, item2] } as const;
const opened = {
  operation: 'open',
  actor: maker.actor,
  at: '2026-03-02T00:00:00+00:00',
  reference: 'FILE-TEST-1',
  handoff: null,
  version: 1,
} as const;
const approved = { ...opened, operation: 'approve', actor: viewer.actor, version: 2 } as const;
const handoff = { deltas: [12000, -199], paymentRef: 'PAY-TEST-2', filingRef: 'BIR-TEST-2' };
const sent = { ...opened, operation: 'handoff', handoff, version: 3 } as const;
const pending: CorrectionCase = {
  ...plan,
  items: [item, item2],
  held: true,
  current: true,
  id: id(5),
  action: 'approve',
  events: [opened],
};
const review = {
  ...viewer,
  employeeId: employee,
  period: item.period,
  periods: [item.period, item2.period],
  fromIndex: 0,
  nextIndex: null,
  sources: [],
  cases: [pending],
};
const read = (data: unknown) => readCorrectionReview(data, viewer, employee, item.period);
const ref = 'CHECK-2026-2';
const receipt = id(9);

describe('private payroll correction cases', () => {
  it('reads exact signed PHP differences without rounding, overflow or ambiguous amounts', () => {
    for (const [raw, want] of [
      ['0', 0],
      ['-0.01', -1],
      [' 0.29 ', 29],
      ['-12.4', -1240],
      ['1000000000.00', 100000000000],
    ] as const)
      expect(parseCorrectionDelta(raw)).toBe(want);
    for (const raw of ['-0', '- 11', '0.005', '1,000', '--3', '1e3', '-1000000000.01', '', '00', '+4', '1.'])
      expect(parseCorrectionDelta(raw)).toBeNull();
  });
  it('rejects unscoped members, repeated rows, bad cursors and private fields', () => {
    const member = { employeeId: employee, name: 'Fictional', periods: 2 };
    const list = { ...viewer, after: null, more: false, employees: [member] };
    expect(readCorrectionQueue(list, viewer)).toEqual(list);
    for (const data of [
      { ...list, actor: maker.actor },
      { ...list, more: true },
      { ...list, employees: [member, member] },
      { ...list, employees: [{ ...member, employeeId: viewer.actor }] },
      { ...list, employees: [{ ...member, amount: 10 }] },
    ])
      expect(() => readCorrectionQueue(data, viewer)).toThrow();
    expect(() => readCorrectionQueue(list, viewer, id(9))).toThrow();
  });
  it('binds case and sources to the requested revision, employee, period and page', () => {
    expect(read(review)).toEqual(review);
    const { deltaCents: ignored, ...source } = item;
    expect(ignored).toBe(12001);
    expect(read({ ...review, cases: [], sources: [source] }).sources[0]).toEqual(source);
    for (const data of [
      { ...review, organizationId: id(12) },
      { ...review, employeeId: viewer.actor },
      { ...review, fromIndex: 50 },
      { ...review, periods: [item.period] },
      { ...review, period: '2026-02-16' },
      { ...review, cases: [pending, pending] },
      { ...review, sources: [source] },
      { ...review, cases: [], sources: [{ ...source, code: 'unknown' }] },
      { ...review, cases: [], sources: [{ ...source, evidence: {} }] },
      { ...review, cases: [], sources: [{ ...source, revision: 9 }] },
      ...[
        { held: false },
        { current: false },
        { action: 'handoff' },
        { items: [item, item] },
        { items: [item2] },
        { events: [{ ...opened, actor: viewer.actor }] },
        { events: [{ ...opened, actor: employee }] },
        { events: [{ ...opened, version: 0 }] },
        { events: [{ ...opened, receipt: id(7) }] },
      ].map((bad) => ({ ...review, cases: [{ ...pending, ...bad }] })),
    ])
      expect(() => read(data)).toThrow();
  });
  it('requires independent review and preserves the server version and receipt', () => {
    const args = correctionArgs(viewer, employee, { operation: 'approve', record: pending }, ref, receipt);
    expect(args).toEqual({
      p_organization_id: id(1),
      p_actor: id(4),
      p_employee_id: id(2),
      p_case_id: id(5),
      p_version: 1,
      p_operation: 'approve',
      p_reference: ref,
      p_details: {},
      p_receipt: id(9),
    });
    expect(() => correctionArgs(maker, employee, { operation: 'approve', record: pending }, ref, receipt)).toThrow();
    expect(() => correctionArgs(viewer, employee, { operation: 'reconcile', record: pending }, ref, receipt)).toThrow();
    const response = { ...viewer, employeeId: employee, caseId: id(5), operation: 'approve', version: 2, held: true };
    expect(confirmedCorrection(response, args)).toEqual(response);
    for (const changed of [
      { version: 3 },
      { held: false },
      { employeeId: id(7) },
      { actor: maker.actor },
      { caseId: id(6) },
      { operation: 'reconcile' },
      { released: true },
    ])
      expect(() => confirmedCorrection({ ...response, ...changed }, args)).toThrow();
  });
  it('sends a bounded proposal without tax, settlement or status inputs', () => {
    const details = { ...plan, items: [item, item2] };
    const open = (value: typeof details, reference = ref) =>
      correctionArgs(maker, employee, { operation: 'open', details: value }, reference, receipt);
    expect(open(details)).toMatchObject({ p_case_id: null, p_version: 0, p_details: details });
    for (const bad of [
      { net: 5 },
      { items: [] },
      { items: [item, item] },
      { items: Array.from({ length: 21 }, (_, i) => ({ ...item, itemIndex: i })) },
      { items: [{ ...item, deltaCents: 1.1 }] },
      { items: [{ ...item, deltaCents: 0 }] },
      { reason: 'filing' },
      { filing: 'tax_paid' },
    ])
      expect(() => open({ ...details, ...bad } as typeof details)).toThrow();
    for (const bad of ['short', 'private@email.invalid', '123456789', 'TEST-REF\n', 'x'.repeat(65)])
      expect(() => open(details, bad)).toThrow();
    expect(
      correctionArgs(
        maker,
        employee,
        { operation: 'open', details: { reason: 'filing', filing: 'bir', items: [{ ...item, deltaCents: 0 }] } },
        ref,
        receipt,
      ).p_details,
    ).toMatchObject({ reason: 'filing' });
  });
  it('prevents mismatched line evidence and self-checked history from becoming a match', () => {
    const record = { ...pending, action: 'handoff', events: [opened, approved] } as const;
    const submit = (details: typeof handoff) =>
      correctionArgs(
        maker,
        employee,
        { operation: 'handoff', record: { ...record, events: [opened, approved] }, details },
        ref,
        receipt,
      );
    expect(submit(handoff).p_details).toEqual(handoff);
    for (const bad of [{ deltas: [1] }, { deltas: [100, 0.1] }, { paymentRef: handoff.filingRef }, { filingRef: '' }, { tax: 1 }])
      expect(() => submit({ ...handoff, ...bad })).toThrow();
    const mismatched = { ...pending, action: 'return', events: [opened, approved, sent] } as const;
    expect(read({ ...review, cases: [mismatched] }).cases[0]?.action).toBe('return');
    const matched = { ...sent, handoff: { ...handoff, deltas: [12001, -200] } };
    expect(
      read({ ...review, cases: [{ ...pending, action: 'reconcile', events: [opened, approved, matched] }] }).cases[0]?.action,
    ).toBe('reconcile');
    for (const bad of [
      { ...mismatched, action: 'reconcile' },
      { ...mismatched, events: [opened, { ...approved, actor: maker.actor }, sent] },
      { ...mismatched, events: [opened, approved, { ...sent, actor: viewer.actor }] },
      { ...mismatched, action: null, events: [opened, approved, sent, { ...approved, version: 4, operation: 'reconcile' }] },
    ])
      expect(() => read({ ...review, cases: [bad] })).toThrow();
  });
});

describe('fictional payroll review', () => {
  it('checks the same employee and multiple periods through approval, discrepancy, and reconciliation', async () => {
    const { sampleCorrections } = await import('@/data/demoCorrections');
    const demo = sampleCorrections();
    const subject = demo.queue(demo.maker).employees[0]!.employeeId;
    const first = demo.read(demo.maker, subject, null);
    const second = demo.read(demo.maker, subject, first.periods[1]!);
    const details = {
      reason: 'retroactive',
      filing: 'multiple',
      items: [
        { ...first.sources[0]!, deltaCents: 1555 },
        { ...second.sources[0]!, deltaCents: -1500 },
      ],
    };
    const start = correctionArgs(demo.maker, subject, { operation: 'open', details }, ref, id(20));
    expect(() => demo.record({ ...start, p_employee_id: id(100) })).toThrow();
    const opened = demo.record(start);
    expect(demo.record(start)).toEqual(opened);
    expect(() => demo.record({ ...start, p_reference: 'CHANGED-REF' })).toThrow();
    expect(() => demo.record({ ...start, p_receipt: id(26) })).toThrow();
    const ready = (who: typeof demo.maker) => demo.read(who, subject, second.period).cases[0]!;
    expect(ready(demo.maker).action).toBeNull();
    const approved = correctionArgs(demo.reviewer, subject, { operation: 'approve', record: ready(demo.reviewer) }, ref, id(21));
    expect(demo.record(approved).held).toBe(true);
    expect(() => demo.record({ ...approved, p_receipt: id(222) })).toThrow();
    demo.record(
      correctionArgs(demo.maker, subject, { operation: 'handoff', record: ready(demo.maker), details: handoff }, ref, id(22)),
    );
    expect(ready(demo.reviewer).action).toBe('return');
    demo.record(correctionArgs(demo.reviewer, subject, { operation: 'return', record: ready(demo.reviewer) }, ref, id(23)));
    demo.record(
      correctionArgs(
        demo.maker,
        subject,
        { operation: 'handoff', record: ready(demo.maker), details: { ...handoff, deltas: [1555, -1500] } },
        ref,
        id(24),
      ),
    );
    expect(ready(demo.reviewer).action).toBe('reconcile');
    demo.record(correctionArgs(demo.reviewer, subject, { operation: 'reconcile', record: ready(demo.reviewer) }, ref, id(25)));
    expect(ready(demo.maker)).toMatchObject({ held: true, action: null });
    expect(ready(demo.reviewer).events).toHaveLength(6);
    expect(demo.read(demo.reviewer, subject, first.period).cases).toHaveLength(1);
  });
});
