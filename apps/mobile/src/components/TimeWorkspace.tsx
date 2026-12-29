import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TableFilters } from '@/components/TableFilters';
import { includesRow, reportingFields, type TableFilter } from '@/data/tableFilters';
import {
  addDays,
  formatDuration,
  instantFromZoned,
  zonedParts,
  isDateKey,
  isoWeekday,
  localDateKey,
  type DateKey,
  type SortSpec,
  type TimesheetStatus,
} from '@nforce/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ChangeHistory } from '@/components/ApprovalTable';
import { Button } from '@/components/Button';
import { SegmentedControl } from '@/components/Controls';
import { Pill, type Tone } from '@/components/Display';
import { GridTable, NumCell, type GridColumn } from '@/components/GridTable';
import { Icon } from '@/components/Icon';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Text } from '@/components/Text';
import TimeBreakdown from '@/components/TimeBreakdown';
import { Touchable } from '@/components/Touchable';
import {
  DeskField,
  DeskTabs,
  Facts,
  Notice,
  PersonCell,
  RecordPanel,
  WeekPicker,
  matches,
  signedDuration,
  sortRows,
} from '@/components/Workspace';
import { api, keys, errorMessage, newIdempotencyKey, useDirectory, useSession, useTimesheet, useTimesheetAction } from '@/data/queries';
import type { SessionInfo } from '@/data/types';
import {
  effectiveMinutes,
  isReviewNote,
  validAdjustment,
  weekDelta,
  weekTotal,
  type TimeChange,
  type WorkDay,
  type WorkWeek,
} from '@/data/workforce';
import { useAdjustments, useIssueAdjustment, useWorkforceWeek } from '@/data/workforceQueries';
import { useTheme } from '@/design/theme';
import { useNow } from '@/hooks/useNow';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { usePreference } from '@/state/preferences';

const tone: Record<TimesheetStatus, Tone> = {
  draft: 'neutral',
  submitted: 'info',
  approved: 'success',
  locked: 'primary',
  returned: 'danger',
};
type RouteParams = { user?: string; period?: string; view?: string };

export default function TimesheetScreen() {
  const session = useSession();
  const params = useLocalSearchParams<RouteParams>();
  const useDemo = usePreference('backend') === 'demo';
  if (session.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void session.refetch()} />
      </Screen>
    );
  if (!session.data)
    return (
      <Screen>
        <LoadingBlock rows={5} height={64} />
      </Screen>
    );
  if (params.view === 'codes' && (!params.user || params.user === session.data.user.id || useDemo)) return <TimeBreakdown />;
  return (
    <TimeWorkspace
      key={[session.data.organization.id, session.data.user.id, params.user, params.period].join('|')}
      session={session.data}
      params={params}
    />
  );
}

