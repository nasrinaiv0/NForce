import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import {
  confirmedDelivery,
  deliveryArguments,
  readDelivery,
  sampleDelivery,
  type DeliveryChange,
  type DeliverySettings,
} from '@/data/notificationDelivery';
import { keys } from '@/data/queries';
import { supabase } from '@/data/supabase';
import type { SessionInfo } from '@/data/types';
import { useCopy } from '@/i18n/copy';
import { activeWorkspace, backendStore } from '@/state/backend';
import { preferencesStore, usePreference } from '@/state/preferences';
import { Button } from './Button';
import { CheckLine } from './DeskChoices';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskTabs, Facts, Notice, RecordPanel } from './Workspace';

const sample = sampleDelivery();
export function NotificationDelivery({ session }: { session: SessionInfo }) {
  const l = useCopy(),
    [open, show] = useState(false);
  const title = l('Delivery settings', 'Configuración de envío', 'Mga setting ng pagpapadala');
  return (
    <>
      <Button title={title} variant="tonal" size="small" style={{ alignSelf: 'flex-start' }} onPress={() => show(true)} />
      {open && <Settings session={session} title={title} close={() => show(false)} />}
    </>
  );
}

function Settings({ session, title, close }: { session: SessionInfo; title: string; close: () => void }) {
  const l = useCopy(),
    cache = useQueryClient(),
    backend = usePreference('backend');
  const demo = backend === 'demo';
  const v = { actor: session.user.id, organizationId: session.organization.id, admin: session.capabilities.manageSettings };
  const [scope, pick] = useState<DeliveryChange['scope']>('personal');
  const current = () => {
    const s = backendStore.get(),
      w = activeWorkspace(s),
      prefs = preferencesStore.get();
    return (
      prefs.backend === backend &&
      (demo
        ? prefs.persona === session.role
        : s.auth === 'signed_in' &&
          !s.recovery &&
          s.userId === v.actor &&
          w?.organizationId === v.organizationId &&
          w.role === session.role)
    );
  };
  const key = [...keys.all, 'delivery', backend, v.organizationId, v.actor, v.admin];
  const q = useQuery({
    queryKey: key,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnMount: 'always',
    queryFn: async () => {
      if (!current()) throw Error('Unavailable');
      if (demo) return sample.read(v);
      const { data, error } = await supabase().rpc('notification_delivery', {
        p_organization_id: v.organizationId,
        p_actor: v.actor,
      });
      if (error || !current()) throw Error('Unavailable');
      return readDelivery(data, v);
    },
  });
  const save = useMutation({
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    mutationFn: async (draft: DeliveryChange) => {
      if (!q.data || q.isError || q.isFetching || !current()) throw Error('Unavailable');
      if (demo) return sample.save(v, draft);
      const { data, error } = await supabase().rpc('save_notification_delivery', deliveryArguments(v, q.data, draft));
      if (error || !current()) throw Error('Unavailable');
      return confirmedDelivery(data, v, draft);
    },
    onSuccess: (next) => {
      if (current()) cache.setQueryData(key, next);
    },
    onError: () => void q.refetch(),
  });
  if (!current()) return null;
  return (
    <RecordPanel title={title} subtitle={session.organization.name} close={close} busy={save.isPending}>
      {demo && (
        <Notice>
          {l(
            'Sample settings only. You can try both channels. No email or push messages will be sent.',
            'Solo una simulación. Prueba ambos canales sin enviar correo ni notificaciones push.',
            'Halimbawa lang. Subukan ang dalawang paraan. Walang ipapadalang email o push.',
          )}
        </Notice>
      )}
      {q.isError ? (
        <ErrorState onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <LoadingBlock />
      ) : (
        <>
          {q.data.admin && (
            <DeskTabs
              value={scope}
              onChange={(id) => {
                if (!save.isPending) {
                  pick(id);
                  save.reset();
                }
              }}
              options={[
                { id: 'personal', label: l('My preferences', 'Mis preferencias', 'Aking mga kagustuhan') },
                { id: 'organization', label: l('Organization channels', 'Canales de la empresa', 'Mga channel ng organisasyon') },
              ]}
            />
          )}
          <Editor
            key={[scope, q.data.version, q.data.admin?.version].join('/')}
            data={q.data}
            scope={scope}
            busy={save.isPending || q.isFetching}
            saved={save.isSuccess}
            submit={(draft) => save.mutate(draft)}
          />
          {save.isError && (
            <Notice error>
              {l(
                'Could not verify the change. Review the current settings and try again.',
                'No se confirmó el cambio. Revisa la configuración e inténtalo de nuevo.',
                'Hindi matiyak ang pagbabago. Suriin ang setting at subukan ulit.',
              )}
            </Notice>
          )}
        </>
      )}
    </RecordPanel>
  );
}
function Editor({
  data,
  scope,
  busy,
  saved,
  submit,
}: {
  data: DeliverySettings;
  scope: DeliveryChange['scope'];
  busy: boolean;
  saved: boolean;
  submit: (d: DeliveryChange) => void;
}) {
  const l = useCopy();
  const admin = scope === 'organization' ? data.admin : null;
  const original = {
    scope,
    version: admin?.version ?? data.version,
    email: admin?.email ?? data.email,
    push: admin?.push ?? data.push,
    invitations: admin?.invitations ?? false,
  };
  const [draft, set] = useState(original);
  const dirty = JSON.stringify(original) !== JSON.stringify(draft);
  const items = admin ? (['email', 'push', 'invitations'] as const) : (['email', 'push'] as const);
  const labels = {
    email: admin
      ? l('Approval email', 'Correo de aprobaciones', 'Email para sa pag-apruba')
      : l('Email me about approvals', 'Recibir aprobaciones por correo', 'Email tungkol sa pag-apruba'),
    push: admin
      ? l('Approval push notifications', 'Notificaciones push de aprobación', 'Push para sa pag-apruba')
      : l('Send approval alerts to my devices', 'Avisar a mis dispositivos', 'Ipaalam ang pag-apruba sa aking device'),
    invitations: l('Email new employee invitations', 'Enviar invitaciones por correo', 'I-email ang mga bagong imbitasyon'),
  };
  const available = {
    email: admin?.emailReady ?? data.canEmail,
    push: admin?.pushReady ?? data.canPush,
    invitations: admin?.emailReady ?? false,
  };
  return (
    <>
      <Text color="textSecondary" variant="subhead">
        {admin
          ? l(
              'Enable approved channels for new invitations and approval alerts. Employees opt in to each alert channel separately.',
              'Activa canales autorizados para nuevas invitaciones y aprobaciones. Cada empleado elige sus canales.',
              'Paganahin ang mga aprubadong paraan para sa bagong imbitasyon at pag-apruba. Bawat empleyado ang pipili ng paraan.',
            )
          : l(
              'The in-app inbox stays on. External alerts ask you to sign in to check your approvals. You can opt out here at any time.',
              'El buzón interno sigue activo. Los avisos externos te piden iniciar sesión para revisar aprobaciones. Puedes desactivarlos aquí.',
              'Mananatili ang inbox sa app. Mag-sign in para tingnan ang pag-apruba. Puwedeng ihinto ang mga alerto rito.',
            )}
      </Text>
      <View>
        {items.map((k) => (
          <CheckLine
            key={k}
            label={labels[k]}
            checked={draft[k]}
            disabled={busy || (!original[k] && !available[k])}
            onPress={() => set((x) => ({ ...x, [k]: !x[k] }))}
            meta={
              available[k]
                ? undefined
                : admin
                  ? l(
                      'Waiting for a verified provider',
                      'Pendiente de proveedor verificado',
                      'Kailangan ng beripikadong provider',
                    )
                  : k === 'push'
                    ? l(
                        'Requires an enabled channel and a verified device',
                        'Requiere canal activo y dispositivo verificado',
                        'Kailangan ng aktibong channel at beripikadong device',
                      )
                    : l(
                        'Requires an enabled channel and a verified address',
                        'Requiere canal activo y correo verificado',
                        'Kailangan ng aktibong channel at beripikadong email',
                      )
            }
          />
        ))}
      </View>
      {admin && (
        <>
          <Text variant="headline">{l('Last seven days', 'Últimos siete días', 'Huling pitong araw')}</Text>
          <Facts
            rows={[
              [l('Queued', 'En cola', 'Nakapila'), admin.pending],
              [l('Accepted by provider', 'Aceptados por proveedor', 'Tinanggap ng provider'), admin.accepted],
              [l('Needs review', 'Requiere revisión', 'Para sa pagsusuri'), admin.failed],
            ]}
          />
        </>
      )}
      {saved && !dirty && (
        <Notice>{l('Delivery settings saved.', 'Configuración guardada.', 'Nai-save ang mga setting.')}</Notice>
      )}
      <Button
        title={l('Save delivery settings', 'Guardar configuración', 'I-save ang mga setting')}
        disabled={busy || !dirty}
        onPress={() => submit(draft)}
      />
    </>
  );
}
