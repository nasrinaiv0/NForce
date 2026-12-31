import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { api, errorMessage } from '@/data/queries';
import { useRevision } from '@/data/resource';
import {
  audiences,
  fieldKinds,
  nodeKinds,
  nodePath,
  numberPreview,
  structureChange,
  validField,
  validValue,
  type CompanyNode,
  type CustomField,
  type Structure,
  type StructureChange,
} from '@/data/structure';
import type { SessionInfo } from '@/data/types';
import { useI18n } from '@/i18n';
import { useCopy, type Copy } from '@/i18n/copy';
import { orgLabels } from '@/i18n/organization';
import { Button } from './Button';
import { CheckLine, DeskSelect } from './DeskChoices';
import { GridTable } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Card } from './Surface';
import { Text } from './Text';
import { DeskField, DeskSearch, DeskTabs, Facts, Notice, PersonCell, RecordPanel, matches } from './Workspace';

export function useStructure(session: SessionInfo) {
  return useRevision(
    'company-structure',
    session,
    () => api.companyStructure(),
    (version, c: StructureChange) => api.updateStructure(version, c),
  );
}
const labels = (l: Copy) => ({
  nodes: l('Locations', 'Ubicaciones', 'Mga lokasyon'),
  fields: l('Employee fields', 'Campos de personal', 'Mga detalye ng empleyado'),
  numbering: l('Employee IDs', 'Códigos de empleado', 'Mga ID ng empleyado'),
  employeeId: l('Employee ID', 'Código de empleado', 'ID ng empleyado'),
  location: l('Location', 'Ubicación', 'Lokasyon'),
  field: l('Field', 'Campo', 'Detalye'),
  newNode: l('New location', 'Nueva ubicación', 'Bagong lokasyon'),
  newField: l('New field', 'Nuevo campo', 'Bagong detalye'),
  subsidiary: l('Subsidiary', 'Filial', 'Kumpanyang sangay'),
  branch: l('Branch', 'Sucursal', 'Sangay'),
  site: l('Site', 'Centro de trabajo', 'Lugar'),
  text: l('Text', 'Texto', 'Teksto'),
  number: l('Number', 'Número', 'Numero'),
  date: l('Date', 'Fecha', 'Petsa'),
  choice: l('Dropdown', 'Lista', 'Listahan'),
  private: l('HR only', 'Solo RR. HH.', 'HR lamang'),
  self: l('HR and employee', 'RR. HH. y empleado', 'HR at empleyado'),
  chain: l(
    'HR, employee and reporting managers',
    'RR. HH., empleado y jefes directos e indirectos',
    'HR, empleyado at mga namamahala',
  ),
  none: l('None', 'Ninguna', 'Wala'),
  type: l('Type', 'Tipo', 'Uri'),
  who: l('Visible to', 'Visible para', 'Makikita ng'),
  parent: l('Parent location', 'Ubicación superior', 'Pangunahing lokasyon'),
  code: l('Code', 'Código', 'Code'),
  name: l('Name', 'Nombre', 'Pangalan'),
  edit: l('Edit', 'Editar', 'Baguhin'),
  remove: l('Remove unused item', 'Eliminar si no se usa', 'Alisin kung hindi gamit'),
  confirm: l('Confirm removal', 'Confirmar eliminación', 'Kumpirmahin ang pagtanggal'),
});
type Config = ReturnType<typeof useStructure>;
type Save = { state: Structure; busy: boolean; save: (c: StructureChange) => void };
type Tab = 'nodes' | 'fields' | 'numbering';
type Open = { tab: Tab; state: Structure; id?: string };
function SaveError({ config, close }: { config: Config; close: () => void }) {
  const i = useI18n();
  if (!config.change.isError) return null;
  return (
    <>
      <Notice error>{errorMessage(config.change.error, i.t('common.errorBody'))}</Notice>
      <Button
        title={orgLabels[i.locale].reload}
        variant="tonal"
        size="small"
        onPress={() => {
          close();
          config.refresh();
        }}
      />
    </>
  );
}
export function CompanyStructure({ session }: { session: SessionInfo }) {
  const config = useStructure(session);
  const { query, change, refresh } = config;
  const l = useCopy(),
    i = useI18n(),
    c = labels(l);
  const [tab, setTab] = useState<Tab>('nodes'),
    [search, filter] = useState(''),
    [panel, setPanel] = useState<Open>();
  const state = query.data;
  if (query.isError) return <ErrorState onRetry={refresh} />;
  if (!state) return <LoadingBlock />;
  const open = (id?: string) => {
    change.reset();
    setPanel({ tab, state, id });
  };
  const close = () => setPanel(undefined);
  const save = (input: StructureChange) =>
    panel && change.mutate({ version: panel.state.version, change: input }, { onSuccess: close });
  const node = panel?.state.nodes.find((r) => r.id === panel.id),
    field = panel?.state.fields.find((r) => r.id === panel.id);
  const empty = l(
    'No records yet. Add one to get started.',
    'No hay registros. Agrega uno.',
    'Wala pang tala. Magdagdag para magsimula.',
  );
  return (
    <>
      <View style={s.bar}>
        <DeskTabs<Tab>
          value={tab}
          onChange={(v) => {
            setTab(v);
            filter('');
            change.reset();
          }}
          options={[
            { id: 'nodes', label: c.nodes, count: state.nodes.length },
            { id: 'fields', label: c.fields, count: state.fields.length },
            { id: 'numbering', label: c.numbering },
          ]}
        />
        {tab !== 'numbering' && (
          <Button title={tab === 'nodes' ? c.newNode : c.newField} icon="add" size="small" onPress={() => open()} />
        )}
      </View>
      {change.isSuccess && <Notice>{orgLabels[i.locale].saved}</Notice>}
      {tab !== 'numbering' && (
        <DeskSearch
          value={search}
          onChange={filter}
          placeholder={
            tab === 'nodes'
              ? l('Search name, code or address', 'Buscar nombre, código o dirección', 'Hanapin ang pangalan, code o adres')
              : l('Search fields', 'Buscar campos', 'Maghanap ng detalye')
          }
        />
      )}
      {tab === 'nodes' ? (
        <>
          <Text color="textSecondary" variant="footnote">
            {l(
              'Assign locations from People. Reporting lines are managed separately. Only use business addresses.',
              'Asigna ubicaciones en Personal. La jerarquía se gestiona por separado. Usa solo direcciones de trabajo.',
              'Italaga ang lokasyon sa Mga tao. Hiwalay ang pamamahala ng mga tagapamahala. Gamitin lamang ang adres ng opisina.',
            )}
          </Text>
          <GridTable
            rows={state.nodes.filter((n) =>
              matches(search, n.name, n.code, n.address, c[n.kind], nodePath(state.nodes, n.parentId)),
            )}
            rowKey={(n) => n.id}
            rowLabel={(n) => n.name}
            onRowPress={(n) => open(n.id)}
            emptyLabel={search ? i.t('list.noMatches') : empty}
            columns={[
              {
                key: 'code',
                title: c.code,
                width: 78,
                render: (n) => (
                  <Text variant="subhead" color="primary" weight="600">
                    {n.code}
                  </Text>
                ),
              },
              { key: 'name', title: c.location, width: 165, render: (n) => <PersonCell name={n.name} meta={c[n.kind]} /> },
              {
                key: 'parent',
                title: c.parent,
                width: 140,
                render: (n) => <Text variant="subhead">{nodePath(state.nodes, n.parentId) || '—'}</Text>,
              },
              {
                key: 'address',
                title: orgLabels[i.locale].address,
                width: 185,
                render: (n) => <Text variant="subhead">{n.address || '—'}</Text>,
              },
            ]}
          />
        </>
      ) : tab === 'fields' ? (
        <>
          <Text color="textSecondary" variant="footnote">
            {l(
              'Choose who may see each field. Keep government IDs, medical records, salaries and bank details out of custom fields.',
              'Elige la visibilidad. Evita identificaciones oficiales, datos médicos, salarios y datos bancarios.',
              'Piliin kung sino ang makakakita. Huwag ilagay ang ID ng gobyerno, medikal, sahod o detalye sa bangko.',
            )}
          </Text>
          <GridTable
            rows={state.fields.filter((f) => matches(search, f.label, c[f.kind], c[f.audience]))}
            rowKey={(f) => f.id}
            rowLabel={(f) => f.label}
            onRowPress={(f) => open(f.id)}
            emptyLabel={search ? i.t('list.noMatches') : empty}
            columns={[
              { key: 'label', title: c.field, width: 180, render: (f) => <PersonCell name={f.label} /> },
              { key: 'kind', title: c.type, width: 125, render: (f) => <Text variant="subhead">{c[f.kind]}</Text> },
              { key: 'audience', title: c.who, width: 205, render: (f) => <Text variant="subhead">{c[f.audience]}</Text> },
            ]}
          />
        </>
      ) : (
        <Card style={{ gap: 14, maxWidth: 600 }}>
          <Text variant="headline">{c.numbering}</Text>
          <Text color="textSecondary" variant="subhead">
            {l(
              'Select employees in People to fill missing IDs. Existing IDs are preserved and duplicates skipped.',
              'Selecciona empleados en Personal para completar los códigos que falten. Se conservan los existentes y se omiten los duplicados.',
              'Pumili ng mga empleyado sa Mga tao upang punan ang mga kulang na ID. Hindi papalitan ang mga dating ID.',
            )}
          </Text>
          <Facts
            rows={[
              [l('Next candidate', 'Próximo código', 'Susunod na ID'), state.numbering ? numberPreview(state.numbering) : '—'],
            ]}
          />
          <Button size="small" variant="tonal" title={c.edit} onPress={() => open()} style={{ alignSelf: 'flex-start' }} />
        </Card>
      )}
      {panel && (
        <RecordPanel
          title={node?.name ?? field?.label ?? (tab === 'nodes' ? c.newNode : tab === 'fields' ? c.newField : c.numbering)}
          close={close}
          busy={change.isPending}
        >
          {tab === 'nodes' ? (
            <NodeEditor value={node} state={panel.state} save={save} busy={change.isPending} />
          ) : tab === 'fields' ? (
            <FieldEditor value={field} state={panel.state} save={save} busy={change.isPending} />
          ) : (
            <NumberEditor state={panel.state} save={save} busy={change.isPending} />
          )}
          <SaveError config={config} close={close} />
        </RecordPanel>
      )}
    </>
  );
}
function Commit({
  input,
  save,
  busy,
  invalid = false,
}: { input: StructureChange; invalid?: boolean } & Pick<Save, 'save' | 'busy'>) {
  const i = useI18n(),
    c = labels(useCopy());
  const [confirm, ask] = useState(false);
  const canDelete = (input.kind === 'node' || input.kind === 'field') && input.id;
  return (
    <>
      <Button
        title={i.t('common.save')}
        loading={busy}
        disabled={invalid || !structureChange.safeParse(input).success}
        onPress={() => save(input)}
      />
      {canDelete && (
        <Button
          title={confirm ? c.confirm : c.remove}
          disabled={busy}
          variant={confirm ? 'destructive' : 'plain'}
          onPress={() =>
            confirm ? save({ kind: 'remove', target: input.kind === 'node' ? 'node' : 'field', id: canDelete }) : ask(true)
          }
        />
      )}
    </>
  );
}
function NodeEditor({ value, state, busy, save }: Save & { value?: CompanyNode }) {
  const c = labels(useCopy()),
    i = useI18n();
  const [kind, type] = useState<CompanyNode['kind']>(value?.kind ?? 'site'),
    [name, setName] = useState(value?.name ?? ''),
    [code, setCode] = useState(value?.code ?? '');
  const [address, setAddress] = useState(value?.address ?? ''),
    [parent, setParent] = useState(value?.parentId ?? '');
  const options = state.nodes.filter((n) => nodeKinds.indexOf(n.kind) < nodeKinds.indexOf(kind));
  return (
    <>
      <DeskSelect
        label={c.type}
        value={kind}
        disabled={!!value}
        onChange={(v) => {
          type(v);
          setParent('');
        }}
        options={nodeKinds.map((k) => ({ id: k, label: c[k] }))}
      />
      <DeskField label={c.name} value={name} maxLength={80} onChangeText={setName} />
      <DeskField
        label={c.code}
        value={code}
        maxLength={20}
        autoCapitalize="characters"
        placeholder="HQ-01"
        onChangeText={setCode}
      />
      {kind !== 'subsidiary' && (
        <DeskSelect
          label={c.parent}
          value={parent}
          onChange={setParent}
          options={[
            { id: '', label: c.none },
            ...options.map((o) => ({ id: o.id, label: nodePath(state.nodes, o.id), meta: o.code })),
          ]}
        />
      )}
      <DeskField label={orgLabels[i.locale].address} value={address} maxLength={200} onChangeText={setAddress} />
      <Commit
        save={save}
        busy={busy}
        input={{ kind: 'node', id: value?.id ?? null, data: { name, code, kind, address, parentId: parent || null } }}
      />
    </>
  );
}
function FieldEditor({ value, busy, save }: Save & { value?: CustomField }) {
  const l = useCopy(),
    c = labels(l);
  const [kind, type] = useState<CustomField['kind']>(value?.kind ?? 'text'),
    [label, setLabel] = useState(value?.label ?? '');
  const [audience, visible] = useState<CustomField['audience']>(value?.audience ?? 'private'),
    [options, setOptions] = useState(value?.options.join('\n') ?? '');
  const data = {
    kind,
    label,
    audience,
    options:
      kind === 'choice'
        ? options
            .split(/\r?\n/)
            .map((v) => v.trim())
            .filter(Boolean)
        : [],
  };
  return (
    <>
      <DeskField label={c.name} value={label} maxLength={80} onChangeText={setLabel} />
      <DeskSelect label={c.type} value={kind} onChange={type} options={fieldKinds.map((k) => ({ id: k, label: c[k] }))} />
      {kind === 'choice' && (
        <DeskField
          multiline
          label={l('2–30 choices, one per line', '2–30 opciones, una por línea', '2–30 pagpipilian, isa bawat linya')}
          value={options}
          onChangeText={setOptions}
        />
      )}
      <DeskSelect label={c.who} value={audience} onChange={visible} options={audiences.map((k) => ({ id: k, label: c[k] }))} />
      {value && (
        <Text color="textSecondary" variant="footnote">
          {l(
            'Clear existing values before removing options or expanding visibility.',
            'Borra los valores antes de quitar opciones o ampliar la visibilidad.',
            'Alisin ang mga dating halaga bago palawakin ang access o bawasan ang pagpipilian.',
          )}
        </Text>
      )}
      <Commit save={save} busy={busy} invalid={!validField(data)} input={{ kind: 'field', id: value?.id ?? null, data }} />
    </>
  );
}
function NumberEditor({ state, busy, save }: Save) {
  const l = useCopy();
  const n = state.numbering;
  const [prefix, setPrefix] = useState(n?.prefix ?? ''),
    [width, setWidth] = useState(String(n?.width ?? 5)),
    [next, setNext] = useState(String(n?.next ?? 1));
  const data = { prefix: prefix.toUpperCase(), width: Number(width), next: Number(next) };
  return (
    <>
      <DeskField label={l('Prefix', 'Prefijo', 'Unlapi')} value={prefix} maxLength={16} onChangeText={setPrefix} />
      <DeskField
        label={l('Minimum digits (2–10)', 'Dígitos mínimos (2–10)', 'Minimum na digit (2–10)')}
        keyboardType="number-pad"
        value={width}
        onChangeText={setWidth}
      />
      <DeskField
        label={l('Next number', 'Próximo número', 'Susunod na numero')}
        keyboardType="number-pad"
        value={next}
        onChangeText={setNext}
      />
      {structureChange.safeParse({ kind: 'numbering', data }).success && <Notice>{numberPreview(data)}</Notice>}
      <Commit save={save} busy={busy} input={{ kind: 'numbering', data }} />
    </>
  );
}

