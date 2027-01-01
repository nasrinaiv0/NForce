import { addDays, daysBetween, isoWeekday, localDateKey, type DateKey, type SortSpec } from '@nforce/core';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { matchingColumns, reviewMetrics, visibleActivities, type HourFilters, type HourRoster } from '@/data/hourLedger';
import { useHourRoster } from '@/data/hourQueries';
import { currentApi, keys } from '@/data/queries';
import { includesRow, type TableFilter } from '@/data/tableFilters';
import {
  checkTeamScope,
  loadTeamHours,
  maxTeamDays,
  sumTeamValues,
  teamExport,
  teamRows,
  teamWindows,
  validTeamRange,
  type ReportMode,
  type TeamColumn,
  type TeamPlan,
  type TeamReport,
  type TeamRow,
} from '@/data/teamHours';
import type { SessionInfo } from '@/data/types';
import { useViewerKey } from '@/data/workforceQueries';
import { useNow } from '@/hooks/useNow';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { activityName, clockMinutes, hourName, hourStatus } from '@/i18n/hours';
import { preferencesStore } from '@/state/preferences';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { dayStates, groups, hoursWindow, HoursTable, widths, type Group } from './HoursTable';
import { LoadingBlock, ErrorState } from './Screen';
import { TableFilters } from './TableFilters';
import { Text } from './Text';
import { DeskTabs, matches, Notice, RecordPanel, sortRows, WeekPicker } from './Workspace';

export function TeamHoursBrowser({ session }: { session: SessionInfo }) {
  const workforce = useHourRoster(true);
  const today = localDateKey(useNow(60000), session.organization.timeZone);
  if (!['payroll', 'supervisor', 'manager'].includes(session.role)) return null;
  if (workforce.isError) return <ErrorState onRetry={() => void workforce.refetch()} />;
  if (!workforce.data) return <LoadingBlock />;
  if (workforce.data.viewerId !== session.user.id || workforce.data.organizationId !== session.organization.id) return null;
  return <TeamFilters roster={workforce.data} today={today} />;
}
function TeamFilters({ roster, today }: { roster: HourRoster; today: DateKey }) {
  const l = useCopy(),
    i = useI18n();
  const monday = addDays(today, 1 - isoWeekday(today));
  const [week, jump] = useState(monday),
    [criteria, apply] = useState<TableFilter>({}),
    [search, find] = useState('');
  const { from, to } = hoursWindow(criteria, week),
    custom = !!(criteria.from || criteria.to);
  const { status, finding: metric, kind: activity, from: lo, to: hi, ...fields } = criteria;
  const rows = roster.people.map((p) => ({ manager: p.managers, department: p.department, team: p.team, name: p.name }));
  const ids = roster.people
    .filter((p, n) => includesRow(rows[n]!, fields) && matches(search, p.name, p.team, p.department, ...p.managers))
    .map((p) => p.userId);
  const rangeMessage = l(
    'Select up to 366 consecutive days.',
    'Selecciona hasta 366 días seguidos.',
    'Pumili ng hanggang 366 sunod-sunod na araw.',
  );
  const size = validTeamRange({ from, to }) ? (daysBetween(from, to) + 1) * ids.length : 0;
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 18, alignItems: 'center' }}>
        <View style={{ flexGrow: 1, flexBasis: 410 }}>
          <TableFilters
            value={criteria}
            rows={rows}
            onChange={(next) => {
              apply(next);
              if (!next.from && !next.to && custom) jump(monday);
            }}
            today={today}
            search={search}
            setSearch={find}
            placeholder={l('Name, manager or team', 'Nombre, responsable o equipo', 'Pangalan, manager o team')}
            rangeError={(next) => (validTeamRange(hoursWindow(next, week)) ? undefined : rangeMessage)}
            selectors={{
              status: { label: i.t('field.status'), options: dayStates.map((id) => ({ id, label: hourStatus(l, id) })) },
              finding: {
                label: l('Days with', 'Días con', 'Mga araw na may'),
                options: reviewMetrics.map((id) => ({ id, label: hourName(l, id) })),
              },
              kind: {
                label: l('Clock activity', 'Actividad de fichaje', 'Aktibidad sa orasan'),
                options: visibleActivities(roster.labels).map((id) => ({ id, label: activityName(l, id, roster.labels) })),
              },
            }}
          />
        </View>
        <View style={{ flexBasis: 300, flexGrow: 0.5 }}>
          {lo || hi ? (
            <Button
              variant="tonal"
              title={from + ' – ' + to + '  ×'}
              onPress={() => {
                apply({ ...fields, status, kind: activity, finding: metric });
                jump(monday);
              }}
            />
          ) : (
            <WeekPicker start={week} latest={monday} onChange={jump} />
          )}
        </View>
      </View>
      {!validTeamRange({ from, to }) ? (
        <Notice error>{rangeMessage}</Notice>
      ) : !ids.length ? (
        <Notice>{i.t('list.noMatches')}</Notice>
      ) : size > maxTeamDays ? (
        <Notice>
          {l(
            'Narrow the dates or the team to 50,000 employee days per report.',
            'Reduce las fechas o el equipo a 50.000 días de personal por informe.',
            'Limitahan ang petsa o team sa 50,000 araw ng empleyado kada ulat.',
          )}
        </Notice>
      ) : (
        <Results
          key={JSON.stringify([ids, from, to])}
          size={size}
          plan={{ roster, ids, from, to }}
          filter={{ status, metric, activity }}
        />
      )}
    </>
  );
}

