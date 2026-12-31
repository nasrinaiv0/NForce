import { addDays, formatDuration, localDateKey, type DateKey } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { View } from 'react-native';
import { Button } from '@/components/Button';
import { DeskSelect, MoreRows } from '@/components/DeskChoices';
import { GridTable } from '@/components/GridTable';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { DeskField, DeskSearch, DeskTabs, Facts, Notice, PersonCell, RecordPanel, matches } from '@/components/Workspace';
import {
  observedValue,
  validReviewPeriod,
  type Performance,
  type ReviewCommand,
  type ReviewGoal,
  type ReviewPeriod,
  type ReviewRow,
} from '@/data/performance';
import { currentApi, errorMessage, keys, newIdempotencyKey, useSession } from '@/data/queries';
import { useViewerKey } from '@/data/workforceQueries';
import { useNow } from '@/hooks/useNow';
import { useCopy, type Copy } from '@/i18n/copy';

const wrap = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 } as const;
const field = { flexGrow: 1, flexBasis: 164, maxWidth: 400 } as const;
type Tab = 'reviews' | 'goals' | 'summary';
type Panel =
  | { kind: 'review'; id: string; version: number }
  | { kind: 'start' }
  | { kind: 'goal' }
  | { kind: 'archive'; id: string };
const metrics = (l: Copy) => ({
  completion: l('Completion rate', 'Porcentaje completado', 'Porsiyento ng natapos'),
  hours: l('Approved hours', 'Horas aprobadas', 'Aprubadong oras'),
  tasks: l('Finished tasks', 'Tareas finalizadas', 'Natapos na gawain'),
});
const stages = (l: Copy) => ({
  reflect: l('Self-review', 'Autoevaluación', 'Sariling pagsusuri'),
  feedback: l('Feedback', 'Comentarios', 'Puna'),
  publish: l('Final review', 'Revisión final', 'Huling pagsusuri'),
  acknowledge: l('Acknowledgment', 'Acuse de recibo', 'Pagkilala'),
  completed: l('Completed', 'Completada', 'Tapos'),
});
const number = (metric: ReviewGoal['metric'], value: number | null) =>
  value === null ? '—' : value + (metric === 'hours' ? ' h' : metric === 'completion' ? '%' : '');
