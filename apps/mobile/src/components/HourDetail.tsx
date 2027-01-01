import { addDays, localDateKey, UserId, type DateKey } from '@nforce/core';
import { useState } from 'react';
import { View } from 'react-native';

import { previewEdit, type EditMode, type EditDraft } from '@/data/hourEdits';
import {
  computeHourDay,
  effectiveSpans,
  ledgerLabels,
  matchingColumns,
  suggestedGaps,
  type HourLedger,
  type HourRow,
  type TimeSpan,
} from '@/data/hourLedger';
import { useHours } from '@/data/hourQueries';
import { errorMessage, newIdempotencyKey } from '@/data/queries';
import { wallClock } from '@/data/rosterPlanner';
import { isReviewNote } from '@/data/workforce';
import { useIssueAdjustment } from '@/data/workforceQueries';
import { useI18n } from '@/i18n';
import { type Copy, useCopy } from '@/i18n/copy';
import { activityName, clockMinutes, hourName, hourStatus, payLabel } from '@/i18n/hours';
import { Button } from './Button';
import { SegmentedControl } from './Controls';
import { DeskSelect } from './DeskChoices';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskField, Facts, Notice, RecordPanel, signedDuration } from './Workspace';

export function rangeText(range: TimeSpan, date: DateKey, zone: string) {
  const local = (s: string) => wallClock(s, zone) + (localDateKey(new Date(s), zone) === date ? '' : ' +1');
  return local(range.start) + ' – ' + local(range.end);
}
export function planText(l: Copy, row: HourRow, zone: string) {
  const plan = row.inputs.schedule;
  if (!plan) return l('Unavailable', 'No disponible', 'Hindi magamit');
  if (plan.start && plan.end) return rangeText({ start: plan.start, end: plan.end }, row.date, zone);
  if (plan.leave === 'full') return l('Paid leave', 'Permiso pagado', 'Bayad na leave');
  if (plan.leave === 'day_off') return l('Day off', 'Día libre', 'Araw na walang pasok');
  if (plan.rest) return l('Rest day', 'Descanso', 'Araw ng pahinga');
  return l('Holiday', 'Festivo', 'Pista');
}
type PanelProps = { name: string; close: () => void; onDone: (message: string) => void; preferEnd?: boolean };
export function ScheduleDayPanel({ user, date, ...props }: PanelProps & { user: string; date: DateKey }) {
  const query = useHours({ userId: user, from: date, to: date });
  const d = query.data?.days[0];
  if (query.isError || !d || !query.data)
    return (
      <RecordPanel title={props.name} close={props.close} subtitle={date}>
        {query.isError ? <ErrorState onRetry={() => void query.refetch()} /> : <LoadingBlock />}
      </RecordPanel>
    );
  return <HourDetail {...props} ledger={query.data} row={computeHourDay(d, query.data.zone, query.data.at)} />;
}