function Results({ size, plan, filter }: { size: number; plan: TeamPlan; filter: HourFilters }) {
  const viewer = useViewerKey(),
    l = useCopy();
  const [progress, setProgress] = useState(0),
    [requested, request] = useState(size <= 1500);
  const [mode, setMode] = useState<ReportMode>('totals');
  const query = useQuery({
    queryKey: [...keys.all, 'working-hours', ...viewer, 'team', plan.ids, plan.from, plan.to],
    enabled: requested,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: size <= 1500 ? 60000 : false,
    queryFn: async ({ signal }) => {
      const api = currentApi();
      const current = () => api === currentApi() && (viewer[0] !== 'demo' || preferencesStore.get().persona === viewer[3]);
      const report = await loadTeamHours(plan, api, {
        signal,
        current,
        progress: (count, total) => setProgress(Math.floor((100 * count) / total)),
      });
      return { report, plan };
    },
  });
  const retry = () => {
    setProgress(0);
    void query.refetch();
  };
  if (!requested)
    return (
      <View style={{ gap: 8, alignItems: 'flex-start' }}>
        <Text>
          {plan.ids.length + ' · ' + l('Employees', 'Empleados', 'Mga empleyado') + ' · ' + plan.from + ' – ' + plan.to}
        </Text>
        <Button title={l('Load team hours', 'Cargar horas del equipo', 'Kunin ang oras ng team')} onPress={() => request(true)} />
      </View>
    );
  if (query.isError) return <ErrorState onRetry={retry} />;
  if (!query.data)
    return (
      <>
        <Text variant="footnote" color="textSecondary">
          {l('Checking records', 'Verificando registros', 'Sinusuri ang tala') + ' · ' + progress + '%'}
        </Text>
        <LoadingBlock rows={4} height={54} />
      </>
    );
  if (!sameScope(query.data.plan, plan.roster)) return <ErrorState onRetry={retry} />;
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
        <DeskTabs
          value={mode}
          onChange={setMode}
          options={[
            { id: 'totals', label: l('Employee totals', 'Totales por empleado', 'Kabuuan ng empleyado') },
            { id: 'days', label: l('Daily rows', 'Filas diarias', 'Bawat araw') },
          ]}
        />
        {size > 1500 && (
          <Button
            title={l('Refresh report', 'Actualizar informe', 'I-refresh ang ulat')}
            variant="plain"
            size="small"
            onPress={retry}
            loading={query.isFetching}
          />
        )}
      </View>
      <Comparison
        key={JSON.stringify([mode, filter])}
        mode={mode}
        report={query.data.report}
        plan={query.data.plan}
        filter={filter}
        busy={query.isFetching}
      />
    </>
  );
}
function sameScope(plan: TeamPlan, roster: HourRoster) {
  try {
    checkTeamScope(plan, roster);
    return true;
  } catch {
    return false;
  }
}

