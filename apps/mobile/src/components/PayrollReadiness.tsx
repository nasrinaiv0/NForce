import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { api, keys } from '@/data/queries';
import { compareCalendar, readinessRange, ruleFamilies, type CalendarRow, type ReadinessReport } from '@/data/payrollReadiness';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { Pill } from './Display';
import { GridTable, type GridColumn } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskField, DeskTabs } from './Workspace';

type Rule = ReadinessReport['rules'][number];
type Props = { viewer?: { actor: string; organizationId: string }; authorized: () => boolean };
export function PayrollReadiness({ viewer, authorized }: Props) {
  const l = useCopy(),
    i18n = useI18n();
  const [view, setView] = useState<'reviews' | 'holidays'>('reviews');
  const [site, edit] = useState(viewer ? '' : 'Sample-site');
  const [month, choose] = useState(viewer ? 'all' : '12');
  const [year, select] = useState(viewer ? '2027' : '2026');
  const [submitted, submit] = useState(viewer ? '' : site);
  const params = readinessRange(site, year, month);
  const enabled = !!params && submitted === site && authorized();
  const q = useQuery({
    queryKey: [...keys.all, 'rule-readiness', viewer ?? 'example', enabled ? params : null],
    enabled,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchInterval: 30000,
    refetchOnMount: 'always',
    queryFn: async () => {
      if (!params || !authorized()) throw Error('Unavailable');
      const result = await api.payrollReadiness(params);
      if (!authorized() || (viewer && (result.organizationId !== viewer.organizationId || result.actor !== viewer.actor)))
        throw Error('Unavailable');
      return result;
    },
  });
  if (!authorized()) return null;
  return (
    <>
      <View style={s.line}>
        <View style={s.input}>
          <DeskField
            label={l('Review site code', 'Código del centro', 'Code ng lugar')}
            maxLength={64}
            autoCorrect={false}
            autoCapitalize="none"
            value={site}
            onChangeText={(v) => {
              edit(v);
              submit('');
            }}
          />
        </View>
        <View style={s.year}>
          <DeskSelect
            label={l('Year', 'Año', 'Taon')}
            value={year}
            onChange={select}
            options={['2026', '2027'].map((y) => ({ id: y, label: y }))}
          />
        </View>
        <View style={s.input}>
          <DeskSelect
            label={l('Month', 'Mes', 'Buwan')}
            value={month}
            onChange={choose}
            options={[
              { id: 'all', label: l('Full year', 'Todo el año', 'Buong taon') },
              ...Array.from({ length: 12 }, (_, i) => {
                const id = String(i + 1).padStart(2, '0');
                return { id, label: i18n.date((year + '-' + id + '-01') as `${number}-${number}-${number}`, { month: 'long' }) };
              }),
            ]}
          />
        </View>
        <Button
          title={enabled ? l('Refresh', 'Actualizar', 'I-refresh') : l('Check coverage', 'Verificar cobertura', 'Suriin')}
          size="small"
          variant="tonal"
          disabled={!params || q.isFetching}
          onPress={() => {
            if (enabled) void q.refetch();
            else submit(site);
          }}
        />
      </View>
      {!params ? (
        <Text variant="footnote" color="textSecondary">
          {l(
            'Use the exact site code from the review documents. Enter letters, numbers, dots, dashes or underscores.',
            'Usa el código exacto de la revisión. Se admiten letras, números, puntos, guiones y guiones bajos.',
            'Ilagay ang eksaktong code ng lugar mula sa mga dokumento. Gumamit ng mga letra, numero, tuldok, gitling o underscore.',
          )}
        </Text>
      ) : !enabled ? null : q.isError ? (
        <ErrorState
          message={l(
            'Access or coverage could not be verified.',
            'No se pudo verificar el acceso o la cobertura.',
            'Hindi matiyak ang access o saklaw.',
          )}
          onRetry={() => void q.refetch()}
        />
      ) : q.data ? (
        <Results report={q.data} view={view} setView={setView} />
      ) : (
        <LoadingBlock />
      )}
    </>
  );
}

