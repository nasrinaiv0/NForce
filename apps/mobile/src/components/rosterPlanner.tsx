import { addDays, formatDuration, localDateKey, type DateKey } from '@nforce/core';
import { useRef, useState } from 'react';
import { Platform, View } from 'react-native';

import { useSession } from '@/data/queries';
import {
  editable,
  monday,
  onDay,
  paidMinutes,
  planned,
  protectedDay,
  type PlannerDay,
  type PlannerPerson,
  type PlannerSnapshot,
} from '@/data/rosterPlanner';
import { useRosterPlanner } from '@/data/rosterPlannerQueries';
import type { SessionInfo } from '@/data/types';
import { useTheme } from '@/design/theme';
import { useNow } from '@/hooks/useNow';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { usePreference } from '@/state/preferences';
import { Button } from './Button';
import { MoreRows } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { Icon } from './Icon';
import { ErrorState, LoadingBlock, Screen } from './Screen';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { DeskSearch, DeskTabs, Notice, PersonCell, WeekPicker, matches } from './Workspace';
import { PlannerCoverage } from './rosterPlannerCoverage';
import { PlannerDrag } from './rosterPlannerDrag';
import { PlannerDialog, type Dialog } from './rosterPlannerEditor';
import { PlannerHistory } from './rosterPlannerHistory';
import { canPlan, personLabel, plannedLabel, plannerError, weekDates } from './rosterPlannerText';

export function PlannerWorkspace() {
  const session = useSession();
  const backend = usePreference('backend');
  const s = session.data;
  if (session.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void session.refetch()} />
      </Screen>
    );
  if (!s)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  return <Planner key={[backend, s.organization.id, s.user.id, s.role, s.organization.timeZone].join('|')} session={s} />;
}

type Tab = 'roster' | 'coverage' | 'history' | 'mine';
type Open = (dialog: Dialog) => void;
function Planner({ session }: { session: SessionInfo }) {
  const tr = useCopy();
  const today = localDateKey(useNow(60000), session.organization.timeZone);
  const [week, setWeek] = useState<DateKey>(() => addDays(monday(today), 7));
  const leader = session.role === 'manager' || session.role === 'supervisor';
  const [tab, choose] = useState<Tab>(leader ? 'roster' : 'mine');
  const [dialog, setDialog] = useState<{ dialog: Dialog; board: PlannerSnapshot }>();
  const [saved, setSaved] = useState<string>();
  const query = useRosterPlanner(week);
  const s = query.data;
  if (query.isError)
    return (
      <Screen>
        <ErrorState message={plannerError(query.error, tr)} onRetry={() => void query.refetch()} />
      </Screen>
    );
  if (!s)
    return (
      <Screen>
        <LoadingBlock rows={5} />
      </Screen>
    );
  const coverage = s.people.some((p) => p.mode === 'publish' && p.teamId);
  const selected = tab === 'coverage' && !coverage ? 'roster' : tab;
  const pending = s.history.filter((h) => h.outcome === 'pending').length;
  const open: Open = (next) => {
    setSaved(undefined);
    setDialog({ dialog: next, board: s });
  };
  const switchTab = (next: Tab) => {
    choose(next);
    setSaved(undefined);
  };
  return (
    <Screen onRefresh={() => query.refetch()} contentStyle={{ gap: 16 }} maxWidth={1460}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 14 }}>
        <View style={{ gap: 4, flexShrink: 1 }}>
          <Text variant="title2" accessibilityRole="header">
            {tr('Workforce planner', 'Planificación de turnos', 'Pagpaplano ng mga shift')}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {s.zone} · {tr('Local time', 'Hora local', 'Lokal na oras')}
          </Text>
        </View>
        {selected !== 'history' && (
          <WeekPicker
            start={week}
            latest={monday(addDays(s.today, 366))}
            onChange={(date) => {
              setWeek(date);
              setSaved(undefined);
            }}
          />
        )}
      </View>
      <DeskTabs<Tab>
        value={selected}
        onChange={switchTab}
        options={[
          ...(leader ? [{ id: 'roster' as const, label: tr('Team schedule', 'Horario del equipo', 'Iskedyul ng team') }] : []),
          ...(coverage ? [{ id: 'coverage' as const, label: tr('Coverage', 'Cobertura', 'Tauhan') }] : []),
          { id: 'mine', label: tr('My shifts', 'Mis turnos', 'Mga shift ko') },
          {
            id: 'history',
            label: leader ? tr('Changes', 'Cambios', 'Mga pagbabago') : tr('My requests', 'Mis solicitudes', 'Mga kahilingan ko'),
            count: pending || undefined,
          },
        ]}
      />
      {saved && <Notice>{saved}</Notice>}
      {selected === 'roster' && <Board key={week} s={s} open={open} />}
      {selected === 'mine' && <Mine s={s} open={open} />}
      {selected === 'history' && <PlannerHistory s={s} open={(item) => open({ kind: 'review', item })} />}
      {selected === 'coverage' && <PlannerCoverage s={s} open={(need) => open({ kind: 'need', need })} />}
      {dialog && (
        <PlannerDialog
          {...dialog}
          latest={s}
          close={() => setDialog(undefined)}
          reload={() => {
            setDialog(undefined);
            void query.refetch();
          }}
          saved={(message) => {
            setDialog(undefined);
            setSaved(message);
          }}
        />
      )}
    </Screen>
  );
}