function Comparison({
  plan,
  report,
  filter,
  mode,
  busy,
}: {
  plan: TeamPlan;
  report: TeamReport;
  filter: HourFilters;
  mode: ReportMode;
  busy: boolean;
}) {
  const l = useCopy(),
    i = useI18n(),
    { status, activity, metric } = filter;
  const [group, select] = useState<Group>('all');
  const [sort, order] = useState<SortSpec>({ key: 'person', direction: 'asc' });
  const [offset, move] = useState(0),
    [selection, open] = useState<TeamRow>();
  const all = useMemo(() => teamRows(report, { status, activity, metric }, mode), [report, status, activity, metric, mode]);
  const rows = useMemo(
    () =>
      sortRows(all, sort, {
        person: (r) => r.person.name,
        team: (r) => r.person.team ?? '',
        department: (r) => r.person.department ?? '',
        manager: (r) => r.person.managers.join(' / '),
        date: (r) => r.date,
        status: (r) => r.status ?? '',
        count: (r) => r.count,
        ...Object.fromEntries(groups.all.map((k) => [k, (r: TeamRow) => r.values[k] ?? -Infinity])),
      }),
    [all, sort],
  );
  const totals = useMemo(() => sumTeamValues(all), [all]);
  const count = all.reduce((sum, r) => sum + r.count, 0);
  const days = mode === 'days',
    pageSize = 25;
  const first = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / pageSize) * pageSize));
  const shown = rows.slice(first, first + pageSize);
  const heading = l('Team hours', 'Horas del equipo', 'Oras ng team');
  const title = heading + ' · ' + report.from + ' – ' + report.to;
  const labels = {
    person: l('Employee', 'Empleado', 'Empleyado'),
    team: i.t('field.team'),
    department: i.t('field.department'),
    manager: i.t('field.manager'),
    count: l('Days', 'Días', 'Araw'),
    date: i.t('field.date'),
    status: i.t('field.status'),
  };
  const label = (k: TeamColumn) =>
    k in labels ? labels[k as keyof typeof labels] : hourName(l, k as keyof TeamRow['values'], report.labels);
  const statusText = (id: NonNullable<TeamRow['status']>) => hourStatus(l, id);
  const values = matchingColumns(report.labels, groups[group]);
  const text = (n: number | null, strong = false) => (
    <Text
      variant="subhead"
      weight={strong ? '700' : '500'}
      tabular
      color={n === null || n === 0 ? 'textTertiary' : strong ? 'primary' : 'text'}
    >
      {clockMinutes(n)}
    </Text>
  );
  const total = l('Total', 'Total', 'Kabuuan');
  const columns: GridColumn<TeamRow>[] = [
    {
      key: 'person',
      title: labels.person,
      sortKey: 'person',
      width: 185,
      render: (r) => (
        <Text weight="600" color="primary">
          {r.person.name}
        </Text>
      ),
      footer: <Text weight="700">{total}</Text>,
    },
    ...(days
      ? [
          { key: 'date', title: labels.date, sortKey: 'date', width: 122, render: (r: TeamRow) => <Text tabular>{r.date}</Text> },
          {
            key: 'status',
            title: labels.status,
            sortKey: 'status',
            width: 116,
            render: (r: TeamRow) => <Text>{statusText(r.status!)}</Text>,
          },
        ]
      : [
          {
            key: 'count',
            title: labels.count,
            sortKey: 'count',
            width: 78,
            align: 'right' as const,
            render: (r: TeamRow) => <Text tabular>{r.count}</Text>,
            footer: (
              <Text weight="700" tabular>
                {count}
              </Text>
            ),
          },
        ]),
    ...values.map(
      (key): GridColumn<TeamRow> => ({
        key,
        title: label(key),
        sortKey: key,
        align: 'right',
        width: Math.max(widths[key] ?? 102, Math.min(220, label(key).length * 6 + 45)),
        render: (r) => text(r.values[key], key === 'worked' || key === 'deductible' || key === 'totalOT'),
        footer: text(totals[key], true),
      }),
    ),
    ...(['manager', 'team', 'department'] as const).map(
      (k): GridColumn<TeamRow> => ({
        key: k,
        title: labels[k],
        sortKey: k,
        width: 175,
        render: (r) => <Text variant="footnote">{(k === 'manager' ? r.person.managers.join(' / ') : r.person[k]) || '—'}</Text>,
      }),
    ),
  ];
  const exportData = (shown: readonly string[]) => {
    const file = teamExport(rows, shown, { title, label, status: statusText });
    if (days) return file;
    return {
      ...file,
      headers: [l('From', 'Desde', 'Mula'), l('To', 'Hasta', 'Hanggang'), ...file.headers],
      rows: file.rows.map((row) => [plan.from, plan.to, ...row]),
    };
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
        <View style={{ gap: 4 }}>
          <Text variant="headline">{title}</Text>
          <Text variant="footnote" color="textSecondary">
            {l(
              'Hours and minutes · Select an employee to review shifts.',
              'Horas y minutos · Elige un empleado para ver turnos.',
              'Oras at minuto · Piliin ang empleyado para sa mga shift.',
            )}
          </Text>
        </View>
        <DeskTabs<Group>
          value={group}
          onChange={(k) => {
            select(k);
            order({ key: 'person', direction: 'asc' });
            move(0);
          }}
          options={[
            { id: 'all', label: l('All hours', 'Todas las horas', 'Lahat'), short: l('All', 'Todo', 'Lahat') },
            { id: 'overtime', label: l('Overtime & night', 'Extras y noche', 'OT at gabi'), short: 'OT / ND' },
            { id: 'gaps', label: l('Deductions', 'Deducciones', 'Mga bawas') },
            { id: 'tags', label: l('Activities', 'Actividades', 'Aktibidad') },
          ]}
        />
      </View>
      {rows.length > pageSize && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <Button
            size="small"
            variant="plain"
            title={l('Previous', 'Anterior', 'Nakaraan')}
            disabled={!first}
            onPress={() => move(first - pageSize)}
          />
          <Text variant="footnote" tabular>
            {first + 1} – {first + shown.length} / {rows.length}
          </Text>
          <Button
            size="small"
            variant="plain"
            title={l('Next', 'Siguiente', 'Susunod')}
            disabled={first + pageSize >= rows.length}
            onPress={() => move(first + pageSize)}
          />
          <Text variant="footnote" color="textSecondary">
            {l(
              'Totals and export include every matching row.',
              'Los totales y la exportación incluyen todas las filas filtradas.',
              'Kasama sa kabuuan at export ang lahat ng tugmang tala.',
            )}
          </Text>
        </View>
      )}
      {rows.length * columns.length > 1000000 && (
        <Notice>
          {l(
            'Choose CSV for all rows or narrow the columns for Excel.',
            'Elige CSV para todas las filas o reduce las columnas para Excel.',
            'Piliin ang CSV para sa lahat o bawasan ang mga column para sa Excel.',
          )}
        </Notice>
      )}
      <GridTable
        key={group}
        caption={title}
        rows={shown}
        columns={columns}
        rowKey={(r) => r.person.userId + '|' + r.date}
        freezeFirst
        tallHeader
        showFooter={!!rows.length}
        sort={sort}
        onSort={(next) => {
          order(next);
          move(0);
        }}
        emptyLabel={i.t('list.noMatches')}
        rowLabel={(r) => [r.person.name, days ? r.date : heading, clockMinutes(r.values.worked)].join(', ')}
        onRowPress={open}
        tools={{
          id: 'team-hours-' + mode + '-' + group,
          area: 'time',
          title,
          source: exportData,
          count: rows.length,
          noExport: busy,
          recheck: async () => checkTeamScope(plan, await currentApi().hourRoster()),
        }}
      />
      <Text color="textSecondary" variant="footnote">
        {l(
          'Totals include available hours on matching dates. A dash means the value is unavailable. Late time and undertime make up total deductible hours. Absences and excess breaks stay separate.',
          'Los totales incluyen horas disponibles en fechas coincidentes. Un guion indica un dato no disponible. Solo tardanzas y salidas anticipadas se incluyen en el total deducible.',
          'Kasama ang magagamit na oras sa tugmang petsa. Gitling ang hindi pa makuha. Huli at kulang na oras lang ang ibinabawas. Hiwalay ang pagliban at sobrang pahinga.',
        )}
      </Text>
      {selection && report.people.some((x) => x.person.userId === selection.person.userId) && (
        <Detail row={selection} report={report} filter={filter} close={() => open(undefined)} />
      )}
    </View>
  );
}
function Detail({ row, report, filter, close }: { row: TeamRow; report: TeamReport; filter: HourFilters; close: () => void }) {
  const l = useCopy();
  const windows = teamWindows(report);
  const [from, pick] = useState(windows.find((x) => x.from <= row.date && x.to >= row.date)!.from);
  const range = windows.find((p) => p.from === from)!;
  return (
    <RecordPanel wide title={row.person.name} subtitle={l('Working hours', 'Horas trabajadas', 'Oras ng trabaho')} close={close}>
      {windows.length > 1 && (
        <DeskSelect
          label={l('Review period', 'Período de revisión', 'Panahon ng pagsusuri')}
          value={from}
          options={windows.map((p) => ({ id: p.from, label: p.from + ' – ' + p.to }))}
          onChange={pick}
        />
      )}
      <HoursTable name={row.person.name} query={{ ...range, userId: row.person.userId }} filter={filter} />
    </RecordPanel>
  );
}