type Section = 'reviews' | 'holidays';
function Results({ report, view, setView }: { report: ReadinessReport; view: Section; setView: (area: Section) => void }) {
  const l = useCopy();
  const calendar = compareCalendar(report);
  const names = {
    withholding: l('Withholding tax', 'Retención', 'Buwis na kinakaltas'),
    annual: l('Year-end tax', 'Impuesto anual', 'Taunang buwis'),
    sss: 'SSS',
    philhealth: 'PhilHealth',
    pagibig: 'Pag-IBIG',
    wage: l('Local wage order', 'Salario mínimo local', 'Lokal na sahod'),
    calendar: l('National and local holidays', 'Festivos nacionales y locales', 'Pambansa at lokal na pista opisyal'),
    benefits: l('Statutory benefits', 'Prestaciones legales', 'Benepisyo ayon sa batas'),
  };
  const labels = {
    missing: l('Missing', 'Falta', 'Kulang'),
    conflict: l('Overlap', 'Superposición', 'Magkapatong'),
    expired: l('Expired', 'Vencida', 'Paso na'),
    withdrawn: l('Withdrawn', 'Retirada', 'Binawi'),
    reviewed: l('Reviewed', 'Revisada', 'Nasuri'),
    different: l('Different', 'Diferente', 'Magkaiba'),
    match: l('Matches', 'Coincide', 'Tugma'),
    local: l('Check locally', 'Revisar localidad', 'Suriin sa lugar'),
  };
  const types = {
    regular: l('Regular', 'Regular', 'Regular'),
    special: l('Special non-working', 'Especial no laborable', 'Espesyal na walang pasok'),
    ordinary: l('Ordinary workday', 'Día laborable', 'Karaniwang araw'),
  };
  const status = l('Status', 'Estado', 'Katayuan');
  const rules: GridColumn<Rule>[] = [
    {
      key: 'name',
      title: l('Review area', 'Área de revisión', 'Susuriin'),
      width: 217,
      render: (r) => (
        <Text variant="subhead" weight="600">
          {names[r.family]}
        </Text>
      ),
    },
    {
      key: 'status',
      title: status,
      width: 126,
      render: (r) => (
        <Pill tone={r.state === 'reviewed' ? 'success' : r.state === 'conflict' ? 'danger' : 'warning'} label={labels[r.state]} />
      ),
    },
    {
      key: 'first',
      title: l('First gap', 'Primera brecha', 'Unang puwang'),
      width: 125,
      render: (r) => (
        <Text tabular variant="subhead">
          {r.first ?? '—'}
        </Text>
      ),
    },
    {
      key: 'days',
      title: l('Days to check', 'Días a revisar', 'Mga araw na susuriin'),
      width: 130,
      align: 'right',
      render: (r) => (
        <Text variant="subhead" tabular>
          {r.days}
        </Text>
      ),
    },
  ];
  const dates: GridColumn<CalendarRow>[] = [
    {
      key: 'date',
      title: l('Date', 'Fecha', 'Petsa'),
      width: 115,
      render: (r) => (
        <Text variant="subhead" tabular weight="600">
          {r.date}
        </Text>
      ),
    },
    {
      key: 'reference',
      title: l('Published', 'Publicado', 'Inilathala'),
      width: 185,
      render: (r) => <Text variant="subhead">{r.expected ? types[r.expected] : '—'}</Text>,
    },
    {
      key: 'configured',
      title: l('Organization', 'Organización', 'Organisasyon'),
      width: 185,
      render: (r) => <Text variant="subhead">{r.configured ? types[r.configured] : types.ordinary}</Text>,
    },
    {
      key: 'status',
      title: status,
      width: 139,
      render: (r) => <Pill tone={r.status === 'match' ? 'success' : 'warning'} label={labels[r.status]} />,
    },
  ];
  return (
    <>
      <View style={s.summary}>
        <Pill tone="warning" label={l('Review only', 'Solo revisión', 'Pagsusuri lang')} />
        <Text variant="footnote" color="textSecondary" style={{ flex: 1 }}>
          {report.legacyWindow
            ? l(
                'The period is inside the original research window. These checks never authorize posting.',
                'El período está dentro del intervalo original de estudio. Esta revisión no autoriza contabilizar.',
                'Saklaw ng orihinal na pag-aaral ang panahon. Walang pahintulot mag-post dito.',
              )
            : l(
                'The original review ends on Nov 24, 2026. Posting for later dates remains blocked.',
                'La revisión inicial termina el 24 de nov. de 2026. Los asientos posteriores siguen bloqueados.',
                'Nagtatapos ang unang pagsusuri sa Nob 24, 2026. Naka-block pa rin ang pag-post pagkalipas nito.',
              )}
        </Text>
      </View>
      <DeskTabs
        value={view}
        onChange={setView}
        options={[
          {
            id: 'reviews',
            label: l('Sources to check', 'Fuentes a revisar', 'Mga sanggunian'),
            count: report.rules.filter((r) => r.state !== 'reviewed').length,
          },
          {
            id: 'holidays',
            label: l('Calendar differences', 'Diferencias de calendario', 'Pagkakaiba sa kalendaryo'),
            count: calendar.filter((r) => r.status !== 'match').length,
          },
        ]}
      />
      {view === 'reviews' ? (
        <>
          <GridTable
            columns={rules}
            rows={[...report.rules].sort((a, b) => ruleFamilies.indexOf(a.family) - ruleFamilies.indexOf(b.family))}
            rowKey={(r) => r.family}
          />
          <Text variant="footnote" color="textSecondary">
            {l(
              'Each date needs one current source for this site, reviewed by a CPA and legal counsel. The day count includes all issues in each row.',
              'Cada fecha requiere una fuente vigente del centro revisada por contabilidad y asesoría jurídica. Se cuentan todos los días afectados en cada fila.',
              'Kailangan sa bawat araw ang isang kasalukuyang sanggunian para sa lugar, sinuri ng CPA at abogado. Kasama sa bilang ang lahat ng apektadong araw sa hanay.',
            )}
          </Text>
        </>
      ) : (
        <>
          <GridTable
            columns={dates}
            rows={calendar}
            rowKey={(r) => r.date}
            emptyLabel={l(
              'No calendar entries in this period.',
              'Sin fechas en este período.',
              'Walang mga petsa sa panahong ito.',
            )}
          />
          <Text variant="footnote" color="textSecondary">
            {l(
              'Philippine national dates only. Verify local proclamations, later changes and the separate 2027 Eid dates. This comparison leaves schedules unchanged.',
              'Solo se incluyen fechas nacionales de Filipinas. Verifica fechas locales, cambios y fechas de Eid de 2027 por separado. No se modifican los horarios.',
              'Mga pambansang petsa ng Pilipinas lang. Suriin ang lokal na proklamasyon, mga pagbabago at hiwalay na petsa ng Eid sa 2027. Walang mababago sa iskedyul.',
            )}
          </Text>
        </>
      )}
    </>
  );
}
const s = StyleSheet.create({
  line: { flexDirection: 'row', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  input: { flexGrow: 1, flexBasis: 171 },
  year: { flexBasis: 112, flexGrow: 0.4 },
});
