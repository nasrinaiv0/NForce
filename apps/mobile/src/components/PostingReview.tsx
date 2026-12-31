import type { DateKey, SortSpec } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { formatPhpCents } from '@/data/accountingReview';
import {
  confirmedPosting,
  parsePhpInput,
  postingArgs,
  readPostings,
  type PostingAction,
  type PostingItem,
  type PostingScope,
} from '@/data/postingReview';
import { keys, newIdempotencyKey } from '@/data/queries';
import { supabase } from '@/data/supabase';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';
import { activeWorkspace, backendStore } from '@/state/backend';
import { Button } from './Button';
import { DeskSelect } from './DeskChoices';
import { GridTable, type GridColumn } from './GridTable';
import { Card } from './Surface';
import { Text } from './Text';
import { DeskField, DeskSearch, Facts, Notice, RecordPanel, sortRows } from './Workspace';

const current = (v: PostingScope) => {
  const state = backendStore.get();
  return state.auth === 'signed_in' && state.userId === v.userId && activeWorkspace(state)?.organizationId === v.organizationId;
};
const php = (value: number | null) => (value === null ? '—' : formatPhpCents(String(value)));
export function PostingReview({ organizationId, userId, period }: { organizationId: string; userId: string; period: DateKey }) {
  return <Queue key={[organizationId, userId, period].join('.')} viewer={{ organizationId, userId, period }} />;
}
function Queue({ viewer: v }: { viewer: PostingScope }) {
  const l = useCopy(),
    i = useI18n(),
    qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortSpec>({ key: 'date', direction: 'asc' });
  const [selection, select] = useState<PostingItem>();
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('');
  const [receipt, setReceipt] = useState('');
  const [message, setMessage] = useState('');
  const [decision, setDecision] = useState<'' | 'replace' | 'decline'>('');
  const q = useQuery({
    queryKey: [...keys.all, 'posting-review', v.organizationId, v.userId, v.period],
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
    refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await supabase().rpc('payroll_posting_queue', {
        p_organization_id: v.organizationId,
        p_actor: v.userId,
        p_week_start: v.period,
      });
      if (error || !current(v)) throw new Error('Unavailable.');
      return readPostings(data, v);
    },
  });
  const changed = selection && !q.data?.some((r) => JSON.stringify(r) === JSON.stringify(selection));
  const mutation = useMutation({
    networkMode: 'always',
    gcTime: 0,
    retry: false,
    mutationFn: async (op: PostingAction) => {
      if (!selection || changed || !current(v) || q.isFetching) throw new Error('Refresh before posting.');
      const args = postingArgs(v, selection, op, note, amount, receipt);
      const { data, error } = await supabase().rpc('confirm_payroll_posting', args);
      if (error || !current(v)) throw new Error('Could not verify.');
      return confirmedPosting(data, op);
    },
    onSuccess: (_, op) => {
      select(undefined);
      setAmount('');
      setNote('');
      setMessage(
        op === 'post' || op === 'replace'
          ? l(
              'Recorded. Audit and release are still required.',
              'Registrado. Aún requiere auditoría y publicación.',
              'Naitala. Kailangan pa ng audit at paglabas.',
            )
          : op === 'propose'
            ? l('Sent for independent review.', 'Enviado para revisión independiente.', 'Ipinadala sa hiwalay na tagasuri.')
            : l('Held for payroll review.', 'En espera de revisión.', 'Para sa pagsusuri ng payroll.'),
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.all });
    },
  });
  if (!current(v) || q.isError || !q.data?.length) return null;
  const labels = {
    ready: l('Reviewed', 'Revisado', 'Nasuri'),
    pending: l('Awaiting checker', 'Pendiente de revisión', 'Para sa hiwalay na pagsusuri'),
    correction: l('Correction required', 'Requiere corrección', 'Kailangan ng pagwawasto'),
    hold: l('On hold', 'En espera', 'Naka-hold'),
    posted: l('Posted', 'Registrado', 'Naitala'),
    replaced: l('Revision 2', 'Revisión 2', 'Rebisyon 2'),
    post: l('Post accrual', 'Registrar devengo', 'Itala ang accrual'),
    propose: l('Propose correction', 'Proponer corrección', 'Magmungkahi ng pagwawasto'),
    replace: l('Approve replacement', 'Aprobar sustitución', 'Aprubahan ang kapalit'),
    decline: l('Decline and hold', 'Rechazar y retener', 'Tanggihan at i-hold'),
    commission: l('Commission', 'Comisión', 'Komisyon'),
    taxable_allowance: l('Taxable allowance', 'Asignación gravable', 'Allowance na may buwis'),
    other_taxable: l('Other taxable earnings', 'Otros ingresos gravables', 'Ibang kita na may buwis'),
  };
  const title = l('Payroll entries', 'Registros de nómina', 'Mga tala ng payroll'),
    person = l('Employee', 'Empleado', 'Empleyado'),
    start = l('Period start', 'Inicio del período', 'Simula ng panahon'),
    item = l('Item', 'Concepto', 'Item'),
    old = l('Original', 'Original', 'Orihinal'),
    proposed = l('Proposed', 'Propuesto', 'Iminungkahi'),
    ref = l('Review reference', 'Referencia de revisión', 'Sanggunian sa pagsusuri');
  const concept = (r: PostingItem) =>
    r.code ? labels[r.code] : r.kind === 'week' ? l('Weekly', 'Semanal', 'Lingguhan') : l('Cutoff', 'Corte', 'Cutoff');
  const visible = sortRows(
    q.data.filter((r) =>
      [r.name, r.period, concept(r), labels[r.state]].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
    ),
    sort,
    { date: (r) => r.period, name: (r) => r.name, item: concept, state: (r) => labels[r.state] },
  );
  const columns: GridColumn<PostingItem>[] = [
    { key: 'name', title: person, sortKey: 'name', width: 184, render: (r) => <Text weight="600">{r.name}</Text> },
    { key: 'date', title: start, sortKey: 'date', width: 138, render: (r) => <Text>{i.date(r.period)}</Text> },
    { key: 'item', title: item, sortKey: 'item', width: 148, render: (r) => <Text>{concept(r)}</Text> },
    { key: 'original', title: old, width: 128, align: 'right', render: (r) => <Text tabular>{php(r.originalCents)}</Text> },
    {
      key: 'proposed',
      title: proposed,
      width: 128,
      align: 'right',
      render: (r) => <Text tabular>{php(r.replacementCents)}</Text>,
    },
    {
      key: 'state',
      title: l('Status', 'Estado', 'Katayuan'),
      sortKey: 'state',
      width: 192,
      render: (r) => <Text color={r.action ? 'primary' : 'textSecondary'}>{r.action ? labels[r.action] : labels[r.state]}</Text>,
    },
  ];
  const op = selection?.action === 'replace' ? decision : selection?.action;
  const ready = op === 'propose' ? parsePhpInput(amount) !== null && parsePhpInput(amount) !== selection?.originalCents : !!op;
  const edit = () => {
    if (mutation.isError) {
      mutation.reset();
      setReceipt(newIdempotencyKey());
    }
  };
  return (
    <Card style={{ gap: 12 }}>
      <Text variant="headline" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="footnote" color="textSecondary">
        {l(
          'Test records only. Posting records the accrual. Payment, filing and release stay separate.',
          'Solo pruebas. El asiento registra el devengo. Pago, declaración y publicación se gestionan por separado.',
          'Mga tala ng pagsubok. Hiwalay ang pagbabayad, pag-file at paglabas.',
        )}
      </Text>
      {message && <Notice>{message}</Notice>}
      {q.data.length > 1 && (
        <DeskSearch
          value={search}
          onChange={setSearch}
          placeholder={l('Name, period or item', 'Nombre, período o concepto', 'Pangalan, panahon o item')}
        />
      )}
      <GridTable
        columns={columns}
        rows={visible}
        rowKey={(r) => r.id}
        rowLabel={(r) => [r.name, concept(r), labels[r.action ?? r.state]].join(', ')}
        onRowPress={(r) => {
          select(r);
          setMessage('');
          setAmount('');
          setNote('');
          setReceipt(newIdempotencyKey());
          setDecision('');
          mutation.reset();
        }}
        sort={sort}
        onSort={setSort}
        freezeFirst
        caption={title}
        emptyLabel={i.t('list.noMatches')}
      />

      {!!selection && (
        <RecordPanel
          title={selection.name}
          subtitle={i.date(selection.period) + ' · ' + concept(selection)}
          busy={mutation.isPending}
          close={() => {
            select(undefined);
            setAmount('');
            setNote('');
          }}
        >
          {changed ? (
            <Notice error>
              {l(
                'This entry changed. Open the latest record.',
                'El registro cambió. Vuelva a abrirlo.',
                'Nagbago ang tala. Buksan muli.',
              )}
            </Notice>
          ) : (
            <>
              <Facts
                rows={[
                  [l('Status', 'Estado', 'Katayuan'), labels[selection.state]],
                  ...(selection.originalCents === null ? [] : [[old, php(selection.originalCents)] as const]),
                  ...(selection.replacementCents === null ? [] : [[proposed, php(selection.replacementCents)] as const]),
                  ...(selection.reference
                    ? [
                        [
                          l('Proposal reference', 'Referencia de propuesta', 'Sanggunian ng mungkahi'),
                          selection.reference,
                        ] as const,
                      ]
                    : []),
                ]}
              />
              {selection.state === 'hold' && (
                <Notice>
                  {l(
                    'Payroll must check the source documents before proceeding.',
                    'Nómina debe verificar los documentos originales.',
                    'Kailangan munang suriin ng payroll ang pinagmulan.',
                  )}
                </Notice>
              )}
              {selection.action && (
                <View style={{ gap: 12 }}>
                  {selection.action === 'propose' && (
                    <DeskField
                      label={l('Corrected amount in PHP', 'Importe corregido en PHP', 'Tamang halaga sa PHP')}
                      value={amount}
                      keyboardType="decimal-pad"
                      maxLength={13}
                      editable={!mutation.isPending}
                      placeholder="0.00"
                      onChangeText={(a) => {
                        edit();
                        setAmount(a);
                      }}
                    />
                  )}
                  {selection.action === 'propose' && !!amount && !ready && (
                    <Notice error>
                      {l(
                        'Use a different amount with up to two decimal places.',
                        'Use un importe distinto con hasta dos decimales.',
                        'Gumamit ng ibang halaga na hanggang dalawang decimal.',
                      )}
                    </Notice>
                  )}
                  {selection.action === 'replace' && (
                    <DeskSelect<'' | 'replace' | 'decline'>
                      label={l('Decision', 'Decisión', 'Desisyon')}
                      value={decision}
                      options={[
                        { id: 'replace', label: labels.replace },
                        { id: 'decline', label: labels.decline },
                      ]}
                      disabled={mutation.isPending}
                      onChange={(d) => {
                        edit();
                        setDecision(d);
                      }}
                    />
                  )}
                  {op === 'replace' && (
                    <Notice>
                      {l(
                        'The original entry will be reversed. Revision 2 needs a new audit and release.',
                        'El asiento original se revertirá. La revisión 2 requiere auditoría y publicación nuevas.',
                        'Babaligtarin ang orihinal na tala. Kailangan ng bagong audit at paglabas para sa rebisyon 2.',
                      )}
                    </Notice>
                  )}
                  <DeskField
                    label={ref}
                    value={note}
                    onChangeText={(n) => {
                      edit();
                      setNote(n);
                    }}
                    maxLength={250}
                    editable={!mutation.isPending}
                    placeholder={l('8–250 characters', '8–250 caracteres', '8–250 character')}
                  />
                  {mutation.isError && (
                    <Notice error>
                      {l(
                        'Action unconfirmed. Check the latest records and evidence before retrying.',
                        'Acción sin confirmar. Verifique registros y evidencia antes de reintentar.',
                        'Hindi makumpirma. Suriin ang ebidensya at mga tala bago subukang muli.',
                      )}
                    </Notice>
                  )}
                  {op && (
                    <Button
                      title={labels[op]}
                      loading={mutation.isPending}
                      disabled={mutation.isPending || q.isFetching || !ready || note.trim().length < 8}
                      onPress={() => mutation.mutate(op)}
                    />
                  )}
                </View>
              )}
            </>
          )}
        </RecordPanel>
      )}
    </Card>
  );
}
