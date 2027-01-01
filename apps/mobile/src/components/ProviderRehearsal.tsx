import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { formatPhpCents } from '@/data/accountingReview';
import {
  confirmProviderReview,
  demoProviderReview,
  parseProviderReview,
  providerReviewArgs,
  type TestAction,
  type TestChannel,
  type TestScope,
} from '@/data/providerRehearsal';
import { keys } from '@/data/queries';
import { supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { Pill } from './Display';
import { GridTable, type GridColumn } from './GridTable';
import { LoadingBlock, ErrorState } from './Screen';
import { Text } from './Text';
import { DeskTabs, Notice } from './Workspace';

type Demo = ReturnType<typeof demoProviderReview>;
type Props = { viewer?: Omit<TestScope, 'month'>; demo?: Demo; authorized: () => boolean };
export function ProviderRehearsal({ viewer, demo, authorized }: Props) {
  const l = useCopy(),
    i18n = useI18n();
  const [who, switchTo] = useState<'maker' | 'reviewer'>('maker');
  const [month, change] = useState('2026-02-01');
  const p = demo ? demo.viewer(who) : viewer ? { ...viewer, month } : null;
  if (!p || !authorized()) return null;
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Pill label={l('Test only', 'Solo prueba', 'Pagsubok lang')} tone="warning" />
        <Text color="textSecondary" variant="footnote" style={{ flex: 1 }}>
          {demo
            ? l(
                'Fictional February 2026. Switch roles to approve a test and try a lost response or a partial failure. No provider is connected.',
                'Febrero de 2026 ficticio. Cambia de rol para aprobar una prueba y simular una respuesta perdida o un fallo parcial. No hay proveedores conectados.',
                'Halimbawang Pebrero 2026. Magpalit ng tungkulin upang subukan ang pag-apruba, nawalang sagot o bahagyang pagkabigo. Walang nakakonektang provider.',
              )
            : l(
                'Only separately authorized test months can be prepared. This does not pay employees, send filings or post journals.',
                'Solo se pueden preparar meses de prueba autorizados. No se pagan salarios, envían declaraciones ni contabilizan asientos.',
                'Mga awtorisadong buwan ng pagsubok lang. Walang ibabayad, ipapasa o itatala sa ledger.',
              )}
        </Text>
      </View>
      {demo ? (
        <DeskTabs
          value={who}
          onChange={switchTo}
          options={[
            { id: 'maker', label: l('Sample preparer', 'Preparador de ejemplo', 'Halimbawang naghanda') },
            { id: 'reviewer', label: l('Sample reviewer', 'Revisor de ejemplo', 'Halimbawang tagasuri') },
          ]}
        />
      ) : (
        <DeskSelect
          label={l('Test month', 'Mes de prueba', 'Buwan ng pagsubok')}
          value={month}
          onChange={change}
          options={Array.from({ length: 10 }, (_, i) => {
            const id = '2026-' + String(i + 1).padStart(2, '0') + '-01';
            return { id, label: i18n.date(id as `${number}-${number}-${number}`, { month: 'long', year: 'numeric' }) };
          })}
        />
      )}
      <Board key={p.organizationId + '-' + p.actor + '-' + p.month} p={p} authorized={authorized} demo={demo} />
    </>
  );
}
function Board({ p, authorized, demo }: { p: TestScope; authorized: () => boolean; demo?: Demo }) {
  const l = useCopy();
  const error = l(
    'The test or your access changed. Refresh before continuing.',
    'Han cambiado el estado o tus permisos. Actualiza para continuar.',
    'Nagbago ang pagsubok o access. I-refresh bago magpatuloy.',
  );
  const q = useQuery({
    queryKey: [...keys.all, 'provider-rehearsal', demo ? 'demo' : 'live', p],
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 30000,
    refetchOnMount: 'always',
    queryFn: async () => {
      if (!authorized()) throw Error('Unavailable');
      if (demo) return demo.board(p);
      const { data, error } = await supabase().rpc('payroll_test_status', {
        p_organization_id: p.organizationId,
        p_actor: p.actor,
        p_month: p.month,
      });
      if (error || !authorized()) throw Error('Unavailable');
      return parseProviderReview(data, p);
    },
  });
  const mutation = useMutation({
    retry: false,
    gcTime: 0,
    mutationFn: async ({ row, op }: { row: TestChannel; op: TestAction | 'simulate' }) => {
      if (!authorized()) throw Error('Unavailable');
      if (op === 'simulate') {
        if (!demo) throw Error('Unavailable');
        demo.step(p, row);
      } else if (demo) demo.apply(p, row, op);
      else {
        const { data, error } = await supabase().rpc('payroll_test_review', providerReviewArgs(p, row, op));
        if (error || !authorized()) throw Error('Unavailable');
        confirmProviderReview(data, row, op);
      }
    },
    onSettled: async () => {
      if (authorized()) await q.refetch();
    },
  });
  if (!authorized()) return null;
  if (q.isError) return <ErrorState onRetry={() => void q.refetch()} message={error} />;
  if (!q.data) return <LoadingBlock />;
  const names = {
    bank: l('Bank payments', 'Pagos bancarios', 'Pagbabayad sa bangko'),
    filing: l('Agency filings', 'Declaraciones', 'Pag-file sa ahensya'),
    ledger: l('General ledger', 'Libro mayor', 'Pangkalahatang ledger'),
  };
  const states = {
    unconfigured: l('No test access', 'Sin acceso', 'Walang access'),
    held: l('On hold', 'En espera', 'Naka-hold'),
    ready: l('Ready for test', 'Lista para prueba', 'Handa na'),
    prepared: l('Awaiting review', 'Pendiente de revisión', 'Para sa pagsusuri'),
    queued: l('Queued', 'En cola', 'Nakapila'),
    working: l('In progress', 'En curso', 'Isinasagawa'),
    retry: l('Retry remaining', 'Reintento pendiente', 'Subukang muli'),
    recovery: l('Lookup needed', 'Verificar estado', 'Suriin ang katayuan'),
    blocked: l('Needs review', 'Requiere revisión', 'Kailangan ng pagsusuri'),
    matched: l('Test matched', 'Prueba conciliada', 'Tugma ang pagsubok'),
  };
  function action(row: TestChannel) {
    const op = row.canPrepare
      ? 'prepare'
      : row.canApprove
        ? 'approve'
        : demo && ['queued', 'retry', 'recovery'].includes(row.state)
          ? 'simulate'
          : null;
    const title =
      op === 'prepare'
        ? l('Prepare test', 'Preparar prueba', 'Ihanda')
        : op === 'approve'
          ? l('Approve test', 'Aprobar prueba', 'Aprubahan')
          : row.state === 'recovery'
            ? l('Look up result', 'Consultar resultado', 'Hanapin ang resulta')
            : row.state === 'retry'
              ? l('Retry remaining', 'Reintentar pendientes', 'Ulitin ang natira')
              : l('Run example', 'Ejecutar ejemplo', 'Subukan');
    return op ? (
      <Button
        variant="tonal"
        size="small"
        disabled={mutation.isPending || q.isFetching}
        title={title}
        accessibilityHint={names[row.channel]}
        onPress={() => mutation.mutate({ row, op })}
      />
    ) : (
      <Text color="textSecondary">—</Text>
    );
  }
  const columns: GridColumn<TestChannel>[] = [
    {
      key: 'service',
      title: l('Test', 'Prueba', 'Pagsubok'),
      width: 164,
      render: (r) => (
        <Text variant="subhead" weight="600">
          {names[r.channel]}
        </Text>
      ),
    },
    {
      key: 'amount',
      title: l('Control total', 'Total de control', 'Kabuuan'),
      width: 126,
      align: 'right',
      render: (r) => (
        <Text tabular variant="subhead">
          {r.total === null ? '—' : formatPhpCents(r.total)}
        </Text>
      ),
    },
    {
      key: 'matches',
      title: l('Matched', 'Conciliados', 'Tugma'),
      width: 92,
      align: 'right',
      render: (r) => (
        <Text tabular variant="subhead">
          {r.records ? r.matched + ' / ' + r.records : '—'}
        </Text>
      ),
    },
    {
      key: 'state',
      title: l('Status', 'Estado', 'Katayuan'),
      width: 174,
      render: (r) => (
        <Pill
          label={states[r.state]}
          tone={
            r.state === 'matched'
              ? 'success'
              : r.state === 'blocked'
                ? 'danger'
                : r.state === 'unconfigured'
                  ? 'neutral'
                  : 'warning'
          }
        />
      ),
    },
    { key: 'action', title: l('Next step', 'Siguiente paso', 'Susunod'), width: 165, render: action },
  ];
  return (
    <>
      {mutation.isError && <Notice error>{error}</Notice>}
      <GridTable columns={columns} rows={q.data.channels} rowKey={(r) => r.channel} />
      <Text variant="footnote" color="textSecondary">
        {l(
          'A lost response requires a lookup. Retry only items confirmed as unaccepted. A test match never confirms payment.',
          'Si falta una respuesta, consulta el estado. Solo se reintentan elementos rechazados antes de la aceptación. Una prueba nunca confirma un pago.',
          'Hanapin ang resulta kung nawala ang sagot. Ulitin lang ang tiyak na hindi natanggap. Hindi katibayan ng bayad ang pagsubok.',
        )}
      </Text>
    </>
  );
}
