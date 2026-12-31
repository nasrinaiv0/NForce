import { addDays, formatDuration, isoWeekday, type DateKey } from '@nforce/core';
import { useRef, useState } from 'react';
import { View } from 'react-native';

import {
  bounds,
  editable,
  expandPattern,
  fail,
  monday,
  moveDays,
  onDay,
  parseCommand,
  protectedDay,
  validateChanges,
  type CoverageNeed,
  type Duty,
  type PlannerCommand,
  type PlannerDay,
  type PlannerItem,
  type PlannerPerson,
  type PlannerSnapshot,
} from '@/data/rosterPlanner';
import { useRosterPlanner, useRosterSave } from '@/data/rosterPlannerQueries';
import { useTheme } from '@/design/theme';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { Button } from './Button';
import { DeskSelect, toggleItem } from './DeskChoices';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { DeskField, Facts, Notice, RecordPanel } from './Workspace';
import { CoverageFields } from './rosterPlannerCoverage';
import { ReviewFields, type Decision } from './rosterPlannerHistory';
import { actionLabel, canPlan, plannedLabel, plannerError, weekDates, who, workLabel } from './rosterPlannerText';

type Position = { person: PlannerPerson; day: PlannerDay };
type Edit = Position & { kind: 'edit'; to?: Position };
export type Dialog =
  | Edit
  | { kind: 'need'; need: CoverageNeed }
  | { kind: 'swap'; offered: PlannerDay[] }
  | { kind: 'review'; item: PlannerItem };
type DialogProps = {
  dialog: Dialog;
  board: PlannerSnapshot;
  latest: PlannerSnapshot;
  close: () => void;
  saved: (message: string) => void;
  reload: () => void;
};
type Command = PlannerCommand | undefined;
type FormProps = { s: PlannerSnapshot; send: (change: Command, issue?: unknown) => React.ReactNode };
type ShiftForm = { duty: Duty; working: number[] };

