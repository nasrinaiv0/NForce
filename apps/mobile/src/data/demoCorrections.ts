import {
  confirmedCorrection,
  correctionAction,
  correctionArgs,
  readCorrectionQueue,
  readCorrectionReview,
  sourceKey,
  type CorrectionCase,
  type CorrectionViewer,
  type CorrectionSource,
  type CorrectionPlan,
} from './payrollCorrections';

const id = (n: number) => 'f112a001-0000-4000-8000-' + String(n).padStart(12, '0');
const organizationId = id(1),
  employeeId = id(2);
const maker = { organizationId, actor: id(3) },
  reviewer = { organizationId, actor: id(4) };
const periods = ['2026-02-01', '2026-02-16'];
const sources: CorrectionSource[] = periods.flatMap((period, i) =>
  ['REG', 'paid_leave', 'REG_OT'].map((code, itemIndex) => ({
    period,
    revision: 1,
    itemIndex,
    code,
    payDate: i === 0 ? '2026-02-15' : '2026-02-28',
    day: i === 0 ? '2026-02-05' : '2026-02-19',
    paid: true,
    filed: i === 0,
    later: i === 0,
    monthReport: false,
    settled: false,
    released: true,
    dispute: itemIndex === 2,
  })),
);
type Args = ReturnType<typeof correctionArgs>;
const check = (v: CorrectionViewer, subject: string) => {
  if (v.organizationId !== organizationId || ![maker.actor, reviewer.actor].includes(v.actor) || subject !== employeeId)
    throw Error('No sample record.');
};
/** One isolated, in-memory exercise. No network, storage, or connection to payslips. */
export function sampleCorrections() {
  let records: CorrectionCase[] = [];
  const receipts = new Map<string, { body: string; ack: ReturnType<typeof confirmedCorrection> }>();
  function queue(v: CorrectionViewer) {
    check(v, employeeId);
    return readCorrectionQueue(
      { ...v, after: null, more: false, employees: [{ employeeId, name: 'Alex Mercado', periods: periods.length }] },
      v,
    );
  }
  function read(v: CorrectionViewer, subject: string, requested: string | null) {
    check(v, subject);
    const period = requested ?? periods[0]!;
    const cases = records
      .filter((r) => r.items.some((x) => x.period === period))
      .map((r) => ({ ...r, action: correctionAction(r, v.actor) }));
    const claimed = new Set(cases.flatMap((r) => r.items.map(sourceKey)));
    return readCorrectionReview(
      {
        ...v,
        employeeId,
        periods,
        period,
        fromIndex: 0,
        nextIndex: null,
        sources: sources.filter((x) => x.period === period && !claimed.has(sourceKey(x))),
        cases,
      },
      v,
      subject,
      requested,
    );
  }
  function record(a: Args) {
    const v = { organizationId: a.p_organization_id, actor: a.p_actor };
    check(v, a.p_employee_id);
    const body = JSON.stringify(a);
    const previous = receipts.get(a.p_receipt);
    if (previous) {
      if (previous.body !== body) throw Error('Duplicate receipt.');
      return previous.ack;
    }
    const op = a.p_operation;
    const base = records.find((x) => x.id === a.p_case_id);
    const current = base ? { ...base, action: correctionAction(base, v.actor) } : undefined;
    if (op !== 'open' && !current) throw Error('No case.');
    const canonical = correctionArgs(
      v,
      employeeId,
      op === 'open'
        ? { operation: op, details: a.p_details }
        : op === 'handoff'
          ? { operation: op, record: current!, details: a.p_details }
          : { operation: op, record: current! },
      a.p_reference,
      a.p_receipt,
    );
    if (JSON.stringify(canonical) !== body) throw Error('Stale case.');
    const next: CorrectionCase = current ?? {
      ...(a.p_details as CorrectionPlan),
      id: id(100 + records.length),
      current: true,
      held: true,
      events: [],
      action: null,
    };
    if (!current)
      for (const line of next.items) {
        const source = read(v, employeeId, line.period).sources.find((s) => sourceKey(s) === sourceKey(line));
        if (!source || JSON.stringify({ ...source, deltaCents: line.deltaCents }) !== JSON.stringify(line))
          throw Error('Unavailable source.');
      }
    next.events = [
      ...next.events,
      {
        actor: v.actor,
        reference: a.p_reference,
        operation: op,
        at: new Date().toISOString(),
        version: a.p_version + 1,
        handoff: 'deltas' in a.p_details ? (a.p_details as NonNullable<CorrectionCase['events'][number]['handoff']>) : null,
      },
    ];
    next.action = correctionAction(next, v.actor);
    const ack = confirmedCorrection(
      { ...v, employeeId, caseId: next.id, operation: op, version: next.events.length, held: true },
      a,
    );
    records = [next, ...records.filter((r) => r.id !== next.id)];
    receipts.set(a.p_receipt, { body, ack });
    return ack;
  }
  return { maker, reviewer, queue, read, record };
}
