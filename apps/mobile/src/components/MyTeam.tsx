import {ScheduleDayPanel} from './HourDetail';
import {HoursTable} from './HoursTable';
import {useCopy} from '@/i18n/copy';
import {useRosterPlanner} from '@/data/rosterPlannerQueries';
import {overlayReports} from '@/data/rosterPlannerOverlay';
import { useTableFilter } from '@/state/listViews';
import { addDays, isDateKey, formatDuration, isoWeekday, localDateKey, type DateKey, type SortSpec } from '@nforce/core';
import { useQuery } from '@tanstack/react-query';
import { Stack, router, useLocalSearchParams, type Href } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { payrollAuditFindingLabel } from '@/data/payrollAudit';
import { api, keys, useProfile, useSession } from '@/data/queries';
import { includesRow } from '@/data/tableFilters';
import type { SessionInfo } from '@/data/types';
import { hasTeamTab, type TeamReport } from '@/data/workforce';
import { useAdjustments, useViewerKey, useWorkforceWeek } from '@/data/workforceQueries';
import { useNow } from '@/hooks/useNow';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n, type I18n } from '@/i18n';
import { Button } from './Button';
import { ReportTasks } from './ReportTasks';
import { EmployeeSchedule } from './EmployeeSchedule';
import { GridTable } from './GridTable';
import { Icon } from './Icon';
import { ErrorState, LoadingBlock, Screen } from './Screen';
import { TableFilters } from './TableFilters';
import { Text } from './Text';
import { EmployeeWeek } from './TimeWorkspace';
import { DeskTabs, Facts, Notice, PersonCell, WeekPicker, matches, sortRows, RecordPanel } from './Workspace';

const monday = (date: DateKey) => addDays(date, 1 - isoWeekday(date));
type Day = TeamReport['days'][number];
function shift(d: Day, zone: string, i: I18n) {
  if (!d.start || !d.end) return i.t(d.kind === 'leave' ? 'schedule.leave' : d.kind === 'holiday' ? 'field.holiday' : 'schedule.off');
  return i.time(d.start, zone) + ' – ' + i.time(d.end, zone) + (localDateKey(new Date(d.end), zone) !== d.date ? ' +1' : '');
}

export function useReports(start: DateKey) {
  const viewer = useViewerKey();
  const planner=useRosterPlanner(start,7,hasTeamTab(viewer[3]));
  const result=useQuery({
    queryKey: [...keys.all, 'my-team', ...viewer, start],
    queryFn: () => api.myTeam(start),
    enabled: hasTeamTab(viewer[3]),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 30000,
  });
  const plan=planner.isError?undefined:planner.data;
  // The server already resolves the authorized schedule. Demo also uses
  // the published calendar. A failed read must never expose a substitute.
  return {...result,isError:result.isError||planner.isError,refetch:()=>Promise.all([result.refetch(),planner.refetch()]),
    data:plan&&result.data&&!result.isError?overlayReports(result.data,plan):undefined};
}

export function MyTeam() {
  const { data: s, isError, refetch } = useSession();
  if (isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void refetch()} />
      </Screen>
    );
  return s ? (
    <Roster key={s.organization.id + s.user.id + s.role} session={s} />
  ) : (
    <Screen>
      <LoadingBlock />
    </Screen>
  );
}

