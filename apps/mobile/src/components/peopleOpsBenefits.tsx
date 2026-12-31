import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import {
  availableCredit,
  canManage,
  eligibilityFor,
  firstOfMonth,
  followingMonth,
  offsetDate,
  peopleOpsCommand,
  type Enrollment,
  type Plan,
  type Schedule,
} from '@/data/peopleOps';
import { Button } from './Button';
import { Pill } from './Display';
import { EmployeeChoice } from './EmployeeFields';
import { Text } from './Text';
import { Facts, Notice } from './Workspace';
import {
  Board,
  Cell,
  Check,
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

export function BenefitPlans() {
  const { data, t, person, name, manager, i } = useOps();
  const editor = useEditor(data.plans);
  const requests = useEditor(data.enrollments);
  const own = (p: Plan) => data.enrollments.find((e) => e.plan === p.id && e.employee === data.viewer);
  const eligible = (p: Plan) => eligibilityFor(p, person(data.viewer), data.today);
  const plan = (r: Enrollment) => data.plans.find((p) => p.id === r.plan);
  const { row } = editor;
  const selected = requests.row && plan(requests.row);
  const waiting = data.enrollments.filter((r) => r.state === 'requested' && r.employee !== data.viewer).length;
  return (
    <>
      <Board
        rows={data.plans}
        title={t('plans')}
        hint={t('plansHint')}
        add={manager ? t('addPlan') : undefined}
        select={editor.select}
        empty="noPlans"
        label={(p) => [p.name, t(p.eligibility), t(own(p)?.state ?? eligible(p))].join(', ')}
        columns={[
          {
            key: 'name',
            title: t('planName'),
            width: 205,
            render: (p) => (
              <View style={{ gap: 4 }}>
                <Text variant="subhead" weight="600">
                  {p.name}
                </Text>
                {!p.open && <Pill label={t('paused')} />}
              </View>
            ),
          },
          {
            key: 'status',
            title: t('myEnrollment'),
            width: 160,
            render: (p) => (
              <Pill
                label={t(own(p)?.state ?? eligible(p))}
                tone={own(p)?.state === 'enrolled' ? 'success' : eligible(p) === 'eligible' ? 'primary' : 'neutral'}
              />
            ),
          },
          { key: 'type', title: t('employment'), width: 150, render: (p) => <Cell>{t(p.eligibility)}</Cell> },
          { key: 'wait', title: t('wait'), width: 145, render: (p) => <Cell>{i.number(p.wait)}</Cell> },
        ]}
      />
      {manager && (
        <Board
          rows={data.enrollments}
          title={t('enrollments')}
          select={requests.select}
          empty="noEnrollments"
          label={(e) => [name(e.employee), plan(e)?.name, t(e.state)].join(', ')}
          columns={[
            { key: 'employee', title: t('employee'), width: 220, render: (r) => <Person id={r.employee} /> },
            { key: 'plan', title: t('planName'), width: 180, render: (r) => <Cell>{plan(r)?.name}</Cell> },
            {
              key: 'state',
              title: t('status'),
              width: 135,
              render: (r) => (
                <Pill
                  label={t(r.state)}
                  tone={r.state === 'requested' ? 'warning' : r.state === 'enrolled' ? 'success' : 'neutral'}
                />
              ),
            },
            {
              key: 'status',
              title: t('eligibility'),
              width: 142,
              render: (r) => {
                const p = plan(r);
                return p ? <Cell>{t(eligibilityFor(p, person(r.employee), data.today))}</Cell> : null;
              },
            },
          ]}
        >
          {!!waiting && <Pill tone="warning" label={t('pending') + ' · ' + waiting} />}
        </Board>
      )}
      <Panel editor={editor} title={row?.name ?? t('addPlan')} subtitle={t('benefits')}>
        {row ? <PlanPanel plan={row} entry={own(row)} submit={editor.submit} /> : <NewPlan submit={editor.submit} />}
      </Panel>
      <Panel editor={requests} title={selected?.name ?? t('review')} subtitle={t('review')}>
        {requests.row && selected && (
          <Review entry={requests.row} plan={selected} submit={requests.submit} close={requests.close} />
        )}
      </Panel>
    </>
  );
}

function NewPlan({ submit }: { submit: Submit }) {
  const { t } = useOps();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [eligibility, setEligibility] = useState<Plan['eligibility']>('all');
  const [wait, setWait] = useState('0');
  const change = { kind: 'plan', name, description, eligibility, wait: Number(wait) } as const;
  return (
    <>
      <Field label={t('planName')} value={name} onChange={setName} maxLength={120} />
      <Field label={t('description')} value={description} onChange={setDescription} maxLength={600} />
      <EmployeeChoice
        label={t('employment')}
        value={eligibility}
        onChange={(s) => setEligibility(s as Plan['eligibility'])}
        choices={(['all', 'regular', 'probationary', 'project'] as const).map((value) => ({ value, label: t(value) }))}
      />
      <Field label={t('wait')} value={wait} onChange={setWait} keyboardType="number-pad" maxLength={3} placeholder="0–730" />
      <Save
        title={t('addPlan')}
        onPress={() => submit(change)}
        disabled={!/^\d+$/.test(wait) || !peopleOpsCommand.safeParse(change).success}
      />
    </>
  );
}

function PlanPanel({ plan, entry, submit }: { plan: Plan; entry?: Enrollment; submit: Submit }) {
  const { data, manager, t, person, date, i } = useOps();
  const [confirmed, setConfirmed] = useState(false);
  const [version] = useState(entry?.version ?? 0);
  const me = person(data.viewer);
  const status = eligibilityFor(plan, me, data.today);
  const withdraw = entry?.state === 'requested' || entry?.state === 'enrolled';
  return (
    <>
      <Text variant="callout">{plan.description}</Text>
      <Facts
        rows={[
          [t('employment'), t(plan.eligibility)],
          [t('wait'), i.number(plan.wait)],
          [t('eligibility'), t(status)],
          [t('myEnrollment'), entry ? t(entry.state) : '—'],
        ]}
      />
      {status === 'waiting' && me?.start && <Hint>{t('eligibleOn') + ' · ' + date(offsetDate(me.start, plan.wait))}</Hint>}
      {!!entry?.note && (
        <View style={{ gap: 6 }}>
          <Hint>{t('reason')}</Hint>
          <Text variant="subhead">{entry.note}</Text>
        </View>
      )}
      {version !== (entry?.version ?? 0) ? (
        <Notice error>{t('stale')}</Notice>
      ) : (
        (withdraw || status === 'eligible') && (
          <>
            {withdraw && <Check value={confirmed} toggle={() => setConfirmed(!confirmed)} label={t('confirmWithdraw')} />}
            <Save
              title={t(withdraw ? 'withdraw' : 'enroll')}
              disabled={withdraw && !confirmed}
              onPress={() =>
                submit({
                  kind: 'elect',
                  ...reference(plan),
                  enrollmentVersion: version,
                  state: withdraw ? 'withdrawn' : 'requested',
                })
              }
            />
          </>
        )
      )}
      {manager && (
        <>
          <Text variant="headline">{t('enrollments')}</Text>
          <Hint>{t('pauseHint')}</Hint>
          <Save
            secondary
            title={t(plan.open ? 'pausePlan' : 'resumePlan')}
            onPress={() => submit({ kind: 'availability', ...reference(plan), open: !plan.open })}
          />
        </>
      )}
    </>
  );
}

function Review({ entry, plan, submit, close }: { entry: Enrollment; plan: Plan; submit: Submit; close: () => void }) {
  const { data, t, person, date } = useOps();
  const [note, setNote] = useState('');
  const [planVersion] = useState(plan.version);
  const [state, setState] = useState<'enrolled' | 'declined' | 'ended'>(entry.state === 'enrolled' ? 'ended' : 'enrolled');
  const p = person(entry.employee);
  const status = eligibilityFor(plan, p, data.today);
  const change = { kind: 'review', ...reference(entry), note, state, planVersion } as const;
  const canReview = canManage(data, p) && (entry.state === 'requested' || entry.state === 'enrolled');
  return (
    <>
      <Person id={entry.employee} />
      <Facts
        rows={[
          [t('status'), t(entry.state)],
          [t('eligibility'), t(status)],
          [t('updated'), date(entry.updated)],
        ]}
      />
      {!!entry.note && <Text variant="subhead">{entry.note}</Text>}
      {plan.version !== planVersion ? (
        <Notice error>{t('stale')}</Notice>
      ) : (
        canReview && (
          <>
            {entry.state === 'requested' && (
              <EmployeeChoice
                label={t('decision')}
                value={state}
                onChange={(s) => setState(s === 'declined' ? 'declined' : 'enrolled')}
                choices={[
                  { value: 'enrolled', label: t('approve') },
                  { value: 'declined', label: t('decline') },
                ]}
              />
            )}
            {state === 'enrolled' && status !== 'eligible' && <Notice error>{t(status)}</Notice>}
            <Field label={t('reason')} value={note} onChange={setNote} maxLength={800} />
            <Save
              title={t(state === 'enrolled' ? 'approve' : state === 'declined' ? 'decline' : 'end')}
              onPress={() => submit(change)}
              disabled={
                !peopleOpsCommand.safeParse(change).success ||
                (state === 'enrolled' ? status !== 'eligible' : note.trim().length < 4)
              }
            />
          </>
        )
      )}
      <ProfileLink id={entry.employee} close={close} />
    </>
  );
}

export function MonthlyCredits() {
  const { data, i, t, name, manager, period } = useOps();
  const editor = useEditor(data.schedules);
  const { row } = editor;
  const type = (r: Schedule) => data.leaveTypes.find((l) => l.id === r.leaveType)?.name ?? r.leaveType;
  const state = (r: Schedule) => (!r.active ? 'paused' : r.next <= data.today ? 'dueNow' : 'active');
  return (
    <>
      <Board
        rows={data.schedules}
        title={t('leave')}
        hint={manager ? t('leaveHint') : undefined}
        add={manager && data.leaveTypes.length ? t('addRule') : undefined}
        select={editor.select}
        empty="noRules"
        label={(r) => [name(r.employee), type(r), t(state(r)), period(r.next)].join(', ')}
        columns={[
          { key: 'who', title: t('employee'), width: 214, render: (r) => <Person id={r.employee} /> },
          { key: 'type', title: t('leaveType'), width: 142, render: (r) => <Cell>{type(r)}</Cell> },
          {
            key: 'next',
            title: t('next'),
            width: 152,
            render: (r) => (
              <View style={{ gap: 4 }}>
                <Cell>{period(r.next)}</Cell>
                <Pill
                  label={t(state(r))}
                  tone={state(r) === 'dueNow' ? 'warning' : state(r) === 'active' ? 'success' : 'neutral'}
                />
              </View>
            ),
          },
          { key: 'days', title: t('rate'), width: 115, align: 'right', render: (r) => <Cell>{i.number(r.amount)}</Cell> },
          { key: 'balance', title: t('balance'), width: 120, align: 'right', render: (r) => <Cell>{i.number(r.balance)}</Cell> },
          { key: 'cap', title: t('cap'), width: 112, align: 'right', render: (r) => <Cell>{i.number(r.cap)}</Cell> },
        ]}
      >
        <Button title={t('viewLeave')} icon="timeoff" variant="plain" size="small" onPress={() => router.push('/more/timeoff')} />
      </Board>
      <Panel editor={editor} title={row ? name(row.employee) : t('addRule')} subtitle={row ? type(row) : t('leave')}>
        {row ? <CreditPanel rule={row} submit={editor.submit} close={editor.close} /> : <NewSchedule submit={editor.submit} />}
      </Panel>
    </>
  );
}

function NewSchedule({ submit }: { submit: Submit }) {
  const { data, t, period } = useOps();
  const [employee, setEmployee] = useState('');
  const [leaveType, setLeaveType] = useState('');
  const [amount, setAmount] = useState('');
  const [cap, setCap] = useState('');
  const [next, setNext] = useState(firstOfMonth(data.today));
  const choices = data.leaveTypes.filter((l) => !data.schedules.some((r) => r.employee === employee && r.leaveType === l.id));
  const type = choices.find((l) => l.id === leaveType);
  const number = (s: string) => (/^\d+(?:[.,][05])?$/.test(s) ? Number(s.replace(',', '.')) : NaN);
  const change = { kind: 'schedule', employee, leaveType, amount: number(amount), cap: number(cap), next } as const;
  const valid =
    type &&
    peopleOpsCommand.safeParse(change).success &&
    change.amount <= change.cap &&
    (type.half || (Number.isInteger(change.amount) && Number.isInteger(change.cap)));
  return (
    <>
      <EmployeePicker
        id={employee}
        setId={(s) => {
          setEmployee(s);
          setLeaveType('');
        }}
        allowed={(p) =>
          !!p.start &&
          p.start <= data.today &&
          data.leaveTypes.some((l) => !data.schedules.some((r) => r.employee === p.id && r.leaveType === l.id))
        }
      />
      <EmployeeChoice
        label={t('leaveType')}
        choices={choices.map((l) => ({ value: l.id, label: l.name }))}
        value={leaveType}
        onChange={setLeaveType}
      />
      <EmployeeChoice
        label={t('next')}
        value={next}
        onChange={setNext}
        choices={[firstOfMonth(data.today), followingMonth(data.today)].map((value) => ({ value, label: period(value) }))}
      />
      <Field label={t('rate')} value={amount} onChange={setAmount} keyboardType="decimal-pad" maxLength={5} />
      <Field label={t('cap')} value={cap} onChange={setCap} keyboardType="decimal-pad" maxLength={5} />
      <Hint>{t('ruleHint')}</Hint>
      <Save title={t('addRule')} disabled={!valid} onPress={() => submit(change)} />
    </>
  );
}

function CreditPanel({ rule, submit, close }: { rule: Schedule; submit: Submit; close: () => void }) {
  const { data, t, person, period, date, i } = useOps();
  const [confirmed, setConfirmed] = useState(false);
  // Keep the preview that the user actually saw, even on a background refresh.
  const [balance] = useState(rule.balance);
  const type = data.leaveTypes.find((l) => l.id === rule.leaveType);
  const days = availableCredit(rule, !!type?.half);
  const compatible = type && (type.half || (Number.isInteger(rule.amount) && Number.isInteger(rule.cap)));
  const history = data.credits.filter((c) => c.rule === rule.id);
  const mayPost = canManage(data, person(rule.employee));
  return (
    <>
      <Facts
        rows={[
          [t('next'), period(rule.next)],
          [t('rate'), i.number(rule.amount)],
          [t('cap'), i.number(rule.cap)],
          [t('balance'), i.number(balance)],
          [t('status'), t(rule.active ? 'active' : 'paused')],
        ]}
      />
      {mayPost &&
        rule.active &&
        rule.next <= data.today &&
        (balance !== rule.balance ? (
          <Notice error>{t('stale')}</Notice>
        ) : !compatible ? (
          <Notice error>{t('mismatch')}</Notice>
        ) : (
          <>
            <Facts
              rows={[
                [t('credit'), '+' + i.number(days)],
                [t('after'), i.number(balance + days)],
              ]}
            />
            <Check label={t('confirmPost')} value={confirmed} toggle={() => setConfirmed(!confirmed)} />
            <Save
              title={t(days ? 'post' : 'consume')}
              disabled={!confirmed}
              onPress={() =>
                submit({
                  kind: 'accrue',
                  ...reference(rule),
                  period: rule.next,
                  balance,
                })
              }
            />
          </>
        ))}
      {mayPost && (
        <>
          <Hint>{t('skipHint')}</Hint>
          <Save
            secondary
            title={t(rule.active ? 'pause' : 'resume')}
            onPress={() => submit({ kind: 'pause', ...reference(rule), active: !rule.active })}
          />
        </>
      )}
      <Text variant="headline">{t('history')}</Text>
      {!history.length && <Hint>{t('noPosts')}</Hint>}
      {history.map((c) => (
        <Line key={c.period}>
          <Text variant="subhead" weight="600" tabular>
            {period(c.period)}
          </Text>
          <Pill label={'+' + i.number(c.days)} tone={c.days ? 'success' : 'neutral'} />
          <Hint>{t('posts') + ' · ' + date(c.posted)}</Hint>
        </Line>
      ))}
      <ProfileLink id={rule.employee} close={close} />
    </>
  );
}
