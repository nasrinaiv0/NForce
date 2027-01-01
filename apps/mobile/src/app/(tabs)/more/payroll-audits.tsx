import {TeamHoursBrowser} from '@/components/TeamHours';
import {HoursTable,WorkingHoursBrowser} from '@/components/HoursTable';
import {useCopy} from '@/i18n/copy';
import { useTableFilter } from '@/state/listViews';
import { TableFilters } from '@/components/TableFilters';
import { includesRow, reportingFields } from '@/data/tableFilters';
import { formatDuration, localDateKey, type DateKey, type SortSpec } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { GridTable, type GridColumn } from '@/components/GridTable';
import { Pill } from '@/components/Display';
import { Icon } from '@/components/Icon';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { Touchable } from '@/components/Touchable';
import { DeskField, DeskTabs, Facts, Notice, PersonCell, RecordPanel, matches, sortRows } from '@/components/Workspace';
import { formatPhpCents } from '@/data/accountingReview';
import { payrollAuditFindings, payrollAuditFindingLabel, type PayrollAuditFinding, type PayrollAuditRow } from '@/data/payrollAudit';
import { workspaceCall, keys, useDirectory, useSession } from '@/data/queries';
import { useViewerKey } from '@/data/workforceQueries';
import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n, type I18n } from '@/i18n';
import { usePreference } from '@/state/preferences';

const rowKey = (r: PayrollAuditRow) => [r.userId, r.periodStart, r.revision].join('|');
const period = (r: PayrollAuditRow, i: I18n) =>
  i.date(r.periodStart as DateKey, { month: 'short', day: 'numeric' }) +
  ' – ' +
  i.date(r.periodEnd as DateKey, { month: 'short', day: 'numeric', year: 'numeric' });
const hours = (seconds: string) => formatDuration(Math.floor(Number(seconds) / 60));
const finding = (r: PayrollAuditRow, i: I18n) => (r.finding ? payrollAuditFindingLabel(r.finding, i.locale) : i.t('desk.awaiting'));
const status = (r: PayrollAuditRow, i: I18n) => {
  if (r.scope !== 'payroll') return i.t('desk.completed');
  if (!r.completedAt) return i.t('audit.toReview');
  if (r.releaseStatus === 'pending') return i.t('audit.awaiting');
  if (r.releaseStatus === 'released') return i.t('audit.released');
  return i.t(r.canRequestRelease ? 'audit.confirmed' : 'audit.unreleased');
};
type Scope = 'self' | 'team' | 'payroll' | 'hours' | 'comparison';

export default function PayrollAudits() {
  const viewer = useViewerKey();
  return <AuditList key={viewer.join('|')} />;
}

