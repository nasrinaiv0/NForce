import { addDays, formatDuration, type DateKey, type SortSpec } from '@nforce/core';
import { type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { Avatar } from './Display';
import { Icon } from './Icon';
import { Text } from './Text';
import { Touchable } from './Touchable';

/** A record opens in place so closing it preserves the current table and filters. */
export function RecordPanel({
  title,
  subtitle,
  children,
  close,
  busy = false,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  close: () => void;
  busy?: boolean;
  wide?:boolean;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const { width } = useResponsive();
  const dismiss = () => {
    if (!busy) close();
  };
  return (
    <Modal visible transparent animationType={t.reduceMotion ? 'none' : 'fade'} onRequestClose={dismiss}>
      <KeyboardAvoidingView
        style={[s.overlay, { backgroundColor: t.colors.scrim }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={dismiss} accessible={false} focusable={false} />
        <View
          style={{ width: '100%', maxWidth: wide?1420:530, backgroundColor: t.colors.surface, flex: 1, paddingTop: insets.top }}
          accessibilityViewIsModal
        >
          <View style={[s.panelTop, { borderBottomColor: t.colors.separator }]}>
            <View style={{ flex: 1, gap: 4 }}>
              {subtitle ? (
                <Text variant="label" color="primary">
                  {subtitle}
                </Text>
              ) : null}
              <Text variant="title2" accessibilityRole="header">
                {title}
              </Text>
            </View>
            <Touchable onPress={dismiss} disabled={busy} accessibilityLabel={tr('common.close')} style={s.touch}>
              <Icon name="close" color={t.colors.textSecondary} />
            </Touchable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            contentContainerStyle={{
              gap: 20,
              padding: width < 380 ? 16 : 24,
              paddingBottom: insets.bottom + 32,
            }}
          >
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  const { colors } = useTheme();
  return (
    <View style={{ borderColor: colors.separator, borderWidth: 1, borderRadius: 12, paddingHorizontal: 16 }}>
      {rows.map(([label, value], i) => (
        <View key={label+'|'+i} style={[s.fact, { borderTopColor: colors.separator, borderTopWidth: i ? StyleSheet.hairlineWidth : 0 }]}>
          <Text variant="footnote" color="textSecondary" style={{ flex: 1 }}>
            {label}
          </Text>
          {typeof value === 'string' || typeof value === 'number' ? (
            <Text variant="subhead" weight="600" align="right" tabular style={{ flex: 1.4 }} selectable>
              {value}
            </Text>
          ) : (
            value
          )}
        </View>
      ))}
    </View>
  );
}

export function DeskField({ label, ...props }: TextInputProps & { label: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text variant="label">{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={label}
        placeholderTextColor={t.colors.textSecondary}
        style={[
          t.type.callout,
          s.field,
          { borderColor: t.colors.outline, backgroundColor: t.colors.surface, color: t.colors.text },
          props.multiline ? { minHeight: 90, textAlignVertical: 'top' } : undefined,
          props.style,
        ]}
      />
    </View>
  );
}

export function DeskSearch({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={[s.search, { borderColor: t.colors.separator, backgroundColor: t.colors.surface }]}>
      <Icon name="search" size={19} color={t.colors.textSecondary} />
      <TextInput
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        value={value}
        onChangeText={onChange}
        placeholderTextColor={t.colors.textSecondary}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        style={[t.type.subhead, { flex: 1, minWidth: 0, minHeight: 42, color: t.colors.text }]}
      />
      {value ? (
        <Touchable accessibilityLabel={tr('common.close')} onPress={() => onChange('')} hitSlop={8}>
          <Icon name="close" size={17} />
        </Touchable>
      ) : null}
    </View>
  );
}

export function DeskTabs<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: readonly { id: T; label: string; short?: string; count?: number }[];
}) {
  const { colors } = useTheme();
  const compact = useResponsive().width < 440 && options.length > 3;
  return (
    <View style={[s.tabs, compact && { gap: 10, justifyContent: 'space-between' }]} accessibilityRole="tablist">
      {options.map((o) => {
        const active = o.id === value;
        return (
          <Touchable
            key={o.id}
            onPress={() => onChange(o.id)}
            accessibilityRole="tab"
            accessibilityLabel={o.label}
            accessibilityState={{ selected: active }}
            feedback="none"
            style={[s.tab, { borderBottomColor: active ? colors.primary : 'transparent' }]}
          >
            <Text variant="subhead" weight={active ? '700' : '500'} color={active ? 'primary' : 'textSecondary'}>
              {compact ? (o.short ?? o.label) : o.label}
            </Text>
            {o.count !== undefined ? (
              <View
                style={{
                  borderRadius: 6,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  backgroundColor: active ? colors.primaryContainer : colors.fill,
                }}
              >
                <Text variant="caption" weight="700" color={active ? 'onPrimaryContainer' : 'textSecondary'} tabular>
                  {o.count}
                </Text>
              </View>
            ) : null}
          </Touchable>
        );
      })}
    </View>
  );
}

export function WeekPicker({ start, onChange, latest }: { start: DateKey; onChange: (d: DateKey) => void; latest: DateKey }) {
  const t = useTheme();
  const i = useI18n();
  return (
    <View style={[s.week, { borderColor: t.colors.separator, backgroundColor: t.colors.surface }]}>
      <Touchable style={s.touch} onPress={() => onChange(addDays(start, -7))} accessibilityLabel={i.t('timesheet.prevPeriod')}>
        <View style={{ transform: [{ rotate: '180deg' }] }}>
          <Icon name="chevron" size={18} />
        </View>
      </Touchable>
      <Text variant="subhead" weight="600" tabular style={{ flexShrink: 1 }} align="center">
        {i.date(start, { month: 'short', day: 'numeric' })} –{' '}
        {i.date(addDays(start, 6), { month: 'short', day: 'numeric', year: 'numeric' })}
      </Text>
      <Touchable
        style={s.touch}
        onPress={() => onChange(addDays(start, 7))}
        disabled={start >= latest}
        accessibilityLabel={i.t('timesheet.nextPeriod')}
      >
        <Icon name="chevron" size={18} />
      </Touchable>
    </View>
  );
}

export function PersonCell({ name, meta, compact = false }: { name: string; meta?: string | null; compact?: boolean }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .map((n) => n[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {!compact && <Avatar size={34} initials={initials} hue={[...name].reduce((a, b) => a + b.charCodeAt(0), 0) % 360} />}
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="subhead" weight="600" numberOfLines={2}>
          {name}
        </Text>
        {!!meta && (
          <Text variant="footnote" color="textSecondary" numberOfLines={2}>
            {meta}
          </Text>
        )}
      </View>
    </View>
  );
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[s.notice, { backgroundColor: error ? colors.dangerContainer : colors.successContainer }]}>
      <Icon name={error ? 'warning' : 'checkCircle'} size={18} color={error ? colors.danger : colors.success} />
      <Text style={{ flex: 1 }} variant="subhead" accessibilityRole="alert" color={error ? 'danger' : 'success'}>
        {children}
      </Text>
    </View>
  );
}

export function sortRows<T>(items: readonly T[], sort: SortSpec, fields: Record<string, (row: T) => string | number>) {
  const get = fields[sort.key];
  if (!get) return [...items];
  return [...items].sort((a, b) => {
    const lhs = get(a),
      rhs = get(b);
    return (
      (typeof lhs === 'number' && typeof rhs === 'number' ? lhs - rhs : String(lhs).localeCompare(String(rhs))) *
      (sort.direction === 'asc' ? 1 : -1)
    );
  });
}
export const signedDuration = (n: number) => (n === 0 ? '—' : (n < 0 ? '−' : '+') + formatDuration(Math.abs(n)));
export const matches = (query: string, ...values: (string | null | undefined)[]) =>
  values.join(' ').toLowerCase().includes(query.trim().toLowerCase());

const s = StyleSheet.create({
  overlay: { flex: 1, alignItems: 'flex-end' },
  panelTop: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 20, paddingHorizontal: 22, borderBottomWidth: 1 },
  touch: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  tabs: { flexDirection: 'row', gap: 20, flexWrap: 'wrap', alignItems: 'center' },
  tab: { minHeight: 44, borderBottomWidth: 2, flexDirection: 'row', alignItems: 'center', gap: 8 },
  fact: { minHeight: 48, gap: 14, flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  field: { borderWidth: 1, borderRadius: 10, minHeight: 48, paddingHorizontal: 12, paddingVertical: 11 },
  search: { borderWidth: 1, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12, minWidth: 0 },
  week: {
    borderWidth: 1,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  notice: { borderRadius: 10, padding: 14, gap: 8, flexDirection: 'row', alignItems: 'center' },
});