const span = (p: ReviewPeriod) => p.from + ' – ' + p.to;
const stageName = (l: Copy, r: ReviewRow) => stages(l)[r.stage];
export default function PerformanceScreen() {
  const session = useSession(),
    viewer = useViewerKey();
  const { user } = useLocalSearchParams<{ user?: string }>();
  if (session.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void session.refetch()} />
      </Screen>
    );
  if (!session.data)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  return (
    <Reviews
      key={JSON.stringify([viewer, user])}
      zone={session.data.organization.timeZone}
      initialUser={typeof user === 'string' ? user : ''}
    />
  );
}
function Reviews({ zone, initialUser }: { zone: string; initialUser: string }) {
  const viewer = useViewerKey(),
    backend = currentApi(),
    l = useCopy();
  const today = localDateKey(useNow(60000), zone);
  const [from, setFrom] = useState<string>(() => addDays(today, -27)),
    [to, setTo] = useState<string>(today);
  const [tab, choose] = useState<Tab>('reviews'),
    [panel, show] = useState<Panel>();
  const [person, filter] = useState(initialUser),
    [stage, pick] = useState(''),
    [search, change] = useState('');
  const [saved, notify] = useState(false),
    [take, limit] = useState(50);
  const valid = validReviewPeriod(from, to, today);
  const q = useQuery({
    queryKey: [...keys.all, 'performance', ...viewer, from, to],
    queryFn: () => backend.performance({ from: from as DateKey, to: to as DateKey }),
    staleTime: 0,
    refetchInterval: 30000,
    gcTime: 0,
    retry: false,
    enabled: valid,
  });
  const w = q.isError ? undefined : q.data;
  const labels = stages(l),
    metric = metrics(l),
    summary = l('Departments', 'Departamentos', 'Mga departamento');
  const open = (next?: Panel) => {
    show(next);
    notify(false);
  };
  const targets = w?.people.filter((p) => p.authority !== 'self') ?? [];
  const canStart =
    targets.length > 0 &&
    w?.goals.some((g) => !g.archived && targets.some((t) => !g.departmentId || g.departmentId === t.departmentId));
  const people = new Map(w?.people.map((p) => [p.id, p]));
  const goals = new Map(w?.goals.map((g) => [g.id, g]));
  const rows =
    w?.rows.filter(
      (r) =>
        (!person || r.userId === person) &&
        (!stage || (stage === 'action' ? r.actions.length > 0 : r.stage === stage)) &&
        matches(search, people.get(r.userId)?.name, people.get(r.userId)?.department, goals.get(r.goalId)?.title),
    ) ?? [];
  const employee = l('Employee', 'Empleado', 'Empleyado'),
    goal = l('Goal', 'Objetivo', 'Layunin'),
    target = l('Target', 'Meta', 'Target');
  return (
    <Screen maxWidth={1510} onRefresh={valid ? () => q.refetch() : undefined}>
      <View style={{ ...wrap, alignItems: 'center', justifyContent: 'space-between' }}>
        <DeskTabs<Tab>
          value={tab}
          onChange={(v) => {
            choose(v);
            notify(false);
          }}
          options={[
            { id: 'reviews', label: l('Reviews', 'Evaluaciones', 'Mga pagsusuri') },
            { id: 'goals', label: l('Goals', 'Objetivos', 'Mga layunin') },
            ...((w && w.scope !== 'personal') || tab === 'summary' ? [{ id: 'summary' as const, label: summary }] : []),
          ]}
        />

        {tab === 'reviews' && valid && canStart && (
          <Button
            title={l('Start review', 'Iniciar evaluación', 'Simulan ang pagsusuri')}
            onPress={() => open({ kind: 'start' })}
          />
        )}
        {tab === 'goals' && w?.manage && (
          <Button title={l('New goal', 'Nuevo objetivo', 'Bagong layunin')} onPress={() => open({ kind: 'goal' })} />
        )}
      </View>
      {(tab !== 'goals' || !valid) && (
        <View style={wrap}>
          <View style={field}>
            <DeskField
              label={l('From', 'Desde', 'Mula')}
              value={from}
              maxLength={10}
              placeholder="YYYY-MM-DD"
              onChangeText={setFrom}
            />
          </View>
          <View style={field}>
            <DeskField
              label={l('Through', 'Hasta', 'Hanggang')}
              value={to}
              maxLength={10}
              placeholder="YYYY-MM-DD"
              onChangeText={setTo}
            />
          </View>
          {tab === 'reviews' && w && (
            <>
              {w.people.length > 1 && (
                <View style={{ ...field, flexGrow: 2 }}>
                  <DeskSelect
                    label={employee}
                    value={person}
                    onChange={filter}
                    options={[
                      { id: '', label: l('All employees', 'Todo el personal', 'Lahat ng empleyado') },
                      ...w.people.map((p) => ({ id: p.id, label: p.name, meta: p.department })),
                    ]}
                  />
                </View>
              )}
              <View style={field}>
                <DeskSelect
                  label={l('Stage', 'Etapa', 'Yugto')}
                  value={stage}
                  onChange={pick}
                  options={[
                    { id: '', label: l('All stages', 'Todas las etapas', 'Lahat ng yugto') },
                    { id: 'action', label: l('Needs my action', 'Requiere mi acción', 'Kailangan ko ng aksyon') },
                    ...Object.entries(labels).map(([id, label]) => ({ id, label })),
                  ]}
                />
              </View>
              <View style={{ ...field, flexGrow: 2 }}>
                <DeskSearch
                  value={search}
                  onChange={change}
                  placeholder={l('Name, department or goal', 'Nombre, área u objetivo', 'Pangalan, departamento o layunin')}
                />
              </View>
            </>
          )}
        </View>
      )}
      {!valid ? (
        <Notice error>
          {l(
            'Select up to 366 days through today.',
            'Elige hasta 366 días hasta hoy.',
            'Pumili ng hanggang 366 araw hanggang ngayon.',
          )}
        </Notice>
      ) : q.isError ? (
        <ErrorState onRetry={() => void q.refetch()} />
      ) : !w ? (
        <LoadingBlock />
      ) : (
        <>
          {saved && <Notice>{l('Changes saved.', 'Cambios guardados.', 'Na-save ang mga pagbabago.')}</Notice>}
          {tab === 'reviews' && (
            <>
              <Text variant="footnote" color="textSecondary">
                {l(
                  'All open reviews and reviews completed for periods ending in these dates. New reviews use the selected dates.',
                  'Evaluaciones abiertas y completadas con fin de período en estas fechas. Las nuevas usan el período elegido.',
                  'Lahat ng bukas at mga tapos na pagsusuri para sa mga panahong nagtapos sa mga petsang ito. Ito rin ang mga petsa ng bagong pagsusuri.',
                )}
              </Text>
              <GridTable<ReviewRow>
                caption={l('Employee reviews', 'Evaluaciones del personal', 'Pagsusuri ng empleyado')}
                freezeFirst
                rows={rows.slice(0, take)}
                rowKey={(r) => r.id}
                emptyLabel={l('No reviews in this view.', 'No hay evaluaciones en esta vista.', 'Walang pagsusuri rito.')}
                rowLabel={(r) => [people.get(r.userId)?.name, goals.get(r.goalId)?.title, span(r), stageName(l, r)].join(' · ')}
                onRowPress={(r) => open({ kind: 'review', id: r.id, version: r.version })}
                columns={[
                  {
                    key: 'employee',
                    title: employee,
                    width: 168,
                    render: (r) => <PersonCell name={people.get(r.userId)!.name} meta={people.get(r.userId)!.department} />,
                  },
                  {
                    key: 'period',
                    title: l('Period', 'Período', 'Panahon'),
                    width: 197,
                    render: (r) => (
                      <Text tabular variant="subhead">
                        {span(r)}
                      </Text>
                    ),
                  },
                  { key: 'goal', title: goal, width: 159, render: (r) => <Text>{goals.get(r.goalId)!.title}</Text> },
                  {
                    key: 'target',
                    title: target,
                    align: 'right',
                    width: 88,
                    render: (r) => {
                      const g = goals.get(r.goalId)!;
                      return <Text tabular>{number(g.metric, g.target)}</Text>;
                    },
                  },
                  {
                    key: 'observation',
                    title: l('At opening', 'Al inicio', 'Sa simula'),
                    align: 'right',
                    width: 102,
                    render: (r) => <Text tabular>{number(goals.get(r.goalId)!.metric, r.observed)}</Text>,
                  },
                  {
                    key: 'stage',
                    title: l('Stage', 'Etapa', 'Yugto'),
                    width: 140,
                    render: (r) => (
                      <Text weight="600" color={r.actions.length ? 'primary' : 'textSecondary'}>
                        {stageName(l, r)}
                      </Text>
                    ),
                  },
                ]}
              />
              <MoreRows count={rows.length} take={take} show={() => limit(take + 50)} />
            </>
          )}
          {tab === 'goals' && (
            <>
              <Text variant="footnote" color="textSecondary">
                {l(
                  'A review records the result when opened. Retiring a goal preserves existing reviews.',
                  'Cada evaluación guarda el resultado inicial. Retirar un objetivo conserva las evaluaciones.',
                  'Itinatala ang resulta sa simula. Mananatili ang naunang pagsusuri kahit alisin ang layunin.',
                )}
              </Text>
              <GridTable<ReviewGoal>
                caption={goal}
                rows={w.goals.filter((g) => !g.archived)}
                rowKey={(g) => g.id}
                {...(w.manage
                  ? { onRowPress: (g: ReviewGoal) => open({ kind: 'archive', id: g.id }), rowLabel: (g: ReviewGoal) => g.title }
                  : {})}
                emptyLabel={l('No active goals.', 'Sin objetivos activos.', 'Walang aktibong layunin.')}
                columns={[
                  { key: 'title', title: goal, width: 208, render: (g) => <Text weight="600">{g.title}</Text> },
                  {
                    key: 'department',
                    title: l('Department', 'Departamento', 'Departamento'),
                    width: 162,
                    render: (g) => (
                      <Text>
                        {g.departmentId
                          ? (w.departments.find((d) => d.id === g.departmentId)?.name ??
                            w.people.find((p) => p.departmentId === g.departmentId)?.department ??
                            '—')
                          : l('All', 'Todos', 'Lahat')}
                      </Text>
                    ),
                  },
                  {
                    key: 'metric',
                    title: l('Measure', 'Medida', 'Sukatan'),
                    width: 165,
                    render: (g) => <Text>{metric[g.metric]}</Text>,
                  },
                  {
                    key: 'target',
                    title: target,
                    width: 108,
                    align: 'right',
                    render: (g) => <Text tabular>{number(g.metric, g.target)}</Text>,
                  },
                ]}
              />
            </>
          )}
          {tab === 'summary' && w.scope !== 'personal' && <DepartmentSummary w={w} />}
          {panel && (
            <ReviewPanel
              w={w}
              initialUser={person}
              panel={panel}
              close={() => show(undefined)}
              done={() => {
                show(undefined);
                notify(true);
                if (panel.kind === 'start') {
                  pick('');
                  change('');
                }
              }}
            />
          )}
        </>
      )}
    </Screen>
  );
}
function DepartmentSummary({ w }: { w: Performance }) {
  const l = useCopy(),
    m = metrics(l);
  return (
    <>
      <Text variant="headline">
        {w.scope === 'organization'
          ? l('Organization totals', 'Totales de la organización', 'Kabuuan ng organisasyon')
          : l('My reports', 'Mi equipo', 'Aking koponan')}
      </Text>
      <Text variant="footnote" color="textSecondary">
        {l(
          'Tasks due in this period and full approved or locked weeks. A dash means no tasks were due.',
          'Tareas que vencen en el período y semanas completas aprobadas o cerradas. Un guion indica que no hubo vencimientos.',
          'Mga gawaing dapat matapos at buong linggong aprubado o naka-lock. Ang gitling ay walang takdang gawain.',
        )}
      </Text>
      <GridTable
        rows={w.summary}
        rowKey={(s) => s.departmentId ?? 'unassigned'}
        columns={[
          {
            key: 'name',
            title: l('Department', 'Departamento', 'Departamento'),
            width: 185,
            render: (s) => <Text weight="600">{s.department}</Text>,
          },
          {
            key: 'headcount',
            title: l('Employees', 'Empleados', 'Empleyado'),
            width: 102,
            align: 'right',
            render: (s) => <Text tabular>{s.headcount}</Text>,
          },
          {
            key: 'due',
            title: l('Tasks due', 'Tareas previstas', 'Takdang gawain'),
            width: 110,
            align: 'right',
            render: (s) => <Text tabular>{s.due}</Text>,
          },
          { key: 'done', title: m.tasks, width: 122, align: 'right', render: (s) => <Text tabular>{s.finished}</Text> },
          {
            key: 'rate',
            title: m.completion,
            width: 138,
            align: 'right',
            render: (s) => <Text tabular>{number('completion', observedValue(s, 'completion'))}</Text>,
          },
          {
            key: 'hours',
            title: m.hours,
            width: 145,
            align: 'right',
            render: (s) => <Text tabular>{formatDuration(s.approvedMinutes)}</Text>,
          },
        ]}
      />
    </>
  );
}

