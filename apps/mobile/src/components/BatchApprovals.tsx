import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { batchEntry, type ReviewEntry } from '@/data/approvalRouting';
import { currentApi, keys } from '@/data/queries';
import type { ApprovalItem } from '@/data/types';
import { useTheme } from '@/design/theme';
import { useCopy } from '@/i18n/copy';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { Icon } from './Icon';
import { Text } from './Text';
import { DeskField, Notice, RecordPanel } from './Workspace';

type DisplayRow = { name: string; kind: string; summary: string; detail: string; item?: ApprovalItem };
type Pick = DisplayRow & { submission: ReviewEntry; version: string };
type Decision = 'approve' | 'return';

export function BatchApprovals({
  visible,
  viewer,
  done,
}: {
  visible: readonly DisplayRow[];
  viewer: string;
  done: (s: string) => void;
}) {
  const l = useCopy(),
    { colors } = useTheme(),
    qc = useQueryClient();
  const [selection, choose] = useState<Pick[]>();
  const [decision, decide] = useState<Decision | ''>('');
  const [reason, setReason] = useState('');
  const [selected, pick] = useState<string[]>([]);
  const rows = visible.flatMap((r): Pick[] => {
    if (!r.item) return [];
    const submission = batchEntry(r.item, viewer);
    return submission ? [{ ...r, submission, version: JSON.stringify(r.item) }] : [];
  });
  const versions = new Map(rows.map((r) => [r.submission.id, r.version]));
  const chosen = selection?.filter((r) => selected.includes(r.submission.id)) ?? [];
  const changed = chosen.some((r) => versions.get(r.submission.id) !== r.version);
  const label = l('Review multiple', 'Revisar varias', 'Suriin nang sabay'),
    approve = l('Approve', 'Aprobar', 'Aprubahan'),
    sendBack = l('Return', 'Devolver', 'Ibalik');
  const submit = useMutation({
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    mutationFn: async ({ backend, action }: { backend: ReturnType<typeof currentApi>; action: Decision }) => {
      if (changed || !chosen.length || currentApi() !== backend || chosen.some((r) => batchEntry(r.item!, viewer) === undefined))
        throw new Error('Refresh the requests.');
      await backend.decideBatch(
        chosen.map((r) => r.submission),
        action,
        action === 'return' ? reason.trim() : undefined,
      );
      return chosen.length;
    },
    onSuccess: (n) => {
      choose(undefined);
      done(l('Reviewed', 'Revisadas', 'Nasuri') + ' · ' + n);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.all });
    },
  });
  if (!selection)
    return rows.length < 2 ? null : (
      <View style={{ alignItems: 'flex-start' }}>
        <Button
          title={label + ' · ' + rows.length}
          size="small"
          variant="tonal"
          onPress={() => {
            submit.reset();
            pick([]);
            setReason('');
            decide('');
            choose(rows);
          }}
        />
      </View>
    );
  const checked = (r: Pick) => selected.includes(r.submission.id);
  const columns: GridColumn<Pick>[] = [
    {
      key: 'selected',
      title: '✓',
      width: 52,
      align: 'center',
      render: (r) => (
        <Icon name={checked(r) ? 'checkCircle' : 'circle'} size={20} color={checked(r) ? colors.primary : colors.textSecondary} />
      ),
    },
    {
      key: 'person',
      title: l('Employee', 'Empleado', 'Empleyado'),
      width: 158,
      render: (r) => <Text weight="600">{r.name}</Text>,
    },
    { key: 'kind', title: l('Request', 'Solicitud', 'Kahilingan'), width: 126, render: (r) => <Text>{r.kind}</Text> },
    {
      key: 'summary',
      title: l('Details', 'Detalles', 'Detalye'),
      width: 208,
      render: (r) => (
        <View>
          <Text>{r.summary}</Text>
          {!!r.detail && (
            <Text variant="footnote" color="textSecondary">
              {r.detail}
            </Text>
          )}
        </View>
      ),
    },
  ];
  return (
    <RecordPanel
      wide
      title={label + ' · ' + selected.length + ' / ' + Math.min(25, selection.length)}
      close={() => choose(undefined)}
      busy={submit.isPending}
    >
      <Text color="textSecondary" variant="subhead">
        {l(
          'Choose up to 25 requests assigned to you. Manager overrides and time adjustments require individual review.',
          'Elija hasta 25 solicitudes asignadas. Los ajustes y las excepciones requieren revisión individual.',
          'Pumili ng hanggang 25 na nakatalaga sa iyo. Kailangang suriin nang paisa-isa ang mga eksepsiyon at pagwawasto ng oras.',
        )}
      </Text>
      {selection.length <= 25 && (
        <Button
          variant="plain"
          size="small"
          disabled={submit.isPending}
          title={
            selected.length === selection.length
              ? l('Clear selection', 'Borrar selección', 'Alisin lahat')
              : l('Select all', 'Seleccionar todo', 'Piliin lahat')
          }
          onPress={() => pick(selected.length === selection.length ? [] : selection.map((r) => r.submission.id))}
        />
      )}
      <GridTable
        columns={columns}
        rows={selection}
        rowKey={(r) => r.submission.id}
        caption={label}
        freezeFirst
        rowLabel={(r) =>
          [
            checked(r) ? l('Selected', 'Seleccionada', 'Napili') : l('Select', 'Seleccionar', 'Piliin'),
            r.name,
            r.kind,
            r.summary,
          ].join(', ')
        }
        rowTint={(r) => (checked(r) ? colors.fill : undefined)}
        onRowPress={(r) => {
          if (submit.isPending) return;
          const id = r.submission.id;
          pick((prior) => (prior.includes(id) ? prior.filter((x) => x !== id) : prior.length < 25 ? [...prior, id] : prior));
        }}
      />
      <DeskSelect<Decision | ''>
        label={l('Decision', 'Decisión', 'Desisyon')}
        value={decision}
        disabled={submit.isPending}
        onChange={decide}
        options={[
          { id: 'approve', label: approve },
          { id: 'return', label: sendBack },
        ]}
      />
      {decision === 'return' && (
        <DeskField
          label={l('Reason for all selected requests', 'Motivo para las solicitudes seleccionadas', 'Dahilan para sa mga napili')}
          value={reason}
          onChangeText={setReason}
          multiline
          maxLength={500}
          editable={!submit.isPending}
        />
      )}
      {(changed || submit.isError) && (
        <Notice error>
          {l(
            'Check the latest request statuses before trying again.',
            'Revise el estado de las solicitudes antes de reintentar.',
            'Suriin ang katayuan ng mga kahilingan bago muling subukan.',
          )}
        </Notice>
      )}
      {decision && (
        <Button
          title={(decision === 'approve' ? approve : sendBack) + ' · ' + chosen.length}
          disabled={changed || !chosen.length || submit.isPending || (decision === 'return' && !reason.trim())}
          loading={submit.isPending}
          onPress={() => submit.mutate({ backend: currentApi(), action: decision })}
        />
      )}
    </RecordPanel>
  );
}
