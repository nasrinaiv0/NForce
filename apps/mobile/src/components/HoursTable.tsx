import { addDays, isDateKey, isoWeekday, localDateKey, type DateKey } from '@nforce/core';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import {
  computeLedger,
  matchesHourDay,
  reviewMetrics,
  trackedActivities,
  visibleActivities,
  ledgerLabels,
  matchingColumns,
  customActivities,
  type HourFilters,
  validHourPeriod,
  minuteKeys,
  totalMinutes,
  type HourLedger,
  type HourQuery,
  type HourRow,
  type MinuteKey,
} from '@/data/hourLedger';
import { useHourRoster, useHours } from '@/data/hourQueries';
import { includesRow, type TableFilter } from '@/data/tableFilters';
import type { SessionInfo } from '@/data/types';
import { useTheme } from '@/design/theme';
import { useNow } from '@/hooks/useNow';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { activityName, clockMinutes, hourName, hourStatus } from '@/i18n/hours';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { HourDetail, planText } from './HourDetail';
import { LoadingBlock, ErrorState } from './Screen';
import { TableFilters } from './TableFilters';
import { Text } from './Text';
import { DeskTabs, matches, Notice, WeekPicker } from './Workspace';

const monday = (d: DateKey) => addDays(d, 1 - isoWeekday(d));

export function hoursWindow({ from: f, to: t }: TableFilter, week: DateKey) {
  const from = f && isDateKey(f) ? f : t && isDateKey(t) ? addDays(t, -6) : week;
  return { from, to: t && isDateKey(t) ? t : addDays(from, 6) };
}