function TimeWorkspace({ session, params }: { session: SessionInfo; params: RouteParams }) {
  const i = useI18n();
  const { isDesktop } = useResponsive();
  const tz = session.organization.timeZone;
  const today = localDateKey(useNow(60000), tz);
  const current = addDays(today, 1 - isoWeekday(today));
  const [period, setPeriod] = useState<DateKey>(() =>
    typeof params.period === 'string' && isDateKey(params.period) && isoWeekday(params.period) === 1 && params.period <= current
      ? params.period
      : isoWeekday(today) === 1
        ? addDays(current, -7)
        : current,
  );
  const weeks = useWorkforceWeek(period);
  const changes = useAdjustments();
  const [target, setTarget] = useState<string | undefined>(typeof params.user === 'string' ? params.user : undefined);
  const [tab, setTab] = useState<'team' | 'self'>('team');
  const [filter, setFilter] = useState('');
  const [criteria, setCriteria] = useState<TableFilter>({});
  const directory = useDirectory(['manager', 'supervisor', 'payroll'].includes(session.role));
  const lookup = reportingFields(directory.isError ? [] : (directory.data ?? []));
  const fields = (r: WorkWeek) => {
    const org = lookup(r.userId);
    return {
      ...org,
      manager: r.manager ? [r.manager, ...(org.manager ?? [])] : org.manager,
      team: r.team,
      name: r.name,
      level: r.depth > 0 ? i.t(r.depth === 1 ? 'desk.direct' : 'desk.indirect') : null,
      status: i.t(`timesheet.status.${r.status}`),
    };
  };
  const refresh = () => Promise.all([weeks.refetch(), changes.refetch()]);
  if (weeks.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void refresh()} message={i.t('desk.unavailable')} />
      </Screen>
    );
  if (!weeks.data)
    return (
      <Screen>
        <LoadingBlock rows={6} height={56} />
      </Screen>
    );
  const reports = weeks.data.filter((w) => w.depth !== 0);
  const isReviewer = reports.length > 0 || ['supervisor', 'manager', 'payroll'].includes(session.role);
  const showList = !target && isReviewer && tab === 'team';
  const focused = weeks.data.find((w) => w.userId === (target ?? session.user.id));
  const history = (changes.isError ? [] : (changes.data ?? [])).filter(
    (c) => c.workDate >= period && c.workDate <= addDays(period, 6),
  );
  const sync = !changes.isError && !!changes.data;
  const goBack = () => {
    setTarget(undefined);
    setTab('team');
  };
  return (
    <Screen key={target ?? tab} onRefresh={refresh} contentStyle={{ gap: 18 }}>
      <View style={[s.spread, !isDesktop && s.stacked]}>
        {isReviewer && !target ? (
          <DeskTabs
            value={tab}
            onChange={setTab}
            options={[
              { id: 'team', label: i.t(session.role === 'payroll' ? 'payroll.employees' : 'desk.team'), count: reports.length },
              { id: 'self', label: i.t('desk.self') },
            ]}
          />
        ) : target && isReviewer ? (
          <Touchable onPress={goBack} feedback="none" style={s.inline} hitSlop={8}>
            <View style={{ transform: [{ rotate: '180deg' }] }}>
              <Icon name="chevron" size={16} />
            </View>
            <Text variant="subhead" weight="600" color="primary">
              {i.t('desk.allWeeks')}
            </Text>
          </Touchable>
        ) : null}
        <WeekPicker start={period} onChange={setPeriod} latest={current} />
      </View>
      {changes.isError && <ErrorState onRetry={() => void changes.refetch()} message={i.t('desk.unavailable')} />}
      {showList ? (
        <TeamTimes
          rows={reports.filter((r) => includesRow(fields(r), criteria))}
          filter={filter}
          open={setTarget}
          changes={history}
          controls={
            <TableFilters
              search={filter}
              setSearch={setFilter}
              placeholder={i.t('desk.search')}
              rows={reports.map(fields)}
              today={today}
              value={criteria}
              onChange={setCriteria}
              period={{
                start: period,
                reset: () => setPeriod(isoWeekday(today) === 1 ? addDays(current, -7) : current),
                jump: (d) => setPeriod(addDays(d, 1 - isoWeekday(d))),
              }}
            />
          }
        />
      ) : focused ? (
        <EmployeeWeek
          key={focused.userId + period}
          week={focused}
          start={period}
          today={today}
          tz={tz}
          history={history.filter((c) => c.userId === focused.userId)}
          sync={sync}
        />
      ) : (
        <Notice error>{i.t('desk.unavailable')}</Notice>
      )}
    </Screen>
  );
}

