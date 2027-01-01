import { useMutation, useQueryClient } from '@tanstack/react-query';
import {webClockAvailable} from '@/data/webClockStorage';
import { Platform,View } from 'react-native';
import { availableFollowups, clockSequence, maxSequence, type Followup } from '@/data/clockSequence';
import { isPaid } from '@/data/hourLedger';
import { currentApi, errorMessage, keys, newIdempotencyKey } from '@/data/queries';
import type { ClockIntent, ClockReceipt, ClockPolicy } from '@/data/types';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { activityName, payLabel } from '@/i18n/hours';
import { DeskSelect } from './DeskChoices';
import { Text } from './Text';

export function ClockQueue({
  pending,
  policy,
  disabled,
}: {
  pending: ClockReceipt;
  policy: ClockPolicy | undefined;
  disabled: boolean;
}) {
  const { t } = useI18n(),
    l = useCopy(),
    qc = useQueryClient();
  const steps = clockSequence(pending);
  const options = availableFollowups(pending, policy);
  const resume = l('Resume work', 'Reanudar trabajo', 'Bumalik sa trabaho');
  const describe = (s: ClockIntent) => {
    if (s.type === 'break_end') return resume;
    if (s.type !== 'activity') return t(`clock.${s.type}`);
    const pay = policy && s.policyVersion === policy.version ? ' · ' + payLabel(l, isPaid(s.activity, policy.rule)) : '';
    return activityName(l, s.activity,policy?.version===s.policyVersion?policy?.rule.labels:undefined) + pay;
  };
  const append = useMutation({
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    mutationFn: ({ tail, action, backend }: { tail: string; action: ClockIntent; backend: ReturnType<typeof currentApi> }) => {
      if (backend !== currentApi()) throw new Error('Workspace changed.');
      return backend.appendClock(tail, action, policy);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [...keys.all, 'pending-clock'] }),
  });
  const add = (id: Followup | '') => {
    if (!id || disabled || append.isPending || !options.includes(id)) return;
    const key = newIdempotencyKey();
    const action: ClockIntent =
      id === 'break_end' || id === 'clock_out'
        ? { type: id, key }
        : { type: 'activity', activity: id, key, ...(policy ? { policyVersion: policy.version } : {}) };
    append.mutate({ action, tail: steps.at(-1)!.key, backend: currentApi() });
  };
  return (
    <View style={{ gap: 8 }}>
      <Text variant="headline">
        {l('Pending actions', 'Acciones pendientes', 'Mga nakabinbing aksyon')} · {steps.length}
      </Text>
      <Text accessibilityLiveRegion="polite" variant="subhead">
        {steps.map(describe).join('  →  ')}
      </Text>
      {Platform.OS==='web'&&!webClockAvailable()&& <Text color="warning" accessibilityRole="alert">{l('Keep this page open. This browser cannot save pending actions across reloads.', 'No cierre la página. Este navegador no puede conservar las acciones pendientes.', 'Panatilihing bukas ang pahina. Hindi maitatago ang mga aksyon kapag ni-reload.')}</Text>}
      <Text>{t(pending.manual ? 'clock.checkAction' : 'clock.interrupted')}</Text>
      {(steps.length > 1 || !!options.length) && (
        <Text variant="footnote" color="textSecondary">
          {l(
            'New actions use server time on reconnect. For time worked offline, ask your supervisor for a correction.',
            'Al reconectar se usa la hora del servidor. Solicite a su supervisor una corrección por el tiempo sin conexión.',
            'Oras ng server sa pagkonekta muli ang gagamitin. Hilingin sa superbisor na itama ang oras ng trabahong offline.',
          )}
        </Text>
      )}
      {!!options.length && (
        <DeskSelect<Followup | ''>
          label={l('Add pending action', 'Añadir acción pendiente', 'Magdagdag ng aksyon')}
          disabled={disabled || append.isPending}
          value=""
          onChange={add}
          options={options.map((id) => ({
            id,
            label:
              id === 'break_end'
                ? resume
                : id === 'clock_out'
                  ? t('clock.clock_out')
                  : activityName(l, id,policy?.rule.labels) + ' · ' + payLabel(l, !!policy && isPaid(id, policy.rule)),
          }))}
        />
      )}
      {steps.length === maxSequence && (
        <Text>
          {l(
            'Sync before adding another action.',
            'Sincronice antes de añadir otra acción.',
            'Mag-sync muna bago magdagdag ng aksyon.',
          )}
        </Text>
      )}
      {append.isError && (
        <Text color="danger" accessibilityRole="alert">
          {errorMessage(append.error, t('common.errorBody'))}
        </Text>
      )}
    </View>
  );
}