type Position = { person: PlannerPerson; day: PlannerDay };
function Board({ s, open }: { s: PlannerSnapshot; open: Open }) {
  const tr = useCopy();
  const i = useI18n();
  const { colors } = useTheme();
  const { isDesktop, width } = useResponsive();
  const [search, setSearch] = useState('');
  const [take, setTake] = useState(24);
  const [selected, setSelected] = useState<DateKey>(s.from);
  const drag = useRef<(Position & { version: number; basis: string }) | null>(null);
  const dates = weekDates(s.from);
  const reports = s.people.filter((p) => p.mode !== 'self');
  const rows = reports
    .filter((p) => matches(search, p.name, p.team, p.department, p.title, i.t(`role.${p.role}`)))
    .sort((a, b) => (a.team ?? '~').localeCompare(b.team ?? '~') || a.name.localeCompare(b.name));
  const isBuilder = reports.some(editable);
  function cell(person: PlannerPerson, date: DateKey) {
    const day = onDay(person, date)!;
    const value = plannedLabel(day, i);
    const canEdit = editable(person) && canPlan(s, date) && !protectedDay(day);
    const isPlan = planned(day);
    const label = [person.name, i.date(date), value, day.shift?.role].filter(Boolean).join(', ');
    const chip = (
      <View
        style={{
          borderRadius: 8,
          minHeight: 44,
          paddingHorizontal: 3,
          paddingVertical: 5,
          alignItems: 'center',
          justifyContent: 'center',
          gap: 2,
          backgroundColor: protectedDay(day)
            ? colors.infoContainer
            : isPlan
              ? colors.primaryContainer
              : day.shift
                ? colors.fill
                : 'transparent',
        }}
      >
        <Text
          variant="caption"
          tabular
          weight={day.shift ? '700' : '500'}
          align="center"
          color={isPlan ? 'onPrimaryContainer' : day.shift ? 'text' : 'textSecondary'}
        >
          {value}
        </Text>
        {isPlan ? (
          <Text variant="caption" color="onPrimaryContainer" numberOfLines={1}>
            {day.shift?.role ?? tr('Planned', 'Planificado', 'Nakaplano')} · v{day.revision}
          </Text>
        ) : day.kind === 'partial' ? (
          <Text variant="caption" color="info">
            {i.t('schedule.leave')}
          </Text>
        ) : null}
      </View>
    );
    if (!canEdit)
      return (
        <View accessible accessibilityLabel={label}>
          {chip}
        </View>
      );
    return (
      <PlannerDrag
        label={label}
        drag={!!day.shift && isDesktop}
        start={() => {
          drag.current = { person, day, version: s.version, basis: s.basis };
        }}
        finish={() => {
          drag.current = null;
        }}
        allowed={() => {
          const source = drag.current;
          return (
            !!source &&
            source.version === s.version &&
            source.basis === s.basis &&
            (source.person.id !== person.id || source.day.date !== date)
          );
        }}
        drop={() => {
          const source = drag.current;
          if (source) open({ kind: 'edit', person: source.person, day: source.day, to: { person, day } });
        }}
        open={() => open({ kind: 'edit', person, day })}
      >
        {chip}
      </PlannerDrag>
    );
  }
  const visibleDates = isDesktop ? dates : [selected];
  const daily: GridColumn<PlannerPerson>[] = visibleDates.map((date) => ({
    key: date,
    title: i.date(date, { weekday: 'short', day: 'numeric' }),
    width: isDesktop ? 112 : 130,
    align: 'center',
    render: (p) => cell(p, date),
  }));
  const hours = rows.reduce((n, p) => n + dates.reduce((sum, d) => sum + paidMinutes(onDay(p, d)!), 0), 0);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' }}>
        <View style={{ gap: 5, flexBasis: isDesktop ? 320 : 240, flexGrow: 1 }}>
          <Text variant="headline" tabular>
            {rows.length} {tr('reports', 'personas a cargo', 'empleyado')} · {formatDuration(hours)}
          </Text>
          <Text variant="footnote" color="textSecondary">
            {!isBuilder
              ? tr('Read-only schedule', 'Horario de solo lectura', 'Para sa pagtingin lamang')
              : s.role === 'supervisor'
                ? tr(
                    'Proposals need a manager’s approval.',
                    'Las propuestas requieren aprobación del gerente.',
                    'Kailangang aprubahan ng manager ang mga mungkahi.',
                  )
                : tr(
                    'Approved changes appear immediately.',
                    'Los cambios aprobados aparecen de inmediato.',
                    'Makikita agad ang mga aprubadong pagbabago.',
                  )}
          </Text>
        </View>
        <View style={{ width: isDesktop ? 320 : '100%' }}>
          <DeskSearch
            value={search}
            onChange={(q) => {
              setSearch(q);
              setTake(24);
            }}
            placeholder={tr(
              'Name, team, department or role',
              'Nombre, equipo, área o rol',
              'Pangalan, team, departamento o tungkulin',
            )}
          />
        </View>
      </View>
      {!isDesktop && (
        <View style={{ flexDirection: 'row', gap: 3 }}>
          {dates.map((date) => (
            <Touchable
              key={date}
              accessibilityLabel={i.date(date)}
              accessibilityState={{ selected: selected === date }}
              onPress={() => setSelected(date)}
              style={{
                flex: 1,
                minHeight: 56,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: date === selected ? colors.primaryContainer : colors.surface,
                borderRadius: 9,
                gap: 4,
              }}
            >
              <Text variant="caption" color="textSecondary">
                {i.date(date, { weekday: width < 500 ? 'narrow' : 'short' })}
              </Text>
              <Text variant="subhead" weight="700" color={date === selected ? 'onPrimaryContainer' : 'text'}>
                {Number(date.slice(8))}
              </Text>
            </Touchable>
          ))}
        </View>
      )}
      <GridTable
        rows={rows.slice(0, take)}
        rowKey={(p) => p.id}
        caption={i.t('schedule.team')}
        emptyLabel={i.t(search ? 'list.noMatches' : 'desk.missing')}
        columns={[
          {
            key: 'employee',
            title: i.t('schedule.col.person'),
            width: isDesktop ? 205 : 154,
            render: (p) => <PersonCell compact={!isDesktop} name={p.name} meta={personLabel(p, i)} />,
          },
          ...daily,
        ]}
      />
      <MoreRows count={rows.length} take={take} show={() => setTake(take + 24)} />
      {isBuilder && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon name="info" size={17} color={colors.textSecondary} />
          <Text variant="footnote" color="textSecondary" style={{ flex: 1 }}>
            {Platform.OS === 'web' && isDesktop
              ? tr(
                  'Drag to move or exchange shifts. Select any future cell to edit it or set a rotation.',
                  'Arrastra para mover o intercambiar turnos. Elige una celda futura para editarla o crear una rotación.',
                  'I-drag para ilipat o ipagpalit ang shift. Pumili ng darating na araw para mag-edit o magtakda ng rotation.',
                )
              : tr(
                  'Select a future date to edit, move or repeat a shift.',
                  'Elige una fecha futura para editar, mover o repetir un turno.',
                  'Pumili ng darating na araw para baguhin, ilipat o ulitin ang shift.',
                )}
          </Text>
        </View>
      )}
    </>
  );
}

