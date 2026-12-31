import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { DirectoryEntry } from '@/data/types';
import { useTheme } from '@/design/theme';
import { useCopy } from '@/i18n/copy';
import { useI18n } from '@/i18n';
import { DeskTabs } from './Workspace';
import { Avatar } from './Display';
import { Button } from './Button';
import { Card } from './Surface';
import { MoreRows } from './DeskChoices';
import { Icon } from './Icon';
import { Text } from './Text';
import { Touchable } from './Touchable';

/** Every edge comes from an authorized directory entry. A hidden manager is never inferred. */
export function ReportingChart({
  rows,
  open,
  locations,
  transfer,
}: {
  rows: readonly DirectoryEntry[];
  open: (p: DirectoryEntry) => void;
  locations: Map<string, string>;
  transfer?: (p: DirectoryEntry) => void;
}) {
  const i = useI18n(),
    l = useCopy(),
    t = useTheme();
  const [focus, show] = useState(''),
    [axis, group] = useState<'reports' | 'department' | 'location'>('reports'),
    [limit, take] = useState(48);
  const byId = new Map<string, DirectoryEntry>(rows.map((r) => [r.person.id, r]));
  const children = new Map<string, DirectoryEntry[]>();
  const groups = new Map<string, DirectoryEntry[]>();
  for (const p of rows) {
    const key = p.manager && byId.has(p.manager.id) ? p.manager.id : '';
    const label =
      axis === 'location'
        ? (locations.get(p.person.id) ?? l('No visible site', 'Sin ubicación visible', 'Walang nakikitang lugar'))
        : p.department;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(p);
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(p);
  }
  const detail = byId.get(focus);
  const trail: DirectoryEntry[] = [];
  const visited = new Set<string>();
  let p = detail;
  while (p && !visited.has(p.person.id)) {
    visited.add(p.person.id);
    trail.unshift(p);
    p = p.manager ? byId.get(p.manager.id) : undefined;
  }
  const list = axis === 'reports' ? (children.get(detail?.person.id ?? '') ?? []) : (groups.get(focus) ?? []);
  const go = (id: string) => {
    take(48);
    show(id);
  };
  const card = (item: DirectoryEntry) => {
    const count = children.get(item.person.id)?.length ?? 0;
    return (
      <Card
        key={item.person.id}
        style={[s.item, { borderTopWidth: 3, borderTopColor: count ? t.colors.primary : t.colors.separator }]}
      >
        <Touchable onPress={() => open(item)} accessibilityRole="link" accessibilityLabel={item.person.name} style={s.row}>
          <Avatar hue={item.person.hue} initials={item.person.initials} size={35} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text numberOfLines={1} variant="subhead" weight="700">
              {item.person.name}
            </Text>
            <Text numberOfLines={1} variant="footnote" color="textSecondary">
              {item.person.title}
            </Text>
          </View>
          <Icon name="chevron" color={t.colors.textTertiary} size={14} />
        </Touchable>
        <Text color="textSecondary" variant="caption" numberOfLines={2}>
          {[item.department, item.teamName].filter(Boolean).join(' · ')}
        </Text>
        {count > 0 && (
          <Touchable
            accessibilityRole="button"
            onPress={() => {
              group('reports');
              go(item.person.id);
            }}
            style={[s.row, { borderTopColor: t.colors.separator, borderTopWidth: 1, paddingTop: 9 }]}
          >
            <Icon name="team" size={15} color={t.colors.primary} />
            <Text tabular variant="footnote" weight="600" color="primary" style={{ flex: 1 }}>
              {count} {l('direct reports', 'subordinados directos', 'direktang tauhan')}
            </Text>
            <Icon name="chevronDown" color={t.colors.primary} size={14} />
          </Touchable>
        )}
      </Card>
    );
  };
  const root = l('All matches', 'Todos los resultados', 'Lahat ng tugma');
  return (
    <View style={{ gap: 16 }}>
      <DeskTabs
        value={axis}
        onChange={(k: typeof axis) => {
          group(k);
          go('');
        }}
        options={[
          { id: 'reports', label: i.t('field.manager') },
          { id: 'department', label: i.t('field.department') },
          { id: 'location', label: l('Location', 'Ubicación', 'Lokasyon') },
        ]}
      />
      <View style={s.row}>
        <Touchable accessibilityRole="button" onPress={() => go('')}>
          <Text variant="subhead" weight="600" color="primary">
            {root}
          </Text>
        </Touchable>
        {axis === 'reports' ? (
          trail.map((ancestor) => (
            <Touchable style={s.row} accessibilityRole="button" key={ancestor.person.id} onPress={() => go(ancestor.person.id)}>
              <Icon name="chevron" size={13} />
              <Text variant="footnote" color={ancestor === detail ? 'text' : 'primary'}>
                {ancestor.person.name}
              </Text>
            </Touchable>
          ))
        ) : groups.has(focus) ? (
          <Text variant="subhead">/ {focus}</Text>
        ) : null}
      </View>
      {axis === 'reports' && detail && (
        <View style={{ alignItems: 'center' }}>
          <Card style={{ maxWidth: 420, width: '100%', gap: 14, backgroundColor: t.colors.fill }}>
            <View style={s.row}>
              <Avatar initials={detail.person.initials} hue={detail.person.hue} size={43} />
              <View style={{ flex: 1 }}>
                <Text variant="headline">{detail.person.name}</Text>
                <Text variant="subhead" color="textSecondary">
                  {detail.person.title}
                </Text>
              </View>
            </View>
            <View style={s.row}>
              <Button
                size="small"
                title={l('Open profile', 'Ver perfil', 'Buksan ang profile')}
                variant="tonal"
                onPress={() => open(detail)}
              />
              {transfer && (
                <Button
                  size="small"
                  variant="plain"
                  title={l('Change manager', 'Cambiar jefe', 'Palitan ang tagapamahala')}
                  onPress={() => transfer(detail)}
                />
              )}
            </View>
          </Card>
          {list.length > 0 && <View style={{ height: 24, width: 2, backgroundColor: t.colors.separator }} />}
        </View>
      )}
      {axis !== 'reports' && !groups.has(focus) ? (
        <View style={s.grid}>
          {Array.from(groups.entries()).map(([key, value]) => (
            <Card style={s.item} key={key} onPress={() => go(key)}>
              <Text variant="headline">{key}</Text>
              <Text variant="footnote" color="textSecondary">
                {i.plural('list.results', value.length)}
              </Text>
            </Card>
          ))}
        </View>
      ) : (
        <>
          {detail && list.length > 1 && (
            <View style={{ height: 1, backgroundColor: t.colors.separator, marginHorizontal: 36, marginTop: -16 }} />
          )}
          <View style={s.grid}>{list.slice(0, limit).map(card)}</View>
          <MoreRows take={limit} count={list.length} show={() => take(limit + 48)} />
        </>
      )}
    </View>
  );
}
const s = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 9 },
  item: { minWidth: 210, width: 265, maxWidth: 390, flexGrow: 1, gap: 12 },
});
