import type { DateKey } from '@nforce/core';
import { router } from 'expo-router';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { View, type TextInputProps } from 'react-native';

import { canManage, type Employee, type PeopleOpsCommand, type PeopleOpsSnapshot } from '@/data/peopleOps';
import type { PeopleOpsController } from '@/data/peopleOpsQueries';
import { useTheme } from '@/design/theme';
import { useI18n } from '@/i18n';
import { peopleOpsLabel, type PeopleOpsLabel } from '@/i18n/peopleOps';
import { Button } from './Button';
import { EmployeeChoice } from './EmployeeFields';
import { GridTable, type GridColumn } from './GridTable';
import { Icon } from './Icon';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { DeskField, DeskSearch, Notice, PersonCell, RecordPanel, matches } from './Workspace';

type Ops = { data: PeopleOpsSnapshot; controller: PeopleOpsController };
export const PeopleOpsContext = createContext<Ops | null>(null);
export function useOps() {
  const ops = useContext(PeopleOpsContext);
  if (!ops) throw new Error('Missing PeopleOpsContext');
  const { data, controller } = ops;
  const i = useI18n();
  const t = peopleOpsLabel(i.locale);
  const person = (id: string) => data.people.find((p) => p.id === id);
  return {
    data,
    controller,
    i,
    t,
    manager: data.access !== 'self',
    person,
    name: (id: string) => person(id)?.name ?? t('inactive'),
    date: (s: string) => i.date(s as DateKey, { day: 'numeric', month: 'short', year: 'numeric' }),
    period: (s: string) => i.date(s as DateKey, { month: 'short', year: 'numeric' }),
  };
}

export function Hint({ children }: { children: ReactNode }) {
  return (
    <Text color="textSecondary" variant="subhead">
      {children}
    </Text>
  );
}
export function Line({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>{children}</View>;
}
export function Cell({ children }: { children: ReactNode }) {
  return (
    <Text variant="subhead" tabular numberOfLines={2}>
      {children}
    </Text>
  );
}
export function Person({ id }: { id: string }) {
  const { person, t } = useOps();
  const p = person(id);
  return <PersonCell name={p?.name ?? t('inactive')} meta={p?.active ? p.title : t('inactive')} />;
}
export function ProfileLink({ id, close }: { id: string; close: () => void }) {
  const { person, t, data, controller } = useOps();
  if (!person(id)?.active) return null;
  return (
    <Button
      variant="plain"
      size="small"
      title={id === data.viewer ? t('personal') : t('profileLink')}
      icon="person"
      disabled={controller.busy}
      onPress={() => {
        close();
        router.push({ pathname: '/more/person/[id]', params: { id } });
      }}
    />
  );
}
export function EmployeePicker({
  id,
  setId,
  allowed,
}: {
  id: string;
  setId: (s: string) => void;
  allowed?: (p: Employee) => boolean;
}) {
  const { data, t, i } = useOps();
  return (
    <EmployeeChoice
      label={t('employee')}
      value={id}
      onChange={setId}
      searchLabel={i.t('list.search')}
      choices={data.people
        .filter((p) => canManage(data, p) && (!allowed || allowed(p)))
        .map((p) => ({ value: p.id, label: p.name, description: p.title }))}
    />
  );
}
export function Field({
  label,
  value,
  onChange,
  ...props
}: Omit<TextInputProps, 'onChange' | 'onChangeText' | 'value'> & {
  label: string;
  value: string;
  onChange: (s: string) => void;
}) {
  const { controller } = useOps();
  return (
    <DeskField
      label={label}
      value={value}
      onChangeText={onChange}
      autoComplete="off"
      autoCorrect={false}
      importantForAutofill="no"
      spellCheck={false}
      editable={!controller.busy}
      {...props}
    />
  );
}
export function DateField({ label, value, onChange }: { label: string; value: string; onChange: (s: string) => void }) {
  const { t } = useOps();
  return <Field label={label} value={value} onChange={onChange} placeholder={t('dateFormat')} maxLength={10} />;
}
export function Check({
  value,
  toggle,
  label,
  disabled = false,
}: {
  value: boolean;
  toggle: () => void;
  label: string;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const { controller } = useOps();
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled: disabled || controller.busy }}
      aria-checked={value}
      onPress={toggle}
      disabled={disabled || controller.busy}
      feedback="highlight"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
    >
      <Icon name={value ? 'checkCircle' : 'circle'} color={value ? colors.primary : colors.textSecondary} size={22} />
      <Text variant="subhead" style={{ flex: 1 }}>
        {label}
      </Text>
    </Touchable>
  );
}

