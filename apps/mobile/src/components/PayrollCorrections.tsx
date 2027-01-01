import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { formatPhpCents, formatPayslipInstant } from '@/data/accountingReview';
import { sampleCorrections } from '@/data/demoCorrections';
import {
  agencies,
  confirmedCorrection,
  correctionArgs,
  parseCorrectionDelta,
  readCorrectionQueue,
  readCorrectionReview,
  reasons,
  sourceKey,
  type CorrectionCase,
  type CorrectionCommand,
  type CorrectionOp,
  type CorrectionPlan,
  type CorrectionSource,
  type CorrectionViewer,
} from '@/data/payrollCorrections';
import { keys, newIdempotencyKey } from '@/data/queries';
import { supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { useCopy, type Copy } from '@/i18n/copy';
import { activeWorkspace, backendStore } from '@/state/backend';
import { preferencesStore, usePreference } from '@/state/preferences';
import { demoProviderReview } from '@/data/providerRehearsal';
import { ProviderRehearsal } from './ProviderRehearsal';
import { PayrollReadiness } from './PayrollReadiness';
import { Button } from './Button';
import { DeskSelect, Mark } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskField, DeskTabs, Notice, RecordPanel } from './Workspace';

type Sample = ReturnType<typeof sampleCorrections>;
type Context = { v: CorrectionViewer; demo?: Sample };
const current = ({ v, demo }: Context) => {
  const p = preferencesStore.get(),
    s = backendStore.get(),
    w = activeWorkspace(s);
  return demo
    ? p.backend === 'demo' && p.persona === 'payroll'
    : p.backend === 'live' &&
        s.auth === 'signed_in' &&
        !s.recovery &&
        s.userId === v.actor &&
        w?.organizationId === v.organizationId &&
        w.role === 'payroll';
};
const queryScope = ({ v, demo }: Context) => [...keys.all, 'corrections', demo ? 'demo' : 'live', v.organizationId, v.actor];
const title = (l: Copy) => l('Payroll review', 'Revisión de nómina', 'Pagsusuri ng payroll');
const unavailable = (l: Copy) =>
  l(
    'Access or evidence could not be verified. Refresh to check again.',
    'No se pudo verificar el acceso o la evidencia. Actualiza los datos.',
    'Hindi matiyak ang access o katibayan. I-refresh para tingnan muli.',
  );
const amount = (n: number) => (n < 0 ? '−' : '') + formatPhpCents(String(Math.abs(n)));
const names = (l: Copy) => ({
  open: l('Submit for review', 'Enviar a revisión', 'Ipadala sa pagsusuri'),
  approve: l('Approve proposal', 'Aprobar propuesta', 'Aprubahan ang panukala'),
  decline: l('Decline', 'Rechazar', 'Tanggihan'),
  handoff: l('Record workpapers', 'Registrar documentos', 'Itala ang mga dokumento'),
  return: l('Return to preparer', 'Devolver a quien preparó', 'Ibalik sa naghanda'),
  reconcile: l('Confirm match', 'Confirmar coincidencia', 'Kumpirmahin ang pagtutugma'),
  regular: l('Ordinary pay', 'Pago ordinario', 'Karaniwang sahod'),
  retroactive: l('Retroactive adjustment', 'Ajuste retroactivo', 'Pagwawasto ng dating sahod'),
  filing: l('Filing only', 'Solo declaración', 'Pag-file lang'),
  review: l('Needs review', 'Requiere revisión', 'Kailangang suriin'),
  bir: 'BIR',
  sss: 'SSS',
  philhealth: 'PhilHealth',
  pagibig: 'Pag-IBIG',
  '2316': 'BIR 2316',
  multiple: l('Multiple filings', 'Varias declaraciones', 'Ilang pag-file'),
});
const phases = (l: Copy) => ({
  open: l('Awaiting review', 'Pendiente de revisión', 'Para sa pagsusuri'),
  approve: l('Approved for preparation', 'Aprobada para preparar', 'Aprubado para ihanda'),
  decline: l('Declined', 'Rechazada', 'Tinanggihan'),
  handoff: l('Workpapers received', 'Documentos recibidos', 'Natanggap ang dokumento'),
  return: l('Returned', 'Devuelta', 'Ibinalik'),
  reconcile: l('Differences matched', 'Diferencias conciliadas', 'Nagtugma ang diperensya'),
});

