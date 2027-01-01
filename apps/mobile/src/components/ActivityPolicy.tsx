import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { useTheme } from '@/design/theme';
import {
  activities,
  customActivities,
  customActivity,
  hoursRule,
  isPaid,
  thresholdsFor,
  type Activity,
  type HoursRule,
  type HoursConfig,
  workThresholds,
} from '@/data/hourLedger';
import { useHoursPolicy } from '@/data/hourQueries';
import { errorMessage } from '@/data/queries';
import { useCopy } from '@/i18n/copy';
import { activityName, payLabel } from '@/i18n/hours';
import { Button } from './Button';
import { GridTable } from './GridTable';
import { Mark, toggleItem } from './DeskChoices';
import { Text } from './Text';
import { Touchable } from './Touchable';
import { DeskField, DeskTabs, Notice } from './Workspace';
import { LoadingBlock, ErrorState } from './Screen';

export function ActivityPolicy() {
  const l = useCopy(),
    { query, save, workspace } = useHoursPolicy();
  const [tab, show] = useState<'tags' | 'thresholds'>('tags');
  if (query.isError)
    return (
      <ErrorState
        message={l('Activity policy is unavailable.', 'Política no disponible.', 'Hindi makuha ang patakaran.')}
        onRetry={() => void query.refetch()}
      />
    );
  if (!query.data) return <LoadingBlock rows={4} />;
  return (
    <View style={{ gap: 16, maxWidth: 990 }}>
      <DeskTabs
        value={tab}
        onChange={(id) => {
          if (!save.isPending) show(id);
        }}
        options={[
          { id: 'tags', label: l('Activity list', 'Lista de actividades', 'Listahan ng aktibidad') },
          { id: 'thresholds', label: l('Overtime and night hours', 'Horas extra y nocturnas', 'Overtime at oras sa gabi') },
        ]}
      />
      <View key={workspace + '-activities'} style={{ display: tab === 'tags' ? 'flex' : 'none' }}>
        <Policy config={query.data} save={save} reload={() => void query.refetch()} />
      </View>
      <View key={workspace + '-thresholds'} style={{ display: tab === 'thresholds' ? 'flex' : 'none' }}>
        <ThresholdPolicy config={query.data} save={save} reload={() => void query.refetch()} />
      </View>
    </View>
  );
}
// The two editors share the server version. Keep drafts per section so
// changing tabs or saving the other section never resets a local edit.
function useDraft<T>(current: T, signature: (value: T) => string) {
  const [edit, setEdit] = useState<{ base: string; draft: T }>();
  const base = signature(current);
  const dirty = edit !== undefined && signature(edit.draft) !== base;
  const conflict = dirty && edit?.base !== base;
  const update = (apply: (v: T) => T) =>
    setEdit((previous) => {
      const next = apply(previous?.draft ?? current);
      return signature(next) === base ? undefined : { base: previous?.base ?? base, draft: next };
    });
  return { draft: edit?.draft ?? current, dirty, conflict, update, reset: () => setEdit(undefined) };
}
const activitySignature = (rule: HoursRule) =>
  JSON.stringify(activities.map((a) => [rule.labels?.[a] ?? null, rule.enabled.includes(a), rule.unpaid.includes(a)]));
