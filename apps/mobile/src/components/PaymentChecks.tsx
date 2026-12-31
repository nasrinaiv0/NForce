import { useQuery } from '@tanstack/react-query';
import { View } from 'react-native';
import type { PostingScope } from '@/data/postingReview';
import { formatPhpCents } from '@/data/accountingReview';
import { keys } from '@/data/queries';
import { readReconciliation } from '@/data/reconciliation';
import { supabase } from '@/data/supabase';
import { activeWorkspace, backendStore } from '@/state/backend';
import { useCopy } from '@/i18n/copy';
import { GridTable } from './GridTable';
import { Card } from './Surface';
import { Text } from './Text';

const names = { pagibig: 'Pag-IBIG', sss: 'SSS', bir: 'BIR', philhealth: 'PhilHealth' };
const current = (v: PostingScope) => {
  const state = backendStore.get(),
    w = activeWorkspace(state);
  return (
    state.auth === 'signed_in' && state.userId === v.userId && w?.organizationId === v.organizationId && w.role === 'payroll'
  );
};
export function PaymentChecks(v: PostingScope) {
  const l = useCopy();
  const q = useQuery({
    queryKey: [...keys.all, 'payment-checks', v.userId, v.organizationId, v.period],
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: 30000,
    refetchOnMount: 'always',
    queryFn: async () => {
      if (!current(v)) throw new Error('Unavailable');
      const { data, error } = await supabase().rpc('payroll_reconciliation', {
        p_organization_id: v.organizationId,
        p_actor: v.userId,
        p_week_start: v.period,
      });
      if (!current(v) || error) throw new Error('Unavailable');
      return readReconciliation(data, v);
    },
  });
  if (!current(v) || q.isError || !q.data?.entries.length) return null;
  const title = l('Reconciliation checks', 'Controles de conciliación', 'Mga pagsusuri ng pagtutugma');
  return (
    <Card style={{ gap: 12 }}>
      <Text variant="headline" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="footnote" color="textSecondary">
        {l(
          'Current posted entries only. Net includes amounts on hold. Bank payments, filings and external ledger delivery are disconnected.',
          'Solo asientos vigentes. El neto incluye importes en espera. Pagos, declaraciones y envío al libro externo están desconectados.',
          'Mga kasalukuyang tala lang. Kasama sa neto ang nakabinbin. Walang koneksyon sa bangko, paghahain o panlabas na ledger.',
        )}
      </Text>
      <GridTable
        rows={q.data.entries}
        caption={title}
        rowKey={(r) => r.start + r.payDate}
        freezeFirst
        columns={[
          {
            key: 'start',
            title: l('Start', 'Inicio', 'Simula'),
            width: 124,
            render: (r) => (
              <Text variant="subhead" tabular>
                {r.start}
              </Text>
            ),
          },
          {
            key: 'end',
            title: l('Pay date', 'Fecha de pago', 'Petsa ng bayad'),
            width: 120,
            render: (r) => (
              <Text variant="subhead" tabular>
                {r.payDate}
              </Text>
            ),
          },
          {
            key: 'records',
            title: l('Entries', 'Asientos', 'Mga tala'),
            width: 78,
            align: 'right',
            render: (r) => <Text tabular>{r.records}</Text>,
          },
          {
            key: 'holds',
            title: l('On hold', 'En espera', 'Nakabinbin'),
            width: 81,
            align: 'right',
            render: (r) => (
              <Text tabular weight="700">
                {r.holds}
              </Text>
            ),
          },
          {
            key: 'disputes',
            title: l('Disputes', 'Reclamos', 'Reklamo'),
            width: 95,
            align: 'right',
            render: (r) => <Text tabular>{r.disputes}</Text>,
          },
          {
            key: 'corrections',
            title: l('Replacements', 'Reemplazos', 'Pinalitan'),
            width: 108,
            align: 'right',
            render: (r) => <Text tabular>{r.replacements}</Text>,
          },
          {
            key: 'net',
            title: l('Net posted', 'Neto registrado', 'Naitalang neto'),
            align: 'right',
            width: 125,
            render: (r) => <Text tabular>{formatPhpCents(r.net)}</Text>,
          },
          {
            key: 'debits',
            title: l('Debit', 'Debe', 'Debit'),
            align: 'right',
            width: 125,
            render: (r) => <Text tabular>{formatPhpCents(r.debit)}</Text>,
          },
          {
            key: 'credits',
            title: l('Credit', 'Haber', 'Kredito'),
            align: 'right',
            width: 125,
            render: (r) => <Text tabular>{formatPhpCents(r.credit)}</Text>,
          },
          {
            key: 'difference',
            title: l('Journal errors', 'Errores contables', 'Maling tala'),
            width: 120,
            align: 'right',
            render: (r) => <Text tabular>{r.differences}</Text>,
          },
        ]}
      />
      {q.data.reports.map((r) => (
        <View key={r.month} style={{ gap: 8 }}>
          <Text variant="label">
            {l('Agency report', 'Informe de agencias', 'Ulat sa mga ahensiya')} · {r.month.slice(0, 7)}
          </Text>
          {r.state !== 'reviewed' ? (
            <Text variant="footnote" color="textSecondary">
              {r.state === 'hold'
                ? l('Check the report sources.', 'Verifica el origen del informe.', 'Suriin ang mga pinagmulan ng ulat.')
                : l(
                    'No independently reviewed report.',
                    'Falta una revisión independiente.',
                    'Walang ulat na nasuri nang hiwalay.',
                  )}
            </Text>
          ) : (
            <GridTable
              rows={r.agencies}
              rowKey={(a) => a.agency}
              columns={[
                {
                  key: 'name',
                  title: l('Agency', 'Agencia', 'Ahensiya'),
                  width: 123,
                  render: (a) => <Text weight="600">{names[a.agency]}</Text>,
                },
                {
                  key: 'liability',
                  title: l('Liability', 'Obligación', 'Obligasyon'),
                  width: 129,
                  align: 'right',
                  render: (a) => <Text tabular>{formatPhpCents(a.liability)}</Text>,
                },
                {
                  key: 'reviewed',
                  title: l('Reviewed receipts', 'Recibos revisados', 'Nasuring resibo'),
                  width: 142,
                  align: 'right',
                  render: (a) => <Text tabular>{formatPhpCents(a.reviewed)}</Text>,
                },
                {
                  key: 'outstanding',
                  title: l('Outstanding', 'Pendiente', 'Natitira'),
                  width: 129,
                  align: 'right',
                  render: (a) => <Text tabular>{formatPhpCents(a.outstanding)}</Text>,
                },
                {
                  key: 'pending',
                  title: l('Awaiting review', 'Por revisar', 'Susuriin pa'),
                  width: 116,
                  align: 'right',
                  render: (a) => <Text tabular>{a.pending}</Text>,
                },
              ]}
            />
          )}
        </View>
      ))}
    </Card>
  );
}
