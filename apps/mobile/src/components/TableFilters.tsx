import { isDateKey, type DateKey } from '@nforce/core';
import { useState } from 'react';
import { View } from 'react-native';

import { validRange, type TableFilter, type Facet, type RowFields } from '@/data/tableFilters';
import { useTheme } from '@/design/theme';
import { useI18n } from '@/i18n';
import { Button } from './Button';
import { DeskSelect, type Choice } from './DeskChoices';
import { EmployeeChoice } from './EmployeeFields';
import { Icon } from './Icon';
import { RangeCalendar } from './RangeCalendar';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { DeskField, DeskSearch, RecordPanel } from './Workspace';

const labels = {
  team: 'field.team',
  department: 'field.department',
  kind: 'field.kind',
  status: 'field.status',
  finding: 'desk.finding',
  level: 'filters.level',
} as const;
const clean = (v: TableFilter): TableFilter =>
  Object.fromEntries(
    Object.entries(v)
      .map(([k, s]) => [k, s?.trim()])
      .filter(([, s]) => s),
  );

export function TableFilters({
  value,
  onChange,
  rows,
  search,
  setSearch,
  placeholder,
  period,
  personal = false,
  dateOnly = false,
  rangeError,
  selectors,
  today,
}: {
  value: TableFilter;
  onChange: (value: TableFilter) => void;
  rows: RowFields[];
  search: string;
  setSearch: (v: string) => void;
  placeholder: string;
  period?: { start: DateKey; single?: boolean; reset?: () => void; jump: (date: DateKey) => void };
  personal?: boolean;
  dateOnly?: boolean;
  rangeError?: (value: TableFilter) => string | undefined;
  selectors?: Partial<Record<Facet, { label: string; options: readonly Choice[] }>>;
  today: DateKey;
}) {
  const i = useI18n();
  const t = useTheme();
  const [draft, setDraft] = useState<TableFilter>();
  const [calendar, setCalendar] = useState(false);
  const [day, setDay] = useState('');
  const n = Object.keys(value).length;
  const message = draft && validRange(draft) ? rangeError?.(draft) : undefined;
  const valid =
    draft && validRange(draft) && !message && (!period || !day || (isDateKey(day) && (period.single || day <= today)));
  const close = () => {
    setDraft(undefined);
    setCalendar(false);
  };
  const date = period ? day : draft?.from;
  const open = () => {
    setDraft(value);
    setDay(period?.start ?? '');
  };
  const save = () => {
    if (!valid) return;
    if (period && isDateKey(day)) period.jump(day);
    onChange(clean(draft));
    close();
  };
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
      {!dateOnly && (
        <View style={{ flex: 1, minWidth: 0 }}>
          <DeskSearch value={search} onChange={setSearch} placeholder={placeholder} />
        </View>
      )}
      <Touchable
        accessibilityLabel={i.t('list.filters')}
        accessibilityRole="button"
        onPress={open}
        style={{
          minHeight: 44,
          paddingHorizontal: 12,
          borderWidth: 1,
          borderRadius: 10,
          alignItems: 'center',
          flexDirection: 'row',
          gap: 6,
          borderColor: n ? t.colors.primary : t.colors.separator,
          backgroundColor: n ? t.colors.primaryContainer : t.colors.surface,
        }}
      >
        <Icon name="list" size={17} color={t.colors.primary} />
        <Text variant="label" color="primary">
          {i.t('list.filters')}
          {n ? ' · ' + n : ''}
        </Text>
      </Touchable>
      {draft && (
        <RecordPanel title={i.t('list.filters')} close={close}>
          {!personal && !dateOnly && (
            <>
              <DeskField
                label={i.t('field.name')}
                value={draft.name ?? ''}
                onChangeText={(name) => setDraft({ ...draft, name })}
                autoCorrect={false}
              />
              <DeskField
                label={i.t('field.manager')}
                value={draft.manager ?? ''}
                onChangeText={(manager) => setDraft({ ...draft, manager })}
                autoCorrect={false}
              />
            </>
          )}
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
              <View style={{ flex: 1, minWidth: 118 }}>
                <DeskField
                  label={i.t(period ? (period.single ? 'field.date' : 'filters.week') : 'filters.from')}
                  placeholder="YYYY-MM-DD"
                  maxLength={10}
                  value={date ?? ''}
                  onChangeText={(v) => (period ? setDay(v) : setDraft({ ...draft, from: v }))}
                />
              </View>
              {!period && (
                <View style={{ flex: 1, minWidth: 118 }}>
                  <DeskField
                    label={i.t('filters.to')}
                    placeholder="YYYY-MM-DD"
                    maxLength={10}
                    value={draft.to ?? ''}
                    onChangeText={(to) => setDraft({ ...draft, to })}
                  />
                </View>
              )}
              <Touchable
                accessibilityLabel={i.t('field.date')}
                onPress={() => setCalendar(!calendar)}
                style={{ minWidth: 44, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
              >
                <Icon name="schedule" color={t.colors.primary} />
              </Touchable>
            </View>
            {!valid && (
              <Text variant="footnote" color="danger">
                {message ?? i.t('filters.invalid')}
              </Text>
            )}
            {calendar && (
              <RangeCalendar
                minDate="1900-01-01"
                initialMonth={
                  date && isDateKey(date) && date >= '1900-01-01' && date <= '9998-12-31' ? date : (period?.start ?? today)
                }
                value={{
                  start: !period && date && isDateKey(date) ? date : undefined,
                  end: draft.to && isDateKey(draft.to) ? draft.to : undefined,
                }}
                onChange={(v) => {
                  if (period) {
                    setDay(v.end ?? v.start ?? '');
                    setCalendar(false);
                  } else {
                    setDraft({ ...draft, from: v.start, to: v.end });
                    if (v.end) setCalendar(false);
                  }
                }}
              />
            )}
          </View>
          <View style={{ gap: 4 }}>
            {(Object.keys(labels) as Facet[]).map((key) => {
              const select = selectors?.[key];
              if (select)
                return (
                  <DeskSelect
                    key={key}
                    label={select.label}
                    value={draft[key] ?? ''}
                    options={[{ id: '', label: i.t('list.all') }, ...select.options]}
                    onChange={(v) => setDraft({ ...draft, [key]: v })}
                  />
                );
              const values = Array.from(new Set(rows.map((r) => r[key]).filter((s): s is string => !!s))).sort((a, b) =>
                a.localeCompare(b),
              );
              if (!values.length && !draft[key]) return null;
              return (
                <EmployeeChoice
                  key={key}
                  label={i.t(labels[key])}
                  value={draft[key] ?? ''}
                  onChange={(v) => setDraft({ ...draft, [key]: v })}
                  choices={[{ value: '', label: i.t('list.all') }, ...values.map((v) => ({ value: v, label: v }))]}
                />
              );
            })}
          </View>
          <Button title={i.t('filters.apply')} onPress={save} disabled={!valid} />
          <Button
            title={i.t('list.clearFilters')}
            variant="plain"
            onPress={() => {
              setSearch('');
              onChange({});
              period?.reset?.();
              close();
            }}
          />
        </RecordPanel>
      )}
    </View>
  );
}