function Conflict() {
  const l = useCopy();
  return (
    <Notice error>
      {l(
        'Another administrator changed this section. Reset to see the latest settings before editing again.',
        'Otro administrador cambió esta sección. Restablece los valores para ver los últimos cambios.',
        'May binago ang ibang administrator dito. I-reset upang makita ang pinakabagong mga setting.',
      )}
    </Notice>
  );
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
  const { draft: edited, update: setDraft, dirty, conflict, reset } = useDraft(config.rule, activitySignature);
  const draft = { ...edited, ...thresholdsFor(config.rule) };
  const { colors, type } = useTheme();
  const valid = hoursRule.safeParse(draft).success;
  const rows = activities.filter((id) => id !== 'work' && (!customActivity(id) || draft.labels?.[id] !== undefined));
  const next = customActivities.find((id) => draft.labels?.[id] === undefined);
  const rename = (id: Activity, name: string) => {
    save.reset();
    setDraft((value) => {
      const labels = { ...value.labels };
      if (!customActivity(id) && name === '') delete labels[id];
      else labels[id] = name;
      if (!Object.keys(labels).length) {
        const updated = { ...value };
        delete updated.labels;
        return updated;
      }
      return { ...value, labels };
    });
  };
  const add = () => {
    if (!next) return;
    save.reset();
    setDraft((value) => ({ ...value, enabled: [...value.enabled, next], labels: { ...value.labels, [next]: '' } }));
  };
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
        accessibilityLabel={(draft.labels?.[a] || activityName(l, a)) + ' · ' + column}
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
        rows={rows}
        rowKey={(a) => a}
        columns={[
          {
            key: 'tag',
            title: l('Activity', 'Actividad', 'Aktibidad'),
            width: 225,
            render: (a) => (
              <TextInput
                accessibilityLabel={activityName(l, a) + ' · ' + l('Name', 'Nombre', 'Pangalan')}
                autoFocus={customActivity(a) && config.rule.labels?.[a] === undefined && a === rows.at(-1)}
                editable={!save.isPending}
                maxLength={40}
                autoCorrect={false}
                value={draft.labels?.[a] ?? ''}
                placeholder={activityName(l, a)}
                placeholderTextColor={colors.text}
                onChangeText={(name) => rename(a, name)}
                style={[
                  type.subhead,
                  { color: colors.text, backgroundColor: colors.fill, paddingHorizontal: 10, minHeight: 36, borderRadius: 7 },
                ]}
              />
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
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        {next && (
          <Button
            title={l('Add activity', 'Agregar actividad', 'Magdagdag ng aktibidad')}
            variant="tonal"
            size="small"
            onPress={add}
            disabled={!valid || save.isPending}
          />
        )}
        <Text variant="footnote" color="textSecondary">
          {l(
            'Edit names in the table. Hide unused tags to preserve their history.',
            'Edita los nombres en la tabla. Oculta actividades para conservar el historial.',
            'Baguhin ang pangalan sa talahanayan. Itago ang di-gamit na aktibidad para mapanatili ang tala.',
          )}
        </Text>
      </View>
      {conflict && <Conflict />}
      {!valid && (
        <Notice error>
          {l(
            'Use a unique name of up to 40 characters. Begin with a letter or number and avoid extra spaces or reserved activity names.',
            'Usa un nombre único de hasta 40 caracteres. Empieza por letra o número. Evita espacios extra y nombres reservados.',
            'Gumamit ng natatanging pangalan hanggang 40 karakter. Simulan sa titik o numero. Iwasan ang sobrang espasyo at nakalaang pangalan.',
          )}
        </Notice>
      )}
      <Text variant="footnote" color="textSecondary">
        {l(
          'Regular work is always paid. Changes apply to new tags in this organization. Earlier tags keep their names and paid status. The scheduled lunch allowance changes tomorrow.',
          'El trabajo habitual se paga siempre. Los cambios afectan a nuevas actividades de esta organización. Las anteriores conservan su nombre y estado. El tiempo programado de almuerzo cambia mañana.',
          'Laging bayad ang regular na trabaho. Para lang sa mga bagong aktibidad ng organisasyong ito ang pagbabago. Hindi magbabago ang pangalan at bayad ng naunang tala. Bukas magbabago ang nakaplanong tanghalian.',
        )}
      </Text>
      {save.isSuccess && 'rule' in save.variables && !dirty && (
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
          disabled={!dirty || !valid || conflict || save.isPending}
          onPress={() => save.mutate({ version: config.version, rule: draft }, { onSuccess: reset })}
        />
        {dirty && (
          <Button
            variant="plain"
            size="small"
            onPress={() => {
              reset();
              save.reset();
            }}
            disabled={save.isPending}
            title={l('Reset', 'Restablecer', 'Ibalik')}
          />
        )}
        {save.isError && <Button variant="plain" title={l('Reload', 'Recargar', 'I-reload')} onPress={reload} />}
        {config.effective && (
          <Text variant="footnote" color="textSecondary">
            {l('Schedule effective', 'Horario vigente desde', 'Simula ng iskedyul')} · {config.effective}
          </Text>
        )}
      </View>
    </View>
  );
}

const formatTime = (v: number) => String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
const toTime = (value: string) =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN;
const toMinutes = (value: string) => (/^(0|[1-9]\d{0,2})$/.test(value) ? Number(value) : NaN);
function ThresholdPolicy({
  config,
  save,
  reload,
}: {
  config: HoursConfig;
  save: ReturnType<typeof useHoursPolicy>['save'];
  reload: () => void;
}) {
  const l = useCopy(),
    r = config.rule;
  const original = {
    nightStart: formatTime(r.nightStart),
    nightEnd: formatTime(r.nightEnd),
    regular: String(r.regular),
    minimumOT: String(r.minimumOT),
  };
  const { draft, update: change, dirty, conflict, reset } = useDraft(original, (v) => JSON.stringify(v));
  const valid = workThresholds.safeParse({
    regular: toMinutes(draft.regular),
    minimumOT: toMinutes(draft.minimumOT),
    nightStart: toTime(draft.nightStart),
    nightEnd: toTime(draft.nightEnd),
  });
  const labels = {
    regular: l('Regular minutes per workday', 'Minutos ordinarios por jornada', 'Karaniwang minuto sa isang araw'),
    minimumOT: l('Minimum OT minutes', 'Mínimo de minutos extra', 'Pinakamababang minuto ng OT'),
    nightStart: l('Night starts (HH:mm)', 'Inicio nocturno (HH:mm)', 'Simula ng gabi (HH:mm)'),
    nightEnd: l('Night ends (HH:mm)', 'Fin nocturno (HH:mm)', 'Wakas ng gabi (HH:mm)'),
  };
  return (
    <View style={{ gap: 14 }}>
      <Text variant="title2">{l('Working hours review', 'Revisión de horas', 'Pagsusuri ng oras')}</Text>
      <Text variant="subhead" color="textSecondary">
        {l(
          'These defaults apply to shifts starting tomorrow in your organization’s time zone. A verified payroll roster and locked results take precedence. Only late time and undertime count as deductible hours.',
          'Estos valores rigen desde mañana en la zona horaria local. Los registros de nómina verificados y bloqueados tienen prioridad. Solo tardanzas y salidas anticipadas se cuentan como deducibles.',
          'Para ito sa mga shift simula bukas sa lokal na oras. Masusunod pa rin ang beripikadong payroll at mga naka-lock na tala. Huli at kulang na oras lang ang kasama sa bawas.',
        )}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
        {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => {
          const isClock = key === 'nightStart' || key === 'nightEnd';
          return (
            <View key={key} style={{ flexBasis: 216, flexGrow: 1 }}>
              <DeskField
                label={labels[key]}
                value={draft[key]}
                maxLength={isClock ? 5 : 3}
                keyboardType={isClock ? 'default' : 'number-pad'}
                editable={!save.isPending}
                onChangeText={(value) => {
                  save.reset();
                  change((x) => ({ ...x, [key]: value }));
                }}
              />
            </View>
          );
        })}
      </View>
      <Text variant="footnote" color="textSecondary">
        {l(
          'Enter 1–960 regular minutes and 0–960 overtime minutes, up to 1,440 combined. Use two different 24-hour times for night hours. These settings do not change statutory calculations.',
          'Ingresa 1–960 minutos ordinarios y 0–960 extra, hasta 1.440 en total. Indica horas nocturnas distintas en formato de 24 horas. Los cálculos legales no cambian.',
          'Maglagay ng 1–960 karaniwang minuto at 0–960 overtime, hanggang 1,440 sa kabuuan. Gumamit ng magkaibang 24-oras na oras sa gabi. Hindi mababago ang pagkalkula ayon sa batas.',
        )}
      </Text>
      {conflict && <Conflict />}
      {!valid.success && (
        <Notice error>
          {l('Check the minutes and time range.', 'Verifica los minutos y el horario.', 'Suriin ang mga minuto at oras.')}
        </Notice>
      )}
      {save.isError && (
        <Notice error>
          {errorMessage(save.error, l('Refresh and try again.', 'Actualiza e inténtalo otra vez.', 'I-refresh at subukan ulit.'))}
        </Notice>
      )}
      {save.isSuccess && 'thresholds' in save.variables && !dirty && (
        <Notice>{l('Review rules saved.', 'Reglas guardadas.', 'Nai-save ang mga patakaran.')}</Notice>
      )}
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <Button
          title={l('Save review rules', 'Guardar reglas', 'I-save ang mga patakaran')}
          disabled={!valid.success || !dirty || conflict || save.isPending}
          onPress={() => {
            if (valid.success && !conflict)
              save.mutate({ version: config.version, thresholds: valid.data }, { onSuccess: reset });
          }}
          loading={save.isPending}
        />
        {dirty && (
          <Button
            variant="plain"
            size="small"
            disabled={save.isPending}
            onPress={() => {
              reset();
              save.reset();
            }}
            title={l('Reset', 'Restablecer', 'Ibalik')}
          />
        )}
        {save.isError && <Button variant="plain" title={l('Reload', 'Recargar', 'I-reload')} onPress={reload} />}
        {!!config.effective && (
          <Text variant="footnote">{l('Effective', 'Vigente desde', 'Simula') + ' · ' + config.effective}</Text>
        )}
      </View>
    </View>
  );
}
