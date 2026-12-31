import { useState } from 'react';
import { View } from 'react-native';
import { api, errorMessage } from '@/data/queries';
import { useRevision } from '@/data/resource';
import { widgetKeys, type DashboardChange, type DashboardList } from '@/data/savedViews';
import type { SessionInfo } from '@/data/types';
import { resolveHomeLayout } from '@/state/homeLayout';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { Button } from './Button';
import { DeskSelect, toggleItem } from './DeskChoices';
import { GridTable } from './GridTable';
import { Toggle } from './Controls';
import { Text } from './Text';
import { Icon } from './Icon';
import { Touchable } from './Touchable';
import { ErrorState, LoadingBlock } from './Screen';
import { Notice, RecordPanel } from './Workspace';

export function DepartmentDashboards({
  session,
  departments,
}: {
  session: SessionInfo;
  departments: readonly { id: string; name: string }[];
}) {
  const i = useI18n(),
    l = useCopy();
  const { query, change, refresh } = useRevision(
    'department-dashboards',
    session,
    () => api.dashboardSettings(),
    (v, c: DashboardChange) => api.updateDashboards(v, c),
  );
  const [draft, set] = useState<{ state: DashboardList; payload: DashboardChange }>();
  const title = l('Department dashboards', 'Paneles por departamento', 'Mga dashboard ng departamento');
  const select = (id: string, state = query.data) => {
    if (state) {
      change.reset();
      set({ state, payload: { id, layout: state.rows.find((r) => r.id === id)?.layout ?? null } });
    }
  };
  const close = () => set(undefined);
  if (!departments.length) return null;
  if (query.isError) return <ErrorState onRetry={refresh} />;
  if (!query.data) return <LoadingBlock rows={1} />;
  const { order, hidden } = draft?.payload.layout ?? { order: [], hidden: [] };
  const shown = resolveHomeLayout(widgetKeys, order, hidden);
  const save = (input: DashboardChange) => {
    if (draft) change.mutate({ version: draft.state.version, change: input }, { onSuccess: close });
  };
  return (
    <View style={{ alignItems: 'flex-start', gap: 8 }}>
      <Button title={title} variant="tonal" icon="layout" size="small" onPress={() => select(departments[0]!.id)} />
      {change.isSuccess && <Notice>{l('Department layout saved', 'Diseño guardado', 'Na-save ang layout')}</Notice>}
      {draft && (
        <RecordPanel title={title} close={close} busy={change.isPending}>
          <DeskSelect
            label={i.t('field.department')}
            value={draft.payload.id}
            onChange={(d) => select(d, draft.state)}
            options={departments.map((d) => ({ id: d.id, label: d.name }))}
          />
          <Text color="textSecondary" variant="footnote">
            {l(
              'This is the starting layout for employees in this department. Personal choices take priority. Widgets always require access to their data.',
              'Es el diseño inicial del departamento. Las preferencias personales tienen prioridad. Los widgets requieren permiso para ver los datos.',
              'Ito ang panimulang layout ng departamento. Masusunod ang personal na pagpili. Kailangan ang pahintulot sa datos ng bawat widget.',
            )}
          </Text>
          <GridTable
            rows={shown}
            rowKey={(row) => row.widget}
            columns={[
              {
                key: 'widget',
                title: l('Widget', 'Widget', 'Widget'),
                width: 130,
                render: (r) => <Text variant="subhead">{i.t(`widget.${r.widget}`)}</Text>,
              },
              {
                key: 'order',
                title: l('Order', 'Orden', 'Ayos'),
                width: 82,
                render: (r) => (
                  <View style={{ flexDirection: 'row' }}>
                    {([-1, 1] as const).map((dir) => {
                      const from = shown.indexOf(r),
                        to = from + dir;
                      return (
                        <Touchable
                          key={dir}
                          accessibilityRole="button"
                          accessibilityLabel={i.t(dir === -1 ? 'customize.moveUp' : 'customize.moveDown', {
                            name: i.t(`widget.${r.widget}`),
                          })}
                          disabled={!shown[to]}
                          style={{ opacity: shown[to] ? 1 : 0.25, padding: 8 }}
                          onPress={() => {
                            const ids = shown.map((x) => x.widget);
                            ids.splice(from, 1);
                            ids.splice(to, 0, r.widget);
                            set({ ...draft, payload: { id: draft.payload.id, layout: { order: ids, hidden } } });
                          }}
                        >
                          <Icon name={dir === -1 ? 'arrowUp' : 'arrowDown'} size={16} />
                        </Touchable>
                      );
                    })}
                  </View>
                ),
              },
              {
                key: 'visible',
                title: l('Show', 'Mostrar', 'Ipakita'),
                width: 62,
                render: (r) => (
                  <Toggle
                    value={r.visible}
                    label={i.t('customize.show', { name: i.t(`widget.${r.widget}`) })}
                    onValueChange={() =>
                      set({
                        ...draft,
                        payload: { id: draft.payload.id, layout: { order, hidden: toggleItem(hidden, r.widget) } },
                      })
                    }
                  />
                ),
              },
            ]}
          />
          {change.isError && (
            <>
              <Notice error>{errorMessage(change.error, i.t('common.errorBody'))}</Notice>
              <Button
                size="small"
                variant="plain"
                onPress={() => {
                  refresh();
                  close();
                }}
                title={l('Reload', 'Recargar', 'I-load muli')}
              />
            </>
          )}
          <Button title={i.t('common.save')} loading={change.isPending} onPress={() => save(draft.payload)} />
          {draft.state.rows.some((r) => r.id === draft.payload.id) && (
            <Button
              title={l('Restore standard layout', 'Restaurar diseño estándar', 'Ibalik ang karaniwang layout')}
              variant="plain"
              disabled={change.isPending}
              onPress={() => save({ id: draft.payload.id, layout: null })}
            />
          )}
        </RecordPanel>
      )}
    </View>
  );
}
