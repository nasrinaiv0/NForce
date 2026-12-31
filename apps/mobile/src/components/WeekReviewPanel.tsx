import { localDateKey, formatDuration, type DateKey, type SortSpec } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';

import { keys, newIdempotencyKey } from '@/data/queries';
import { liveConfigured, supabase } from '@/data/supabase';
import {
  readWeekReview,
  verifiedWeekAction,
  weekActionArgs,
  type WeekAction,
  type WeekMember,
  type WeekViewer,
  type WeekChange,
  type WeekReview,
} from '@/data/weekReview';
import { useI18n } from '@/i18n';
import { useCopy, type Copy } from '@/i18n/copy';
import { activeWorkspace, backendStore, useBackend } from '@/state/backend';
import { Button } from './Button';
import { Pill } from './Display';
import { GridTable, type GridColumn } from './GridTable';
import { Card } from './Surface';
import { Text } from './Text';
import { DeskField, DeskSearch, Facts, Notice, RecordPanel, sortRows } from './Workspace';

function labels(l: Copy) {
  return {
    pending: l('Adjustment pending', 'Ajuste pendiente', 'Nakabinbing pagbabago'),
    review: l('Reconcile time', 'Conciliar horas', 'Suriin ang oras'),
    reviewed: l('Reconciled', 'Conciliado', 'Nasuri na'),
    submitted: l('Awaiting approval', 'En aprobación', 'Para sa pag-apruba'),
    approved: l('Approved', 'Aprobado', 'Aprubado'),
    returned: l('Returned', 'Devuelto', 'Ibinalik'),
    draft: l('Draft', 'Borrador', 'Burador'),
    stale: l('Resubmit required', 'Volver a enviar', 'Isumite ulit'),
    overtime: l('Overtime review', 'Revisar horas extra', 'Suriin ang overtime'),
    evidence: l('Check source records', 'Revisar registros', 'Suriin ang mga tala'),
    locked: l('Locked', 'Cerrado', 'Naka-lock'),
    submit: l('Submit timesheet', 'Enviar hoja de horas', 'Isumite ang oras'),
    return: l('Return for resubmission', 'Devolver para reenvío', 'Ibalik para isumite ulit'),
    prepare: l('Prepare for lock', 'Preparar cierre', 'Ihanda sa pag-lock'),
    lock: l('Lock week', 'Cerrar semana', 'I-lock ang linggo'),
  };
}
function current(v: WeekViewer) {
  const state = backendStore.get();
  return state.auth === 'signed_in' && state.userId === v.userId && activeWorkspace(state)?.organizationId === v.organizationId;
}

/** Optional, time-limited acceptance workflow. No legacy writes or local fallback. */
export function WeekReviewPanel({ period, scope }: { period: DateKey; scope: WeekViewer['scope'] }) {
  const { userId, auth } = useBackend((s) => s);
  const organizationId = activeWorkspace()?.organizationId;
  if (!liveConfigured || !userId || !organizationId || auth !== 'signed_in') return null;
  const viewer = { userId, organizationId, period, scope };
  return <WeekReviewTable key={[userId, organizationId, period, scope].join('.')} viewer={viewer} />;
}