function ReviewPanel({
  w,
  initialUser,
  panel,
  close,
  done,
}: {
  w: Performance;
  initialUser: string;
  panel: Panel;
  close: () => void;
  done: () => void;
}) {
  const l = useCopy(),
    qc = useQueryClient(),
    backend = currentApi();
  const [name, rename] = useState(''),
    [metric, setMetric] = useState<ReviewGoal['metric']>('completion');
  const [target, setTarget] = useState(''),
    [dept, setDept] = useState('');
  const eligible = w.people.filter(
    (p) => p.authority !== 'self' && w.goals.some((g) => !g.archived && (!g.departmentId || g.departmentId === p.departmentId)),
  );
  const [member, assign] = useState(() => (eligible.some((p) => p.id === initialUser) ? initialUser : ''));
  const p = eligible.find((p) => p.id === member);
  const [objective, select] = useState(''),
    [note, write] = useState(''),
    [score, rate] = useState('');
  const [returning, sendBack] = useState(false);
  const active = w.goals.filter((g) => !g.archived && (!g.departmentId || g.departmentId === p?.departmentId));
  const row = panel.kind === 'review' ? w.rows.find((r) => r.id === panel.id) : null;
  const goal = w.goals.find((g) => g.id === (panel.kind === 'archive' ? panel.id : row?.goalId));
  const current = w.people.find((person) => person.id === row?.userId);
  const stale =
    (panel.kind === 'review' && row?.version !== panel.version) ||
    (panel.kind === 'archive' && (!goal || goal.archived || !w.manage)) ||
    (panel.kind === 'goal' && !w.manage);
  const receipt = useRef<{ body: string; key: string } | undefined>(undefined);
  const mutation = useMutation({
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    mutationFn: async (cmd: ReviewCommand) => {
      if (currentApi() !== backend || stale) throw new Error('Workspace changed.');
      const body = JSON.stringify(cmd);
      if (receipt.current?.body !== body) receipt.current = { body, key: newIdempotencyKey() };
      return backend.reviewChange(cmd, receipt.current.key);
    },
    onSuccess: async () => {
      if (backend !== currentApi()) return;
      await qc.invalidateQueries({ queryKey: [...keys.all, 'performance'] });
      done();
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey: [...keys.all, 'performance'] });
    },
  });
  const title =
    panel.kind === 'goal'
      ? l('New goal', 'Nuevo objetivo', 'Bagong layunin')
      : panel.kind === 'start'
        ? l('Start review', 'Iniciar evaluación', 'Simulan ang pagsusuri')
        : (goal?.title ?? '—');
  const m = metrics(l),
    busy = mutation.isPending;
  const action = returning ? 'return' : row?.actions[0];
  const button = {
    reflect: l('Submit self-review', 'Enviar autoevaluación', 'Isumite ang sariling pagsusuri'),
    feedback: l('Send for final review', 'Enviar a revisión final', 'Ipadala sa huling pagsusuri'),
    return: l('Return feedback', 'Devolver comentarios', 'Ibalik ang puna'),
    publish: l('Publish feedback', 'Publicar comentarios', 'Ibahagi ang puna'),
    acknowledge: l('Acknowledge receipt', 'Confirmar recepción', 'Kilalanin ang pagtanggap'),
  };
  const command = (): ReviewCommand | undefined => {
    if (stale) return;
    if (
      panel.kind === 'goal' &&
      name.trim().length >= 3 &&
      /^\d+(\.\d{1,2})?$/.test(target.trim()) &&
      Number(target) > 0 &&
      Number(target) <= (metric === 'completion' ? 100 : 100000) &&
      (metric !== 'tasks' || Number.isInteger(Number(target)))
    )
      return { action: 'goal', title: name.trim(), metric, target: Number(target), departmentId: dept || null };
    if (panel.kind === 'start' && p && active.some((g) => g.id === objective))
      return { action: 'start', from: w.from, to: w.to, userId: p.id, goalId: objective };
    if (panel.kind === 'archive' && goal) return { action: 'archive', id: goal.id };
    if (panel.kind !== 'review' || !row || !action || !row.actions.includes(action)) return;
    const step = { id: row.id, version: row.version };
    if (action === 'acknowledge' || action === 'publish') return { ...step, action };
    if (note.trim().length < 8) return;
    if (action === 'feedback') return score ? { ...step, action, note, score: Number(score) } : undefined;
    return { ...step, action, note };
  };
  const cmd = command();
  const submit =
    panel.kind === 'goal'
      ? l('Save goal', 'Guardar objetivo', 'I-save ang layunin')
      : panel.kind === 'start'
        ? l('Request self-review', 'Solicitar autoevaluación', 'Humiling ng pagsusuri')
        : panel.kind === 'archive'
          ? l('Retire goal', 'Retirar objetivo', 'Iretiro ang layunin')
          : action
            ? button[action]
            : '';
  return (
    <RecordPanel
      title={title}
      subtitle={panel.kind === 'start' ? span(w) : current && row ? current.name + ' · ' + span(row) : ''}
      close={close}
      busy={busy}
    >
      {stale ? (
        <Notice error>
          {l('This record changed. Reopen it.', 'El registro cambió. Vuelve a abrirlo.', 'Nagbago ang tala. Buksan muli.')}
        </Notice>
      ) : (
        <>
          {panel.kind === 'goal' && (
            <>
              <DeskField
                label={l('Goal name', 'Nombre del objetivo', 'Pangalan ng layunin')}
                value={name}
                maxLength={100}
                onChangeText={rename}
              />
              <DeskSelect
                label={l('Department', 'Departamento', 'Departamento')}
                value={dept}
                onChange={setDept}
                options={[
                  { id: '', label: l('All departments', 'Todas las áreas', 'Lahat ng departamento') },
                  ...w.departments.map((d) => ({ id: d.id, label: d.name })),
                ]}
              />
              <DeskSelect<ReviewGoal['metric']>
                label={l('Measure', 'Medida', 'Sukatan')}
                value={metric}
                onChange={setMetric}
                options={(['completion', 'tasks', 'hours'] as const).map((id) => ({ id, label: m[id] }))}
              />
              <DeskField
                label={l('Target', 'Meta', 'Target') + ' · ' + m[metric]}
                value={target}
                onChangeText={setTarget}
                keyboardType="decimal-pad"
                maxLength={9}
                placeholder={metric === 'completion' ? '1–100 %' : metric === 'tasks' ? '10' : '40.5'}
              />
            </>
          )}
          {panel.kind === 'archive' && (
            <Notice>
              {l(
                'This goal will no longer be available for new reviews. Existing reviews will stay accessible.',
                'Se retira de evaluaciones nuevas. Las existentes seguirán disponibles.',
                'Hindi na magagamit ang layuning ito sa mga bagong pagsusuri. Mananatili ang mga nauna.',
              )}
            </Notice>
          )}
          {panel.kind === 'start' && (
            <>
              <DeskSelect
                label={l('Employee', 'Empleado', 'Empleyado')}
                value={member}
                onChange={(id) => {
                  assign(id);
                  select('');
                }}
                options={eligible.map((e) => ({ id: e.id, label: e.name, meta: e.department }))}
              />
              <DeskSelect
                label={l('Goal', 'Objetivo', 'Layunin')}
                value={objective}
                disabled={!p}
                onChange={select}
                options={active.map((g) => ({
                  id: g.id,
                  label: g.title,
                  meta: m[g.metric] + ' · ' + number(g.metric, g.target),
                }))}
              />
              <Text variant="footnote" color="textSecondary">
                {l(
                  'The employee submits a self-review first. A separate manager or HR reviewer must publish the feedback.',
                  'El empleado se evalúa primero. Otro gerente o RR. HH. debe publicar los comentarios.',
                  'Empleyado muna ang susuri sa sarili. Ibang manager o HR ang maglalathala ng puna.',
                )}
              </Text>
            </>
          )}
          {panel.kind === 'review' && row && goal && (
            <>
              <Facts
                rows={[
                  [l('Stage', 'Etapa', 'Yugto'), stageName(l, row)],
                  [l('Measure', 'Medida', 'Sukatan'), m[goal.metric]],
                  [l('Target', 'Meta', 'Target'), number(goal.metric, goal.target)],
                  [l('At opening', 'Al inicio', 'Sa simula'), number(goal.metric, row.observed)],
                ]}
              />
              {(
                [
                  [stages(l).reflect, row.reflection],
                  [stages(l).feedback + (row.score ? ' · ' + row.score + '/5' : ''), row.feedback],
                  [l('Changes requested', 'Cambios solicitados', 'Hiniling na pagbabago'), row.returned],
                ] as const
              ).map(([label, value]) =>
                value ? (
                  <View key={label} style={{ gap: 3 }}>
                    <Text variant="label">{label}</Text>
                    <Text selectable>{value}</Text>
                  </View>
                ) : null,
              )}
              {action === 'feedback' && (
                <DeskSelect
                  label={l('Rating out of 5', 'Calificación de 5', 'Marka sa 5')}
                  options={['1', '2', '3', '4', '5'].map((id) => ({ id, label: id + ' / 5' }))}
                  value={score}
                  onChange={rate}
                />
              )}
              {(action === 'reflect' || action === 'feedback' || action === 'return') && (
                <DeskField
                  multiline
                  label={
                    (action === 'return'
                      ? l('Reason for return', 'Motivo de devolución', 'Dahilan ng pagbabalik')
                      : stages(l)[action]) + ' · 8–2,000'
                  }
                  value={note}
                  onChangeText={write}
                  maxLength={2000}
                  style={{ minHeight: 105, textAlignVertical: 'top' }}
                />
              )}
              {action === 'publish' && (
                <Notice>
                  {l(
                    'The employee will see this feedback and rating.',
                    'El empleado verá la calificación y los comentarios.',
                    'Makikita ng empleyado ang puna at marka.',
                  )}
                </Notice>
              )}
              {row.stage === 'publish' && !action && (
                <Notice>
                  {l(
                    'Waiting for an independent manager or HR reviewer.',
                    'En espera de otro gerente o RR. HH.',
                    'Naghihintay ng ibang manager o HR.',
                  )}
                </Notice>
              )}
            </>
          )}
          {mutation.isError && (
            <Notice error>
              {errorMessage(
                mutation.error,
                l('Check the record and try again.', 'Comprueba el registro y reintenta.', 'Suriin ang tala at subukang muli.'),
              )}
            </Notice>
          )}
          {submit && (
            <Button
              title={submit}
              disabled={!cmd || busy}
              loading={busy}
              onPress={() => cmd && mutation.mutate(cmd)}
              variant={panel.kind === 'archive' ? 'destructive' : 'filled'}
            />
          )}
          {row?.actions.includes('return') && (
            <Button
              variant="plain"
              disabled={busy}
              title={
                returning
                  ? l('Cancel return', 'Cancelar devolución', 'Kanselahin')
                  : l('Request changes', 'Solicitar cambios', 'Humiling ng pagbabago')
              }
              onPress={() => sendBack(!returning)}
            />
          )}
        </>
      )}
    </RecordPanel>
  );
}