function Roster({ session }: { session: SessionInfo }) {
  const i = useI18n();
  const zone = session.organization.timeZone;
  const today = localDateKey(useNow(60000), zone);
  const [picked, setDate] = useState<DateKey>();
  const date = picked ?? today;
  const start = monday(date);
  const roster = useReports(start);
  const [filter, setFilter] = useTableFilter('my-team');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortSpec>({ key: 'name', direction: 'asc' });
  const { width } = useResponsive();
  if (!hasTeamTab(session.role))
    return (
      <Screen>
        <Notice error>{i.t('desk.unavailable')}</Notice>
      </Screen>
    );
  if (roster.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void roster.refetch()} />
      </Screen>
    );
  if (!roster.data)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  const employees = roster.data;
  const day = (p: TeamReport) => p.days[isoWeekday(date) - 1]!;
  const level = (p: TeamReport) => i.t(p.depth === 1 ? 'desk.direct' : 'desk.indirect');
  const fields = (p: TeamReport) => ({
    name: p.name,
    team: p.team,
    department: p.department,
    level: level(p),
    manager: p.manager ? [p.manager] : [],
    status: day(p).kind === 'shift' ? i.t('opt.cell.shift') : shift(day(p), zone, i),
  });
  const rows = sortRows(
    employees.filter((p) => includesRow(fields(p), filter) && matches(search, p.name, p.title, p.department, p.team, p.manager)),
    sort,
    {
      name: (p) => p.name,
      manager: (p) => p.manager ?? '',
      team: (p) => p.team ?? '',
      shift: (p) => day(p).start ?? '',
      depth: (p) => p.depth,
    },
  );
  return (
    <Screen onRefresh={() => roster.refetch()}>
      <View style={{ flexDirection: width < 980 ? 'column' : 'row', justifyContent: 'space-between', gap: 14 }}>
        <View style={{ gap: 3 }}>
          <Text variant="title2" accessibilityRole="header">
            {i.t('schedule.team')} · {rows.length}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {i.date(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · {zone}
          </Text>
        </View>
        <View style={width < 980 ? undefined : { width: '50%', maxWidth: 470 }}>
          <TableFilters
            search={search}
            setSearch={setSearch}
            value={filter}
            onChange={setFilter}
            rows={employees.map(fields)}
            today={today}
            period={{ start: date, jump: setDate, single: true, reset: () => setDate(undefined) }}
            placeholder={i.t('desk.search')}
          />
        </View>
      </View>
      <GridTable tools={{id:'my-team',area:'people'}}
        rows={rows}
        rowKey={(p) => p.userId}
        caption={i.t('desk.team')}
        sort={sort}
        onSort={setSort}
        emptyLabel={i.t(search || Object.keys(filter).length ? 'list.noMatches' : 'desk.missing')}
        onRowPress={(p) => router.push({ pathname: '/my-team/[id]', params: { id: p.userId, period: start } } as Href)}
        rowLabel={(p) => [p.name, p.title, level(p), shift(day(p), zone, i)].join(', ')}
        columns={[
          {
            key: 'name',
            title: i.t('desk.people'),
            width: width < 600 ? 172 : 232,
            sortKey: 'name',
            render: (p) => <PersonCell compact={width < 600} name={p.name} meta={p.title} />,
          },
          {
            key: 'shift',
            title: i.t('schedule.col.shift'),
            width: 164,
            sortKey: 'shift',
            render: (p) => (
              <Text variant="subhead" tabular color={day(p).start ? 'primary' : 'textSecondary'}>
                {shift(day(p), zone, i)}
              </Text>
            ),
          },
          {
            key: 'manager',
            title: i.t('field.manager'),
            width: 155,
            sortKey: 'manager',
            render: (p) => <PersonCell compact name={p.manager ?? '—'} meta={level(p)} />,
          },
          {
            key: 'team',
            title: i.t('field.team'),
            width: 160,
            sortKey: 'team',
            render: (p) => <PersonCell compact name={p.team ?? '—'} meta={p.department} />,
          },
          { key: 'open', title: '', width: 38, render: () => <Icon name="chevron" size={16} /> },
        ]}
      />
    </Screen>
  );
}

export function TeamProfile() {
  const { id, period } = useLocalSearchParams<{ id: string; period?: string }>();
  const session = useSession();
  if (session.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void session.refetch()} />
      </Screen>
    );
  return session.data ? (
    <ReportProfile
      key={[session.data.organization.id, session.data.user.id, id, period].join('|')}
      id={id}
      session={session.data}
      period={period}
    />
  ) : (
    <Screen>
      <LoadingBlock />
    </Screen>
  );
}

