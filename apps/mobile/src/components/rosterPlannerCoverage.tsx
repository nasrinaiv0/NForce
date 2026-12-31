import { addDays, formatDuration, type DateKey } from '@nforce/core';
import { useState } from 'react';
import { View } from 'react-native';

import { forecast, plannerCommand, type CoverageNeed, type PlannerSnapshot } from '@/data/rosterPlanner';
import { useTheme } from '@/design/theme';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { DeskSelect } from './DeskChoices';
import { GridTable } from './GridTable';
import { Text } from './Text';
import { DeskField, Facts } from './Workspace';
import { canPlan, weekDates, workLabel } from './rosterPlannerText';

const newNeed = (teamId: string, date: DateKey): CoverageNeed => ({
  kind: 'need',
  teamId,
  date,
  start: '09:00',
  end: '18:00',
  minimum: 1,
  volume: 0,
  rate: 1,
});
function estimate(n: CoverageNeed, s: PlannerSnapshot) {
  try {
    return forecast(n, s.people, s.zone);
  } catch {
    return null;
  }
}
export function PlannerCoverage({ s, open }: { s: PlannerSnapshot; open: (n: CoverageNeed) => void }) {
  const tr = useCopy();
  const i = useI18n();
  const { colors } = useTheme();
  const teams = [
    ...new Map(
      s.people.flatMap((p) =>
        p.mode === 'publish' && p.teamId
          ? [[p.teamId, { id: p.teamId, label: p.team ?? p.teamId, meta: p.department ?? undefined }] as const]
          : [],
      ),
    ).values(),
  ];
  const [chosen, choose] = useState(teams[0]?.id);
  const teamId = teams.find((t) => t.id === chosen)?.id ?? teams[0]!.id;
  const rows = weekDates(s.from).map((date) => {
    const n = s.needs.find((item) => item.date === date && item.teamId === teamId);
    return { date, n, data: n && estimate(n, s) };
  });
  const missing = rows.reduce((sum, r) => sum + (r.data?.missingMinutes ?? 0), 0);
  const total = rows.filter((r) => r.n).length;
  return (
    <>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <View style={{ flexBasis: 250, flexGrow: 1, gap: 6 }}>
          <Text variant="headline">
            {tr('Uncovered staff hours', 'Horas de personal sin cubrir', 'Kulang na oras ng tauhan')} ·{' '}
            {total ? formatDuration(missing) : '—'}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {tr('Days with targets', 'Días con metas', 'Mga araw na may target')} · {total} / 7
          </Text>
        </View>
        <View style={{ flexBasis: 240, flexGrow: 1, maxWidth: 370 }}>
          <DeskSelect label={i.t('field.team')} options={teams} value={teamId} onChange={choose} />
        </View>
      </View>
      <GridTable
        rows={rows}
        rowKey={(r) => r.date}
        caption={tr('Coverage', 'Cobertura', 'Tauhan')}
        rowTint={(r) => (r.data?.gap ? colors.warningContainer : undefined)}
        onRowPress={(r) => open(r.n ?? newNeed(teamId, r.date))}
        rowLabel={(r) =>
          [
            i.date(r.date),
            r.n ? workLabel(r.n) : tr('Set target', 'Definir meta', 'Itakda ang target'),
            r.data && tr('Short', 'Faltan', 'Kulang') + ' ' + r.data.gap,
          ]
            .filter(Boolean)
            .join(', ')
        }
        columns={[
          {
            key: 'date',
            title: i.t('field.date'),
            width: 120,
            render: (r) => (
              <Text variant="subhead" weight="600">
                {i.date(r.date)}
              </Text>
            ),
          },
          {
            key: 'window',
            title: tr('Window', 'Franja', 'Oras'),
            width: 140,
            render: (r) => (
              <Text tabular variant="subhead" color={r.n ? 'text' : 'primary'}>
                {r.n ? workLabel(r.n) : canPlan(s, r.date) ? tr('Set target', 'Definir meta', 'Magtakda') : '—'}
              </Text>
            ),
          },
          {
            key: 'need',
            title: tr('Required', 'Necesarios', 'Kailangan'),
            width: 104,
            align: 'right',
            render: (r) => (
              <Text tabular variant="subhead">
                {r.data?.required ?? '—'}
              </Text>
            ),
          },
          {
            key: 'lowest',
            title: tr('Min. scheduled', 'Mín. previsto', 'Pinakamababa'),
            width: 120,
            align: 'right',
            render: (r) => (
              <Text tabular variant="subhead">
                {r.data?.lowest ?? '—'}
              </Text>
            ),
          },
          {
            key: 'gap',
            title: tr('Short', 'Faltan', 'Kulang'),
            width: 84,
            align: 'right',
            render: (r) => (
              <Text tabular variant="subhead" weight="700" color={r.data?.gap ? 'warning' : 'text'}>
                {r.data?.gap ?? '—'}
              </Text>
            ),
          },
          {
            key: 'at',
            title: tr('First gap', 'Primer déficit', 'Unang kakulangan'),
            width: 128,
            render: (r) => <Text variant="subhead">{r.data?.firstGap ? i.time(r.data.firstGap, s.zone) : '—'}</Text>,
          },
        ]}
      />
      <Text variant="footnote" color="textSecondary">
        {tr(
          'Select a day to forecast staffing for your reports. Coverage uses the lowest simultaneous headcount in the window, before breaks.',
          'Elige un día para estimar la dotación de tu equipo. Se utiliza el mínimo de personas simultáneas antes de descontar pausas.',
          'Pumili ng araw para tantiyahin ang kailangang tauhan. Batay ito sa pinakamababang sabay na bilang sa oras na ito, bago ibawas ang pahinga.',
        )}
      </Text>
    </>
  );
}

