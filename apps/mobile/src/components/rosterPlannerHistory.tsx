import { addDays, localDateKey } from '@nforce/core';
import { useState } from 'react';
import { View } from 'react-native';

import { onDay, swapPartners, type PlannerCommand, type PlannerItem, type PlannerSnapshot } from '@/data/rosterPlanner';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { DeskSelect, MoreRows } from './DeskChoices';
import { GridTable } from './GridTable';
import { Text } from './Text';
import { DeskSearch, Facts, matches } from './Workspace';
import { actionLabel, canPlan, plannedLabel, statusLabel, summary, who, workLabel } from './rosterPlannerText';

export function PlannerHistory({ s, open }: { s: PlannerSnapshot; open: (h: PlannerItem) => void }) {
  const tr = useCopy();
  const i = useI18n();
  const [search, change] = useState('');
  const [take, setTake] = useState(25);
  const rows = s.history
    .filter((h) =>
      matches(
        search,
        who(h.change, s),
        h.author,
        h.decider,
        actionLabel(h.change.kind, tr),
        statusLabel(h.outcome, tr),
        summary(h.change, i, tr),
      ),
    )
    .sort((a, b) => Number(b.outcome === 'pending') - Number(a.outcome === 'pending'));
  const title = tr('Requests and history', 'Solicitudes e historial', 'Mga kahilingan at kasaysayan');
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 14, justifyContent: 'space-between' }}>
        <View style={{ gap: 5, flexGrow: 1 }}>
          <Text variant="headline">
            {title} · {rows.length}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {tr('All weeks · Pending first', 'Todas las semanas · Pendientes primero', 'Lahat ng linggo · Nakabinbin muna')}
          </Text>
        </View>
        {s.history.length > 0 && (
          <View style={{ flexBasis: 240, flexGrow: 1, maxWidth: 360 }}>
            <DeskSearch
              value={search}
              onChange={change}
              placeholder={tr('Search changes', 'Buscar cambios', 'Maghanap ng pagbabago')}
            />
          </View>
        )}
      </View>
      <GridTable
        rows={rows.slice(0, take)}
        rowKey={(h) => h.id}
        caption={title}
        onRowPress={open}
        rowLabel={(h) =>
          [who(h.change, s), actionLabel(h.change.kind, tr), summary(h.change, i, tr), statusLabel(h.outcome, tr)].join(', ')
        }
        emptyLabel={search ? i.t('list.noMatches') : tr('No changes yet.', 'Aún no hay cambios.', 'Wala pang pagbabago.')}
        columns={[
          {
            key: 'person',
            title: i.t('schedule.col.person'),
            width: 152,
            render: (h) => (
              <View style={{ gap: 3 }}>
                <Text variant="subhead" weight="600">
                  {who(h.change, s)}
                </Text>
                <Text variant="caption" color="textSecondary">
                  {actionLabel(h.change.kind, tr)} · v{h.version}
                </Text>
              </View>
            ),
          },
          {
            key: 'status',
            title: tr('Decision', 'Decisión', 'Pasya'),
            width: 145,
            render: (h) => (
              <Text color={h.canDecide ? 'primary' : h.outcome === 'pending' ? 'warning' : 'text'} variant="subhead" weight="600">
                {h.canDecide ? tr('Review request', 'Revisar solicitud', 'Suriin ang hiling') : statusLabel(h.outcome, tr)}
              </Text>
            ),
          },
          {
            key: 'detail',
            title: tr('Effective dates', 'Fechas de vigencia', 'Mga petsa'),
            width: 210,
            render: (h) => (
              <Text tabular variant="subhead">
                {summary(h.change, i, tr)}
              </Text>
            ),
          },
          {
            key: 'actor',
            title: tr('Requested by', 'Solicitante', 'Humiling'),
            width: 152,
            render: (h) => (
              <View style={{ gap: 3 }}>
                <Text variant="subhead">{h.author}</Text>
                <Text variant="caption" color="textSecondary">
                  {i.date(localDateKey(new Date(h.at), s.zone))}
                </Text>
              </View>
            ),
          },
          {
            key: 'decider',
            title: tr('Reviewed by', 'Revisó', 'Nagsuri'),
            width: 140,
            render: (h) => <Text variant="subhead">{h.decider ?? '—'}</Text>,
          },
        ]}
      />
      <MoreRows count={rows.length} take={take} show={() => setTake(take + 25)} />
    </>
  );
}

