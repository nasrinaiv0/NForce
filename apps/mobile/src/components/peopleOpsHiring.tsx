import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import {
  canChangeTask,
  canManage,
  nextStage,
  offsetDate,
  peopleOpsCommand,
  type Candidate,
  type Checklist,
} from '@/data/peopleOps';
import { useTheme } from '@/design/theme';
import { Button } from './Button';
import { Meter, Pill } from './Display';
import { EmployeeChoice } from './EmployeeFields';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { Facts } from './Workspace';
import {
  Board,
  Cell,
  Check,
  DateField,
  EmployeePicker,
  Field,
  Hint,
  Line,
  Panel,
  Person,
  ProfileLink,
  Save,
  reference,
  useEditor,
  useOps,
  type Submit,
} from './peopleOpsKit';

export function Recruitment() {
  const { t, data, date } = useOps();
  const { colors, shape } = useTheme();
  const editor = useEditor(data.candidates);
  const [filter, setFilter] = useState<Candidate['stage']>();
  const { row } = editor;
  const stages = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected'] as const;
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {stages.map((stage) => (
          <Touchable
            key={stage}
            accessibilityState={{ selected: filter === stage }}
            accessibilityLabel={t(stage)}
            onPress={() => setFilter(stage === filter ? undefined : stage)}
            style={{
              flexGrow: 1,
              flexBasis: 110,
              gap: 6,
              borderWidth: 1,
              borderColor: filter === stage ? colors.primary : colors.separator,
              borderRadius: shape.control,
              padding: 12,
              backgroundColor: filter === stage ? colors.primaryContainer : colors.surface,
            }}
          >
            <Text variant="footnote" color={filter === stage ? 'onPrimaryContainer' : 'textSecondary'}>
              {t(stage)}
            </Text>
            <Text variant="title2" tabular color={filter === stage ? 'onPrimaryContainer' : 'text'}>
              {data.candidates.filter((c) => c.stage === stage).length}
            </Text>
          </Touchable>
        ))}
      </View>
      <Board
        title={t('pipeline')}
        hint={t('candidatesHint')}
        add={t('addCandidate')}
        empty={filter ? 'emptySearch' : 'noCandidates'}
        rows={data.candidates.filter((c) => !filter || c.stage === filter)}
        select={editor.select}
        label={(r) => [r.name, r.position, t(r.stage), date(r.updated)].join(', ')}
        columns={[
          {
            key: 'candidate',
            title: t('candidate'),
            width: 210,
            render: (r) => (
              <Text weight="600" variant="subhead">
                {r.name}
              </Text>
            ),
          },
          {
            key: 'stage',
            title: t('stage'),
            width: 140,
            render: (r) => (
              <Pill
                dot
                tone={
                  r.stage === 'offer'
                    ? 'warning'
                    : r.stage === 'hired'
                      ? 'success'
                      : r.stage === 'rejected'
                        ? 'neutral'
                        : 'primary'
                }
                label={t(r.stage)}
              />
            ),
          },
          { key: 'role', title: t('position'), width: 215, render: (r) => <Cell>{r.position}</Cell> },
          { key: 'date', title: t('updated'), width: 134, render: (r) => <Cell>{date(r.updated)}</Cell> },
        ]}
      />
      <Panel editor={editor} title={row?.name ?? t('addCandidate')} subtitle={t('recruitment')}>
        {row ? <Application row={row} submit={editor.submit} close={editor.close} /> : <CandidateForm submit={editor.submit} />}
      </Panel>
    </>
  );
}

function CandidateForm({ submit }: { submit: Submit }) {
  const { t } = useOps();
  const [name, setName] = useState('');
  const [position, setPosition] = useState('');
  const [contact, setContact] = useState('');
  const change = { kind: 'apply', name, position, contact } as const;
  return (
    <>
      <Field label={t('candidateName')} value={name} onChange={setName} maxLength={120} />
      <Field label={t('position')} value={position} onChange={setPosition} maxLength={120} />
      <Field label={t('contact')} value={contact} onChange={setContact} autoCapitalize="none" maxLength={160} />
      <Save title={t('addCandidate')} disabled={!peopleOpsCommand.safeParse(change).success} onPress={() => submit(change)} />
    </>
  );
}