export function PlannerDialog({ dialog, board, latest, close, reload, saved }: DialogProps) {
  const i = useI18n();
  const tr = useCopy();
  const submit = useRosterSave();
  const busy = useRef(false);
  const reviewWeek = dialog.kind === 'review' ? monday(dialog.item.change.date) : board.from;
  const anotherWeek = dialog.kind === 'review' && dialog.item.canDecide && reviewWeek !== board.from;
  const query = useRosterPlanner(reviewWeek, 7, anotherWeek);
  const s = anotherWeek ? query.data : board;
  const stale = board.version !== latest.version || board.basis !== latest.basis || s?.version !== board.version;
  const proposed = board.role === 'supervisor' && dialog.kind === 'edit';
  const title =
    dialog.kind === 'edit'
      ? dialog.person.name
      : dialog.kind === 'need'
        ? i.date(dialog.need.date)
        : dialog.kind === 'review'
          ? who(dialog.item.change, board)
          : actionLabel('swap', tr);
  const subtitle =
    dialog.kind === 'edit' ? i.date(dialog.day.date) : dialog.kind === 'need' ? actionLabel('need', tr) : undefined;
  const send: FormProps['send'] = (change, issue) => {
    const label =
      dialog.kind === 'swap'
        ? tr('Send request', 'Enviar solicitud', 'Ipadala ang hiling')
        : dialog.kind === 'review'
          ? tr('Confirm decision', 'Confirmar decisión', 'Kumpirmahin ang pasya')
          : dialog.kind === 'need'
            ? tr('Save target', 'Guardar meta', 'I-save ang target')
            : proposed
              ? tr('Send proposal', 'Enviar propuesta', 'Ipadala ang mungkahi')
              : tr('Publish', 'Publicar', 'Ilathala');
    const save = () => {
      if (!s || busy.current || !change || stale || submit.isPending) return;
      busy.current = true;
      const { version, basis, from, days } = s;
      submit.mutate(
        { edit: { version, basis, from, days }, change },
        {
          onSuccess: () =>
            saved(
              proposed || dialog.kind === 'swap'
                ? tr(
                    'Sent for manager approval.',
                    'Se envió al gerente para su aprobación.',
                    'Ipinadala para sa pag-apruba ng manager.',
                  )
                : tr('Changes saved', 'Cambios guardados', 'Na-save ang mga pagbabago'),
            ),
          onSettled: () => {
            busy.current = false;
          },
        },
      );
    };
    const error = stale && !submit.isPending ? 'stale' : (submit.error ?? issue);
    return (
      <>
        {error !== null && error !== undefined && <Notice error>{plannerError(error, tr)}</Notice>}
        {(stale || submit.isError) && !submit.isPending ? (
          <Button title={tr('Reload plan', 'Recargar plan', 'I-reload ang plano')} onPress={reload} variant="tonal" />
        ) : (
          <Button title={label} onPress={save} disabled={!change || stale} loading={submit.isPending} />
        )}
      </>
    );
  };
  return (
    <RecordPanel
      busy={submit.isPending}
      close={close}
      title={title}
      subtitle={[subtitle, board.zone].filter(Boolean).join(' · ')}
    >
      {anotherWeek && query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} />
      ) : !s ? (
        <LoadingBlock />
      ) : dialog.kind === 'edit' ? (
        <EditFields edit={dialog} s={s} send={send} />
      ) : dialog.kind === 'need' ? (
        <NeedForm initial={dialog.need} s={s} send={send} />
      ) : dialog.kind === 'swap' ? (
        <SwapForm offered={dialog.offered} s={s} send={send} />
      ) : (
        <ReviewForm item={dialog.item} s={s} send={send} />
      )}
    </RecordPanel>
  );
}
function NeedForm({ s, send, initial }: FormProps & { initial: CoverageNeed }) {
  const [n, change] = useState(initial);
  let issue: unknown;
  try {
    parseCommand(n);
    bounds(n.date, n, s.zone);
  } catch (e) {
    issue = e;
  }
  return (
    <>
      <CoverageFields s={s} value={n} change={change} />
      {canPlan(s, n.date) && send(issue ? undefined : n, issue)}
    </>
  );
}
function ReviewForm({ s, item, send }: FormProps & { item: PlannerItem }) {
  const [decision, change] = useState<Decision>({ kind: 'decide', id: item.id, outcome: 'approved', partner: null });
  const c = item.change;
  const valid =
    decision.outcome !== 'approved' ||
    (canPlan(s, c.date) &&
      (c.kind !== 'swap' || (canPlan(s, c.wanted) && !!decision.partner)) &&
      (c.kind !== 'move' || canPlan(s, c.toDate)));
  return (
    <>
      <ReviewFields s={s} decision={decision} change={change} item={item} />
      {item.canDecide && send(valid ? decision : undefined)}
    </>
  );
}
function SwapForm({ s, send, offered }: FormProps & { offered: PlannerDay[] }) {
  const tr = useCopy();
  const i = useI18n();
  const [date, pick] = useState<DateKey>(offered[0]!.date);
  const off = s.people
    .find((p) => p.id === s.viewer)!
    .days.filter((d) => d.kind === 'off' && canPlan(s, d.date) && monday(d.date) === s.from);
  const [preferred, select] = useState<DateKey>();
  const wanted = preferred ?? off[0]?.date ?? date;
  return (
    <>
      <DeskSelect
        label={tr('My shift', 'Mi turno', 'Shift ko')}
        value={date}
        options={offered.map((d) => ({ id: d.date, label: i.date(d.date) + ' · ' + plannedLabel(d, i) }))}
        onChange={(d) => {
          pick(d);
          select(undefined);
        }}
      />
      <DeskSelect
        label={tr('Preferred day', 'Día preferido', 'Gustong araw')}
        value={wanted}
        onChange={select}
        options={[
          ...off.map((d) => ({ id: d.date, label: i.date(d.date) })),
          { id: date, label: tr('Same day, different hours', 'Mismo día, otras horas', 'Parehong araw, ibang oras') },
        ]}
      />
      <Text color="textSecondary" variant="subhead">
        {tr(
          'Your manager will match you with an available teammate. Your current shift stays in place until approval.',
          'Tu gerente buscará a un compañero disponible. Tu turno no cambiará hasta que se apruebe la solicitud.',
          'Hahanap ang manager ng puwedeng kapalit. Mananatili ang shift mo habang hinihintay ang pag-apruba.',
        )}
      </Text>
      {send({ kind: 'swap', date, wanted, userId: s.viewer })}
    </>
  );
}

