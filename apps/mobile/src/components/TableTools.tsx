import { useRef, useState, type ReactNode, type ComponentRef } from 'react';
import { Platform, View } from 'react-native';
import { currentApi, useSession } from '@/data/queries';
import { arrangeColumns, preset } from '@/data/savedViews';
import type { ExportArea, ExportFormat } from '@/data/roleProfiles';
import type { ExportTable } from '@/data/workbook';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { usePageView } from '@/state/listViews';
import { usePreference } from '@/state/preferences';
import { useResponsive } from '@/hooks/useResponsive';
import { useTheme } from '@/design/theme';
import { Button } from './Button';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { Icon } from './Icon';
import { CheckLine, DeskSelect, toggleItem } from './DeskChoices';
import { DeskField, Notice, RecordPanel } from './Workspace';

export interface ToolsConfig {
  id: string;
  area: ExportArea;
  title?: string;
  /** Use only if the supplied source is already filtered to this viewer and these columns. */
  source?: (shown: readonly string[]) => ExportTable;
  count?: number;
  noExport?: boolean;
  /** Reconfirm that every employee in a multi-person report is still in scope. */
  recheck?: () => Promise<void>;
}
type Column = { key: string; title: string };
const ignored = /^(?:actions?|select|manage|toggle|button|check|open|decisionButtons)$/i;
const dataColumn = (c: Column) => !!c.title.trim() && !ignored.test(c.key);
/** Only rendered text nodes, never React props, hidden record metadata or raw HTML. */
function renderedTable(root: unknown, cols: readonly Column[], title: string, count: number): ExportTable {
  if (!(root instanceof HTMLElement)) throw new Error('Unavailable.');
  const displayed = cols.map((c, i) => ({ c, i })).filter((x) => dataColumn(x.c));
  const rows = Array.from(root.querySelectorAll<HTMLElement>('[role="row"]'))
    .map((row) =>
      Array.from(row.children).filter((n): n is HTMLElement => n instanceof HTMLElement && n.getAttribute('role') === 'cell'),
    )
    .filter((cells) => cells.length === cols.length)
    .slice(0, count);
  if (rows.length !== count || !displayed.length) throw new Error('Incomplete table.');
  return {
    title,
    headers: displayed.map((x) => x.c.title),
    rows: rows.map((cells) => displayed.map(({ i }) => cells[i]!.innerText.trim().replace(/\s*\n\s*/g, ' · '))),
  };
}
export function TableTools<C extends Column>({
  tools,
  columns,
  count,
  children,
}: {
  tools: ToolsConfig;
  columns: readonly C[];
  count: number;
  children: (cols: readonly C[]) => ReactNode;
}) {
  const { isDesktop } = useResponsive();
  const { colors } = useTheme(),
    l = useCopy(),
    i = useI18n();
  const [open, show] = useState(false),
    [busy, setBusy] = useState(false),
    [problem, error] = useState(''),
    [name, setName] = useState(''),
    [selected, choose] = useState('');
  const [format, select] = useState<ExportFormat>('xlsx');
  const ref = useRef<ComponentRef<typeof View>>(null);
  const { page, save, update, failed, refresh, ready } = usePageView(tools.id);
  const { data: session } = useSession();
  const backend = usePreference('backend');
  const active = page.active;
  const visible = arrangeColumns(columns, active);
  const hidden = active.hidden ?? [];
  const onlyData = visible.filter(dataColumn);
  const canExport =
    !!session &&
    !tools.noExport &&
    onlyData.length > 0 &&
    (tools.count ?? count) > 0 &&
    Platform.OS === 'web' &&
    !session.identity?.limits?.includes(`${tools.area}.export`);
  const title = tools.title ?? tools.id.replace(/[-_]+/g, ' ').replace(/\b./g, (x) => x.toUpperCase());
  const options = l('Table options', 'Opciones de tabla', 'Mga opsyon sa talahanayan');
  const download = async () => {
    const api = currentApi(),
      viewer = session?.user.id,
      org = session?.organization.id;
    setBusy(true);
    error('');
    try {
      if (!canExport || !viewer || !org) throw new Error('Unavailable');
      const data = tools.source ? tools.source(onlyData.map((x) => x.key)) : renderedTable(ref.current, visible, title, count);
      const fresh = await api.session();
      if (currentApi() !== api || fresh.user.id !== viewer || fresh.organization.id !== org || fresh.role !== session?.role)
        throw new Error('Session changed.');
      await tools.recheck?.();
      if (currentApi() !== api || !ref.current) throw new Error('Session changed.');
      await api.authorizeExport(tools.area, format, data.rows.length);
      const { downloadTable } = await import('@/data/tableDownload');
      await downloadTable(data, format, backend === 'demo', () => currentApi() === api && !!ref.current);
      show(false);
    } catch {
      error(
        l(
          'Export unavailable. Refresh access or try Excel for larger tables and additional scripts.',
          'Exportación no disponible. Actualiza los permisos o usa Excel para tablas grandes y otros alfabetos.',
          'Hindi makapag-export. Suriin ang access o gumamit ng Excel para sa malaking talaan.',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  const move = (key: string, by: number) => {
    const order = visible.map((c) => c.key),
      from = order.indexOf(key),
      to = from + by;
    if (from < 1 || to < 1 || to >= order.length) return;
    order.splice(from, 1);
    order.splice(to, 0, key);
    update({ order });
  };
  return (
    <View style={{ gap: 5 }}>
      {isDesktop && columns.length > 1 && (
        <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12, justifyContent: 'space-between' }}>
          <Text variant="caption" weight="600" color="textSecondary" style={{ flex: 1 }}>
            {i.plural('list.results', tools.count ?? count)}
            {hidden.length ? ' · ' + visible.length + '/' + columns.length : ''}
          </Text>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={options + ' · ' + title}
            onPress={() => {
              show(true);
              setName('');
              choose('');
              error('');
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 7,
              minHeight: 34,
              paddingHorizontal: 9,
              borderRadius: 8,
              backgroundColor: colors.fill,
            }}
          >
            <Icon name="layout" color={colors.textSecondary} size={14} />
            <Text variant="footnote" color="textSecondary" weight="600">
              {options}
            </Text>
            <Icon name="chevronDown" color={colors.textSecondary} size={13} />
          </Touchable>
        </View>
      )}
      <View ref={ref} collapsable={false}>
        {children(visible)}
      </View>
      {open && (
        <RecordPanel title={title} subtitle={options} close={() => show(false)} busy={busy}>
          {failed && (
            <>
              <Notice error>
                {l(
                  'View could not be saved. Reload before editing again.',
                  'No se guardó la vista. Recárgala.',
                  'Hindi na-save ang view. I-load muli.',
                )}
              </Notice>
              <Button size="small" variant="plain" title={l('Reload', 'Recargar', 'I-load muli')} onPress={refresh} />
            </>
          )}
          {canExport && (
            <View style={{ gap: 8 }}>
              <DeskSelect<ExportFormat>
                label={l('Download visible columns', 'Descargar columnas visibles', 'I-download ang nakikitang hanay')}
                value={format}
                onChange={select}
                options={[
                  { id: 'xlsx', label: 'Excel (.xlsx)' },
                  { id: 'pdf', label: 'PDF' },
                  { id: 'csv', label: 'CSV' },
                ]}
              />
              <Button
                title={l('Download', 'Descargar', 'I-download') + ' · ' + (tools.count ?? count)}
                loading={busy}
                onPress={() => void download()}
              />
            </View>
          )}
          {problem && <Notice error>{problem}</Notice>}
          <View>
            <Text variant="label">{l('Columns', 'Columnas', 'Mga hanay')}</Text>
            {arrangeColumns(columns, { order: active.order })
              .filter(dataColumn)
              .map((c) => {
                const index = visible.indexOf(c);
                return (
                  <View key={c.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <View style={{ flex: 1 }}>
                      <CheckLine
                        checked={index >= 0}
                        label={c.title}
                        onPress={() => update({ hidden: toggleItem(hidden, c.key) })}
                        disabled={!ready || c === columns[0] || (index >= 0 && onlyData.length === 1)}
                      />
                    </View>
                    {index > 0 &&
                      ([-1, 1] as const).map((step) => (
                        <Touchable
                          key={step}
                          accessibilityRole="button"
                          disabled={step < 0 ? index === 1 : index === visible.length - 1}
                          accessibilityLabel={i.t(step === -1 ? 'customize.moveUp' : 'customize.moveDown', { name: c.title })}
                          onPress={() => move(c.key, step)}
                          style={{ padding: 9, opacity: (step < 0 ? index === 1 : index === visible.length - 1) ? 0.25 : 1 }}
                        >
                          <Icon name={step === -1 ? 'arrowUp' : 'arrowDown'} size={15} color={colors.primary} />
                        </Touchable>
                      ))}
                  </View>
                );
              })}
          </View>
          <View style={{ gap: 9 }}>
            {page.presets.length > 0 && (
              <>
                <DeskSelect
                  label={l('Saved views', 'Vistas guardadas', 'Mga na-save na view')}
                  value={selected}
                  onChange={(n) => {
                    choose(n);
                    const found = page.presets.find((p) => p.name === n);
                    if (found) save({ active: found.value });
                  }}
                  options={page.presets.map((p) => ({ id: p.name, label: p.name }))}
                />
                {selected !== '' && (
                  <Button
                    size="small"
                    variant="plain"
                    title={l('Remove saved view', 'Eliminar vista', 'Tanggalin ang view')}
                    onPress={() => {
                      save({ presets: page.presets.filter((p) => p.name !== selected) });
                      choose('');
                    }}
                  />
                )}
              </>
            )}
            <DeskField
              label={l(
                'Save current columns and filters as',
                'Guardar columnas y filtros como',
                'I-save ang mga hanay at filter bilang',
              )}
              value={name}
              maxLength={40}
              onChangeText={setName}
            />
            <Button
              title={i.t('common.save')}
              variant="tonal"
              size="small"
              disabled={!name.trim() || !ready}
              onPress={() => {
                try {
                  save(preset(page, name));
                  choose(name.trim());
                  setName('');
                  error('');
                } catch {
                  error(
                    l(
                      'Use a unique name. Maximum 10 views.',
                      'Usa un nombre único. Máximo 10 vistas.',
                      'Gumamit ng natatanging pangalan. Hanggang 10 view.',
                    ),
                  );
                }
              }}
            />
            <Button
              title={l('Reset columns and filters', 'Restablecer columnas y filtros', 'Ibalik ang hanay at mga filter')}
              variant="plain"
              size="small"
              onPress={() => {
                save({ active: {} });
                choose('');
              }}
            />
          </View>
        </RecordPanel>
      )}
    </View>
  );
}