function TeamTimes({
  rows,
  filter,
  controls,
  open,
  changes,
}: {
  rows: WorkWeek[];
  filter: string;
  controls: React.ReactNode;
  open: (id: string) => void;
  changes: TimeChange[];
}) {
  const i = useI18n();
  const { width } = useResponsive();
  const compact = width < 980;
  const [sort, setSort] = useState<SortSpec>({ key: 'name', direction: 'asc' });
  const filtered = sortRows(
    rows.filter((r) => matches(filter, r.name, r.team, r.manager)),
    sort,
    {
      name: (r) => r.name,
      manager: (r) => r.manager ?? '',
      status: (r) => r.status,
      worked: weekTotal,
      delta: weekDelta,
    },
  );
  const cols: GridColumn<WorkWeek>[] = [
    {
      key: 'name',
      title: i.t('desk.people'),
      width: compact ? 164 : 215,
      sortKey: 'name',
      render: (r) => <PersonCell name={r.name} meta={r.team || r.manager} compact={compact} />,
    },
    {
      key: 'worked',
      title: i.t('desk.total'),
      width: 112,
      sortKey: 'worked',
      align: 'right',
      render: (r) => <NumCell value={formatDuration(weekTotal(r))} strong />,
    },
    {
      key: 'delta',
      title: i.t('desk.delta'),
      width: 112,
      sortKey: 'delta',
      align: 'right',
      render: (r) => <NumCell value={signedDuration(weekDelta(r))} />,
    },
    {
      key: 'status',
      title: i.t('field.status'),
      width: 161,
      sortKey: 'status',
      render: (r) => (
        <View style={{ alignItems: 'flex-start' }}>
          <Pill label={i.t(`timesheet.status.${r.status}`)} tone={tone[r.status]} dot />
          {changes.some((c) => c.userId === r.userId && c.status === 'pending') && (
            <Text variant="caption" color="warning">
              {i.t('desk.awaiting')}
            </Text>
          )}
        </View>
      ),
    },
    {
      key: 'manager',
      title: i.t('field.manager'),
      width: 164,
      sortKey: 'manager',
      render: (r) => (
        <View>
          <Text variant="subhead">{r.manager ?? '—'}</Text>
          {r.depth > 0 && (
            <Text variant="caption" color="textSecondary">
              {i.t(r.depth === 1 ? 'desk.direct' : 'desk.indirect')}
            </Text>
          )}
        </View>
      ),
    },
    { key: 'open', title: '', width: 36, align: 'right', render: () => <Icon name="chevron" size={16} /> },
  ];
  return (
    <>
      <View style={[s.spread, compact && s.stacked]}>
        <Text variant="title2" accessibilityRole="header">
          {i.t('desk.employeeWeek')}
        </Text>
        <View style={!compact ? { width: '53%', maxWidth: 468 } : undefined}>{controls}</View>
      </View>
      <GridTable
        columns={cols}
        rows={filtered}
        rowKey={(r) => r.userId}
        sort={sort}
        onSort={setSort}
        emptyLabel={i.t('list.noMatches')}
        rowLabel={(r) =>
          [r.name, r.team, formatDuration(weekTotal(r)), i.t(`timesheet.status.${r.status}`)].filter(Boolean).join(', ')
        }
        onRowPress={(r) => open(r.userId)}
        caption={i.t('desk.employeeWeek')}
      />
    </>
  );
}