function Application({ row, submit, close }: { row: Candidate; submit: Submit; close: () => void }) {
  const { t, data, controller, date, i } = useOps();
  const [employee, setEmployee] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [due, setDue] = useState<string>(offsetDate(data.today, 7));
  const change = { kind: 'hire', ...reference(row), employee, due } as const;
  const stage = row.stage === 'applied' || row.stage === 'screening' || row.stage === 'interview' ? nextStage[row.stage] : null;
  return (
    <>
      <Facts
        rows={[
          [t('position'), row.position],
          [t('contact'), row.contact],
          [t('stage'), t(row.stage)],
          [t('updated'), date(row.updated)],
        ]}
      />
      {row.employee && (
        <>
          <Person id={row.employee} />
          <ProfileLink id={row.employee} close={close} />
        </>
      )}
      {rejecting ? (
        <Line>
          <Button
            title={t('confirmReject')}
            variant="destructive"
            disabled={controller.busy}
            onPress={() => submit({ kind: 'advance', ...reference(row), stage: 'rejected' })}
          />
          <Button title={i.t('common.cancel')} variant="plain" disabled={controller.busy} onPress={() => setRejecting(false)} />
        </Line>
      ) : (
        <>
          {stage && (
            <Save title={t('move') + ' · ' + t(stage)} onPress={() => submit({ kind: 'advance', ...reference(row), stage })} />
          )}
          {row.stage === 'offer' && (
            <>
              <Text variant="headline">{t('handoff')}</Text>
              <Hint>{t('hireHint')}</Hint>
              {controller.canCreateEmployee && (
                <Button
                  title={i.t('people.form.add')}
                  icon="add"
                  variant="plain"
                  size="small"
                  disabled={controller.busy}
                  onPress={() => {
                    close();
                    router.push('/employee-form');
                  }}
                />
              )}
              <EmployeePicker
                id={employee}
                setId={(id) => {
                  setEmployee(id);
                  setConfirmed(false);
                }}
                allowed={(p) =>
                  !data.candidates.some((c) => c.employee === p.id) &&
                  !data.checklists.some((l) => l.employee === p.id && !l.closed)
                }
              />
              <DateField label={t('due')} value={due} onChange={setDue} />
              <Check value={confirmed} toggle={() => setConfirmed(!confirmed)} label={t('hireConfirm')} />
              <Save
                title={t('hire')}
                onPress={() => submit(change)}
                disabled={
                  !confirmed ||
                  !peopleOpsCommand.safeParse(change).success ||
                  due < data.today ||
                  due > offsetDate(data.today, 730)
                }
              />
            </>
          )}
          {row.stage !== 'hired' && row.stage !== 'rejected' && (
            <Button title={t('reject')} variant="plain" disabled={controller.busy} onPress={() => setRejecting(true)} />
          )}
        </>
      )}
    </>
  );
}

const count = (row: Checklist) => row.tasks.filter((t) => t.done).length;
function checklistStatus(row: Checklist, today: string) {
  if (row.closed) return 'cleared';
  if (count(row) === row.tasks.length) return 'ready';
  return row.due < today ? 'overdue' : 'ongoing';
}
export function Checklists() {
  const { colors } = useTheme();
  const { data, t, date, manager, name } = useOps();
  const editor = useEditor(data.checklists);
  const { row } = editor;
  return (
    <>
      <Board
        rows={data.checklists}
        title={t(manager ? 'checklists' : 'personalTasks')}
        hint={t('listsHint')}
        add={manager ? t('addList') : undefined}
        select={editor.select}
        empty="noLists"
        label={(r) => [name(r.employee), t(r.direction), t(checklistStatus(r, data.today)), date(r.due)].join(', ')}
        columns={[
          { key: 'person', title: t('employee'), width: 210, render: (r) => <Person id={r.employee} /> },
          { key: 'process', title: t('direction'), width: 150, render: (r) => <Cell>{t(r.direction)}</Cell> },
          {
            key: 'tasks',
            title: t('tasks'),
            width: 122,
            render: (r) => (
              <View style={{ width: '95%', gap: 5 }}>
                <Cell>
                  {count(r)} / {r.tasks.length}
                </Cell>
                <Meter color={colors.primary} value={count(r) / r.tasks.length} />
              </View>
            ),
          },
          {
            key: 'stage',
            title: t('status'),
            width: 165,
            render: (r) => {
              const state = checklistStatus(r, data.today);
              return (
                <Pill
                  label={t(state)}
                  tone={
                    state === 'cleared' ? 'success' : state === 'overdue' ? 'danger' : state === 'ready' ? 'primary' : 'neutral'
                  }
                />
              );
            },
          },
          { key: 'due', title: t('due'), width: 132, render: (r) => <Cell>{date(r.due)}</Cell> },
        ]}
      />
      <Panel editor={editor} title={row ? name(row.employee) : t('addList')} subtitle={row ? t(row.direction) : t('clearance')}>
        {row ? <TaskList list={row} close={editor.close} submit={editor.submit} /> : <StartList submit={editor.submit} />}
      </Panel>
    </>
  );
}