type Section = 'schedule' | 'time' | 'audits' | 'tasks';
export function ReportProfile({ id, session, period }: { id: string; session: SessionInfo; period?: string }) {
  const i = useI18n();
  const zone = session.organization.timeZone;
  const today = localDateKey(useNow(60000), zone);
  const current = monday(today);
  const [start, setStart] = useState<DateKey>(() => (period && isDateKey(period) && monday(period) === period ? period : current));
  const [tab, setTab] = useState<Section>('schedule');
  const l=useCopy();
  const [selected,choose]=useState<DateKey>();
  const [notice,notify]=useState('');
  const roster = useReports(start);
  const employee = roster.data?.find((p) => p.userId === id);
  const lead = ['manager', 'supervisor'].includes(session.role);
  const tasks = !session.identity?.blocked.includes('work.assign') && ['manager', 'supervisor', 'owner', 'operations'].includes(session.role);
  if (roster.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void roster.refetch()} />
      </Screen>
    );
  if (roster.isLoading)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  if (!employee)
    return (
      <Screen>
        <Notice error>{i.t('desk.unavailable')}</Notice>
      </Screen>
    );
  const p = employee;
  return (
    <Screen onRefresh={() => roster.refetch()}>
      <Stack.Screen options={{ title: p.name }} />
      <PersonCell name={p.name} meta={[p.title, p.team, p.department].filter(Boolean).join(' · ')} />
      {(lead || tasks) && (
        <DeskTabs<Section>
          value={tab}
          onChange={(next) => {
            if (next === 'time' && start > current) setStart(current);
            setTab(next);
          }}
          options={[
            { id: 'schedule', label: i.t('tabs.schedule') },
            ...(lead
              ? [
                  { id: 'time' as const, label: i.t('module.timesheets'), short: i.t('filters.time') },
                  { id: 'audits' as const, label: i.t('desk.audits'), short: i.t('filters.audits') },
                ]
              : []),
            ...(tasks ? [{ id: 'tasks' as const, label: i.t('tabs.work') }] : []),
          ]}
        />
      )}
      {tasks && tab === 'tasks' && <>
        <ReportTasks report={p} roster={roster.data ?? []} />
        {(lead||session.role==='owner')&&<Button variant="outlined" title={l('Performance reviews','Evaluaciones de desempeño','Pagsusuri ng pagganap')}
          onPress={()=>router.push({pathname:'/more/performance',params:{user:p.userId}} as Href)}/>}
      </>}
      {(tab === 'schedule' || tab === 'time'||tab==='audits') && (
        <WeekPicker start={start} latest={tab === 'schedule' ? addDays(current, 364) : current} onChange={setStart} />
      )}
      {tab === 'schedule' && (
        <>
          <Facts
            rows={[
              [i.t('field.manager'), p.manager ?? '—'],
              [i.t('filters.level'), i.t(p.depth === 1 ? 'desk.direct' : 'desk.indirect')],
            ]}
          />
          {lead&&<Text variant="footnote" color="textSecondary">{l('Select a date to review working hours or issue a time adjustment.','Seleccione una fecha para revisar horas o emitir un ajuste.','Pumili ng petsa upang suriin o baguhin ang oras.')}</Text>}
          {!!notice&&<Notice>{notice}</Notice>}
          {lead&&selected&&<ScheduleDayPanel name={p.name} user={p.userId} date={selected} close={()=>choose(undefined)} onDone={msg=>{choose(undefined);notify(msg)}}/>}
          <GridTable<Day> tools={{id:'my-team-schedule',area:'time'}}
            {...(lead?{onRowPress:(d:Day)=>{choose(d.date);notify('')},rowLabel:(d:Day)=>[p.name,d.date,shift(d,zone,i)].join(', ')}:{})}
            rows={p.days}
            rowKey={(d) => d.date}
            caption={i.t('tabs.schedule')}
            columns={[
              {
                key: 'date',
                title: i.t('field.date'),
                width: 120,
                render: (d) => (
                  <Text weight="600" variant="subhead">
                    {i.date(d.date)}
                  </Text>
                ),
              },
              {
                key: 'schedule',
                title: i.t('schedule.col.shift') + ' · ' + zone,
                width: 155,
                render: (d) => (
                  <Text variant="subhead" tabular color={d.start ? 'primary' : 'textSecondary'}>
                    {shift(d, zone, i)}
                  </Text>
                ),
              },
            ]}
          />
        </>
      )}
      {tab === 'schedule' && !session.identity?.blocked.includes('schedule.manage') && (session.role === 'manager' || session.role === 'operations') && (
        <ScheduleEdit employee={p} zone={zone} reload={() => void roster.refetch()} />
      )}
      {lead && tab === 'time' && <ReportTime key={start} person={p} start={start} today={today} zone={zone} />}
      {lead && tab === 'audits' && <>
        <HoursTable query={{userId:p.userId,from:start,to:addDays(start,6)}} name={p.name}/>
        <Text variant="headline">{l('Completed audits','Auditorías terminadas','Tapos na pagsusuri')}</Text>
        <ReportAudits id={p.userId} />
      </>}
    </Screen>
  );
}