export function EmployeeWeek({
  week: w,
  start,
  today,
  tz,
  history,
  sync,
}: {
  week: WorkWeek;
  start: DateKey;
  today: DateKey;
  tz: string;
  history: TimeChange[];
  sync: boolean;
}) {
  const i = useI18n();
  const t = useTheme();
  const { width } = useResponsive();
  const backend = usePreference('backend');
  const [selected, setSelected] = useState<DateKey>();
  const [notice, setNotice] = useState('');
  const day = w.days.find((d) => d.date === selected);
  const pending = (date: DateKey) => history.some((c) => c.workDate === date && c.status === 'pending');
  const canSubmit = backend === 'demo' && w.depth === 0 && sync && (w.status === 'draft' || w.status === 'returned')
    && addDays(start, 6) < today && !w.days.some(d => d.open || pending(d.date));
  const sheet = useTimesheet(w.userId, start, canSubmit);
  const submit = useTimesheetAction();
  const editing = w.mode !== 'view' && w.status !== 'locked' && w.depth > 0 && sync;
  const allowed = (d: WorkDay) => editing && d.date <= today && !d.open && !pending(d.date);
  const time = (ts: string | null) => (ts ? i.time(ts, tz) : '—');
  const metric = (key: string, title: string, read: (d: WorkDay) => number, signed = false): GridColumn<WorkDay> => {
    const label = (n: number) => (signed ? signedDuration(n) : formatDuration(n));
    return {
      key,
      title,
      width: 105,
      align: 'right',
      render: (d) => <NumCell value={label(read(d))} strong={key === 'total'} tone={signed ? t.colors.primary : undefined} />,
      footer: <NumCell value={label(w.days.reduce((n, d) => n + read(d), 0))} strong />,
    };
  };
  const timeCols: GridColumn<WorkDay>[] = [
    {
      key: 'in',
      title: i.t('timesheet.col.in'),
      width: 108,
      render: (d) => (
        <Text variant="footnote" tabular>
          {time(d.firstIn)}
        </Text>
      ),
    },
    {
      key: 'out',
      title: i.t('timesheet.col.out'),
      width: 108,
      render: (d) => (
        <Text color={d.open ? 'warning' : 'text'} variant="footnote" tabular>
          {d.open ? i.t('desk.openShift') : time(d.lastOut)}
        </Text>
      ),
    },
    metric('break', i.t('field.break'), (d) => d.breakMinutes),
    metric('base', i.t('desk.original'), (d) => d.workedMinutes),
    metric('changes', i.t('desk.delta'), (d) => d.adjustmentMinutes, true),
  ];
  const total = metric('total', i.t('timesheet.col.total'), effectiveMinutes);
  const columns: GridColumn<WorkDay>[] = [
    {
      key: 'day',
      title: i.t('field.date'),
      width: 147,
      render: (d) => (
        <View style={{ gap: 3 }}>
          <Text variant="subhead" weight="600" color={allowed(d) ? 'primary' : 'text'}>
            {i.date(d.date)}
          </Text>
          {pending(d.date) && (
            <Text variant="caption" color="warning">
              {i.t('desk.awaiting')}
            </Text>
          )}
          {width < 980 && (
            <Text variant="caption" color="textSecondary" tabular>
              {time(d.firstIn)} – {time(d.lastOut)}
            </Text>
          )}
        </View>
      ),
      footer: <Text variant="label">{i.t('desk.total')}</Text>,
    },
    ...(width < 980 ? [total, ...timeCols] : [...timeCols, total]),
  ];
  return (
    <>
      <View style={s.spread}>
        <View style={{ flex: 1, gap: 4 }}>
          <Text variant="title2" accessibilityRole="header">
            {w.name}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {[w.team, w.manager && i.t('desk.onTeam', { name: w.manager })].filter(Boolean).join(' · ')}
          </Text>
        </View>
        <View style={{ gap: 6, alignItems: 'flex-end' }}>
          <Text variant="title2" weight="700" tabular>
            {formatDuration(weekTotal(w))}
          </Text>
          <Pill label={i.t(`timesheet.status.${w.status}`)} tone={tone[w.status]} dot />
        </View>
      </View>
      {notice && <Notice>{notice}</Notice>}
      {editing && (
        <Text variant="subhead" color="textSecondary">
          {i.t('desk.adjustHint')}
        </Text>
      )}
      <GridTable
        columns={columns}
        rows={w.days}
        rowKey={(d) => d.date}
        showFooter
        caption={i.t('timesheet.daily')}
        rowLabel={(d) =>
          [
            i.date(d.date),
            time(d.firstIn),
            time(d.lastOut),
            signedDuration(d.adjustmentMinutes),
            formatDuration(effectiveMinutes(d)),
          ].join(', ')
        }
        onRowPress={(d) => {
          setSelected(d.date);
          setNotice('');
        }}
      />
      {history.length > 0 && (
        <>
          <Text variant="headline" accessibilityRole="header">
            {i.t('desk.adjustments')}
          </Text>
          <ChangeHistory rows={history} />
          <Text variant="footnote" color="textSecondary">
            {i.t('desk.hoursOnly')}
          </Text>
        </>
      )}
      {canSubmit && !sheet.isError && sheet.data?.isMine && sheet.data.actions.includes('submit') && (
        <Button
          title={i.t('timesheet.action.submit')}
          loading={submit.isPending}
          onPress={() => submit.mutate({ action: 'submit', periodStart: start })}
        />
      )}
      {submit.isError && (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {errorMessage(submit.error, i.t('common.errorBody'))}
        </Text>
      )}
      {(backend === 'demo' || w.depth === 0) && (
        <Touchable
          feedback="highlight"
          style={[s.link, { borderColor: t.colors.separator, backgroundColor: t.colors.surface }]}
          onPress={() => router.push({ pathname: '/more/timesheets', params: { user: w.userId, period: start, view: 'codes' } })}
        >
          <Text variant="subhead" color="primary" weight="600" style={{ flex: 1 }}>
            {i.t(backend === 'demo' ? 'desk.breakdown' : 'timesheet.history')}
          </Text>
          <Icon name="chevron" size={16} color={t.colors.primary} />
        </Touchable>
      )}
      {day && (
        <TimePanel
          key={day.date}
          week={w}
          day={day}
          tz={tz}
          allowed={allowed(day)}
          pending={pending(day.date)}
          close={() => setSelected(undefined)}
          onDone={(message) => {
            setSelected(undefined);
            setNotice(message);
          }}
        />
      )}
    </>
  );
}