function StartList({ submit }: { submit: Submit }) {
  const { data, t } = useOps();
  const [employee, setEmployee] = useState('');
  const [direction, setDirection] = useState<Checklist['direction']>('onboarding');
  const [due, setDue] = useState<string>(offsetDate(data.today, 7));
  const change = { kind: 'start', employee, direction, due } as const;
  return (
    <>
      <EmployeeChoice
        label={t('direction')}
        choices={[
          { value: 'onboarding', label: t('onboarding') },
          ...(data.canExit ? [{ value: 'offboarding', label: t('offboarding') }] : []),
        ]}
        value={direction}
        onChange={(s) => setDirection(s === 'offboarding' ? 'offboarding' : 'onboarding')}
      />
      {direction === 'offboarding' && <Hint>{t('exitHint')}</Hint>}
      <EmployeePicker
        id={employee}
        setId={setEmployee}
        allowed={(p) => !data.checklists.some((l) => l.employee === p.id && !l.closed)}
      />
      <DateField label={t('due')} value={due} onChange={setDue} />
      <Save
        title={t('addList')}
        onPress={() => submit(change)}
        disabled={!peopleOpsCommand.safeParse(change).success || due < data.today || due > offsetDate(data.today, 730)}
      />
    </>
  );
}

function TaskList({ list, submit, close }: { list: Checklist; submit: Submit; close: () => void }) {
  const { data, t, date, person, manager } = useOps();
  const { colors } = useTheme();
  const employee = person(list.employee);
  const state = checklistStatus(list, data.today);
  const canClose = canManage(data, employee) && (list.direction !== 'offboarding' || data.canExit);
  return (
    <>
      <Facts
        rows={[
          [t('due'), date(list.due)],
          [t('status'), list.closed ? t('cleared') + ' · ' + date(list.closed) : t(state)],
        ]}
      />
      <Meter color={colors.primary} value={count(list) / list.tasks.length} />
      {(['employee', 'hr'] as const).map((owner) => {
        const tasks = list.tasks.filter((x) => x.owner === owner);
        return tasks.length ? (
          <View key={owner} style={{ gap: 5 }}>
            <Text variant="label" color="primary">
              {t(owner)}
            </Text>
            {tasks.map((task) =>
              canChangeTask(data, list, task.key, employee) ? (
                <Check
                  key={task.key}
                  label={t(task.key)}
                  value={task.done}
                  toggle={() =>
                    submit(
                      {
                        kind: 'task',
                        ...reference(list),
                        task: task.key,
                        done: !task.done,
                      },
                      (s) => s.checklists.find((l) => l.id === list.id),
                    )
                  }
                />
              ) : (
                <View key={task.key} style={{ paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <Text variant="subhead" color="textSecondary" style={{ flex: 1 }}>
                    {t(task.key)}
                  </Text>
                  <Text
                    variant="headline"
                    style={{ color: task.done ? colors.success : colors.textSecondary }}
                    accessibilityLabel={task.done ? t('cleared') : t('ongoing')}
                  >
                    {task.done ? '✓' : '—'}
                  </Text>
                </View>
              ),
            )}
          </View>
        ) : null;
      })}
      {manager && list.direction === 'offboarding' && <Hint>{t('exitHint')}</Hint>}
      {canClose && !list.closed && (
        <Save
          title={t('clear')}
          disabled={state !== 'ready'}
          onPress={() => submit({ kind: 'clear', ...reference(list) }, (s) => s.checklists.find((l) => l.id === list.id))}
        />
      )}
      <ProfileLink id={list.employee} close={close} />
    </>
  );
}