function ReportTime({ person, start, today, zone }: { person: TeamReport; start: DateKey; today: DateKey; zone: string }) {
  const i = useI18n();
  const weeks = useWorkforceWeek(start);
  const changes = useAdjustments();
  if (weeks.isError || changes.isError)
    return (
      <ErrorState
        onRetry={() => {
          void weeks.refetch();
          void changes.refetch();
        }}
      />
    );
  if (!weeks.data || !changes.data) return <LoadingBlock />;
  const week = weeks.data.find((w) => w.userId === person.userId && w.depth > 0);
  if (!week) return <Notice error>{i.t('desk.unavailable')}</Notice>;
  return (
    <EmployeeWeek
      week={week}
      start={start}
      today={today}
      tz={zone}
      sync
      history={changes.data.filter((c) => c.userId === person.userId && c.workDate >= start && c.workDate <= addDays(start, 6))}
    />
  );
}

function ReportAudits({ id }: { id: string }) {
  const [selected,choose]=useState('');
  const i = useI18n();
  const viewer = useViewerKey();
  const query = useQuery({
    queryKey: [...keys.all, 'payroll-audits', ...viewer],
    queryFn: () => api.payrollAudits(),
    enabled: !!viewer[2],
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30000,
    retry: false,
  });
  if (query.isError) return <ErrorState onRetry={() => void query.refetch()} />;
  if (!query.data) return <LoadingBlock />;
  const rows = query.data.filter((r) => r.scope === 'team' && r.userId === id);
  const record=rows.find(r=>selected===r.periodStart+r.revision);
  return (<>
    <GridTable tools={{id:'my-team-audit',area:'time'}}
      onRowPress={r=>choose(r.periodStart+r.revision)}
      rowLabel={r=>r.periodStart+' – '+r.periodEnd+' · R'+r.revision}
      caption={i.t('desk.audits')}
      rows={rows}
      rowKey={(r) => r.periodStart + r.revision}
      emptyLabel={i.t('audit.empty')}
      columns={[
        {
          key: 'date',
          title: i.t('audit.period'),
          width: 138,
          render: (r) => (
            <Text variant="footnote">
              {i.date(r.periodStart as DateKey)} –{' '}
              {i.date(r.periodEnd as DateKey, { month: 'short', day: 'numeric', year: 'numeric' })}
            </Text>
          ),
        },
        {
          key: 'finding',
          title: i.t('desk.finding'),
          width: 135,
          render: (r) => (
            <Text variant="label" color="primary">
              {r.finding ? payrollAuditFindingLabel(r.finding, i.locale) : '—'}
            </Text>
          ),
        },
        {
          key: 'worked',
          title: i.t('field.worked'),
          width: 104,
          render: (r) => (
            <Text tabular variant="subhead">
              {formatDuration(Math.floor(Number(r.workedSeconds) / 60))}
            </Text>
          ),
        },
        {
          key: 'ot',
          title: i.t('field.overtime'),
          width: 104,
          render: (r) => (
            <Text tabular variant="subhead">
              {formatDuration(Math.floor(Number(r.overtimeSeconds) / 60))}
            </Text>
          ),
        },
      ]}
    />
    {record&&<RecordPanel wide title={record.name} close={()=>choose('')}>
      <HoursTable name={record.name} query={{userId:id,from:record.periodStart as DateKey,to:record.periodEnd as DateKey,revision:record.revision}}/>
    </RecordPanel>}
    </>
  );
}

function ScheduleEdit({ employee, zone, reload }: { employee: TeamReport; zone: string; reload: () => void }) {
  const i = useI18n();
  const [edit, setEdit] = useState(false);
  const profile = useProfile(employee.userId);
  if (profile.isError || !profile.data?.access.canSchedule || !profile.data.pattern) return null;
  return edit ? (
    <EmployeeSchedule
      id={employee.userId}
      current={profile.data.pattern}
      zone={zone}
      onClose={(published) => {
        setEdit(false);
        if (published) reload();
      }}
    />
  ) : (
    <Button
      variant="tonal"
      title={i.t('people.schedule.edit')}
      size="small"
      style={{ alignSelf: 'flex-start' }}
      onPress={() => setEdit(true)}
    />
  );
}