export function HourDetail({ row, ledger, name, close, onDone, preferEnd }: PanelProps & { row: HourRow; ledger: HourLedger }) {
  const l = useCopy(),
    i = useI18n(),
    issue = useIssueAdjustment();
  const { zone, mode, at } = ledger,
    day = row.inputs;
  const labels=ledgerLabels([day]),minuteKeys=matchingColumns(labels);
  const direct = mode === 'direct';
  const hasEnd = !!row.lastOut;
  const gaps = suggestedGaps(day, at);
  const editable =
    mode !== 'view' &&
    !day.locked &&
    !day.open &&
    !day.pending &&
    day.date <= localDateKey(new Date(at), zone) &&
    row.status !== 'review';
  const [draft, setDraft] = useState<EditDraft>(() => ({
    mode: preferEnd && hasEnd ? 'end' : gaps.length ? 'gaps' : hasEnd ? 'end' : 'add',
    minutes: '',
    negative: false,
    from: '',
    to: '',
    tomorrow: false,
  }));
  const [key, setKey] = useState(newIdempotencyKey);
  const [reason, setReason] = useState('');
  const [version] = useState(() => JSON.stringify(day));
  const moved = version !== JSON.stringify(day);
  const preview = !moved && editable ? previewEdit(day, draft, zone, at) : undefined;
  const shift = planText(l, row, zone);
  const update = (patch: Partial<EditDraft>) => {
    if (issue.isPending) return;
    issue.reset();
    setKey(newIdempotencyKey());
    setDraft((old) => ({ ...old, ...patch }));
  };
  const submit = () => {
    if (!editable || !preview || !isReviewNote(reason) || issue.isPending) return;
    issue.mutate(
      { userId: UserId(ledger.userId), workDate: row.date, deltaMinutes: preview.delta, ranges: preview.ranges, reason, key },
      { onSuccess: () => onDone(i.t(direct ? 'desk.applied' : 'desk.sent')) },
    );
  };
  const modes: { id: EditMode; label: string }[] = [];
  if (gaps.length)
    modes.push({ id: 'gaps', label: l('Fill schedule gaps', 'Cubrir horas faltantes', 'Punan ang kulang na oras') });
  if (hasEnd)
    modes.push({ id: 'end', label: l('Adjust last clock-out', 'Corregir última salida', 'Baguhin ang huling pag-out') });
  modes.push({ id: 'add', label: l('Add time range', 'Añadir intervalo', 'Magdagdag ng oras') });
  if (hasEnd) modes.push({ id: 'remove', label: l('Remove time range', 'Quitar intervalo', 'Magbawas ng oras') });
  const spans = effectiveSpans(day);
  const numeric = draft.mode === 'end';
  return (
    <RecordPanel
      title={name}
      close={close}
      busy={issue.isPending}
      subtitle={
        i.date(row.date, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + hourStatus(l, row.status)
      }
    >
      <Facts
        rows={[
          [i.t('schedule.col.shift') + ' · ' + zone, shift],
          ...(day.schedule?.mealStart&&day.schedule.unpaid ? [[l('Planned lunch','Almuerzo previsto','Takdang tanghalian'),
            rangeText({start:day.schedule.mealStart,end:new Date(Date.parse(day.schedule.mealStart)+day.schedule.unpaid*60000).toISOString()},row.date,zone)] as const] : []),
          [hourName(l, 'worked'), clockMinutes(row.values.worked)],
          [hourName(l, 'adjusted'), signedDuration(row.values.adjusted ?? 0)],
          ...(!day.open && spans.length && spans.length < 9
            ? [[i.t('field.hours'), spans.map((s) => rangeText(s, row.date, zone)).join('\n')] as const]
            : []),
        ]}
      />
      {moved && editable ? (
        <Notice error>
          {l(
            'Hours changed while you were reviewing. Reopen this day before making a correction.',
            'Las horas cambiaron. Abra el día de nuevo.',
            'Nagbago ang oras. Buksan muli ang araw.',
          )}
        </Notice>
      ) : editable ? (
        <>
          <View style={{ gap: 6 }}>
            <Text variant="headline">{i.t('desk.adjustment')}</Text>
            <Text variant="footnote" color="textSecondary">
              {i.t(direct ? 'desk.directHint' : 'desk.submitHint')}
            </Text>
          </View>
          <DeskSelect<EditMode>
            label={l('Correction', 'Corrección', 'Pagwawasto')}
            value={draft.mode}
            options={modes}
            onChange={(mode) => update({ mode })}
            disabled={issue.isPending}
          />
          {numeric ? (
            <>
              <SegmentedControl
                value={draft.negative ? 'minus' : 'plus'}
                segments={[
                  { value: 'plus', label: i.t('desk.add') },
                  { value: 'minus', label: i.t('desk.reduce') },
                ]}
                onChange={(v) => update({ negative: v === 'minus' })}
              />
              <DeskField
                label={i.t('desk.minutes')}
                value={draft.minutes}
                placeholder="0"
                maxLength={4}
                keyboardType="number-pad"
                editable={!issue.isPending}
                onChangeText={(minutes) => update({ minutes })}
              />
            </>
          ) : draft.mode === 'gaps' ? (
            <Text variant="footnote" color="textSecondary">
              {!spans.length && !!day.schedule?.unpaid
                ? l(
                    'The suggested ranges reserve the planned meal at mid-shift. Check the times below or add an exact interval.',
                    'Se reserva la comida a mitad del turno. Revise los intervalos o indique las horas exactas.',
                    'Nakalaan ang pagkain sa gitna ng shift. Suriin ang oras o magdagdag ng sariling pagitan.',
                  )
                : l(
                    'Review every gap before confirming. Recorded unpaid activities are excluded.',
                    'Revise cada intervalo. Se excluyen actividades no pagadas.',
                    'Suriin ang mga pagitan. Hindi kasama ang mga hindi bayad na aktibidad.',
                  )}
            </Text>
          ) : (
            <>
              <SegmentedControl
                value={draft.tomorrow ? 'next' : 'today'}
                segments={[
                  { value: 'today', label: i.date(row.date) },
                  { value: 'next', label: i.date(addDays(row.date, 1)) },
                ]}
                onChange={(v) => update({ tomorrow: v === 'next' })}
              />
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ flex: 1 }}>
                  <DeskField
                    label={l('Start time', 'Inicio', 'Simula')}
                    value={draft.from}
                    maxLength={5}
                    placeholder="HH:MM"
                    onChangeText={(from) => update({ from })}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <DeskField
                    label={l('End time', 'Fin', 'Pagtatapos')}
                    value={draft.to}
                    maxLength={5}
                    placeholder="HH:MM"
                    onChangeText={(to) => update({ to })}
                  />
                </View>
              </View>
              <Text variant="footnote" color="textSecondary">
                {zone} ·{' '}
                {l(
                  '24-hour time. An earlier end time rolls into the next day.',
                  'Formato de 24 horas. Un fin anterior pasa al día siguiente.',
                  '24 oras. Sa susunod na araw ang mas maagang pagtatapos.',
                )}
              </Text>
            </>
          )}
          {preview ? (
            <View style={{ gap: 8 }}>
              <Text variant="subhead" weight="700" color="primary" tabular>
                {signedDuration(preview.delta)} · {preview.ranges.map((s) => rangeText(s, row.date, zone)).join(', ')}
              </Text>
              <Facts
                rows={minuteKeys
                  .filter((k) => k !== 'adjusted' && row.values[k] !== preview.row.values[k])
                  .map((k) => [hourName(l, k,labels), clockMinutes(row.values[k]) + ' → ' + clockMinutes(preview.row.values[k])])}
              />
            </View>
          ) : (
            (numeric ? draft.minutes !== '' : draft.mode === 'gaps' || (draft.from.length === 5 && draft.to.length === 5)) && (
              <Notice error>
                {l(
                  'Check for overlaps, future time or missing work. Only entire minutes within this shift can be corrected.',
                  'Verifique solapes, horas futuras y trabajo faltante. Solo se admiten minutos enteros del turno.',
                  'Suriin kung may dobleng oras, oras sa hinaharap o kulang na tala. Buong minuto lang ang maaari.',
                )}
              </Notice>
            )
          )}
          <DeskField
            label={i.t('desk.reason')}
            multiline
            maxLength={500}
            value={reason}
            editable={!issue.isPending}
            placeholder={i.t('desk.reasonExample')}
            onChangeText={(text) => {
              update({});
              setReason(text);
            }}
          />
          {!!reason && !isReviewNote(reason) && (
            <Text color="danger" variant="footnote">
              {i.t('desk.reviewNote')}
            </Text>
          )}
          {issue.isError && <Notice error>{errorMessage(issue.error, i.t('common.errorBody'))}</Notice>}
          <Button
            title={i.t(direct ? 'desk.apply' : 'desk.submit')}
            loading={issue.isPending}
            disabled={!preview || !isReviewNote(reason) || issue.isPending}
            onPress={submit}
          />
        </>
      ) : (
        <Notice>
          {day.pending
            ? i.t('desk.awaiting')
            : day.open
              ? i.t('desk.openShift')
              : day.locked
                ? i.t('timesheet.status.locked')
                : row.status === 'review'
                  ? l(
                      'Payroll review is needed to place an earlier correction.',
                      'Se necesita revisión para situar una corrección anterior.',
                      'Kailangang suriin ang dating pagbabago.',
                    )
                  : i.t('desk.readOnly')}
        </Notice>
      )}
      {!!day.tags.length && (
        <>
          <Text variant="headline">{i.t('clock.activity')}</Text>
          <Facts
            rows={day.tags.map((t) => [(t.label??activityName(l, t.tag)) + ' · ' + payLabel(l, t.paid), rangeText(t, row.date, zone)])}
          />
        </>
      )}
      <Text variant="headline">{l('Working hours', 'Horas trabajadas', 'Oras ng trabaho')}</Text>
      <Facts rows={minuteKeys.map((k) => [hourName(l, k,labels), clockMinutes(row.values[k])])} />
    </RecordPanel>
  );
}