function TimePanel({
  week,
  day,
  tz,
  allowed,
  pending,
  close,
  onDone,
}: {
  week: WorkWeek;
  day: WorkDay;
  tz: string;
  allowed: boolean;
  pending: boolean;
  close: () => void;
  onDone: (s: string) => void;
}) {
  const i = useI18n();
  const [sign, setSign] = useState<'plus' | 'minus'>('plus');
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  const issue = useIssueAdjustment();
  const qc = useQueryClient();
  const [out, setOut] = useState('');
  const [nextDay, setNextDay] = useState(false);
  const date = nextDay ? addDays(day.date, 1) : day.date;
  const instant = /^([01]\d|2[0-3]):[0-5]\d$/.test(out)
    ? instantFromZoned(date, Number(out.slice(0, 2)), Number(out.slice(3)), tz)
    : undefined;
  const wall = instant ? zonedParts(instant, tz) : undefined;
  const now = useNow(30000, day.open);
  const canRequest =
    !!instant &&
    wall?.hour === Number(out.slice(0, 2)) &&
    wall?.minute === Number(out.slice(3)) &&
    !!day.firstIn &&
    instant.getTime() > Date.parse(day.firstIn) &&
    instant.getTime() - Date.parse(day.firstIn) <= 86_400_000 &&
    instant.getTime() <= now.getTime() &&
    isReviewNote(reason);
  const correction = useMutation({
    mutationFn: async () => {
      if (!canRequest || !instant) return;
      await api.requestClockOut({ date: day.date, requestedAt: instant.toISOString(), note: reason });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.all });
      onDone(i.t('clock.correctionSent'));
    },
  });
  const delta = Number(minutes) * (sign === 'minus' ? -1 : 1);
  const valid = /^\d{1,4}$/.test(minutes) && validAdjustment(day, delta);
  const direct = week.mode === 'direct';
  const time = (ts: string | null) => (ts ? i.time(ts, tz) : '—');
  const edit = () => {
    if (issue.isError) {
      issue.reset();
      setKey(newIdempotencyKey());
    }
  };
  const submit = () => {
    if (!allowed || !valid || !isReviewNote(reason) || issue.isPending) return;
    issue.mutate(
      { userId: week.userId, workDate: day.date, deltaMinutes: delta, reason, key },
      {
        onSuccess: () => onDone(i.t(direct ? 'desk.applied' : 'desk.sent')),
      },
    );
  };
  return (
    <RecordPanel
      title={week.name}
      subtitle={i.date(day.date, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}
      close={close}
      busy={issue.isPending || correction.isPending}
    >
      <Facts
        rows={[
          [i.t('field.hours'), time(day.firstIn) + ' – ' + time(day.lastOut)],
          [i.t('field.break'), formatDuration(day.breakMinutes)],
          [i.t('desk.original'), formatDuration(day.workedMinutes)],
          [i.t('desk.delta'), signedDuration(day.adjustmentMinutes)],
          [i.t('desk.total'), formatDuration(effectiveMinutes(day))],
        ]}
      />
      {week.depth === 0 && day.open && day.firstIn && week.status !== 'locked' ? (
        <>
          <Text variant="headline">{i.t('approvals.missedClockOut')}</Text>
          <SegmentedControl
            value={nextDay ? 'next' : 'same'}
            onChange={(v) => setNextDay(v === 'next')}
            segments={[
              { value: 'same', label: i.date(day.date) },
              { value: 'next', label: i.date(addDays(day.date, 1)) },
            ]}
          />
          <DeskField
            label={i.t('timesheet.col.out') + ' · ' + tz}
            value={out}
            placeholder="HH:MM"
            maxLength={5}
            onChangeText={setOut}
          />
          <DeskField label={i.t('desk.reason')} multiline maxLength={500} value={reason} onChangeText={setReason} />
          {correction.isError && <Notice error>{errorMessage(correction.error, i.t('common.errorBody'))}</Notice>}
          <Button
            title={i.t('clock.requestCorrection')}
            loading={correction.isPending}
            disabled={!canRequest || correction.isPending}
            onPress={() => correction.mutate()}
          />
        </>
      ) : allowed ? (
        <>
          <View style={{ gap: 10 }}>
            <Text variant="headline">{i.t('desk.adjustment')}</Text>
            <Text variant="subhead" color="textSecondary">
              {i.t(direct ? 'desk.directHint' : 'desk.submitHint')}
            </Text>
          </View>
          <SegmentedControl
            value={sign}
            segments={[
              { value: 'plus', label: i.t('desk.add') },
              { value: 'minus', label: i.t('desk.reduce') },
            ]}
            onChange={(value) => {
              edit();
              setSign(value);
            }}
          />
          <DeskField
            label={i.t('desk.minutes')}
            placeholder="0"
            value={minutes}
            editable={!issue.isPending}
            keyboardType="number-pad"
            maxLength={4}
            onChangeText={(value) => {
              edit();
              setMinutes(value);
            }}
          />
          {minutes !== '' &&
            (valid ? (
              <Text variant="headline" color="primary" tabular>
                {formatDuration(effectiveMinutes(day))} → {formatDuration(effectiveMinutes(day) + delta)}
              </Text>
            ) : (
              <Text color="danger" variant="footnote">
                {i.t('desk.bounds')}
              </Text>
            ))}
          <DeskField
            label={i.t('desk.reason')}
            placeholder={i.t('desk.reasonExample')}
            multiline
            value={reason}
            editable={!issue.isPending}
            maxLength={500}
            onChangeText={(value) => {
              edit();
              setReason(value);
            }}
          />
          {reason !== '' && !isReviewNote(reason) && (
            <Text color="danger" variant="footnote">
              {i.t('desk.reviewNote')}
            </Text>
          )}
          {issue.isError && <Notice error>{errorMessage(issue.error, i.t('common.errorBody'))}</Notice>}
          <Button
            title={i.t(direct ? 'desk.apply' : 'desk.submit')}
            loading={issue.isPending}
            disabled={!valid || !isReviewNote(reason)}
            onPress={submit}
          />
        </>
      ) : (
        <Text color="textSecondary" variant="subhead">
          {i.t(
            pending
              ? 'desk.awaiting'
              : day.open
                ? 'desk.openShift'
                : week.status === 'locked'
                  ? 'timesheet.status.locked'
                  : 'desk.readOnly',
          )}
        </Text>
      )}
    </RecordPanel>
  );
}

const s = StyleSheet.create({
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 },
  stacked: { flexDirection: 'column', alignItems: 'stretch', gap: 12 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 12, padding: 16 },
});
