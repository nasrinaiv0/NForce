import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/design/theme';
import { useCopy } from '@/i18n/copy';
import { DeskSearch, matches } from './Workspace';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { Icon } from './Icon';
import { Button } from './Button';

export type Choice<T extends string = string> = { id: T; label: string; meta?: string };
export function DeskSelect<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  placeholder,
}: {
  label: string;
  options: readonly Choice<T>[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const { colors } = useTheme();
  const tr = useCopy();
  const [open, setOpen] = useState(false);
  const [search, change] = useState('');
  const [take, limit] = useState(15);
  const current = options.find((r) => r.id === value)?.label ?? placeholder ?? tr('Select…', 'Elegir…', 'Pumili…');
  const list = options.filter((o) => matches(search, o.label, o.meta));
  return (
    <View style={{ gap: 6 }}>
      <Text variant="label">{label}</Text>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={label + ', ' + current}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={() => {
          change('');
          limit(15);
          setOpen(!open);
        }}
        style={[styles.row, styles.box, { borderColor: colors.outline, opacity: disabled ? 0.55 : 1 }]}
      >
        <Text variant="subhead" numberOfLines={2} style={{ flex: 1 }}>
          {current}
        </Text>
        <Icon size={16} name={open ? 'chevronUp' : 'chevronDown'} />
      </Touchable>
      {open && !disabled && (
        <View style={[styles.box, { borderColor: colors.separator, gap: 4 }]}>
          {options.length > 6 && (
            <DeskSearch
              value={search}
              onChange={(text) => {
                change(text);
                limit(15);
              }}
              placeholder={tr('Search', 'Buscar', 'Maghanap')}
            />
          )}
          {list.slice(0, take).map((o) => (
            <Touchable
              key={o.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: o.id === value }}
              onPress={() => {
                setOpen(false);
                onChange(o.id);
              }}
              style={[
                styles.row,
                { backgroundColor: o.id === value ? colors.fill : colors.surface, borderRadius: 8, paddingHorizontal: 10 },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text variant="subhead">{o.label}</Text>
                {o.meta ? (
                  <Text variant="caption" color="textSecondary">
                    {o.meta}
                  </Text>
                ) : null}
              </View>
              {value === o.id && <Icon name="check" color={colors.primary} size={16} />}
            </Touchable>
          ))}
          {list.length === 0 && (
            <Text variant="footnote" color="textSecondary">
              {tr('No matches', 'Sin resultados', 'Walang tugma')}
            </Text>
          )}
          {list.length > take && (
            <Button
              title={tr('Show more', 'Ver más', 'Ipakita pa')}
              size="small"
              variant="plain"
              onPress={() => limit(take + 20)}
            />
          )}
        </View>
      )}
    </View>
  );
}

export function CheckLine({
  checked,
  onPress,
  label,
  meta,
  disabled,
}: {
  checked: boolean;
  onPress: () => void;
  label: string;
  meta?: ReactNode;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      feedback="highlight"
      style={[
        styles.row,
        {
          borderBottomColor: colors.separator,
          borderBottomWidth: StyleSheet.hairlineWidth,
          opacity: disabled ? 0.6 : 1,
          paddingVertical: 6,
        },
      ]}
    >
      <Mark checked={checked} />
      <View style={{ flex: 1 }}>
        <Text variant="subhead" weight={checked ? '600' : '400'}>
          {label}
        </Text>
        {typeof meta === 'string' ? (
          <Text variant="caption" color="textSecondary">
            {meta}
          </Text>
        ) : (
          meta
        )}
      </View>
    </Touchable>
  );
}

export function Mark({ checked }: { checked: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        width: 19,
        height: 19,
        borderRadius: 5,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: checked ? colors.primary : colors.surface,
        borderWidth: 1,
        borderColor: checked ? colors.primary : colors.outline,
      }}
    >
      {checked && <Icon name="check" color={colors.onPrimary} size={14} />}
    </View>
  );
}
export function toggleItem<T>(items: readonly T[], id: T): T[] {
  return items.includes(id) ? items.filter((t) => t !== id) : [...items, id];
}
export function MoreRows({ count, take, show }: { count: number; take: number; show: () => void }) {
  const tr = useCopy();
  return count > take ? (
    <Button
      variant="tonal"
      title={tr('Show more', 'Ver más', 'Ipakita pa') + ' · ' + take + ' / ' + count}
      size="small"
      onPress={show}
    />
  ) : null;
}
const styles = StyleSheet.create({
  row: { gap: 12, flexDirection: 'row', alignItems: 'center', minHeight: 42 },
  box: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
});