type Mode = 'shift' | 'off' | 'pattern' | 'move' | 'default';

function EditFields({ s, send, edit }: FormProps & { edit: Edit }) {
  const tr = useCopy();
  const i = useI18n();
  const { person, day, to } = edit;
  const date = day.date;
  const userId = person.id;
  const dates = weekDates(s.from);
  const team = s.people.filter(editable);
  const initial = day.shift ??
    person.days.find((d) => d.kind === 'shift')?.shift ?? {
      start: '09:00',
      end: '18:00',
      breakMinutes: 60,
      role: person.title || person.team || '—',
      location: '—',
    };
  const [mode, setMode] = useState<Mode>(to ? 'move' : 'shift');
  const [duty, setDuty] = useState(initial);
  const [until, setUntil] = useState<string>(addDays(date, 27));
  const [weeks, setWeeks] = useState<ShiftForm[]>(() => [
    {
      duty: initial,
      working: dates.filter((d) => onDay(person, d)?.kind === 'shift').map(isoWeekday),
    },
  ]);
  const [toId, setTo] = useState(to?.person.id ?? userId);
  const [destination, setDestination] = useState<DateKey | undefined>(to?.day.date);
  const target = team.find((p) => p.id === toId)!;
  const possible = dates.filter((d) => (d !== date || toId !== userId) && canPlan(s, d) && !protectedDay(onDay(target, d)!));
  const toDate = destination ?? possible.find((d) => onDay(target, d)?.kind === 'off') ?? possible[0];
  const other = toDate && onDay(target, toDate);
  const actions: Mode[] = [
    'shift',
    ...(day.shift ? (['off', 'move'] as const) : []),
    'pattern',
    ...(plannedDay(day) ? ['default' as const] : []),
  ];
  const options = actions.map((id) => ({
    id,
    label: {
      shift: tr('Set shift', 'Asignar turno', 'Magtakda ng shift'),
      off: tr('Set rest day', 'Asignar descanso', 'Itakda ang pahinga'),
      move: actionLabel('move', tr),
      pattern: actionLabel('pattern', tr),
      default: tr('Restore employee default', 'Restaurar horario base', 'Ibalik ang orihinal na iskedyul'),
    }[id],
  }));
  function command(): PlannerCommand {
    if (mode === 'move') {
      if (!toDate || !possible.includes(toDate)) fail('partner');
      const patches = moveDays(person, date, target, toDate);
      validateChanges(s.people, patches, s.zone);
      return parseCommand({ kind: 'move', date, userId, toDate, toId });
    }
    if (mode === 'pattern') {
      const pattern = parseCommand({
        kind: 'pattern',
        date,
        userId,
        until,
        weeks: weeks.map((w) => [1, 2, 3, 4, 5, 6, 7].map((d) => (w.working.includes(d) ? w.duty : null))),
      });
      if (pattern.kind !== 'pattern') fail('invalid');
      if (!canPlan(s, pattern.until)) fail('future');
      const patches = expandPattern(pattern);
      if (!patches.some((d) => !!d.shift)) fail('invalid');
      for (const patch of patches) {
        if (patch.shift && patch.shift !== 'default') {
          const span = bounds(patch.date, patch.shift, s.zone);
          if (span.minutes > 960 || span.minutes <= patch.shift.breakMinutes) fail('invalid');
        }
      }
      validateChanges(
        s.people,
        patches.filter((p) => onDay(person, p.date)),
        s.zone,
      );
      return pattern;
    }
    const assignment = parseCommand({
      kind: 'assign',
      date,
      userId,
      shift: mode === 'shift' ? duty : mode === 'default' ? 'default' : null,
    });
    if (assignment.kind !== 'assign') fail('invalid');
    if (mode !== 'default') validateChanges(s.people, [assignment], s.zone);
    return assignment;
  }
  let next: Command;
  let issue: unknown;
  try {
    next = command();
  } catch (e) {
    issue = e;
  }
  const unchanged = mode === 'shift' && JSON.stringify(day.shift) === JSON.stringify(duty);
  return (
    <>
      <DeskSelect label={tr('Action', 'Acción', 'Gagawin')} options={options} value={mode} onChange={setMode} />
      {mode === 'shift' && (
        <>
          <DutyFields value={duty} update={setDuty} />
          {next && (
            <Facts
              rows={[
                [tr('Local hours', 'Horario local', 'Lokal na oras'), workLabel(duty)],
                [
                  tr('Paid schedule hours', 'Horas programadas pagadas', 'Bayad na oras sa iskedyul'),
                  formatDuration(bounds(date, duty, s.zone).minutes - (day.paidLunch ? 0 : duty.breakMinutes)),
                ],
              ]}
            />
          )}
        </>
      )}
      {mode === 'pattern' && (
        <>
          <DeskField
            label={tr('Through (YYYY-MM-DD)', 'Hasta (AAAA-MM-DD)', 'Hanggang (YYYY-MM-DD)')}
            value={until}
            autoCorrect={false}
            maxLength={10}
            onChangeText={setUntil}
          />
          <DeskSelect
            label={tr('Repeat cycle', 'Ciclo de repetición', 'Ikot ng iskedyul')}
            value={String(weeks.length)}
            options={[1, 2, 3, 4].map((k) => ({
              id: String(k),
              label: k === 1 ? tr('Weekly', 'Semanal', 'Lingguhan') : k + ' ' + tr('weeks', 'semanas', 'linggo'),
            }))}
            onChange={(n) => setWeeks(Array.from({ length: Number(n) }, (_, k) => weeks[k] ?? weeks[0]!))}
          />
          <Text variant="footnote" color="textSecondary">
            {tr(
              'Week 1 starts on the Monday of the selected week. This replaces every day in the range, including earlier plans, for up to 84 days.',
              'La semana 1 empieza el lunes de la semana elegida. Se reemplazan todos los días del período, incluso planes anteriores, hasta 84 días.',
              'Ang unang linggo ay magsisimula sa Lunes ng napiling linggo. Papalitan ang lahat ng araw sa saklaw, pati ang naunang plano, hanggang 84 araw.',
            )}
          </Text>
          {weeks.map((w, k) => (
            <WeekFields
              key={k}
              week={w}
              index={k}
              update={(next) => setWeeks(weeks.map((existing, index) => (index === k ? next : existing)))}
            />
          ))}
        </>
      )}
      {mode === 'move' && (
        <>
          <DeskSelect
            label={tr('Move to', 'Mover a', 'Ilipat kay')}
            value={toId}
            options={team.map((p) => ({ id: p.id, label: p.name, meta: p.team ?? p.title }))}
            onChange={(id) => {
              setTo(id);
              setDestination(undefined);
            }}
          />
          <DeskSelect<DateKey>
            label={tr('Destination day', 'Día de destino', 'Araw na paglilipatan')}
            value={toDate ?? date}
            options={possible.map((d) => ({ id: d, label: i.date(d) + ' · ' + plannedLabel(onDay(target, d)!, i) }))}
            disabled={!possible.length}
            onChange={setDestination}
          />
          {other && toDate && (
            <Facts
              rows={[
                [person.name + ' · ' + i.date(date), plannedLabel(day, i) + ' → ' + plannedLabel(other, i)],
                [target.name + ' · ' + i.date(toDate), plannedLabel(other, i) + ' → ' + plannedLabel(day, i)],
              ]}
            />
          )}
        </>
      )}
      {(mode === 'off' || mode === 'default') && (
        <Facts
          rows={[
            [tr('Current shift', 'Turno actual', 'Kasalukuyang shift'), plannedLabel(day, i)],
            [tr('Change', 'Cambio', 'Pagbabago'), options.find((o) => o.id === mode)!.label],
          ]}
        />
      )}
      {unchanged && (
        <Text variant="footnote" color="textSecondary">
          {tr(
            'Edit a value to save a new assignment.',
            'Edita un valor para guardar una nueva asignación.',
            'Baguhin ang detalye para makapag-save ng bagong shift.',
          )}
        </Text>
      )}
      {send(unchanged ? undefined : next, issue)}
    </>
  );
}
const plannedDay = (d: PlannerDay) => d.source !== 'default';