function AuditList() {
  const i = useI18n();
  const viewer = useViewerKey();
  const client=useQueryClient();
  const call = workspaceCall(viewer);
  const session = useSession();
  const { width } = useResponsive();
  const compact = width < 980;
  const demo = usePreference('backend') === 'demo';
  const [scope, setScope] = useState<Scope>();
  const l=useCopy();
  const lead=['manager','supervisor'].includes(session.data?.role??'');
  const showHours=!!session.data?.modules.includes('timesheets');
  const canCompare=showHours&&(lead||session.data?.role==='payroll');
  const comparison=canCompare&&scope==='comparison';
  const hoursView=showHours&&(comparison||scope==='hours'||(!scope&&lead));
  const [search, setSearch] = useState('');
  const [criteria, setCriteria] = useTableFilter('payroll-audits');
  const directory = useDirectory(!hoursView && scope !== 'self' && ['manager', 'supervisor', 'payroll'].includes(session.data?.role ?? ''));
  const lookup = reportingFields(directory.isError ? [] : (directory.data ?? []));
  const [sort, setSort] = useState<SortSpec>({ key: 'period', direction: 'desc' });
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('');
  const query = useQuery({
    queryKey: [...keys.all, 'payroll-audits', ...viewer],
    queryFn: () => call(api => api.payrollAudits()),
    enabled: !!viewer[2]&&!hoursView,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30000,
    retry: false,
  });
  if(session.isError)return <Screen><ErrorState onRetry={()=>void session.refetch()}/></Screen>;
  if(!session.data)return <Screen><LoadingBlock/></Screen>;
  const role=session.data.role;
  const data=query.isError?[]:(query.data??[]);
  const primary:Scope=role==='payroll'?'payroll':lead?'team':'self';
  const current=comparison?'comparison':hoursView?'hours':scope==='hours'||scope==='comparison'?primary:scope??primary;
  const visible = data.filter((r) => r.scope === current);
  const fields = (r: PayrollAuditRow) => ({
    ...(current === 'self' ? {} : lookup(r.userId)),
    name: r.name,
    start: r.periodStart,
    end: r.periodEnd,
    status: status(r, i),
    finding: finding(r, i),
  });
  const rows = sortRows(
    visible.filter(
      (r) =>
        includesRow(fields(r), criteria) &&
        matches(search, r.name, period(r, i), r.periodStart, r.periodEnd, finding(r, i), status(r, i)),
    ),
    sort,
    {
      name: (r) => r.name,
      period: (r) => r.periodStart,
      worked: (r) => Number(r.workedSeconds),
      overtime: (r) => Number(r.overtimeSeconds),
      finding: (r) => finding(r, i),
      status: (r) => status(r, i),
    },
  );
  const record = visible.find((r) => rowKey(r) === selected);
  const columns: GridColumn<PayrollAuditRow>[] = [
    {
      key: 'name',
      title: i.t('desk.people'),
      width: compact ? 145 : 187,
      sortKey: 'name',
      render: (r) => <PersonCell name={r.name} compact={compact} meta={compact ? period(r, i) : 'R' + r.revision} />,
    },
    {
      key: 'finding',
      title: i.t('desk.finding'),
      width: compact ? 142 : 175,
      sortKey: 'finding',
      render: (r) => (
        <View style={{ alignItems: 'flex-start' }}>
          <Pill label={finding(r, i)} tone={r.finding === 'verified' ? 'success' : r.finding ? 'warning' : 'neutral'} dot />
        </View>
      ),
    },
    ...(!compact
      ? [
          {
            key: 'period',
            title: i.t('audit.period'),
            width: 185,
            sortKey: 'period',
            render: (r: PayrollAuditRow) => (
              <Text variant="footnote" tabular>
                {period(r, i)}
              </Text>
            ),
          },
        ]
      : []),
    {
      key: 'worked',
      title: i.t('field.worked'),
      width: 106,
      sortKey: 'worked',
      align: 'right',
      render: (r) => (
        <Text variant="subhead" weight="600" tabular>
          {hours(r.workedSeconds)}
        </Text>
      ),
    },
    {
      key: 'overtime',
      title: i.t('field.overtime'),
      width: 106,
      sortKey: 'overtime',
      align: 'right',
      render: (r) => (
        <Text variant="footnote" tabular>
          {hours(r.overtimeSeconds)}
        </Text>
      ),
    },
    {
      key: 'status',
      title: i.t('field.status'),
      width: 164,
      sortKey: 'status',
      render: (r) => (
        <Text variant="footnote" color="textSecondary">
          {status(r, i)}
        </Text>
      ),
    },
  ];
  return (
    <Screen maxWidth={1520} contentStyle={!compact&&hoursView?{paddingTop:16,gap:16}:undefined} onRefresh={async()=>{
      if(!hoursView)await query.refetch();
      else await Promise.all(['working-hours','working-hours-people'].map(key=>client.invalidateQueries({queryKey:[...keys.all,key,...viewer]})));
    }}>
      <View
        style={{
          flexDirection: compact ? 'column' : 'row',
          gap: 14,
          justifyContent: 'space-between',
          alignItems: compact ? 'stretch' : 'center',
        }}
      >
        {primary === 'self' && !showHours ? (
          <Text variant="title2">{i.t('audit.personal')}</Text>
        ) : (
          <DeskTabs<Scope>
            value={current}
            onChange={(value) => {
              setScope(value);
              setCriteria({});
              setSelected('');
              setSearch('');
              setMessage('');
            }}
            options={[
              ...(showHours?[{ id: 'hours' as const,label:l('Working hours','Horas trabajadas','Oras ng trabaho') }]:[]),
              ...(canCompare?[{id:'comparison' as const,label:l('Team hours','Horas del equipo','Oras ng team'),short:l('Team hours','Equipo','Team')}]:[]),
              ...(primary!=='self'?[{ id: primary, label: primary==='team'? l('Completed audits','Auditorías terminadas','Tapos na pagsusuri'):i.t('module.payroll') }]:[]),
              { id: 'self', label: i.t('audit.personal') },
            ]}
          />
        )}
        {!hoursView&&<View style={compact ? undefined : { width: '42%', maxWidth: 468 }}>
          <TableFilters
            placeholder={i.t('audit.search')}
            search={search}
            setSearch={setSearch}
            rows={visible.map(fields)}
            today={localDateKey(new Date(), session.data.organization.timeZone)}
            value={criteria}
            onChange={setCriteria}
            personal={current === 'self'}
          />
        </View>}
      </View>
      {demo && !hoursView && (
        <Text variant="footnote" color="textSecondary">
          {i.t('audit.demo')}
        </Text>
      )}
      {comparison?<TeamHoursBrowser session={session.data}/>:hoursView?<WorkingHoursBrowser session={session.data}/>:query.isError?<ErrorState message={i.t('audit.recheck')} onRetry={()=>void query.refetch()}/>:!query.data?<LoadingBlock/>:<>
      {message && <Notice>{message}</Notice>}
      <GridTable tools={{id:'payroll-audits',area:'payroll'}}
        columns={columns}
        rows={rows}
        caption={i.t('desk.audits')}
        sort={sort}
        onSort={setSort}
        rowKey={rowKey}
        rowLabel={(r) => [r.name, period(r, i), finding(r, i), hours(r.workedSeconds), status(r, i)].join(', ')}
        onRowPress={(r) => {
          setMessage('');
          setSelected(rowKey(r));
        }}
        emptyLabel={i.t(
          search || Object.keys(criteria).length ? 'list.noMatches' : current === 'payroll' ? 'desk.missing' : 'audit.empty',
        )}
      />
      {record && (
        <AuditDetails
          row={record}
          zone={session.data.organization.timeZone}
          close={() => setSelected('')}
          done={(msg) => {
            setMessage(msg);
            setSelected('');
          }}
        />
      )}
      </>}
    </Screen>
  );
}

