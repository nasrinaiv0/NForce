import { BatchApprovals } from './BatchApprovals';
import { rangeText } from './HourDetail';
import { useTableFilter } from '@/state/listViews';
import { TableFilters } from '@/components/TableFilters';
import { includesRow, reportingFields } from '@/data/tableFilters';
import { addDays, localDateKey, type ApprovalStatus, type DateKey, type SortSpec } from '@nforce/core';
import { router } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';

import { errorMessage, useApprovals, useDecide, useDirectory, useSession } from '@/data/queries';
import type { ApprovalItem, MyRequest, Person } from '@/data/types';
import { isReviewNote, type TimeChange } from '@/data/workforce';
import { useAdjustmentDecision, useAdjustments } from '@/data/workforceQueries';
import { haptics } from '@/design/haptics';
import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n, type I18n } from '@/i18n';
import { Button } from './Button';
import { Pill, type Tone } from './Display';
import { GridTable, type GridColumn } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { describeRequest } from './requestText';
import { DeskField, DeskTabs, Facts, Notice, PersonCell, RecordPanel, matches, signedDuration, sortRows } from './Workspace';

interface Review {
  key: string;
  name: string;
  team?: string;
  kind: string;
  summary: string;
  detail: string;
  status: ApprovalStatus;
  at: string;
  when: DateKey;
  canDecide: boolean;
  stage: string;
  item?: ApprovalItem;
  change?: TimeChange;
}

function requestRow(item: ApprovalItem, i: I18n): Review {
  const { summary, detail } = describeRequest(item, i);
  const p = item.payload;
  return {
    key: 'request-' + item.id,
    name: item.requester.name,
    team: item.teamName,
    kind: i.t(`approvals.kind.${item.kind}`),
    summary,
    detail,
    at: item.submittedAt,
    status: item.status,
    canDecide: item.canDecide,
    when: 'date' in p ? p.date : 'start' in p ? p.start : p.periodStart,
    stage: item.steps.find((x) => x.status === 'pending')?.approver.name ?? '—',
    item,
  };
}

export function changeRow(change: TimeChange, i: I18n): Review {
  return {
    key: 'change-' + change.id,
    name: change.name,
    kind: i.t('desk.adjustment'),
    summary: signedDuration(change.deltaMinutes),
    detail: change.reason,
    at: change.issuedAt,
    status: change.status,
    canDecide: change.canDecide,
    when: change.workDate,
    stage: change.status === 'pending' ? i.t('role.manager') : (change.decidedBy ?? '—'),
    change,
  };
}

const tones: Record<ApprovalStatus, Tone> = { approved: 'success', pending: 'warning', returned: 'danger', cancelled: 'neutral' };