export function Board<T extends { id: string }>({
  title,
  hint,
  add,
  rows,
  columns,
  label,
  select,
  empty,
  children,
}: {
  title: string;
  hint?: string;
  add?: string;
  rows: T[];
  columns: GridColumn<T>[];
  label: (r: T) => string;
  select: (r: T | 'new') => void;
  empty: PeopleOpsLabel;
  children?: ReactNode;
}) {
  const { t, i } = useOps();
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(30);
  const filtered = rows.filter((r) => matches(q, label(r)));
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
        <View style={{ flexGrow: 1, flexBasis: 260, minWidth: 0, gap: 5 }}>
          <Text accessibilityRole="header" variant="title2">
            {title}
          </Text>
          {!!hint && <Hint>{hint}</Hint>}
        </View>
        {!!add && <Button title={add} icon="add" onPress={() => select('new')} size="small" />}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
        {!!rows.length && (
          <View style={{ flexBasis: 240, flexGrow: 1, maxWidth: 410 }}>
            <DeskSearch
              value={q}
              onChange={(s) => {
                setQ(s);
                setLimit(30);
              }}
              placeholder={i.t('list.search') + ' · ' + title}
            />
          </View>
        )}
        {children}
      </View>
      <GridTable
        columns={columns}
        rows={filtered.slice(0, limit)}
        rowKey={(r) => r.id}
        rowLabel={label}
        onRowPress={select}
        emptyLabel={t(q ? 'emptySearch' : empty)}
        caption={title}
      />
      {filtered.length > limit && (
        <Button title={t('more')} size="small" variant="tonal" onPress={() => setLimit((n) => n + 30)} />
      )}
    </View>
  );
}

type Row = { id: string; version: number };
export type Submit = (change: PeopleOpsCommand, keep?: (s: PeopleOpsSnapshot) => Row | undefined) => void;
export function useEditor<T extends Row>(rows: T[]) {
  const { controller } = useOps();
  const [selection, setSelection] = useState<Row | 'new'>();
  const select = (r: Row | 'new') => {
    controller.reset();
    setSelection(r);
  };
  const close = () => {
    controller.reset();
    setSelection(undefined);
  };
  const row = selection && selection !== 'new' ? rows.find((r) => r.id === selection.id) : undefined;
  const stale = !!selection && selection !== 'new' && selection.version !== row?.version;
  const submit: Submit = (change, keep) => {
    if (stale || controller.busy) return;
    void controller.save(change).then((s) => {
      if (s) setSelection(keep?.(s));
    });
  };
  return { select, close, row, visible: !!selection, stale, submit };
}

export function Panel({
  editor,
  title,
  subtitle,
  children,
}: {
  editor: Pick<ReturnType<typeof useEditor>, 'close' | 'stale' | 'visible'>;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const { controller: ctl, t } = useOps();
  if (!editor.visible) return null;
  const error = editor.stale ? 'stale' : ctl.error;
  const reload = error === 'stale' || error === 'forbidden' || error === 'unavailable' || error === 'duplicate';
  return (
    <RecordPanel
      title={editor.stale ? t('refresh') : title}
      subtitle={editor.stale ? undefined : subtitle}
      close={editor.close}
      busy={ctl.busy}
    >
      {!!error && <Notice error>{t(error)}</Notice>}
      {reload ? (
        <Button
          title={t('refresh')}
          onPress={() => {
            editor.close();
            void ctl.reload();
          }}
        />
      ) : (
        children
      )}
    </RecordPanel>
  );
}

export function Save({
  title,
  onPress,
  disabled,
  secondary = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  const { controller } = useOps();
  return (
    <Button
      title={title}
      variant={secondary ? 'outlined' : 'filled'}
      disabled={disabled}
      loading={controller.busy}
      onPress={onPress}
    />
  );
}
export const reference = (r: Row) => ({ id: r.id, version: r.version });
