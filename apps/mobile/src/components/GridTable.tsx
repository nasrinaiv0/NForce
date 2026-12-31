import { HourViewport } from './HourViewport';
import { TableTools, type ToolsConfig } from './TableTools';
import type { SortSpec } from '@nforce/core';
import type { ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/design/theme';
import { Icon } from './Icon';
import { Text } from './Text';
import { Touchable } from './Touchable';

export interface GridColumn<T> {
  readonly key: string;
  readonly title: string;
  /** Minimum width in points. Columns grow to fill wide screens. */
  readonly width: number;
  readonly align?: 'left' | 'right' | 'center';
  readonly render: (row: T) => ReactNode;
  /** Optional cell in the totals row. */
  readonly footer?: ReactNode;
  /** Field key this column sorts by when its header is tapped. */
  readonly sortKey?: string;
}

/**
 * A dense, spreadsheet-like table for timesheets and rosters. Columns keep a
 * minimum width; on narrow screens the table scrolls horizontally instead of
 * squeezing numbers. Rows can be tinted (e.g. rest days, today) and pressed.
 */
type Props<T> = {
  columns: readonly GridColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  onRowPress?: (row: T) => void;
  rowLabel?: (row: T) => string;
  rowTint?: (row: T) => string | undefined;
  showFooter?: boolean;
  /** Accessible summary of the table, read before the rows. */
  caption?: string;
  emptyLabel?: string;
  style?: StyleProp<ViewStyle>;
  /** Current sort; headers with a `sortKey` become sort buttons. */
  sort?: SortSpec;
  onSort?: (s: SortSpec) => void;
  tools?: ToolsConfig;
  /** Keep the date and schedule visible while scanning wide hour tables on web. */
  freezeFirst?: boolean;
  tallHeader?: boolean;
};
export function GridTable<T>(props: Props<T>) {
  return props.tools ? (
    <TableTools tools={props.tools} columns={props.columns} count={props.rows.length}>
      {(columns) => <BaseTable {...props} columns={columns} />}
    </TableTools>
  ) : (
    <BaseTable {...props} />
  );
}
function BaseTable<T>({
  columns,
  rows,
  rowKey,
  onRowPress,
  rowLabel,
  rowTint,
  showFooter = false,
  caption,
  emptyLabel,
  style,
  sort,
  onSort,
  freezeFirst,
  tallHeader,
}: Props<T>) {
  const t = useTheme();
  const minWidth = columns.reduce((n, c) => n + c.width, 16); // Include both 8pt row insets.
  const frozen = Platform.OS === 'web' && !!freezeFirst;
  const cell = (c: GridColumn<T>, bg = t.colors.fill) => [
    styles.cell,
    frozen && c === columns[0]
      ? ({
          position: 'sticky',
          left: 0,
          zIndex: 2,
          backgroundColor: bg,
          alignSelf: 'stretch',
          borderRightWidth: 1,
          borderRightColor: t.colors.separator,
        } as unknown as ViewStyle)
      : undefined,
    { flexGrow: c.width, flexBasis: c.width, minWidth: c.width },
    c.align === 'right' ? styles.right : c.align === 'center' ? styles.center : undefined,
  ];

  const pinned = frozen && tallHeader;
  const header = (
    <View
      style={[
        styles.row,
        styles.header,
        pinned && ({ position: 'sticky', top: 0, zIndex: 4 } as unknown as ViewStyle),
        tallHeader && { minHeight: 58 },
        { backgroundColor: t.colors.fill, borderBottomColor: t.colors.separator },
      ]}
      role="row"
    >
      {columns.map((c) => {
        const active = c.sortKey !== undefined && sort?.key === c.sortKey;
        const label = (
          <View style={[styles.headerInner, c.align === 'right' && styles.headerRight]}>
            <Text
              variant="caption"
              weight="700"
              color={active ? 'primary' : 'textSecondary'}
              numberOfLines={tallHeader ? 3 : 2}
              style={styles.headerText}
            >
              {c.title}
            </Text>
            {active && <Icon name={sort?.direction === 'asc' ? 'arrowUp' : 'arrowDown'} size={11} color={t.colors.primary} />}
          </View>
        );
        return (
          <View role="columnheader" key={c.key} style={cell(c)}>
            {c.sortKey !== undefined && onSort !== undefined ? (
              <Touchable
                feedback="none"
                haptic="selection"
                accessibilityRole="button"
                accessibilityLabel={`${c.title}${active ? `, ${sort?.direction === 'asc' ? '↑' : '↓'}` : ''}`}
                onPress={() => {
                  const key = c.sortKey as string;
                  onSort(
                    active && sort !== undefined
                      ? { key, direction: sort.direction === 'asc' ? 'desc' : 'asc' }
                      : { key, direction: c.align === 'right' ? 'desc' : 'asc' },
                  );
                }}
              >
                {label}
              </Touchable>
            ) : (
              label
            )}
          </View>
        );
      })}
    </View>
  );

  const body = rows.map((row, i) => {
    const tint = rowTint?.(row);
    const content = (
      <View
        role="row"
        style={[
          styles.row,
          { minHeight: t.density === 'compact' ? 46 : 58 },
          tint !== undefined && { backgroundColor: tint },
          (i < rows.length - 1 || showFooter) && {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: t.colors.separator,
          },
        ]}
      >
        {columns.map((c) => (
          <View role="cell" key={c.key} style={cell(c, t.colors.surface)}>
            {frozen && c === columns[0] && tint && (
              <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />
            )}
            {c.render(row)}
          </View>
        ))}
      </View>
    );
    return onRowPress === undefined ? (
      <View key={rowKey(row)} accessible={rowLabel !== undefined} accessibilityLabel={rowLabel?.(row)}>
        {content}
      </View>
    ) : (
      <Touchable
        key={rowKey(row)}
        onPress={() => onRowPress(row)}
        feedback="highlight"
        // A clipped press target becomes a separate scroll container on the web
        // and stops the row's date from sticking to the table's left edge.
        borderlessRipple={frozen}
        accessibilityRole="button"
        accessibilityLabel={rowLabel?.(row)}
      >
        {content}
      </Touchable>
    );
  });

  const footer = showFooter ? (
    <View
      role="row"
      style={[
        styles.row,
        styles.footer,
        pinned &&
          ({
            position: 'sticky',
            bottom: 0,
            zIndex: 3,
            borderTopWidth: 1,
            borderTopColor: t.colors.separator,
          } as unknown as ViewStyle),
        { backgroundColor: t.colors.fill },
      ]}
    >
      {columns.map((c) => (
        <View role="cell" key={c.key} style={cell(c)}>
          {c.footer ?? null}
        </View>
      ))}
    </View>
  ) : null;

  const grid = (
    <View style={{ minWidth, flexGrow: 1 }} role="table" accessibilityLabel={caption}>
      {header}
      {rows.length === 0 && emptyLabel !== undefined ? (
        <Text variant="subhead" color="textSecondary" style={{ padding: t.space.lg }}>
          {emptyLabel}
        </Text>
      ) : (
        body
      )}
      {footer}
    </View>
  );
  return (
    <View
      style={[
        {
          backgroundColor: t.colors.surface,
          borderRadius: t.shape.card,
          overflow: 'hidden',
          borderColor: t.colors.separator,
          borderWidth: 1,
        },
        style,
      ]}
    >
      {pinned ? (
        <HourViewport>{grid}</HourViewport>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator bounces={false} contentContainerStyle={{ flexGrow: 1 }}>
          {grid}
        </ScrollView>
      )}
    </View>
  );
}

/** Numeric cell text: tabular figures, muted when zero. */
export function NumCell({ value, strong = false, tone }: { value: string; strong?: boolean; tone?: string }) {
  const zero = value === '0m' || value === '—' || value === '';
  return (
    <Text
      variant="subhead"
      tabular
      weight={strong ? '700' : '500'}
      color={zero ? 'textTertiary' : undefined}
      style={tone !== undefined && !zero ? { color: tone } : undefined}
      numberOfLines={1}
    >
      {value === '0m' || value === '' ? '—' : value}
    </Text>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 8 },
  header: { minHeight: 43, borderBottomWidth: StyleSheet.hairlineWidth },
  footer: { minHeight: 44 },
  headerText: { textTransform: 'uppercase', letterSpacing: 0.6, fontSize: 11 },
  headerInner: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  headerRight: { justifyContent: 'flex-end' },
  cell: { paddingHorizontal: 8, paddingVertical: 6, justifyContent: 'center' },
  right: { alignItems: 'flex-end' },
  center: { alignItems: 'center' },
});