type Selection = { id: string | null; version: string; operation?: WeekAction };
function WeekReviewTable({ viewer: v }: { viewer: WeekViewer }) {
  const i = useI18n(),
    l = useCopy(),
    qc = useQueryClient(),
    t = labels(l);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortSpec>({ key: 'name', direction: 'asc' });
  const [selected, setSelected] = useState<Selection>();
  const [evidence, setEvidence] = useState('');
  const [receipt, setReceipt] = useState('');
  const [notice, setNotice] = useState('');
  const personal = v.scope === 'self';
  const query = useQuery({
    queryKey: [...keys.all, 'week-review', v.organizationId, v.userId, v.scope, v.period],
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await supabase().rpc('week_review', {
        p_actor: v.userId,
        p_organization_id: v.organizationId,
        p_scope: v.scope,
        p_period_start: v.period,
      });
      if (error || !current(v)) throw new Error('Review unavailable.');
      return readWeekReview(data, v);
    },
  });
  const action = useMutation({
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    mutationFn: async ({ board, op }: { board: WeekReview; op: WeekAction }) => {
      if (!current(v) || selected?.version !== board.version || query.isFetching) throw new Error('Refresh before reviewing.');
      const args = weekActionArgs(board, v, op, evidence, receipt);
      const { data, error } = await supabase().rpc('apply_week_review', args);
      if (error || !current(v)) throw new Error('Review unavailable.');
      return verifiedWeekAction(data, op);
    },
    onSuccess: () => {
      setSelected(undefined);
      setEvidence('');
      setNotice(l('Saved. The week has been refreshed.', 'Guardado. Semana actualizada.', 'Nai-save. Na-update ang linggo.'));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.all });
    },
  });
  if (!query.data || query.isError || !current(v)) return null;
  const board = query.data;
  const person = board.rows.find((r) => r.userId === selected?.id);
  const op = selected?.operation;
  const stale = !!selected && selected.version !== board.version;
  const open = (id: string | null, operation?: WeekAction) => {
    if (action.isPending) return;
    setNotice('');
    setEvidence('');
    setReceipt(newIdempotencyKey());
    action.reset();
    setSelected({ id, version: board.version, ...(operation ? { operation } : {}) });
  };
  const hours = (n: number | null) => (n === null ? '—' : formatDuration(n));
  const employee = l('Employee', 'Empleado', 'Empleyado'),
    worked = l('Worked', 'Trabajado', 'Oras ng trabaho'),
    status = l('Status', 'Estado', 'Katayuan'),
    extra = l('Overtime', 'Horas extra', 'Overtime'),
    changes = l('Changes', 'Cambios', 'Mga pagbabago'),
    title = l('Weekly reconciliation', 'Conciliación semanal', 'Pagsusuri ng linggo');
  const needle = search.trim().toLocaleLowerCase();
  const rows = sortRows(
    board.rows.filter((r) =>
      (r.name + ' ' + t[r.state] + ' ' + r.changes.map((c) => c.date).join(' ')).toLocaleLowerCase().includes(needle),
    ),
    sort,
    {
      name: (r) => r.name,
      minutes: (r) => r.minutes ?? -1,
      overtime: (r) => r.overtime ?? -1,
      changes: (r) => r.changes.length,
      state: (r) => t[r.state],
    },
  );
  const columns: GridColumn<WeekMember>[] = [
    {
      key: 'name',
      sortKey: 'name',
      title: employee,
      width: 194,
      render: (r) => (
        <Text weight="600" color="primary">
          {r.name}
        </Text>
      ),
    },
    {
      key: 'minutes',
      sortKey: 'minutes',
      title: worked,
      width: 100,
      align: 'right',
      render: (r) => <Text tabular>{hours(r.minutes)}</Text>,
    },
    {
      key: 'ot',
      sortKey: 'overtime',
      title: extra,
      width: 106,
      align: 'right',
      render: (r) => <Text tabular>{hours(r.overtime)}</Text>,
    },
    {
      key: 'changes',
      sortKey: 'changes',
      title: changes,
      width: 104,
      align: 'right',
      render: (r) => <Text tabular>{r.changes.length}</Text>,
    },
    {
      key: 'state',
      sortKey: 'state',
      title: status,
      width: 204,
      render: (r) => <Pill label={t[r.state]} tone={r.state === 'locked' || r.state === 'approved' ? 'success' : 'warning'} />,
    },
  ];
  const own = personal ? rows[0] : undefined;
  const spans = (values: WeekChange['added']) =>
    values
      .map(
        (s) =>
          i.date(localDateKey(new Date(s.start), board.zone)) +
          ' · ' +
          i.time(s.start, board.zone) +
          ' – ' +
          (localDateKey(new Date(s.end), board.zone) === localDateKey(new Date(s.start), board.zone)
            ? ''
            : i.date(localDateKey(new Date(s.end), board.zone)) + ' · ') +
          i.time(s.end, board.zone),
      )
      .join(', ') || '—';
  const added = l('Added', 'Añadido', 'Idinagdag'),
    removed = l('Removed', 'Retirado', 'Inalis'),
    date = l('Date', 'Fecha', 'Petsa');
  const changeColumns: GridColumn<WeekChange>[] = [
    { key: 'date', title: date, width: 118, render: (c) => <Text>{i.date(c.date)}</Text> },
    { key: 'added', title: added, width: 192, render: (c) => <Text tabular>{spans(c.added)}</Text> },
    { key: 'removed', title: removed, width: 192, render: (c) => <Text tabular>{spans(c.removed)}</Text> },
    {
      key: 'action',
      title: status,
      width: 172,
      render: (c) => <Text color={c.canReview ? 'primary' : 'textSecondary'}>{t[c.state]}</Text>,
    },
  ];
  const chosenChange = op?.operation === 'review' ? person?.changes.find((c) => c.date === op.date) : undefined;
  const warning = l(
    'This approval locks the approved timesheets for every employee in the week.',
    'La aprobación cierra todas las hojas aprobadas de la semana.',
    'Ila-lock ang lahat ng aprubadong oras sa linggong ito.',
  );
  const approveTitle = op ? t[op.operation] : '';

  return (
    <Card style={{ gap: 12 }}>
      <Text variant="headline" accessibilityRole="header">
        {title}
      </Text>
      <Text color="textSecondary" variant="footnote">
        {l(
          'Test week · Server records only. No payments.',
          'Semana de prueba · Registros del servidor. Sin pagos.',
          'Linggo ng pagsubok · Mga tala sa server. Walang bayad na ipapadala.',
        )}
      </Text>
      {!!notice && <Notice>{notice}</Notice>}
      {own ? (
        <View style={{ gap: 10 }}>
          <Facts
            rows={[
              [worked, hours(own.minutes)],
              [extra, hours(own.overtime)],
              [status, t[own.state]],
            ]}
          />
          {own.canSubmit && (
            <Button
              title={t.submit}
              disabled={query.isFetching}
              onPress={() => open(own.userId, { operation: 'submit', userId: own.userId })}
            />
          )}
        </View>
      ) : (
        <>
          {board.outsideCount > 0 && (
            <Notice error>
              {l('Time outside the sealed roster', 'Registros fuera de la plantilla', 'Oras na wala sa opisyal na listahan') +
                ' · ' +
                board.outsideCount}
            </Notice>
          )}
          <DeskSearch
            value={search}
            onChange={setSearch}
            placeholder={l(
              'Employee, status or change date',
              'Empleado, estado o fecha del cambio',
              'Empleyado, katayuan o petsa ng pagbabago',
            )}
          />
          <GridTable
            rows={rows}
            columns={columns}
            rowKey={(r) => r.userId}
            rowLabel={(r) => r.name + ', ' + t[r.state]}
            onRowPress={(r) => open(r.userId)}
            emptyLabel={i.t('list.noMatches')}
            sort={sort}
            onSort={setSort}
            freezeFirst
            caption={title}
          />
          {(board.canLock || board.canPrepare) && (
            <Button
              title={board.canLock ? t.lock : t.prepare}
              disabled={query.isFetching}
              onPress={() => open(null, { operation: board.canLock ? 'lock' : 'prepare' })}
            />
          )}
          {board.prepared && !board.canLock && (
            <Notice>
              {l(
                'A different payroll reviewer must lock this week.',
                'Otro revisor de nómina debe cerrar la semana.',
                'Ibang tagasuri ng payroll ang dapat mag-lock ng linggo.',
              )}
            </Notice>
          )}
        </>
      )}
      {!!selected && (
        <RecordPanel
          wide={!op}
          busy={action.isPending}
          title={op ? approveTitle : (person?.name ?? title)}
          subtitle={[op && person?.name, i.date(v.period), board.zone].filter(Boolean).join(' · ')}
          close={() => {
            setSelected(undefined);
            setEvidence('');
          }}
        >
          {stale ? (
            <Notice error>
              {l(
                'The week changed. Close and reopen this review.',
                'La semana cambió. Cierre y vuelva a abrir.',
                'Nagbago ang linggo. Isara at buksan muli.',
              )}
            </Notice>
          ) : (
            <>
              {person && (
                <Facts
                  rows={[
                    [worked, hours(person.minutes)],
                    [extra, hours(person.overtime)],
                    [status, t[person.state]],
                  ]}
                />
              )}
              {person && !!person.unapprovedSeconds && (
                <Notice error>{t.overtime + ' · ' + person.unapprovedSeconds + ' s'}</Notice>
              )}
              {!op && person && !!person.changes.length && (
                <GridTable
                  columns={changeColumns}
                  rows={person.changes}
                  rowKey={(c) => c.date}
                  caption={changes}
                  rowLabel={(c) => i.date(c.date) + ', ' + t[c.state]}
                  onRowPress={(c) => {
                    if (c.canReview) open(person.userId, { operation: 'review', userId: person.userId, date: c.date });
                  }}
                />
              )}
              {!op && person?.canReturn && (
                <Button title={t.return} onPress={() => open(person.userId, { operation: 'return', userId: person.userId })} />
              )}
              {chosenChange && (
                <Facts
                  rows={[
                    [date, i.date(chosenChange.date)],
                    [added, spans(chosenChange.added)],
                    [removed, spans(chosenChange.removed)],
                  ]}
                />
              )}
              {op && (
                <>
                  {op.operation === 'lock' && <Notice>{warning}</Notice>}
                  {!person && (
                    <Facts
                      rows={[
                        [l('Employees', 'Empleados', 'Mga empleyado'), String(board.rows.length)],
                        [worked, hours(board.rows.reduce((n, r) => n + (r.minutes ?? 0), 0))],
                      ]}
                    />
                  )}
                  {op.operation !== 'submit' && (
                    <DeskField
                      editable={!action.isPending}
                      label={l(
                        'Evidence reference · 8–250 characters',
                        'Referencia de evidencia · 8–250 caracteres',
                        'Sanggunian · 8–250 character',
                      )}
                      value={evidence}
                      onChangeText={(s) => {
                        if (action.isError) {
                          action.reset();
                          setReceipt(newIdempotencyKey());
                        }
                        setEvidence(s);
                      }}
                      maxLength={250}
                    />
                  )}
                  {action.isError && (
                    <Notice error>
                      {l(
                        'Could not confirm the action. Check your access and the latest records.',
                        'No se pudo confirmar. Revise sus permisos y los registros.',
                        'Hindi makumpirma. Suriin ang access at pinakabagong tala.',
                      )}
                    </Notice>
                  )}
                  <Button
                    title={approveTitle}
                    loading={action.isPending}
                    disabled={query.isFetching || action.isPending || (op.operation !== 'submit' && evidence.trim().length < 8)}
                    onPress={() => action.mutate({ board, op })}
                  />
                </>
              )}
            </>
          )}
        </RecordPanel>
      )}
    </Card>
  );
}