export function ApprovalQueue({ preview = false }: { preview?: boolean }) {
  const i = useI18n();
  const { data: session } = useSession();
  const canReview = session?.modules.includes('approvals') === true;
  const requests = useApprovals(canReview);
  const changes = useAdjustments(canReview);
  const [scope, setScope] = useState<'action' | 'all'>('action');
  const [filter, setFilter] = useState('');
  const [criteria, setCriteria] = useTableFilter(preview?'approval-preview':'approvals');
  const directory = useDirectory(!preview && canReview);
  const lookup = reportingFields(directory.isError ? [] : (directory.data ?? []));
  const fields = (row: Review) => {
    const p = row.item?.payload;
    const org = lookup(row.item?.requester.id ?? row.change?.userId ?? '');
    return {
      ...org,
      team: row.team ?? org.team,
      name: row.name,
      kind: row.kind,
      status: i.t(`approvals.status.${row.status}`),
      start: row.when,
      end: p && 'end' in p ? p.end : p?.kind === 'timesheet' ? addDays(row.when, 6) : row.when,
    };
  };
  const rows = [
    ...(requests.isError ? [] : (requests.data ?? [])).map((item) => requestRow(item, i)),
    ...(changes.isError ? [] : (changes.data ?? [])).filter((c) => c.userId !== session?.user.id).map((c) => changeRow(c, i)),
  ];
  const needsAction = rows.filter((r) => r.canDecide);
  const active = preview?needsAction:(scope === 'all' ? rows : needsAction).filter((row) => includesRow(fields(row), criteria));
  const { isDesktop } = useResponsive();
  const t = useTheme();
  if (!session || (canReview && (requests.isLoading || changes.isLoading))) return <LoadingBlock rows={3} height={58} />;
  if (!canReview) return <Text color="textSecondary">{i.t('desk.unavailable')}</Text>;

  return (
    <View style={{ gap: 16 }}>
      {preview ? (
        <View style={s.spread}>
          <Text variant="headline" weight="700" accessibilityRole="header">
            {i.t('home.approvalsTitle')} · {needsAction.length}
          </Text>
          <Touchable
            onPress={() => router.navigate('/more/approvals')}
            feedback="none"
            hitSlop={8}
            accessibilityRole="link"
            accessibilityLabel={i.t('approvals.title')}
          >
            <Text color="primary" variant="label">
              {i.t('common.seeAll')}
            </Text>
          </Touchable>
        </View>
      ) : (
        <View style={[s.spread, !isDesktop && { flexDirection: 'column', alignItems: 'stretch' }]}>
          <DeskTabs
            value={scope}
            onChange={setScope}
            options={[
              { id: 'action', label: i.t('desk.inbox'), count: needsAction.length },
              { id: 'all', label: i.t('list.all'), count: rows.length },
            ]}
          />
          <View style={isDesktop ? { width: '49%', maxWidth: 468 } : undefined}>
            <TableFilters
              search={filter}
              setSearch={setFilter}
              placeholder={i.t('approvals.search')}
              rows={rows.map(fields)}
              value={criteria}
              onChange={setCriteria}
              today={localDateKey(new Date(), session.organization.timeZone)}
            />
          </View>
        </View>
      )}
      {requests.isError || changes.isError ? (
        <ErrorState
          onRetry={() => {
            void requests.refetch();
            void changes.refetch();
          }}
        />
      ) : null}
      <ReviewTable
        rows={active}
        allRows={rows}
        filter={filter}
        preview={preview}
        empty={filter || Object.keys(criteria).length ? i.t('list.noMatches') : i.t('home.approvalsNone')}
      />
      {!preview && active.length > 0 ? (
        <Text variant="footnote" color="textSecondary" style={{ paddingLeft: t.space.xs }}>
          {i.t('desk.approvalHint')}
        </Text>
      ) : null}
    </View>
  );
}

export function MyRequestsTable({ rows, person }: { rows: readonly MyRequest[]; person: Person }) {
  const i = useI18n();
  return (
    <ReviewTable
      rows={rows.map((r) => requestRow({ ...r, requester: person, canDecide: false }, i))}
      mine
      empty={i.t('timeoff.empty')}
    />
  );
}

export function ChangeHistory({ rows }: { rows: readonly TimeChange[] }) {
  const i = useI18n();
  return <ReviewTable rows={rows.map((r) => changeRow(r, i))} mine empty={i.t('desk.missing')} />;
}