export function PayrollCorrections({ viewer }: { viewer?: CorrectionViewer }) {
  const l = useCopy(),
    [open, setOpen] = useState(false);
  const role = usePreference('persona'),
    backend = usePreference('backend');
  const [area, selectArea] = useState<'cases' | 'coverage' | 'tests'>('cases');
  const [example] = useState(() => (viewer ? undefined : demoProviderReview()));
  const [sample] = useState(() => (viewer ? undefined : sampleCorrections()));
  if (viewer ? !current({ v: viewer }) : backend !== 'demo' || role !== 'payroll') return null;
  const authorized = () => (viewer ? current({ v: viewer }) : !!sample && current({ v: sample.maker, demo: sample }));
  return (
    <>
      <Button title={title(l)} variant="tonal" onPress={() => setOpen(true)} style={{ alignSelf: 'flex-start' }} />
      {open && (
        <RecordPanel
          wide
          close={() => setOpen(false)}
          title={title(l)}
          subtitle={l('Private · Payroll only', 'Privado · Solo nómina', 'Pribado · Payroll lang')}
        >
          <DeskTabs
            value={area}
            onChange={selectArea}
            options={[
              { id: 'cases', label: l('Corrections', 'Correcciones', 'Pagwawasto') },
              { id: 'coverage', label: l('Rule coverage', 'Cobertura normativa', 'Saklaw ng mga tuntunin') },
              { id: 'tests', label: l('Provider tests', 'Pruebas de proveedor', 'Pagsubok ng provider') },
            ]}
          />
          {area === 'tests' ? (
            <ProviderRehearsal viewer={viewer} demo={example} authorized={authorized} />
          ) : area === 'coverage' ? (
            <PayrollReadiness viewer={viewer} authorized={authorized} />
          ) : (
            <>
              <Notice>
                {l(
                  'Review gross differences and filing changes. The correction stays on hold. This screen never pays, files or changes a payslip.',
                  'Revisa ajustes brutos y declaraciones. La corrección queda retenida. Esta pantalla no paga, presenta ni cambia recibos.',
                  'Suriin ang kabuuang diperensya at mga pagbabago sa pag-file. Naka-hold ang pagwawasto. Walang bayad, pag-file o pagbabago sa payslip dito.',
                )}
              </Notice>
              {sample ? <SampleView demo={sample} /> : viewer ? <Queue v={viewer} /> : null}
            </>
          )}
        </RecordPanel>
      )}
    </>
  );
}
function SampleView({ demo }: { demo: Sample }) {
  const l = useCopy();
  const [who, switchTo] = useState<'maker' | 'reviewer'>('maker');
  return (
    <>
      <Text variant="footnote" color="textSecondary">
        {l(
          'Fictional exercise. Switch roles to review the same case. Changes reset when leaving payroll.',
          'Ejercicio ficticio. Cambia de rol para revisar el mismo caso. Los cambios se borran al salir de nómina.',
          'Halimbawa lang. Magpalit ng tungkulin upang suriin ang parehong kaso. Mawawala ang pagbabago pag-alis sa payroll.',
        )}
      </Text>
      <DeskTabs
        value={who}
        onChange={switchTo}
        options={[
          { id: 'maker', label: l('Sample preparer', 'Preparador de ejemplo', 'Halimbawang naghanda') },
          { id: 'reviewer', label: l('Sample reviewer', 'Revisor de ejemplo', 'Halimbawang tagasuri') },
        ]}
      />
      <Queue key={who} v={demo[who]} demo={demo} />
    </>
  );
}
const accessPolicy = { gcTime: 0, staleTime: 0, refetchOnMount: 'always', retry: false, refetchInterval: 30000 } as const;
function Queue(ctx: Context) {
  const { v, demo } = ctx,
    l = useCopy();
  const [pages, go] = useState<string[]>([]),
    after = pages.at(-1) ?? null;
  const [selected, choose] = useState('');
  const q = useQuery({
    ...accessPolicy,
    queryKey: [...queryScope(ctx), 'queue', after],
    queryFn: async () => {
      if (!current(ctx)) throw Error('Unavailable');
      if (demo) return demo.queue(v);
      const { data, error } = await supabase().rpc('payroll_correction_queue', {
        p_organization_id: v.organizationId,
        p_actor: v.actor,
        p_after: after,
      });
      if (error || !current(ctx)) throw Error('Unavailable');
      return readCorrectionQueue(data, v, after);
    },
  });
  if (!current(ctx)) return null;
  if (q.isError) return <ErrorState message={unavailable(l)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingBlock />;
  const people = q.data.employees,
    person = people.find((x) => x.employeeId === selected) ?? (!selected ? people[0] : undefined);
  const move = (cursors: string[]) => {
    go(cursors);
    choose('');
  };
  return (
    <>
      <View style={s.row}>
        {people.length > 0 ? (
          <View style={s.field}>
            <DeskSelect
              label={l('Employee', 'Empleado', 'Empleyado')}
              options={people.map((x) => ({
                id: x.employeeId,
                label: x.name,
                meta: String(x.periods) + ' ' + l('periods', 'períodos', 'panahon'),
              }))}
              value={person?.employeeId ?? ''}
              onChange={choose}
            />
          </View>
        ) : (
          <Text>
            {l(
              'No posted periods are in scope.',
              'No hay períodos registrados disponibles.',
              'Walang sakop na nakatalang panahon.',
            )}
          </Text>
        )}
        {after && (
          <Button
            variant="plain"
            title={l('Previous employees', 'Empleados anteriores', 'Mga nauna')}
            onPress={() => move(pages.slice(0, -1))}
          />
        )}
        {q.data.more && (
          <Button
            variant="plain"
            title={l('Next employees', 'Más empleados', 'Mga susunod')}
            onPress={() => move([...pages, people.at(-1)!.employeeId])}
          />
        )}
      </View>
      {person && <Review key={person.employeeId} ctx={ctx} employee={person.employeeId} />}
    </>
  );
}
type Entry = { source: CorrectionSource; text: string };
function impact(l: Copy, x: CorrectionSource) {
  return (
    [
      x.paid && l('Paid', 'Pagado', 'Bayad'),
      x.filed && l('Filed', 'Declarado', 'Nai-file'),
      x.released && l('Released', 'Publicado', 'Inilabas'),
      x.later && l('Later pay', 'Pago posterior', 'Sumunod na sahod'),
      x.monthReport && l('Month closed', 'Mes cerrado', 'Nasarang buwan'),
      x.settled && l('Year settled', 'Año conciliado', 'Naayos na taon'),
      x.dispute && l('Disputed', 'Reclamado', 'May reklamo'),
    ]
      .filter(Boolean)
      .join(' · ') || '—'
  );
}
function Review({ ctx, employee }: { ctx: Context; employee: string }) {
  const { v, demo } = ctx,
    l = useCopy(),
    i = useI18n(),
    qc = useQueryClient(),
    labels = names(l),
    phase = phases(l);
  const [period, setPeriod] = useState<string | null>(null),
    [index, page] = useState(0);
  const [entries, draft] = useState<Entry[]>([]),
    [reason, why] = useState<CorrectionPlan['reason']>('regular'),
    [filing, agency] = useState<CorrectionPlan['filing']>('review');
  const [caseId, select] = useState(''),
    [ref, setRef] = useState(''),
    [payment, setPayment] = useState(''),
    [report, setReport] = useState('');
  const [deltas, edit] = useState<string[]>([]),
    [alternative, switchAction] = useState(false);
  const [last, setLast] = useState<CorrectionOp>();
  const [attempt, remember] = useState<ReturnType<typeof correctionArgs>>();
  const q = useQuery({
    ...accessPolicy,
    queryKey: [...queryScope(ctx), 'review', employee, period, index],
    queryFn: async () => {
      if (!current(ctx)) throw Error('Unavailable');
      if (demo) return demo.read(v, employee, period);
      const { data, error } = await supabase().rpc('payroll_correction_review', {
        p_organization_id: v.organizationId,
        p_actor: v.actor,
        p_employee_id: employee,
        p_period_start: period,
        p_from_index: index,
      });
      if (error || !current(ctx)) throw Error('Unavailable');
      return readCorrectionReview(data, v, employee, period, index);
    },
  });
  const clearForm = () => {
    setRef('');
    setPayment('');
    setReport('');
    edit([]);
    switchAction(false);
    remember(undefined);
  };
  const reset = () => {
    clearForm();
    select('');
    draft([]);
    why('regular');
    agency('review');
  };
  const mutation = useMutation({
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    mutationFn: async (a: ReturnType<typeof correctionArgs>) => {
      if (!current(ctx) || q.isFetching || q.isError) throw Error('Unavailable');
      if (demo) return demo.record(a);
      const { data, error } = await supabase().rpc('record_payroll_correction', a);
      if (error || !current(ctx)) throw Error('Unavailable');
      return confirmedCorrection(data, a);
    },
    onSuccess: (result) => {
      reset();
      setLast(result.operation);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryScope(ctx) }),
  });
  if (!current(ctx)) return null;
  if (q.isError) return <ErrorState message={unavailable(l)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingBlock rows={2} />;
  const caseKey = (r: CorrectionCase) => r.id + '/' + r.events.length;
  const data = q.data,
    selected = data.cases.find((x) => caseKey(x) === caseId);
  const busy = mutation.isPending;
  const key = (line: CorrectionSource) => sourceKey(line);
  const isSelected = (line: CorrectionSource) => entries.some((x) => key(x.source) === key(line));
  const toggle = (line: CorrectionSource) => {
    if (busy) return;
    const add = !isSelected(line);
    if (add && entries.length >= 20) return;
    select('');
    setLast(undefined);
    draft(add ? [...entries, { source: line, text: '' }] : entries.filter((x) => key(x.source) !== key(line)));
  };
  const navigate = (p: string, n: number) => {
    if (busy) return;
    if (caseId) {
      clearForm();
      select('');
    }
    setPeriod(p);
    page(n);
    setLast(undefined);
  };
  const pickCase = (r: CorrectionCase) => {
    if (busy || entries.length) return;
    clearForm();
    setLast(undefined);
    select(caseKey(r) === caseId ? '' : caseKey(r));
  };
  const op: CorrectionOp | null = caseId
    ? selected?.action === 'approve' && alternative
      ? 'decline'
      : selected?.action === 'reconcile' && alternative
        ? 'return'
        : (selected?.action ?? null)
    : entries.length
      ? 'open'
      : null;
  const command: CorrectionCommand | undefined =
    op === 'open'
      ? {
          operation: op,
          details: {
            reason,
            filing,
            items: entries.map((x) => ({ ...x.source, deltaCents: reason === 'filing' ? 0 : parseCorrectionDelta(x.text) })),
          },
        }
      : selected && op
        ? op === 'handoff'
          ? {
              operation: op,
              record: selected,
              details: {
                paymentRef: payment,
                filingRef: report,
                deltas: selected.items.map((_, n) => parseCorrectionDelta(deltas[n] ?? '')),
              },
            }
          : { operation: op, record: selected }
        : undefined;
  function build() {
    if (!command) return undefined;
    try {
      return correctionArgs(v, employee, command, ref, attempt?.p_receipt ?? '00000000-0000-4000-8000-000000000001');
    } catch {
      return undefined;
    }
  }
  const valid = build();
  const submit = () => {
    if (!valid || busy || q.isFetching) return;
    const args =
      attempt && JSON.stringify(valid) === JSON.stringify(attempt) ? attempt : { ...valid, p_receipt: newIdempotencyKey() };
    remember(args);
    mutation.mutate(args);
  };
  const periodLabel = l('Period start', 'Inicio del período', 'Simula ng panahon'),
    itemLabel = l('Pay item', 'Concepto', 'Item'),
    difference = l('Gross difference (PHP)', 'Diferencia bruta (PHP)', 'Diperensya (PHP)'),
    reference = l('Review reference', 'Referencia de revisión', 'Sanggunian ng pagsusuri'),
    countLabel = l('Lines', 'Líneas', 'Mga linya'),
    reasonLabel = l('Reason', 'Motivo', 'Dahilan'),
    filingLabel = l('Filing impact', 'Declaración afectada', 'Apektadong pag-file'),
    workpaper = l('Workpaper (PHP)', 'Documento (PHP)', 'Dokumento (PHP)');
  const sourceName = (x: CorrectionSource) => x.period + ' · ' + x.code + ' #' + (x.itemIndex + 1);
  const columns: GridColumn<CorrectionSource>[] = [
    {
      key: 'item',
      title: itemLabel,
      width: 180,
      render: (x) => (
        <View style={s.inline}>
          <Mark checked={isSelected(x)} />
          <Text weight="600">{x.code + ' #' + (x.itemIndex + 1)}</Text>
        </View>
      ),
    },
    {
      key: 'day',
      title: l('Work date', 'Día trabajado', 'Araw ng trabaho'),
      width: 126,
      render: (x) => <Text>{x.day ?? '—'}</Text>,
    },
    { key: 'pay', title: l('Pay date', 'Fecha de pago', 'Araw ng sahod'), width: 126, render: (x) => <Text>{x.payDate}</Text> },
    { key: 'version', title: l('Revision', 'Revisión', 'Rebisyon'), width: 90, render: (x) => <Text>{x.revision}</Text> },
    {
      key: 'impact',
      title: l('Reported status', 'Estado informado', 'Iniulat na kalagayan'),
      width: 350,
      render: (x) => <Text variant="footnote">{impact(l, x)}</Text>,
    },
  ];
  const history = selected?.events ?? [];
  const received = [...history].reverse().find((x) => x.handoff)?.handoff;
  const selectedRows: { source: CorrectionSource; expected: number | null; actual: number | undefined }[] =
    selected?.items.map((x, n) => ({ source: x, expected: x.deltaCents, actual: received?.deltas[n] })) ??
    entries.map((x) => ({
      source: x.source,
      expected: reason === 'filing' ? 0 : parseCorrectionDelta(x.text),
      actual: undefined,
    }));
  const editable = op === 'handoff' || (op === 'open' && reason !== 'filing');
  return (
    <>
      <View style={s.row}>
        <View style={s.field}>
          <DeskSelect
            value={data.period}
            label={periodLabel}
            options={data.periods.map((p) => ({ id: p, label: p }))}
            disabled={busy}
            onChange={(p) => navigate(p, 0)}
          />
        </View>
        {index > 0 && (
          <Button
            title={l('Previous lines', 'Líneas anteriores', 'Mga naunang linya')}
            variant="plain"
            onPress={() => navigate(data.period, Math.max(0, index - 50))}
          />
        )}
        {data.nextIndex !== null && (
          <Button
            title={l('More lines', 'Más líneas', 'Mga susunod na linya')}
            variant="plain"
            onPress={() => navigate(data.period, data.nextIndex!)}
          />
        )}
      </View>
      {last && <Notice>{phase[last] + ' · ' + l('Correction held', 'Corrección retenida', 'Naka-hold ang pagwawasto')}</Notice>}
      {data.cases.length > 0 && (
        <>
          <Text variant="headline">{l('Review history', 'Historial de revisiones', 'Kasaysayan ng pagsusuri')}</Text>
          <GridTable
            rows={data.cases}
            rowKey={caseKey}
            onRowPress={entries.length ? undefined : pickCase}
            rowLabel={(r) => labels[r.reason] + ' · ' + phase[r.events.at(-1)!.operation]}
            columns={[
              {
                key: 'ref',
                title: reference,
                width: 175,
                render: (r) => (
                  <Text weight="600" color={caseKey(r) === caseId ? 'primary' : 'text'}>
                    {r.events[0]?.reference}
                  </Text>
                ),
              },
              { key: 'reason', title: reasonLabel, width: 185, render: (r) => <Text>{labels[r.reason]}</Text> },
              { key: 'count', title: countLabel, width: 80, render: (r) => <Text>{r.items.length}</Text> },
              { key: 'impact', title: filingLabel, width: 154, render: (r) => <Text>{labels[r.filing]}</Text> },
              {
                key: 'status',
                title: l('Status', 'Estado', 'Kalagayan'),
                width: 208,
                render: (r) => <Text>{r.current ? phase[r.events.at(-1)!.operation] : labels.review}</Text>,
              },
              {
                key: 'action',
                title: l('Next step', 'Siguiente paso', 'Susunod'),
                width: 170,
                render: (r) => <Text color="primary">{r.action ? labels[r.action] : '—'}</Text>,
              },
            ]}
          />
        </>
      )}
      {!caseId && (
        <>
          <Text variant="headline">{l('Available pay items', 'Conceptos disponibles', 'Mga magagamit na item')}</Text>
          <Text color="textSecondary" variant="footnote">
            {l(
              'Select up to 20 lines. Switch periods to include earlier items for the same employee.',
              'Elige hasta 20 líneas. Cambia de período para incluir conceptos anteriores del mismo empleado.',
              'Pumili ng hanggang 20 linya. Magpalit ng panahon para idagdag ang dating item ng parehong empleyado.',
            )}
          </Text>
          <GridTable rows={data.sources} columns={columns} rowKey={key} onRowPress={toggle} rowLabel={sourceName} />
        </>
      )}
      {caseId && !selected && (
        <Notice error>
          {l('The case changed. Select it again.', 'El caso cambió. Selecciónalo de nuevo.', 'Nagbago ang kaso. Piliin ulit.')}
        </Notice>
      )}
      {(entries.length > 0 || caseId !== '') && (
        <View style={s.row}>
          <Text variant="headline" style={s.field}>
            {selected ? labels[selected.reason] : l('Proposed changes', 'Cambios propuestos', 'Mga mungkahing pagbabago')}
          </Text>
          <Button
            title={
              caseId
                ? l('Back to items', 'Volver a conceptos', 'Bumalik sa mga item')
                : l('Clear selection', 'Borrar selección', 'Alisin ang pagpili')
            }
            variant="plain"
            disabled={busy}
            onPress={reset}
            size="small"
          />
        </View>
      )}
      {entries.length > 0 && (
        <View style={s.row}>
          <View style={s.field}>
            <DeskSelect
              label={reasonLabel}
              value={reason}
              options={reasons.map((id) => ({ id, label: labels[id] }))}
              onChange={why}
              disabled={busy}
            />
          </View>
          <View style={s.field}>
            <DeskSelect
              label={filingLabel}
              value={filing}
              options={agencies.filter((id) => reason !== 'filing' || id !== 'review').map((id) => ({ id, label: labels[id] }))}
              onChange={agency}
              disabled={busy}
            />
          </View>
        </View>
      )}
      {selectedRows.length > 0 && (
        <GridTable
          rows={selectedRows}
          rowKey={(r) => key(r.source)}
          onRowPress={selected ? undefined : (r) => toggle(r.source)}
          rowLabel={(r) => sourceName(r.source)}
          columns={[
            { key: 'line', title: itemLabel, width: 270, render: (r) => <Text weight="600">{sourceName(r.source)}</Text> },
            {
              key: 'status',
              title: l('Reported status', 'Estado informado', 'Iniulat na kalagayan'),
              width: 255,
              render: (r) => <Text variant="footnote">{impact(l, r.source)}</Text>,
            },
            {
              key: 'delta',
              title: difference,
              width: 202,
              align: 'right',
              render: (r) => <Text tabular>{r.expected === null ? '—' : amount(r.expected)}</Text>,
            },
            {
              key: 'received',
              title: workpaper,
              width: 188,
              align: 'right',
              render: (r) => (
                <Text tabular color={r.actual !== undefined && r.expected !== r.actual ? 'danger' : 'text'}>
                  {r.actual === undefined ? '—' : amount(r.actual)}
                </Text>
              ),
            },
          ]}
        />
      )}
      {selected && (
        <GridTable
          rows={history}
          rowKey={(r) => String(r.version)}
          columns={[
            {
              key: 'at',
              title: l('Recorded · Manila', 'Fecha · Manila', 'Naitala · Maynila'),
              width: 184,
              render: (x) => <Text variant="footnote">{formatPayslipInstant(x.at, i.locale)}</Text>,
            },
            {
              key: 'actor',
              title: l('By', 'Por', 'Ni'),
              width: 130,
              render: (x) => (
                <Text>
                  {x.actor === v.actor
                    ? l('You', 'Tú', 'Ikaw')
                    : x.actor === history[0]?.actor
                      ? l('Preparer', 'Preparador', 'Naghanda')
                      : l('Reviewer', 'Revisor', 'Tagasuri')}
                </Text>
              ),
            },
            {
              key: 'op',
              title: l('Outcome', 'Resultado', 'Resulta'),
              width: 199,
              render: (x) => <Text>{phase[x.operation]}</Text>,
            },
            { key: 'ref', title: reference, width: 172, render: (x) => <Text>{x.reference}</Text> },
            {
              key: 'work',
              title: l('Payment / filing references', 'Referencias de pago y declaración', 'Mga sanggunian sa bayad at pag-file'),
              width: 258,
              render: (x) => <Text>{x.handoff ? [x.handoff.paymentRef, x.handoff.filingRef].join(' / ') : '—'}</Text>,
            },
          ]}
        />
      )}
      {selected?.action === 'return' && (
        <Notice error>
          {l(
            'At least one difference does not match. Return the workpapers for correction.',
            'Alguna diferencia no coincide. Devuelve los documentos para corregirlos.',
            'May diperensyang hindi tugma. Ibalik ang mga dokumento para itama.',
          )}
        </Notice>
      )}
      {op && (
        <>
          {(selected?.action === 'approve' || selected?.action === 'reconcile') && (
            <DeskTabs
              value={alternative ? 'alt' : 'normal'}
              onChange={(x) => switchAction(x === 'alt')}
              options={[
                { id: 'normal', label: labels[selected.action] },
                { id: 'alt', label: selected.action === 'approve' ? labels.decline : labels.return },
              ]}
            />
          )}
          {editable && (
            <>
              <Text variant="footnote" color="textSecondary">
                {l(
                  'Enter the increase or decrease per line in pesos, such as 125.00 or -20.50.',
                  'Ingresa el aumento o reducción por línea en pesos, como 125.00 o -20.50.',
                  'Ilagay ang dagdag o bawas sa bawat linya sa piso, gaya ng 125.00 o -20.50.',
                )}
              </Text>
              <View style={s.row}>
                {selectedRows.map(({ source }, n) => (
                  <View key={key(source)} style={s.field}>
                    <DeskField
                      label={(selected ? workpaper : difference) + ' · ' + sourceName(source)}
                      maxLength={16}
                      editable={!busy}
                      autoCorrect={false}
                      value={selected ? (deltas[n] ?? '') : (entries[n]?.text ?? '')}
                      onChangeText={(text) => {
                        if (selected)
                          edit((old) => {
                            const next = old.slice();
                            next[n] = text;
                            return next;
                          });
                        else draft((old) => old.map((x, j) => (j === n ? { ...x, text } : x)));
                      }}
                    />
                  </View>
                ))}
              </View>
            </>
          )}
          {op === 'open' && reason === 'filing' && filing === 'review' && (
            <Notice>
              {l('Select the filing to amend.', 'Selecciona la declaración a corregir.', 'Piliin ang pag-file na itatama.')}
            </Notice>
          )}
          <Text variant="footnote" color="textSecondary">
            {l(
              'Use reference IDs only. Start with a letter and use 8–64 letters, numbers, hyphens or underscores. Keep each workpaper reference distinct.',
              'Usa solo referencias. Empieza con una letra y utiliza de 8 a 64 letras, números, guiones o guiones bajos. Usa referencias diferentes.',
              'Mga ID lang. Magsimula sa titik, gumamit ng 8–64 na titik, numero, gitling o underscore. Magkaiba dapat ang mga sanggunian.',
            )}
          </Text>
          <View style={s.row}>
            {op === 'handoff' && (
              <>
                <View style={s.field}>
                  <DeskField
                    label={l('Payment workpaper ID', 'ID del documento de pago', 'ID ng dokumento ng bayad')}
                    value={payment}
                    onChangeText={setPayment}
                    autoCorrect={false}
                    maxLength={64}
                    editable={!busy}
                  />
                </View>
                <View style={s.field}>
                  <DeskField
                    label={l('Filing workpaper ID', 'ID del documento de declaración', 'ID ng dokumento ng pag-file')}
                    value={report}
                    onChangeText={setReport}
                    autoCorrect={false}
                    maxLength={64}
                    editable={!busy}
                  />
                </View>
              </>
            )}
            <View style={s.field}>
              <DeskField
                label={reference}
                value={ref}
                maxLength={64}
                autoCorrect={false}
                editable={!busy}
                onChangeText={setRef}
              />
            </View>
            <Button title={labels[op]} onPress={submit} disabled={!valid || q.isFetching || busy} loading={busy} />
          </View>
        </>
      )}
      {mutation.isError && (
        <Notice error>
          {l(
            'Could not confirm. Review the current record before retrying.',
            'No se pudo confirmar. Revisa el registro antes de volver a intentar.',
            'Hindi makumpirma. Suriin ang tala bago subukan muli.',
          )}
        </Notice>
      )}
    </>
  );
}
const s = StyleSheet.create({
  field: { flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 180 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