export function WorkingHoursBrowser({ session }: { session: SessionInfo }) {
  const l = useCopy(),
    i = useI18n(),
    desktop = useResponsive().width >= 1020;
  const today = localDateKey(useNow(60000), session.organization.timeZone);
  const current = monday(today);
  const [week, jump] = useState<DateKey>(current);
  const [who, pick] = useState('');
  const [search, change] = useState('');
  const [filters, filter] = useState<TableFilter>({});
  const { from: f, to: t, ...nonDate } = filters;
  const { status, kind: activity, finding: metric, ...other } = nonDate;
  const daily = { status, activity, metric };
  const { from, to } = hoursWindow(filters, week);
  const custom = !!f || !!t;
  const manager = ['supervisor', 'manager', 'payroll'].includes(session.role);
  const workforce = useHourRoster(manager);
  const all = workforce.isError ? [] : (workforce.data?.people ?? []);
  const names = workforce.isError?undefined:workforce.data?.labels;
  const fields = all.map((w) => ({ name: w.name, manager: w.managers, team: w.team, department: w.department }));
  const filtered = all.filter(
    (w, index) => includesRow(fields[index]!, other) && matches(search, w.name, ...w.managers, w.team, w.department),
  );
  const active = manager
    ? (filtered.find((w) => w.userId === who) ?? filtered[0])
    : { userId: session.user.id, name: session.user.name };
  const rangeMessage = l(
    'Select up to 31 consecutive days.',
    'Seleccione hasta 31 días seguidos.',
    'Pumili ng hanggang 31 sunod-sunod na araw.',
  );
  const filterControl = (
    <TableFilters
      rows={manager ? fields : []}
      today={today}
      value={filters}
      onChange={(next) => {
        filter(next);
        if (!next.from && !next.to && custom) jump(current);
      }}
      rangeError={(next) => (validHourPeriod(hoursWindow(next, week)) ? undefined : rangeMessage)}
      dateOnly={!manager}
      selectors={{
        status: { label: i.t('field.status'), options: dayStates.map((id) => ({ id, label: hourStatus(l, id) })) },
        finding: {
          label: l('Days with', 'Días con', 'Mga araw na may'),
          options: reviewMetrics.map((id) => ({ id, label: hourName(l, id) })),
        },
        kind: {
          label: l('Clock activity', 'Actividad de fichaje', 'Aktibidad sa orasan'),
          options: visibleActivities(names).map((id) => ({ id, label: activityName(l, id,names) })),
        },
      }}
      search={search}
      setSearch={change}
      placeholder={l('Name, manager or team', 'Nombre, responsable o equipo', 'Pangalan, manager o team')}
    />
  );
  return (
    <>
      <View style={{ flexDirection: desktop ? 'row' : 'column', alignItems: desktop ? 'flex-start' : 'stretch', gap: 16 }}>
        {manager && (
          <View style={{ flex: desktop ? 1 : undefined, gap: 6 }}>
            <Text variant="label">{l('Find employees', 'Buscar empleados', 'Maghanap ng empleyado')}</Text>
            {filterControl}
          </View>
        )}
        {manager && (
          <View style={{ flex: desktop ? 1 : undefined }}>
            <DeskSelect
              value={active?.userId ?? ''}
              label={l('Employee', 'Empleado', 'Empleyado')}
              disabled={!filtered.length}
              onChange={pick}
              options={filtered.map((w) => ({
                id: w.userId,
                label: w.name,
                meta: [w.team, w.managers[0]].filter(Boolean).join(' · '),
              }))}
            />
          </View>
        )}
        <View style={{ flex: desktop ? 0.96 : undefined, gap: 6 }}>
          <Text variant="label">{l('Period', 'Periodo', 'Panahon')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <View style={manager ? { flex: 1 } : undefined}>
              {custom ? (
                <Button
                  variant="tonal"
                  title={from + ' – ' + to + '  ×'}
                  onPress={() => {
                    filter(nonDate);
                    jump(current);
                  }}
                />
              ) : (
                <WeekPicker start={week} latest={current} onChange={jump} />
              )}
            </View>
            {!manager && filterControl}
          </View>
        </View>
      </View>
      {manager && workforce.isError ? (
        <ErrorState onRetry={() => void workforce.refetch()} />
      ) : manager && workforce.isLoading ? (
        <LoadingBlock />
      ) : !validHourPeriod({ from, to }) ? (
        <Notice error>{rangeMessage}</Notice>
      ) : !active ? (
        <Notice>{i.t('list.noMatches')}</Notice>
      ) : (
        <HoursTable
          key={active.userId + from + to}
          filter={daily}
          name={active.name}
          query={{ userId: active.userId, from, to }}
        />
      )}
    </>
  );
}

export const dayStates = [
  'open',
  'pending',
  'review',
  'complete',
  'locked',
  'scheduled',
  'future',
] as const satisfies readonly HourRow['status'][];

export function HoursTable({ query, name, filter = {} }: { query: HourQuery; name: string; filter?: HourFilters }) {
  const view = useHours(query);
  if (view.isError) return <ErrorState onRetry={() => void view.refetch()} />;
  if (!view.data) return <LoadingBlock rows={5} height={52} />;
  return (
    <Sheet
      ledger={view.data}
      name={name}
      filter={filter}
      key={[view.data.organizationId, view.data.viewerId, query.userId, query.from, query.to, query.revision].join('|')}
    />
  );
}

export const groups = {
  all: minuteKeys,
  overtime: [
    'worked',
    'preOT',
    'postOT',
    'otherOT',
    'totalOT',
    'authorizedOT',
    'reviewOT',
    'excess',
    'rdot',
    'night',
    'nightOT',
    'nightRD',
    'special',
    'regularHoliday',
  ],
  gaps: ['schedule', 'worked', 'pto', 'late', 'undertime', 'deductible', 'absence', 'unpaidExcess', 'adjusted'],
  tags: ['worked', 'break', 'lunch', 'special_project', 'coaching', 'meeting', 'training', 'admin', 'system_issue',...customActivities],
} as const satisfies Record<string, readonly MinuteKey[]>;
export type Group = keyof typeof groups;
export const widths: Partial<Record<MinuteKey, number>> = {
  deductible: 133,
  regularHoliday: 112,
  postOT: 104,
  unpaidExcess: 108,
  authorizedOT: 108,
  special_project: 110,
  excess: 117,
};
const numericHours = (value: number | null) => (value === null ? '' : Math.round((value / 60) * 10000) / 10000);

function Sheet({ ledger, name, filter }: { ledger: HourLedger; name: string; filter: HourFilters }) {
  const l = useCopy(),
    i = useI18n(),
    { colors } = useTheme();
  const { width } = useResponsive();
  const all = useMemo(() => computeLedger(ledger), [ledger]);
  const labels=ledgerLabels(ledger.days);
  const rows = all.filter((row) => matchesHourDay(row, filter));
  const state = dayStates.find((k) => k === filter.status);
  const metric = reviewMetrics.find((k) => k === filter.metric);
  const activity = trackedActivities.find((k) => k === filter.activity);
  const shown = [state && hourStatus(l, state), metric && hourName(l, metric), activity && activityName(l, activity,labels)]
    .filter(Boolean)
    .join(' · ');
  const [group, select] = useState<Group>('all');
  const [day, open] = useState<DateKey>();
  const [note, notify] = useState('');
  const selected = rows.find((r) => r.date === day);
  const title =
    name +
    ' · ' +
    ledger.from +
    ' – ' +
    ledger.to +
    (ledger.revision ? ' · R' + ledger.revision : '') +
    (shown ? ' · ' + shown : '');
  const heading = l('Working hours', 'Horas trabajadas', 'Oras ng trabaho');
  const cell = (value: number | null, k: MinuteKey, strong = false) => {
    const emphasis = k === 'worked' || k === 'totalOT' || k === 'deductible';
    const alert =
      k === 'late' || k === 'undertime' || k === 'absence' || k === 'deductible' || k === 'unpaidExcess' || k === 'reviewOT';
    return (
      <Text
        variant="subhead"
        tabular
        weight={strong || emphasis ? '700' : '500'}
        color={value === null || value === 0 ? 'textTertiary' : alert ? 'warning' : emphasis ? 'primary' : 'text'}
      >
        {clockMinutes(value)}
      </Text>
    );
  };
  const summary = shown ? l('Filtered total', 'Total filtrado', 'Kabuuan sa filter') : l('Total', 'Total', 'Kabuuan');
  const columns: GridColumn<HourRow>[] = [
    {
      key: 'date',
      title: i.t('field.date') + ' · ' + i.t('schedule.col.shift'),
      width: width < 600 ? 134 : 176,
      render: (r) => (
        <View style={{ gap: 3 }}>
          <Text variant="subhead" color={ledger.mode !== 'view' && !r.inputs.locked ? 'primary' : 'text'} weight="700">
            {i.date(r.date, { weekday: 'short', month: 'short', day: 'numeric' })}
          </Text>
          <Text variant="caption" tabular color="textSecondary">
            {planText(l, r, ledger.zone)}
          </Text>
          {['open', 'pending', 'review'].includes(r.status) && (
            <Text variant="caption" color="warning">
              {hourStatus(l, r.status)}
            </Text>
          )}
        </View>
      ),
      footer: (
        <Text weight="700" variant="subhead">
          {summary}
        </Text>
      ),
    },
    ...matchingColumns(labels,groups[group]).map(
      (k): GridColumn<HourRow> => ({
        key: k,
        title: hourName(l, k,labels),
        width: Math.max(widths[k] ?? 87, Math.min(202, hourName(l,k,labels).length*6+32)),
        align: 'right',
        render: (r) => cell(r.values[k], k),
        footer: cell(totalMinutes(rows, k), k, true),
      }),
    ),
    {
      key: 'status',
      title: i.t('field.status'),
      width: 122,
      render: (r) => <Text variant="footnote">{hourStatus(l, r.status)}</Text>,
    },
  ];
  const source = (shown: readonly string[]) => {
    const cols = shown.map((k) => columns.find((c) => c.key === k)!).filter((c) => c.key !== 'date');
    return {
      title,
      headers: [
        l('Employee', 'Empleado', 'Empleyado'),
        i.t('field.date'),
        i.t('schedule.col.shift') + ' · ' + ledger.zone,
        ...cols.map((c) => c.title),
      ],
      rows: [
        ...rows.map((r) => [
          name,
          r.date,
          planText(l, r, ledger.zone),
          ...cols.map((c) => (c.key === 'status' ? hourStatus(l, r.status) : numericHours(r.values[c.key as MinuteKey]))),
        ]),
        [summary, '', '', ...cols.map((c) => (c.key === 'status' ? '' : numericHours(totalMinutes(rows, c.key as MinuteKey))))],
      ],
    };
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <View style={{ gap: 4 }}>
          <Text variant="headline" accessibilityRole="header">
            {name}
            {ledger.revision ? ' · R' + ledger.revision : ''}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {ledger.from} – {ledger.to} · {ledger.zone} · {l('h:mm', 'h:mm', 'h:mm')}
            {shown ? ' · ' + shown : ''}
          </Text>
        </View>
        <DeskTabs<Group>
          value={group}
          onChange={select}
          options={[
            { id: 'all', label: l('All hours', 'Todas las horas', 'Lahat'), short: l('All', 'Todo', 'Lahat') },
            { id: 'overtime', label: l('Overtime & night', 'Extras y noche', 'OT at gabi'), short: 'OT / ND' },
            { id: 'gaps', label: l('Deductions', 'Deducciones', 'Mga bawas'), short: l('Gaps', 'Faltas', 'Kulang') },
            { id: 'tags', label: l('Activities', 'Actividades', 'Aktibidad') },
          ]}
        />
      </View>
      {!!note && <Notice>{note}</Notice>}
      <Text variant="footnote" color="textSecondary">
        {ledger.mode === 'view' || rows.every((r) => r.inputs.locked)
          ? l(
              'Select a date to inspect the daily record.',
              'Elija una fecha para ver el registro.',
              'Pumili ng petsa para sa tala.',
            )
          : l(
              'Select a date to review time or issue an adjustment.',
              'Elija una fecha para revisar horas o emitir un ajuste.',
              'Pumili ng petsa para magsuri o baguhin ang oras.',
            )}
      </Text>
      <GridTable<HourRow>
        key={group + shown}
        emptyLabel={i.t('list.noMatches')}
        tools={{ id: 'working-hours-' + group, area: 'time', title, source }}
        caption={heading + ' · ' + title}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.date}
        freezeFirst
        tallHeader
        showFooter={rows.length > 0}
        onRowPress={(r) => {
          notify('');
          open(r.date);
        }}
        rowLabel={(r) =>
          [
            r.date,
            planText(l, r, ledger.zone),
            hourName(l, 'worked'),
            clockMinutes(r.values.worked),
            hourStatus(l, r.status),
          ].join(', ')
        }
        rowTint={(r) =>
          r.date === localDateKey(new Date(ledger.at), ledger.zone)
            ? colors.primaryContainer
            : r.inputs.schedule?.rest
              ? colors.fill
              : undefined
        }
      />
      {selected && (
        <HourDetail
          key={selected.date}
          name={name}
          ledger={ledger}
          row={selected}
          close={() => open(undefined)}
          onDone={(message) => {
            open(undefined);
            notify(message);
          }}
        />
      )}
      <Text variant="footnote" color="textSecondary">
        {l(
          'Total deductible hours = late + undertime. Absences and excess breaks are separate. A dash means unavailable or still in progress. Totals include available hours only.',
          'Total deducible = retrasos + salidas anticipadas. Ausencias y pausas excesivas van aparte. El guion indica un dato pendiente o no disponible. Solo se suman datos disponibles.',
          'Kabuuang bawas = huli + kulang na oras. Hiwalay ang pagliban at sobrang pahinga. Ang gitling ay para sa kulang o kasalukuyang tala. Tanging may tala ang kasama sa kabuuan.',
        )}
      </Text>
      {(group === 'all' || group === 'overtime') && (
        <Text variant="footnote" color="textSecondary">
          {l(
            'OT is overtime. RDOT counts rest-day work. ND counts night hours, including night overtime and night rest-day work. Holiday, night and activity hours overlap worked time. Exports use decimal hours.',
            'OT significa tiempo extra, RDOT trabajo en día de descanso y ND trabajo nocturno. Las horas festivas, nocturnas y de actividades ya forman parte del tiempo registrado. Se exportan horas decimales.',
            'OT ang overtime, RDOT ang trabaho sa araw ng pahinga at ND ang oras sa gabi. Bahagi ng oras ang mga pista, gabi at aktibidad. Desimal ang oras sa export.',
          )}
        </Text>
      )}
    </View>
  );
}