function Mine({ s, open }: { s: PlannerSnapshot; open: Open }) {
  const tr = useCopy();
  const i = useI18n();
  const me = s.people.find((p) => p.id === s.viewer)!;
  const days = weekDates(s.from).map((date) => onDay(me, date)!);
  const offered = days.filter((d) => d.kind === 'shift' && canPlan(s, d.date));
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <Text variant="headline">
          {me.name} · {formatDuration(days.reduce((sum, d) => sum + paidMinutes(d), 0))}
        </Text>
        {s.canSwap && (
          <Button
            size="small"
            title={tr('Request swap', 'Solicitar cambio', 'Humiling ng palitan')}
            disabled={!offered.length}
            onPress={() => open({ kind: 'swap', offered })}
          />
        )}
      </View>
      {s.canSwap && !offered.length && (
        <Text variant="subhead" color="textSecondary">
          {tr(
            'Choose a week with a future shift.',
            'Elige una semana con un turno futuro.',
            'Pumili ng linggong may darating na shift.',
          )}
        </Text>
      )}
      <GridTable
        rows={days}
        rowKey={(d) => d.date}
        caption={i.t('tabs.schedule')}
        columns={[
          {
            key: 'date',
            title: i.t('field.date'),
            width: 96,
            render: (d) => (
              <Text variant="subhead" weight="600">
                {i.date(d.date)}
              </Text>
            ),
          },
          {
            key: 'shift',
            title: i.t('schedule.col.shift'),
            width: 178,
            render: (d) => (
              <View style={{ gap: 4 }}>
                <Text tabular variant="subhead" weight="600" color={planned(d) ? 'primary' : 'text'}>
                  {plannedLabel(d, i)}
                </Text>
                {d.shift && (
                  <Text variant="footnote" color="textSecondary">
                    {d.shift.role}
                    {d.shift.location === '—' ? '' : ' · ' + d.shift.location}
                  </Text>
                )}
                {d.kind === 'partial' && (
                  <Text variant="caption" color="info">
                    {i.t('schedule.leave')}
                  </Text>
                )}
              </View>
            ),
          },
          {
            key: 'break',
            title: tr('Unpaid break', 'Pausa sin pago', 'Pahingang walang bayad'),
            width: 120,
            render: (d) => (
              <Text variant="footnote" tabular>
                {d.shift ? formatDuration(d.shift.breakMinutes) : '—'}
              </Text>
            ),
          },
          {
            key: 'source',
            title: tr('Source', 'Origen', 'Pinagmulan'),
            width: 132,
            render: (d) => (
              <Text variant="footnote" color="textSecondary">
                {planned(d)
                  ? tr('Approved', 'Aprobado', 'Aprubado') + ' · v' + d.revision
                  : tr('Default', 'Predeterminado', 'Orihinal')}
              </Text>
            ),
          },
        ]}
      />
    </>
  );
}