function WeekFields({ week, index, update }: { week: ShiftForm; index: number; update: (w: ShiftForm) => void }) {
  const tr = useCopy();
  const i = useI18n();
  const { colors } = useTheme();
  return (
    <View style={{ gap: 12, paddingTop: 14, borderTopWidth: 1, borderColor: colors.separator }}>
      <Text variant="headline">
        {tr('Week', 'Semana', 'Linggo')} {index + 1} · {tr('Workdays', 'Días laborales', 'Mga araw ng trabaho')}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
        {[1, 2, 3, 4, 5, 6, 7].map((d) => {
          const active = week.working.includes(d);
          const key = addDays('2024-01-01', d - 1);
          return (
            <Touchable
              key={d}
              accessibilityRole="checkbox"
              accessibilityLabel={i.date(key, { weekday: 'long' })}
              accessibilityState={{ checked: active }}
              onPress={() => update({ ...week, working: toggleItem(week.working, d) })}
              style={{
                minHeight: 44,
                minWidth: 48,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 10,
                paddingHorizontal: 6,
                backgroundColor: active ? colors.primary : colors.fill,
              }}
            >
              <Text variant="footnote" weight="600" color={active ? 'onPrimary' : 'textSecondary'}>
                {i.date(key, { weekday: 'short' })}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {week.working.length ? (
        <DutyFields value={week.duty} update={(duty) => update({ ...week, duty })} />
      ) : (
        <Text variant="footnote">{i.t('schedule.off')}</Text>
      )}
    </View>
  );
}
function DutyFields({ value, update }: { value: Duty; update: (v: Duty) => void }) {
  const tr = useCopy();
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        {(['start', 'end'] as const).map((k) => (
          <View key={k} style={{ flex: 1 }}>
            <DeskField
              label={k === 'start' ? tr('Start', 'Inicio', 'Simula') : tr('End', 'Fin', 'Tapos')}
              value={value[k]}
              autoCorrect={false}
              maxLength={5}
              placeholder="HH:MM"
              onChangeText={(text) => update({ ...value, [k]: text })}
            />
          </View>
        ))}
      </View>
      <DeskField
        label={tr('Unpaid break (min)', 'Pausa sin pago (min)', 'Pahingang walang bayad (min)')}
        keyboardType="number-pad"
        maxLength={3}
        value={Number.isFinite(value.breakMinutes) ? String(value.breakMinutes) : ''}
        onChangeText={(text) => update({ ...value, breakMinutes: /^\d+$/.test(text) ? Number(text) : NaN })}
      />
      <DeskField
        label={tr('Duty', 'Función', 'Gawain')}
        maxLength={80}
        value={value.role}
        onChangeText={(role) => update({ ...value, role })}
      />
      <DeskField
        label={tr('Location', 'Lugar', 'Lugar')}
        maxLength={80}
        value={value.location}
        onChangeText={(location) => update({ ...value, location })}
      />
    </>
  );
}