function AuditDetails({
  row: r,
  zone,
  close,
  done,
}: {
  row: PayrollAuditRow;
  zone: string;
  close: () => void;
  done: (message: string) => void;
}) {
  const i = useI18n();
  const t = useTheme();
  const qc = useQueryClient();
  const call = workspaceCall(useViewerKey());
  const [outcome, setOutcome] = useState<PayrollAuditFinding>();
  const [note, setNote] = useState('');
  const mut = useMutation({
    mutationFn: (action: 'finish' | 'prepare' | 'release') => call(async api => {
      if (action === 'finish' && outcome) await api.completeAudit(r, outcome, note.trim());
      else if (action === 'prepare') await api.prepareRelease(r);
      else if (action === 'release') await api.authorizeRelease(r);
      else throw new Error('Missing finding');
    }),
    onSuccess: async (_, action) => {
      await Promise.all(
        ['payroll-audits', 'notifications', 'personal-payroll', 'payroll-history'].map((name) =>
          qc.invalidateQueries({ queryKey: [...keys.all, name] }),
        ),
      );
      done(i.t(action === 'finish' ? 'audit.finished' : action === 'prepare' ? 'audit.awaiting' : 'audit.released'));
    },
  });
  const time = (s: string) =>
    i.date(localDateKey(new Date(s), zone), { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + i.time(s, zone);
  return (
    <RecordPanel wide={!!r.completedAt} title={r.name} subtitle={period(r, i)} close={close} busy={mut.isPending}>
      <Facts
        rows={[
          [i.t('audit.version'), String(r.revision)],
          [i.t('field.worked'), hours(r.workedSeconds)],
          [i.t('field.overtime'), hours(r.overtimeSeconds)],
          [i.t('desk.finding'), finding(r, i)],
          ...(r.completedAt ? ([[i.t('desk.completed'), time(r.completedAt)]] as const) : []),
          ...(r.scope === 'payroll' ? ([[i.t('field.status'), status(r, i)]] as const) : []),
        ]}
      />
      {r.completedAt&&<HoursTable name={r.name} query={{userId:r.userId,from:r.periodStart as DateKey,to:r.periodEnd as DateKey,revision:r.revision}}/>}
      {r.scope !== 'team' && r.amounts && (
        <Facts
          rows={[
            [i.t('audit.gross'), formatPhpCents(r.amounts.grossCents)],
            [i.t('audit.ee'), formatPhpCents(r.amounts.employeeContributionCents)],
            [i.t('audit.tax'), formatPhpCents(r.amounts.withholdingCents)],
            [i.t('audit.net'), formatPhpCents(r.amounts.netCents)],
            ...(r.scope === 'payroll'
              ? ([
                  [i.t('audit.taxable'), formatPhpCents(r.amounts.taxableCents)],
                  [i.t('audit.exempt'), formatPhpCents(r.amounts.exemptCents)],
                  [i.t('audit.er'), formatPhpCents(r.amounts.employerContributionCents)],
                  [i.t('audit.cost'), formatPhpCents(r.amounts.employerCostCents)],
                ] as const)
              : []),
          ]}
        />
      )}
      {r.scope === 'payroll' && r.privateNote && (
        <View style={{ gap: 6 }}>
          <Text variant="label" color="textSecondary">
            {i.t('audit.note')}
          </Text>
          <Text variant="subhead" selectable>
            {r.privateNote}
          </Text>
        </View>
      )}
      {r.scope === 'payroll' && r.canFinish && (
        <>
          <View accessibilityRole="radiogroup" accessibilityLabel={i.t('desk.finding')}>
            {payrollAuditFindings.map((f) => (
              <Touchable
                key={f}
                style={{ minHeight: 44, alignItems: 'center', gap: 10, flexDirection: 'row' }}
                accessibilityRole="radio"
                accessibilityState={{ checked: outcome === f }}
                disabled={mut.isPending}
                onPress={() => setOutcome(f)}
                accessibilityLabel={payrollAuditFindingLabel(f, i.locale)}
              >
                <Icon
                  name={outcome === f ? 'checkCircle' : 'circle'}
                  color={outcome === f ? t.colors.primary : t.colors.textSecondary}
                  size={18}
                />
                <Text variant="subhead" style={{ flex: 1 }}>
                  {payrollAuditFindingLabel(f, i.locale)}
                </Text>
              </Touchable>
            ))}
          </View>
          <DeskField
            label={i.t('audit.note')}
            placeholder={i.t('audit.noteHint')}
            value={note}
            onChangeText={setNote}
            maxLength={500}
            multiline
          />
          <Text variant="footnote" color="textSecondary">
            {i.t('audit.explain')}
          </Text>
          <Button
            title={i.t('audit.finish')}
            onPress={() => mut.mutate('finish')}
            loading={mut.isPending}
            disabled={!outcome || Array.from(note.trim()).length < 8}
          />
        </>
      )}
      {r.scope === 'payroll' && (r.canRequestRelease || r.releaseStatus === 'pending') && (
        <>
          <Text variant="footnote" color="textSecondary">
            {i.t('audit.releaseHint')}
          </Text>
          {r.canRequestRelease && (
            <Button title={i.t('audit.requestRelease')} onPress={() => mut.mutate('prepare')} loading={mut.isPending} />
          )}
          {r.canApproveRelease && (
            <Button title={i.t('audit.approveRelease')} onPress={() => mut.mutate('release')} loading={mut.isPending} />
          )}
        </>
      )}
      {mut.isError && <Notice error>{i.t('audit.recheck')}</Notice>}
    </RecordPanel>
  );
}