function ReviewTable({
  rows,
  allRows = rows,
  mine = false,
  filter = '',
  preview = false,
  empty,
}: {
  rows: Review[];
  allRows?: Review[];
  mine?: boolean;
  filter?: string;
  preview?: boolean;
  empty: string;
}) {
  const i = useI18n();
  const { isDesktop, width } = useResponsive();
  const session = useSession();
  const [sort, setSort] = useState<SortSpec>({ key: 'at', direction: preview ? 'asc' : 'desc' });
  const [selected, setSelected] = useState<string>();
  const [notice, setNotice] = useState('');
  const row = allRows.find((r) => r.key === selected);
  const small = !isDesktop || width < 1060;
  const list = sortRows(
    rows.filter((r) =>
      matches(
        filter,
        r.name,
        r.kind,
        r.team,
        r.summary,
        r.detail,
        r.when,
        i.date(r.when),
        i.t(`approvals.status.${r.status}`),
        r.stage,
      ),
    ),
    sort,
    {
      name: (r) => r.name,
      kind: (r) => r.kind,
      at: (r) => r.at,
      status: (r) => r.status,
      when: (r) => r.when,
    },
  );
  const cols: GridColumn<Review>[] = [];
  if (!mine)
    cols.push({
      key: 'name',
      title: i.t('desk.people'),
      width: small ? 154 : 204,
      sortKey: 'name',
      render: (r) => <PersonCell name={r.name} compact={small} meta={small ? r.kind : (r.team ?? r.change?.issuedBy)} />,
    });
  if (!small || mine)
    cols.push({
      key: 'kind',
      title: i.t('field.kind'),
      width: mine ? 155 : 139,
      sortKey: 'kind',
      render: (r) => (
        <Text variant="subhead" weight="500">
          {r.kind}
        </Text>
      ),
    });
  cols.push({
    key: 'when',
    title: i.t('field.date'),
    width: small ? 120 : 145,
    sortKey: 'when',
    render: (r) => (
      <View style={{ gap: 2 }}>
        <Text variant="footnote" weight="600" tabular>
          {i.date(r.when)}
        </Text>
        {(small || mine) && (
          <Text variant="caption" color="textSecondary" numberOfLines={1}>
            {r.summary}
          </Text>
        )}
      </View>
    ),
  });
  if (!small && !mine)
    cols.push({
      key: 'summary',
      title: i.t('desk.summary'),
      width: 175,
      render: (r) => (
        <Text variant="footnote" color="textSecondary" numberOfLines={2}>
          {r.summary}
        </Text>
      ),
    });
  cols.push({
    key: 'status',
    title: i.t('field.status'),
    width: 124,
    sortKey: 'status',
    render: (r) => (
      <View style={{ alignItems: 'flex-start' }}>
        <Pill tone={tones[r.status]} label={i.t(`approvals.status.${r.status}`)} dot />
      </View>
    ),
  });
  if (!preview)
    cols.push({
      key: 'stage',
      title: i.t('field.stage'),
      width: 146,
      render: (r) => (
        <Text variant="footnote" color="textSecondary">
          {r.status === 'pending' ? r.stage : '—'}
        </Text>
      ),
    });
  if (!preview)
    cols.push({
      key: 'at',
      title: i.t('field.submitted'),
      width: 121,
      sortKey: 'at',
      render: (r) => (
        <Text variant="footnote" color="textSecondary" tabular>
          {i.date(localDateKey(new Date(r.at), session.data?.organization.timeZone ?? 'UTC'), { month: 'short', day: 'numeric' })}
        </Text>
      ),
    });
  return (
    <View style={{ gap: 12 }}>
      {notice ? <Notice>{notice}</Notice> : null}
      {!preview&&!mine&&session.data&&<BatchApprovals key={session.data.organization.id+'|'+session.data.user.id}
        viewer={session.data.user.id} visible={list} done={setNotice}/>}
      <GridTable tools={{id:'approvals',area:'approvals'}}
        columns={cols}
        rows={preview ? list.slice(0, 5) : list}
        rowKey={(r) => r.key}
        emptyLabel={empty}
        caption={i.t('desk.approvalTable')}
        sort={preview ? undefined : sort}
        onSort={preview ? undefined : setSort}
        rowLabel={(r) => [r.name, r.kind, r.summary, i.date(r.when), i.t(`approvals.status.${r.status}`)].join(', ')}
        onRowPress={(r) => {
          setSelected(r.key);
          setNotice('');
        }}
      />
      {row && (
        <ReviewDetails
          key={row.key}
          row={row}
          close={() => setSelected(undefined)}
          onDone={(msg) => {
            setNotice(msg);
            setSelected(undefined);
          }}
        />
      )}
    </View>
  );
}