export function StaffDetails({ session, userId, editable }: { session: SessionInfo; userId: string; editable: boolean }) {
  const l = useCopy(),
    c = labels(l),
    config = useStructure(session);
  const [open, setOpen] = useState<Structure>();
  const { query, change } = config;
  const state = query.data;
  if (query.isError) return <ErrorState onRetry={config.refresh} />;
  if (!state) return null;
  const row = state.records.find((r) => r.userId === userId);
  const visible = state.fields.filter((f) => row?.values[f.id]);
  const canEdit = editable && !session.identity?.limits?.includes('people.view.sensitive') && state.numbering !== null;
  if (!row?.nodeId && !visible.length && !canEdit) return null;
  const facts: [string, string][] = [];
  if (row?.nodeId) facts.push([c.location, nodePath(state.nodes, row.nodeId)]);
  for (const field of visible) facts.push([field.label, row?.values[field.id] ?? '—']);
  return (
    <Card style={{ gap: 12 }}>
      <View style={s.bar}>
        <Text variant="headline">{c.fields}</Text>
        {canEdit && (
          <Button
            size="small"
            variant="plain"
            title={c.edit}
            onPress={() => {
              change.reset();
              setOpen(state);
            }}
          />
        )}
      </View>
      {facts.length ? (
        <Facts rows={facts} />
      ) : (
        <Text variant="footnote" color="textSecondary">
          {l('No additional fields recorded', 'Sin datos adicionales', 'Wala pang dagdag na detalye')}
        </Text>
      )}
      {open && <StaffEditor state={open} config={config} users={[userId]} close={() => setOpen(undefined)} />}
    </Card>
  );
}
export function StaffEditor({
  state,
  config,
  users,
  close,
}: {
  state: Structure;
  config: Config;
  users: string[];
  close: () => void;
}) {
  const l = useCopy(),
    c = labels(l);
  const { change } = config;
  const single = users.length === 1;
  const current = single ? state.records.find((r) => r.userId === users[0]) : undefined;
  const [site, setSite] = useState(single ? (current?.nodeId ?? '') : '-');
  const [employeeId, setId] = useState(current?.employeeId ?? ''),
    [generate, auto] = useState(false);
  const [values, update] = useState<Record<string, string>>({});
  const patch = {
    ...(site !== '-' && (!single || site !== (current?.nodeId ?? '')) ? { nodeId: site || null } : {}),
    ...(single && !generate && employeeId !== (current?.employeeId ?? '') ? { employeeId: employeeId.trim() || null } : {}),
    ...(generate ? { generate: true as const } : {}),
    ...(Object.keys(values).length
      ? { values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim() || null])) }
      : {}),
  };
  const input: StructureChange = { kind: 'edit', users, patch };
  const unchanged = l('Keep existing', 'Conservar', 'Panatilihin');
  const invalid = state.fields.some((f) => !!values[f.id]?.trim() && !validValue(f, values[f.id]!.trim()));
  return (
    <RecordPanel
      title={c.fields}
      subtitle={
        single ? undefined : users.length + ' ' + l('employees selected', 'empleados seleccionados', 'piniling empleyado')
      }
      close={close}
      busy={change.isPending}
    >
      <DeskSelect
        label={c.location}
        value={site}
        onChange={setSite}
        options={[
          ...(!single ? [{ id: '-', label: unchanged }] : []),
          { id: '', label: c.none },
          ...state.nodes.map((n) => ({ id: n.id, label: nodePath(state.nodes, n.id), meta: n.code })),
        ]}
      />
      {single && !generate && <DeskField label={c.employeeId} value={employeeId} maxLength={200} onChangeText={setId} />}
      {!current?.employeeId && (
        <CheckLine
          checked={generate}
          onPress={() => auto(!generate)}
          label={l('Generate missing employee IDs', 'Generar códigos faltantes', 'Gumawa ng mga kulang na ID')}
          meta={state.numbering ? numberPreview(state.numbering) : undefined}
        />
      )}
      {state.fields.map((f) => {
        const v = values[f.id] ?? current?.values[f.id] ?? '';
        const label = f.label + ' · ' + c[f.audience];
        const set = (s: string) => update((prev) => ({ ...prev, [f.id]: s }));
        return (
          <View key={f.id} style={{ gap: 4 }}>
            {f.kind === 'choice' ? (
              <DeskSelect
                label={label}
                value={v}
                onChange={set}
                options={[
                  { id: '', label: !single && values[f.id] === undefined ? unchanged : c.none },
                  ...f.options.map((o) => ({ id: o, label: o })),
                ]}
              />
            ) : (
              <DeskField
                label={label}
                value={v}
                onChangeText={set}
                maxLength={200}
                placeholder={f.kind === 'date' ? 'YYYY-MM-DD' : !single ? unchanged : c[f.kind]}
              />
            )}
            {values[f.id]?.trim() && !validValue(f, v.trim()) ? (
              <Text color="danger" variant="footnote">
                {c[f.kind]}
              </Text>
            ) : null}
            {!single && values[f.id] !== undefined && (
              <Button
                title={unchanged}
                size="small"
                variant="plain"
                onPress={() => update((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== f.id)))}
              />
            )}
          </View>
        );
      })}
      {!single && (
        <Text color="textSecondary" variant="footnote">
          {l(
            'Only changed fields apply to the selection. Clearing a changed value removes it for everyone selected.',
            'Solo se aplican los cambios. Vaciar un valor modificado lo elimina para toda la selección.',
            'Ang mga binagong detalye lamang ang ilalapat. Kapag binura ang binago, aalisin ito sa lahat ng pinili.',
          )}
        </Text>
      )}
      <SaveError config={config} close={close} />
      <Commit
        input={input}
        invalid={invalid}
        busy={change.isPending}
        save={(v) => change.mutate({ version: state.version, change: v }, { onSuccess: close })}
      />
    </RecordPanel>
  );
}
const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' },
});
