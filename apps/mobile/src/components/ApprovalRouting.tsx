import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { ordinaryKinds, rulesSchema, type Routing, type RoutingRule } from '@/data/approvalRouting';
import type { RequestKind } from '@/data/types';
import { currentApi, keys } from '@/data/queries';
import { useViewerKey } from '@/data/workforceQueries';
import { useCopy } from '@/i18n/copy';
import { useI18n } from '@/i18n';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskField, Notice, RecordPanel } from './Workspace';

export function ApprovalRouting() {
  const key = useViewerKey(),
    backend = currentApi(),
    l = useCopy(),
    i = useI18n(),
    qc = useQueryClient();
  const [edit, select] = useState<{ input: Routing; kind: RequestKind }>();
  const [route, setRoute] = useState<RoutingRule['route']>('standard');
  const [remind, setReminder] = useState('');
  const [escalate, setEscalation] = useState('');
  const [saved, setSaved] = useState(false);
  const queryKey = [...keys.all, 'approval-routing', ...key];
  const q = useQuery({
    queryKey,
    queryFn: () => backend.approvalRouting(),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30000,
  });
  const save = useMutation({
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    mutationFn: async (data: Routing) => {
      if (backend !== currentApi()) throw new Error('Workspace changed.');
      return backend.saveApprovalRouting(data);
    },
    onSuccess: (data) => {
      if (backend !== currentApi()) return;
      qc.setQueryData(queryKey, data);
      select(undefined);
      setSaved(true);
      void qc.invalidateQueries({ queryKey: keys.approverPreview() });
    },
    onError: () => {
      void q.refetch();
    },
  });
  if (q.isError)
    return (
      <ErrorState
        onRetry={() => {
          void q.refetch();
        }}
      />
    );
  if (!q.data) return <LoadingBlock rows={4} height={60} />;
  const current = q.data;
  const labels = {
    standard: l('Supervisor or manager', 'Supervisor o gerente', 'Superbisor o manager'),
    sequential: l('Supervisor first', 'Supervisor primero', 'Superbisor muna'),
    manager: l('Manager only', 'Solo gerente', 'Manager lamang'),
  };
  const heading = l('Approval rules', 'Reglas de aprobación', 'Mga patakaran sa pag-apruba');
  const request = l('Request', 'Solicitud', 'Kahilingan'),
    path = l('Approval order', 'Orden de aprobación', 'Pagkakasunod-sunod'),
    reminder = l('Remind after', 'Recordar tras', 'Paalala pagkatapos'),
    escalation = l('Escalate after', 'Escalar tras', 'Iakyat pagkatapos');
  const name = (k: RequestKind) => i.t(`approvals.kind.${k}`);
  const columns: GridColumn<RequestKind>[] = [
    {
      key: 'request',
      title: request,
      width: 164,
      render: (r) => (
        <Text color="primary" weight="600">
          {name(r)}
        </Text>
      ),
    },
    { key: 'route', title: path, width: 214, render: (r) => <Text>{labels[current.rules[r].route]}</Text> },
    {
      key: 'remind',
      title: reminder,
      width: 136,
      align: 'right',
      render: (r) => <Text tabular>{current.rules[r].remind} h</Text>,
    },
    {
      key: 'escalate',
      title: escalation,
      width: 142,
      align: 'right',
      render: (r) => <Text tabular>{current.rules[r].escalate} h</Text>,
    },
  ];
  const hours = (s: string) => (/^[1-9]\d{0,2}$/.test(s) ? Number(s) : NaN);
  const pending = edit
    ? rulesSchema.safeParse({ ...edit.input.rules, [edit.kind]: { route, remind: hours(remind), escalate: hours(escalate) } })
    : null;
  const stale = edit && edit.input.version !== current.version;
  return (
    <View style={{ gap: 12 }}>
      <Text accessibilityRole="header" variant="headline">
        {heading}
      </Text>
      <Text color="textSecondary">
        {l(
          'Select a request type to change future approvals. Reminders and escalations appear when the reviewer opens their inbox.',
          'Elija un tipo para cambiar futuras aprobaciones. Los avisos aparecen al abrir la bandeja.',
          'Pumili ng uri para baguhin ang mga susunod na pag-apruba. Makikita ang mga paalala sa pagbukas ng inbox.',
        )}
      </Text>
      {saved && (
        <Notice>
          {l(
            'Rules saved for new requests.',
            'Reglas guardadas para nuevas solicitudes.',
            'Na-save ang mga patakaran para sa mga bagong kahilingan.',
          )}
        </Notice>
      )}
      <GridTable
        columns={columns}
        rows={ordinaryKinds}
        rowKey={(r) => r}
        rowLabel={(r) => name(r) + ', ' + labels[current.rules[r].route]}
        freezeFirst
        caption={heading}
        onRowPress={(kind) => {
          const policy = current.rules[kind];
          setRoute(policy.route);
          setReminder(String(policy.remind));
          setEscalation(String(policy.escalate));
          setSaved(false);
          save.reset();
          select({ kind, input: current });
        }}
      />
      <Text variant="footnote" color="textSecondary">
        {l(
          'Time adjustments stay separate. Supervisors submit them. A Manager in the reporting chain can approve or issue them directly.',
          'Los supervisores envían ajustes de tiempo. Un gerente de la línea jerárquica puede aprobarlos o aplicarlos directamente.',
          'Hiwalay ang pagwawasto ng oras. Isinusumite ito ng superbisor. Ang Manager sa linya ng pag-uulat ay maaaring mag-apruba o direktang magwasto.',
        )}
      </Text>
      {edit && (
        <RecordPanel title={name(edit.kind)} subtitle={heading} close={() => select(undefined)} busy={save.isPending}>
          <DeskSelect<RoutingRule['route']>
            label={path}
            value={route}
            disabled={save.isPending}
            onChange={setRoute}
            options={(['standard', 'sequential', 'manager'] as const).map((id) => ({ id, label: labels[id] }))}
          />
          <Text color="textSecondary" variant="subhead">
            {route === 'standard'
              ? l(
                  'The supervisor reviews first. The final approver can also decide immediately.',
                  'El supervisor revisa primero. El aprobador final también puede decidir de inmediato.',
                  'Superbisor ang unang susuri. Maaari ring magpasya agad ang huling tagapag-apruba.',
                )
              : route === 'sequential'
                ? l(
                    'If assigned, the supervisor must review before the manager can act.',
                    'Si hay supervisor, debe revisar antes de que pueda actuar el gerente.',
                    'Kung may nakatalagang superbisor, kailangan muna niyang suriin bago ang manager.',
                  )
                : l(
                    'Send directly to the final approver.',
                    'Enviar directamente al aprobador final.',
                    'Ipadala sa huling tagapag-apruba.',
                  )}
          </Text>
          <DeskField
            label={reminder + ' · 1–168 h'}
            value={remind}
            onChangeText={setReminder}
            keyboardType="number-pad"
            maxLength={3}
          />
          <DeskField
            label={escalation + ' · 2–720 h'}
            value={escalate}
            onChangeText={setEscalation}
            keyboardType="number-pad"
            maxLength={3}
          />
          <Text variant="footnote" color="textSecondary">
            {l(
              'Both timers start at submission. An escalation alerts the waiting manager and preserves the approval order.',
              'Los plazos empiezan al enviar. El aviso al gerente en espera respeta el orden de aprobación.',
              'Mula sa pagsusumite ang bilang ng oras. Paalala lang sa naghihintay na manager ang pag-akyat.',
            )}
          </Text>
          {!pending?.success && (
            <Notice error>
              {l(
                'Use whole hours. Escalation must be later than the reminder.',
                'Use horas enteras. La escalación debe seguir al recordatorio.',
                'Gumamit ng buong oras. Mauna ang paalala bago ang pag-akyat.',
              )}
            </Notice>
          )}
          {(stale || save.isError) && (
            <Notice error>
              {l(
                'Refresh the approval rules before saving.',
                'Actualice las reglas antes de guardar.',
                'I-refresh ang patakaran bago i-save.',
              )}
            </Notice>
          )}
          <Button
            title={l('Save rule', 'Guardar regla', 'I-save ang patakaran')}
            disabled={!!stale || !pending?.success || save.isPending}
            loading={save.isPending}
            onPress={() => {
              if (pending?.success) save.mutate({ rules: pending.data, version: edit.input.version });
            }}
          />
        </RecordPanel>
      )}
    </View>
  );
}