export function CoverageFields({
  s,
  value,
  change,
}: {
  s: PlannerSnapshot;
  value: CoverageNeed;
  change: (n: CoverageNeed) => void;
}) {
  const tr = useCopy();
  const result = plannerCommand.safeParse(value).success ? estimate(value, s) : null;
  const editable = canPlan(s, value.date);
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        {(['start', 'end'] as const).map((k) => (
          <View key={k} style={{ flex: 1 }}>
            <DeskField
              label={k === 'start' ? tr('Start', 'Inicio', 'Simula') : tr('End', 'Fin', 'Tapos')}
              value={value[k]}
              editable={editable}
              autoCorrect={false}
              maxLength={5}
              placeholder="HH:MM"
              onChangeText={(text) => change({ ...value, [k]: text })}
            />
          </View>
        ))}
      </View>
      {(['minimum', 'volume', 'rate'] as const).map((k) => (
        <DeskField
          key={k}
          label={
            {
              minimum: tr('Minimum people', 'Personal mínimo', 'Pinakamababang bilang'),
              volume: tr(
                'Forecast units in this window',
                'Unidades previstas en la franja',
                'Tinatayang dami ng gawain sa oras na ito',
              ),
              rate: tr('Units per person per hour', 'Unidades por persona por hora', 'Gawain kada tao bawat oras'),
            }[k]
          }
          keyboardType="number-pad"
          value={Number.isFinite(value[k]) ? String(value[k]) : ''}
          maxLength={k === 'volume' ? 6 : 4}
          editable={editable}
          onChangeText={(text) => change({ ...value, [k]: /^\d+$/.test(text) ? Number(text) : NaN })}
        />
      ))}
      {result && (
        <Facts
          rows={[
            [tr('Required', 'Necesarios', 'Kailangan'), result.required],
            [tr('Minimum scheduled', 'Mínimo previsto', 'Pinakamababang bilang sa iskedyul'), result.lowest],
            [tr('Time below target', 'Tiempo bajo la meta', 'Oras na kulang'), formatDuration(result.shortMinutes)],
          ]}
        />
      )}
      <Text variant="footnote" color="textSecondary">
        {tr(
          'Required staff is the greater of your minimum and the workload divided by hourly output and window hours, rounded up.',
          'Se toma el mayor entre el mínimo y la carga dividida por el rendimiento por hora y las horas de la franja, redondeando hacia arriba.',
          'Gamitin ang mas mataas sa minimum at dami ng gawain na hinati sa kapasidad bawat oras at haba ng oras, ni-round up.',
        )}
      </Text>
      {value.end < value.start && (
        <Text variant="footnote">
          {addDays(value.date, 1)} · {value.end}
        </Text>
      )}
    </>
  );
}