function ReviewDetails({ row, close, onDone }: { row: Review; close: () => void; onDone: (message: string) => void }) {
  const i = useI18n();
  const session = useSession();
  const zone = session.data?.organization.timeZone ?? 'UTC';
  const decision = useDecide();
  const change = useAdjustmentDecision();
  const busy = decision.isPending || change.isPending;
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const item = row.item;
  const c = row.change;
  const payload = item?.payload;
  const endorse = item?.actingAs === 'supervisor' && item.steps.some((s) => s.level === 'manager');
  const action = endorse ? i.t('approvals.endorse') : i.t('approvals.approve');
  const time = (at: string) =>
    i.date(localDateKey(new Date(at), zone), { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + i.time(at, zone);
  const submit = async () => {
    if (busy || !row.canDecide) return;
    setError('');
    const args = { decision: returning ? ('return' as const) : ('approve' as const), ...(returning ? { reason: reason.trim() } : {}) };
    try {
      if (c) await change.mutateAsync({ id: c.id, ...args });
      else if (item) await decision.mutateAsync({ id: item.id, ...args });
      const message = returning ? i.t('approvals.returned') : endorse ? i.t('desk.endorsed') : i.t('approvals.approved');
      haptics.success();
      AccessibilityInfo.announceForAccessibility(message);
      onDone(message);
    } catch (e) {
      haptics.error();
      setError(errorMessage(e, i.t('common.errorBody')));
    }
  };
  return (
    <RecordPanel title={row.name} subtitle={row.kind} close={close} busy={busy}>
      <View style={{ alignItems: 'flex-start', gap: 8 }}>
        <Pill dot label={i.t(`approvals.status.${row.status}`)} tone={tones[row.status]} />
        <Text variant="title2" tabular>
          {row.summary}
        </Text>
        <Text variant="body" selectable>
          {row.detail}
        </Text>
        {payload?.kind === 'leave' && !!payload.note && (
          <Text variant="subhead" color="textSecondary" selectable>
            {payload.note}
          </Text>
        )}
      </View>
      <Facts
        rows={[
          [i.t('field.submitted'), time(row.at)],
          ...(c
            ? ([
                [i.t('field.date'), i.date(c.workDate)],
                [i.t('field.requester'), c.issuedBy],
                ...(c.ranges?[[i.t('field.hours')+' · '+zone,c.ranges.map(s=>rangeText(s,c.workDate,zone)).join('\n')] as const]:[]),
              ] as const)
            : []),
          ...(payload?.kind === 'correction' && payload.requestedAt
            ? ([[i.t('timesheet.col.out'), time(payload.requestedAt)]] as const)
            : []),
          ...(c?.decidedBy ? ([[i.t(c.direct ? 'desk.appliedBy' : 'desk.reviewedBy'), c.decidedBy]] as const) : []),
          ...(c?.decidedAt ? ([[i.t('desk.completed'), time(c.decidedAt)]] as const) : []),
          ...(row.status === 'pending' ? ([[i.t('field.stage'), row.stage]] as const) : []),
        ]}
      />
      {c?.decisionReason && (
        <Text variant="body" selectable>
          {c.decisionReason}
        </Text>
      )}
      {item && (
        <GridTable tools={{id:'time-history',area:'time'}}
          columns={[
            {
              key: 'step',
              title: i.t('desk.review'),
              width: 164,
              render: (s) => <PersonCell compact name={s.approver.name} meta={i.t(`approvals.level.${s.level}`)} />,
            },
            {
              key: 'status',
              title: i.t('field.status'),
              width: 122,
              render: (s) => <Text variant="subhead">{i.t(`approvals.step.${s.status}`)}</Text>,
            },
            {
              key: 'date',
              title: i.t('field.date'),
              width: 140,
              render: (s) => <Text variant="footnote">{s.decidedAt ? time(s.decidedAt) : '—'}</Text>,
            },
          ]}
          rows={item.steps}
          rowKey={(s) => s.level}
          caption={i.t('timesheet.history')}
        />
      )}
      {item?.steps.map((s) =>
        s.reason ? (
          <Text key={s.level} variant="subhead" selectable>
            {s.approver.name} · {s.reason}
          </Text>
        ) : null,
      )}
      {row.canDecide && (
        <>
          {item?.actingAs === 'manager' && item.steps.some((x) => x.level === 'supervisor' && x.status === 'pending') && (
            <Text variant="footnote" color="textSecondary">
              {i.t('approvals.managerOverride')}
            </Text>
          )}
          {returning && (
            <DeskField
              label={i.t('desk.reason')}
              placeholder={i.t('approvals.returnPlaceholder')}
              value={reason}
              onChangeText={setReason}
              multiline
              autoFocus
              maxLength={500}
            />
          )}
          {error ? <Notice error>{error}</Notice> : null}
          <View style={s.actions}>
            <Button
              title={returning ? i.t('approvals.return') : action}
              variant={returning ? 'destructive' : 'filled'}
              loading={busy}
              disabled={returning && !isReviewNote(reason)}
              onPress={() => void submit()}
              style={s.action}
            />
            <Button
              title={returning ? i.t('common.cancel') : i.t('approvals.return')}
              variant="plain"
              disabled={busy}
              onPress={() => setReturning(!returning)}
              style={s.secondary}
            />
          </View>
        </>
      )}
    </RecordPanel>
  );
}
const s = StyleSheet.create({
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { flexGrow: 1, flexBasis: 160 },
  secondary: { flexGrow: 1, flexBasis: 90 },
});