export type Decision = Extract<PlannerCommand, { kind: 'decide' }>;
export function ReviewFields({
  item,
  s,
  decision,
  change,
}: {
  item: PlannerItem;
  s: PlannerSnapshot;
  decision: Decision;
  change: (d: Decision) => void;
}) {
  const tr = useCopy();
  const i = useI18n();
  const c = item.change;
  const dateTime = (at: string) =>
    i.date(localDateKey(new Date(at), s.zone), { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + i.time(at, s.zone);
  const person = c.kind === 'need' ? undefined : s.people.find((p) => p.id === c.userId);
  const d = person && onDay(person, c.date);
  const partners = c.kind === 'swap' && item.canDecide ? swapPartners(c, s) : [];
  const options = (['approved', 'coverage', 'conflict', 'revised'] as const).map((id) => ({
    id,
    label: id === 'approved' ? tr('Approve', 'Aprobar', 'Aprubahan') : statusLabel(id, tr),
  }));
  const dateAllowed =
    canPlan(s, c.date) && (c.kind !== 'swap' || canPlan(s, c.wanted)) && (c.kind !== 'move' || canPlan(s, c.toDate));
  const detail = c.kind === 'assign' && c.shift && c.shift !== 'default' ? c.shift : null;
  const dest = c.kind === 'move' ? s.people.find((p) => p.id === c.toId) : undefined;
  const after = c.kind === 'move' && dest && onDay(dest, c.toDate);
  return (
    <>
      <Facts
        rows={[
          [tr('Change', 'Cambio', 'Pagbabago'), actionLabel(c.kind, tr) + ' · v' + item.version],
          [i.t('field.date'), summary(c, i, tr)],
          ...(d && item.canDecide
            ? [[tr('Current shift', 'Turno actual', 'Kasalukuyang shift'), plannedLabel(d, i)] as const]
            : []),
          ...(dest
            ? [
                [
                  tr('Destination', 'Destino', 'Paglilipatan'),
                  dest.name + (item.canDecide && after ? ' · ' + plannedLabel(after, i) : ''),
                ] as const,
              ]
            : []),
          ...(detail
            ? [
                [tr('Duty and site', 'Función y lugar', 'Gawain at lugar'), detail.role + ' · ' + detail.location] as const,
                [tr('Break', 'Pausa', 'Pahinga'), detail.breakMinutes + ' min'] as const,
              ]
            : []),
          [tr('Requested by', 'Solicitante', 'Humiling'), item.author + ' · ' + dateTime(item.at)],
          [tr('Status', 'Estado', 'Katayuan'), statusLabel(item.outcome, tr)],
          ...(item.decider && item.decidedAt
            ? [[tr('Reviewed by', 'Revisó', 'Nagsuri'), item.decider + ' · ' + dateTime(item.decidedAt)] as const]
            : []),
        ]}
      />
      {c.kind === 'pattern' &&
        c.weeks.map((week, k) => (
          <View key={k} style={{ gap: 6 }}>
            <Text variant="headline">
              {tr('Week', 'Semana', 'Linggo')} {k + 1}
            </Text>
            {week.map((shift, j) => (
              <Text variant="footnote" tabular key={j}>
                {i.date(addDays('2024-01-01', j), { weekday: 'short' })} ·{' '}
                {shift
                  ? workLabel(shift) + ' · ' + shift.role + ' · ' + shift.location + ' · ' + shift.breakMinutes + ' min'
                  : i.t('schedule.off')}
              </Text>
            ))}
          </View>
        ))}
      {c.kind === 'need' && (
        <Facts
          rows={[
            [tr('Minimum', 'Mínimo', 'Pinakamababa'), c.minimum],
            [tr('Volume', 'Volumen', 'Dami'), c.volume],
            [tr('Hourly rate in units', 'Unidades por hora', 'Gawain kada oras'), c.rate],
          ]}
        />
      )}
      {item.canDecide && (
        <>
          <DeskSelect
            label={tr('Decision', 'Decisión', 'Pasya')}
            options={options}
            value={decision.outcome}
            onChange={(outcome) => change({ ...decision, outcome, partner: null })}
          />
          {decision.outcome === 'approved' && !dateAllowed && (
            <Text color="danger" variant="subhead" accessibilityRole="alert">
              {tr(
                'This date has passed. Decline the request.',
                'Esta fecha ya pasó. Rechaza la solicitud.',
                'Lumipas na ang petsa. Tanggihan ang hiling.',
              )}
            </Text>
          )}
          {decision.outcome === 'approved' && dateAllowed && c.kind === 'swap' && (
            <>
              {partners.length ? (
                <DeskSelect
                  label={tr('Swap with', 'Intercambiar con', 'Kapalit')}
                  value={decision.partner ?? ''}
                  onChange={(partner) => change({ ...decision, partner })}
                  options={partners.map((p) => ({
                    id: p.id,
                    label: p.name,
                    meta: i.date(c.wanted) + ' · ' + plannedLabel(onDay(p, c.wanted)!, i),
                  }))}
                />
              ) : (
                <Text color="warning" variant="subhead">
                  {tr(
                    'No available match in the same team, department and role.',
                    'No hay nadie disponible en el mismo equipo, departamento y rol.',
                    'Walang puwedeng kapalit sa parehong team, departamento at tungkulin.',
                  )}
                </Text>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
