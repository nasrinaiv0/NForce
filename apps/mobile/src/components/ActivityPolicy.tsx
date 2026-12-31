import { useState } from 'react';
import { View } from 'react-native';
import { activities, isPaid, type Activity, type HoursRule, type HoursConfig } from '@/data/hourLedger';
import { useHoursPolicy } from '@/data/hourQueries';
import { errorMessage } from '@/data/queries';
import { useCopy } from '@/i18n/copy';
import { activityName, payLabel } from '@/i18n/hours';
import { Button } from './Button';
import { GridTable } from './GridTable';
import { Mark, toggleItem } from './DeskChoices';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { Notice } from './Workspace';
import { LoadingBlock, ErrorState } from './Screen';

export function ActivityPolicy() {
  const l = useCopy(),
    { query, save } = useHoursPolicy();
  if (query.isError)
    return (
      <ErrorState
        message={l('Activity policy is unavailable.', 'Política no disponible.', 'Hindi makuha ang patakaran.')}
        onRetry={() => void query.refetch()}
      />
    );
  if (!query.data) return <LoadingBlock rows={4} />;
  return <Policy key={query.data.version} config={query.data} save={save} reload={() => void query.refetch()} />;
}
function Policy({
  config,
  save,
  reload,
}: {
  config: HoursConfig;
  save: ReturnType<typeof useHoursPolicy>['save'];
  reload: () => void;
}) {
  const l = useCopy();
  const [draft, setDraft] = useState<HoursRule>(config.rule);
  const dirty = activities.some(
    (a) => isPaid(a, draft) !== isPaid(a, config.rule) || draft.enabled.includes(a) !== config.rule.enabled.includes(a),
  );
  const toggle = (activity: Activity, mode: 'enabled' | 'unpaid') => {
    if (activity === 'work') return;
    save.reset();
    setDraft((current) => ({ ...current, [mode]: toggleItem(current[mode], activity) }));
  };
  const field = (a: Activity, mode: 'enabled' | 'unpaid') => {
    const value = mode === 'enabled' ? draft.enabled.includes(a) : isPaid(a, draft);
    const column = mode === 'enabled' ? l('Available', 'Disponible', 'Magagamit') : payLabel(l, true);
    const label =
      mode === 'enabled' ? (value ? l('Shown', 'Visible', 'Nakalista') : l('Hidden', 'Oculto', 'Nakatago')) : payLabel(l, value);
    return (
      <Touchable
        accessibilityRole="checkbox"
        disabled={save.isPending}
        accessibilityState={{ checked: value, disabled: save.isPending }}
        accessibilityLabel={activityName(l, a) + ' · ' + column}
        onPress={() => toggle(a, mode)}
        style={{ flexDirection: 'row', gap: 9, alignItems: 'center', minHeight: 36, alignSelf: 'stretch' }}
      >
        <Mark checked={value} />
        <Text variant="subhead" color={value ? 'text' : 'textSecondary'}>
          {label}
        </Text>
      </Touchable>
    );
  };
  return (
    <View style={{ gap: 14, maxWidth: 990 }}>
      <Text variant="title2">{l('Clock activities', 'Actividades de fichaje', 'Mga aktibidad sa orasan')}</Text>
      <Text color="textSecondary" variant="subhead">
        {l(
          'Choose the activities your employees can tag. Paid activities count as work. Unpaid activities pause worked time until the employee resumes.',
          'Elija las actividades del personal. Las pagadas cuentan como trabajo. Las no pagadas pausan el tiempo hasta que se reanude.',
          'Pumili ng mga aktibidad. Kasama sa trabaho ang bayad na oras. Hihinto ang bilang sa hindi bayad hanggang bumalik ang empleyado.',
        )}
      </Text>
      <GridTable<Activity>
        caption={l('Activity settings', 'Configuración de actividades', 'Mga setting ng aktibidad')}
        rows={activities.filter((a) => a !== 'work')}
        rowKey={(a) => a}
        columns={[
          {
            key: 'tag',
            title: l('Activity', 'Actividad', 'Aktibidad'),
            width: 165,
            render: (a) => (
              <Text weight="600" variant="subhead">
                {activityName(l, a)}
              </Text>
            ),
          },
          {
            key: 'available',
            title: l('On the clock', 'Al fichar', 'Sa orasan'),
            width: 144,
            render: (a) => field(a, 'enabled'),
          },
          {
            key: 'paid',
            title: l('Counts as work', 'Cuenta como trabajo', 'Kasama sa trabaho'),
            width: 160,
            render: (a) => field(a, 'unpaid'),
          },
        ]}
      />
      <Text variant="footnote" color="textSecondary">
        {l(
          'Regular work is always paid. Changes apply to new tags in this organization. Previously started activities keep their original status.',
          'El trabajo habitual se paga siempre. Los cambios afectan a nuevas actividades de esta organización. Las ya iniciadas conservan su estado.',
          'Laging bayad ang regular na trabaho. Para lang sa mga bagong aktibidad ng organisasyong ito ang pagbabago. Hindi magbabago ang naunang tala.',
        )}
      </Text>
      {save.isSuccess && !dirty && (
        <Notice>{l('Activity settings saved.', 'Actividades guardadas.', 'Nai-save ang mga setting.')}</Notice>
      )}
      {save.isError && (
        <Notice error>
          {errorMessage(save.error, l('Could not save these changes.', 'No se pudo guardar.', 'Hindi nai-save.'))}
        </Notice>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <Button
          title={l('Save activities', 'Guardar actividades', 'I-save ang aktibidad')}
          loading={save.isPending}
          disabled={!dirty || save.isPending}
          onPress={() => save.mutate({ version: config.version, rule: draft })}
        />
        {save.isError && <Button variant="plain" title={l('Reload', 'Recargar', 'I-reload')} onPress={reload} />}
        {config.effective && (
          <Text variant="footnote" color="textSecondary">
            {l('Updated', 'Actualizado', 'Na-update')} · {config.effective}
          </Text>
        )}
      </View>
    </View>
  );
}
