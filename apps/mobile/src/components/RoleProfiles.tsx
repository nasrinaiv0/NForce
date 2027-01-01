import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { api, errorMessage } from '@/data/queries';
import { useRevision } from '@/data/resource';
import type { DirectoryEntry, SessionInfo } from '@/data/types';
import {
  combineProfiles, salesAccess, selectionLimit,
  profileControls,
  profileFor,
  roleChangeSchema,
  type AccessProfile,
  type ProfileChange,
  type ProfileControl,
  type RoleCatalog,
} from '@/data/roleProfiles';
import { useI18n } from '@/i18n';
import { useCopy, type Copy } from '@/i18n/copy';
import { orgLabels } from '@/i18n/organization';
import { Button } from './Button';
import { CheckLine, DeskSelect, MoreRows, toggleItem } from './DeskChoices';
import { GridTable } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { DeskField, DeskSearch, DeskTabs, Notice, PersonCell, RecordPanel, matches } from './Workspace';

const names = (l: Copy): Record<ProfileControl, string> => ({
  'people.view.sensitive': l('View private HR records', 'Ver datos privados de RR. HH.', 'Tingnan ang pribadong tala ng HR'),
  'people.create': l('Hire or invite employees', 'Contratar o invitar', 'Magdagdag o mag-imbita'),
  'people.manage': l('Manage employees and hiring', 'Gestionar personal y contratación', 'Pamahalaan ang empleyado at pagkuha'),
  'people.offboard': l('Offboard employees', 'Dar de baja', 'Magtapos ng empleyo'),
  'people.export': l('Export employee tables', 'Exportar personal', 'I-export ang mga empleyado'),
  'work.create': l('Create personal tasks', 'Crear tareas propias', 'Lumikha ng sariling gawain'),
  'work.assign': l('Assign tasks', 'Asignar tareas', 'Magtalaga ng gawain'),
  'work.edit': l('Change task status', 'Cambiar estado de tarea', 'Baguhin ang katayuan ng gawain'),
  'work.export': l('Export work tables', 'Exportar tareas', 'I-export ang gawain'),
  'schedule.manage': l('Edit schedules', 'Editar horarios', 'Ayusin ang iskedyul'),
  'time.export': l('Export time tables', 'Exportar registros de horas', 'I-export ang oras'),
  'timeoff.request': l('Request time off', 'Solicitar ausencia', 'Humiling ng bakasyon'),
  'crm.view': l('View sales pipeline', 'Ver oportunidades', 'Tingnan ang mga benta'),
  'crm.create': l('Create deals', 'Crear oportunidades', 'Lumikha ng kasunduan'),
  'crm.edit': l('Edit deals and stages', 'Editar oportunidades y etapas', 'Baguhin ang kasunduan'),
  'sales.export': l('Export sales tables', 'Exportar ventas', 'I-export ang benta'),
  'reports.export': l('Export reports', 'Exportar informes', 'I-export ang mga ulat'),
  'approvals.export': l('Export approval tables', 'Exportar aprobaciones', 'I-export ang mga pag-apruba'),
  'payroll.export': l('Export payroll tables', 'Exportar nóminas', 'I-export ang talaan ng sahod'),
});
type Mode = 'edit' | 'members';
type Focus = { mode: Mode; profile?: AccessProfile; state: RoleCatalog };
export function RoleProfiles({ session, members }: { session: SessionInfo; members: readonly DirectoryEntry[] }) {
  const i = useI18n(),
    l = useCopy(),
    c = orgLabels[i.locale];
  const { query, change, refresh } = useRevision(
    'access-profiles',
    session,
    () => api.roleCatalog(),
    (v, input: ProfileChange) => api.updateRoles(v, input),
  );
  const [focus, open] = useState<Focus>();
  const [search, filter] = useState('');
  const canEdit = session.role==='owner';
  const [perEmployee,toggle]=useState(false);
  const [editing,pickEmployee]=useState<{person:DirectoryEntry;catalog:RoleCatalog}>();
  const state = query.data;
  if (query.isError) return <ErrorState onRetry={refresh} />;
  if (!state) return <LoadingBlock />;
  const show = (profile?: AccessProfile) => {
    change.reset();
    open({ mode: 'edit', profile, state });
  };
  const close = () => {
    if (!change.isPending) open(undefined);
  };
  const save = (value: ProfileChange) => {
    if (focus) change.mutate({ version: focus.state.version, change: value }, { onSuccess: () => open(undefined) });
  };
  const links=new Map<string,Set<string>>();
  for(const {id,userId} of state.assignments){
    if(!links.has(id))links.set(id,new Set());
    links.get(id)!.add(userId);
  }
  const count=(id:string)=>links.get(id)?.size??0;
  const create = l('New role', 'Nuevo rol', 'Bagong tungkulin');
  const assigned = l('Assignments', 'Asignaciones', 'Mga nakatalaga');
  const roles = state.profiles.filter((p) =>
    matches(search, p.name, ...members.filter((m) => links.get(p.id)?.has(m.person.id)).map((m) => m.person.name)),
  );
  return (
    <>
      <DeskTabs value={perEmployee?'employees':'roles'} onChange={id=>{toggle(id==='employees');filter('');change.reset()}} options={[
        {id:'roles',label:l('By role','Por rol','Ayon sa tungkulin')},
        {id:'employees',label:l('By employee','Por empleado','Ayon sa empleyado')}]}/>
      <View style={s.bar}>
        <View style={{ flex: 1, minWidth: 190 }}>
          <DeskSearch
            value={search}
            onChange={filter}
            placeholder={l('Search role or employee', 'Buscar rol o empleado', 'Hanapin ang tungkulin o empleyado')}
          />
        </View>
        {canEdit && !perEmployee && <Button title={create} icon="add" size="small" onPress={() => show()} />}
      </View>
      <Text variant="footnote" color="textSecondary">
        {l(
          'Combine roles to add sales access or restrict actions. Any restriction takes precedence. Reporting and payroll authority stay separate.',
          'Combine roles de ventas y restricciones. Las restricciones prevalecen. La jerarquía y nómina no cambian.',
          'Pagsamahin ang mga tungkulin para sa benta at limitasyon. Masusunod ang mga limitasyon. Hindi magbabago ang namumuno o payroll.',
        )}
      </Text>
      {change.isSuccess && <Notice>{c.saved}</Notice>}
      {perEmployee?<GridTable rows={members.filter(m=>m.role!=='owner'&&matches(search,m.person.name,m.manager?.name,m.department,
         i.t(`role.${m.role}`),...state.profiles.filter(p=>links.get(p.id)?.has(m.person.id)).map(p=>p.name)))}
         rowKey={m=>m.person.id} rowLabel={m=>m.person.name}
         onRowPress={person=>{change.reset();pickEmployee({person,catalog:state})}}
         emptyLabel={i.t('list.noMatches')}
         columns={[
           {key:'person',title:l('Employee','Empleado','Empleyado'),width:215,render:m=><PersonCell name={m.person.name}/>},
           {key:'base',title:l('Reporting role','Rol jerárquico','Tungkulin'),width:154,render:m=><Text>{i.t(`role.${m.role}`)}</Text>},
           {key:'profiles',title:l('Custom roles','Roles personalizados','Mga tungkulin'),width:350,render:m=><Text>{state.profiles.filter(p=>links.get(p.id)?.has(m.person.id)).map(p=>p.name).join(' · ')||'—'}</Text>},
         ]}/>:<GridTable
        rows={roles}
        rowKey={(p) => p.id}
        onRowPress={(p) => show(p)}
        rowLabel={(p) => p.name}
        emptyLabel={l('No matching roles', 'Sin roles coincidentes', 'Walang katugmang tungkulin')}
        columns={[
          {
            key: 'role',
            title: l('Custom role', 'Rol personalizado', 'Pasadyang tungkulin'),
            width: 200,
            render: (p) => <PersonCell name={p.name} />,
          },
          {
            key: 'sales',
            title: 'CRM',
            width: 80,
            render: (p) => (
              <Text variant="subhead">{p.sales === 'view' ? c.view : p.sales === 'edit' ? c.editSales : c.none}</Text>
            ),
          },
          { key: 'deny', title: c.rules, width: 90, render: (p) => <Text variant="subhead">{p.blocked.length}</Text> },
          {
            key: 'staff',
            title: assigned,
            width: 120,
            align: 'right',
            render: (p) => (
              <Text variant="subhead" weight="600" color="primary">
                {count(p.id)}
              </Text>
            ),
          },
        ]}
      />}
      {editing&&<RecordPanel title={editing.person.person.name} busy={change.isPending} close={()=>pickEmployee(undefined)}>
        <EmployeeProfiles state={editing.catalog} userId={editing.person.person.id} editable={canEdit} busy={change.isPending}
          save={value=>change.mutate({version:editing.catalog.version,change:value},{onSuccess:()=>pickEmployee(undefined)})}/>
        {change.isError&&<Notice error>{errorMessage(change.error,i.t('common.errorBody'))}</Notice>}
      </RecordPanel>}
      {focus && (
        <RecordPanel title={focus.profile?.name ?? create} close={close} busy={change.isPending}>
          {focus.profile && (
            <DeskTabs
              value={focus.mode}
              onChange={(mode: Mode) => {
                change.reset();
                open({ ...focus, mode });
              }}
              options={[
                { id: 'edit', label: c.rules },
                { id: 'members', label: assigned, count: count(focus.profile.id) },
              ]}
            />
          )}
          {focus.mode === 'edit' || !focus.profile ? (
            <Editor
              profile={focus.profile}
              canDelete={!!focus.profile && !count(focus.profile.id)}
              editable={canEdit}
              busy={change.isPending}
              save={save}
            />
          ) : (
            <Assignments
              members={members}
              state={focus.state}
              editable={canEdit}
              profile={focus.profile}
              save={save}
              busy={change.isPending}
            />
          )}
          {!canEdit && <Notice>{c.read}</Notice>}
          {change.isError && (
            <>
              <Notice error>{errorMessage(change.error, i.t('common.errorBody'))}</Notice>
              <Button
                title={c.reload}
                variant="tonal"
                onPress={() => {
                  close();
                  refresh();
                }}
              />
            </>
          )}
        </RecordPanel>
      )}
    </>
  );
}
type Edit = { editable: boolean; busy: boolean; save: (v: ProfileChange) => void };
function Editor({ profile, editable, busy, save, canDelete }: Edit & { profile?: AccessProfile; canDelete: boolean }) {
  const i = useI18n(),
    l = useCopy(),
    c = orgLabels[i.locale];
  const [draft, update] = useState({
    name: profile?.name ?? '',
    sales: profile?.sales ?? 'inherit',
    blocked: profile?.blocked ?? [],
  });
  const [confirm, setConfirm] = useState(false);
  const input = { kind: 'save' as const, id: profile?.id ?? null, profile: draft };
  const valid = roleChangeSchema.safeParse(input).success;
  const labels = names(l);
  return (
    <>
      <DeskField
        label={l('Role name', 'Nombre del rol', 'Pangalan ng tungkulin')}
        value={draft.name}
        maxLength={64}
        editable={editable && !busy}
        onChangeText={(name) => update({ ...draft, name })}
      />
      <DeskSelect<AccessProfile['sales']>
        label={c.sales}
        disabled={!editable || busy}
        value={draft.sales}
        onChange={(sales) => update({ ...draft, sales })}
        options={[
          { id: 'inherit', label: c.none },
          { id: 'view', label: c.view },
          { id: 'edit', label: c.editSales },
        ]}
      />
      <View style={{ gap: 6 }}>
        <Text variant="label">{l('Actions to block', 'Acciones que se bloquearán', 'Mga aksyong ipagbabawal')}</Text>
        <Text variant="footnote" color="textSecondary">
          {l(
            'Checked actions are blocked even if a different rule allows them. Leaving a box empty keeps existing permissions.',
            'Las acciones marcadas se bloquean incluso si otra regla las permite. Las demás conservan sus permisos.',
            'Ipagbabawal ang mga may tsek kahit pinapayagan ng ibang patakaran. Mananatili ang ibang pahintulot.',
          )}
        </Text>
        {profileControls.map((k) => (
          <CheckLine
            key={k}
            label={labels[k]}
            checked={draft.blocked.includes(k)}
            disabled={!editable || busy}
            onPress={() => update({ ...draft, blocked: toggleItem(draft.blocked, k) })}
          />
        ))}
      </View>
      {editable && (
        <>
          {!valid && draft.name.length > 1 && (
            <Notice error>
              {l(
                'Choose a unique name outside the standard roles.',
                'Elige un nombre que no sea un rol estándar.',
                'Gumamit ng kakaibang pangalan sa karaniwang tungkulin.',
              )}
            </Notice>
          )}
          <Button title={i.t('common.save')} disabled={!valid} loading={busy} onPress={() => save(input)} />
          {canDelete && profile && (
            <Button
              title={
                confirm
                  ? l('Confirm deletion', 'Confirmar eliminación', 'Kumpirmahin ang pagtanggal')
                  : l('Delete unused role', 'Eliminar rol sin usar', 'Alisin ang hindi gamit na tungkulin')
              }
              variant={confirm ? 'destructive' : 'plain'}
              disabled={busy}
              onPress={() => (confirm ? save({ kind: 'delete', id: profile.id }) : setConfirm(true))}
            />
          )}
        </>
      )}
    </>
  );
}
function Assignments({
  state,
  profile,
  members,
  editable,
  busy,
  save,
}: Edit & { profile: AccessProfile; members: readonly DirectoryEntry[]; state: RoleCatalog }) {
  const i = useI18n(),
    l = useCopy(),
    c = orgLabels[i.locale];
  const [remove, setRemove] = useState(false),
    [search, filter] = useState(''),
    [picked, pick] = useState<string[]>([]),
    [take, limit] = useState(25);
  const options = members.filter(
    (m) =>
      m.role !== 'owner' &&
      state.assignments.some(a=>a.userId===m.person.id&&a.id===profile.id) === remove &&
      matches(search, m.person.name, m.manager?.name, m.department, m.teamName, i.t(`role.${m.role}`)),
  );
  return (
    <>
      <DeskTabs
        value={remove ? 'remove' : 'add'}
        onChange={(v) => {
          setRemove(v === 'remove');
          pick([]);
          filter('');
          limit(25);
        }}
        options={[
          { id: 'add', label: l('Assign', 'Asignar', 'Italaga') },
          { id: 'remove', label: orgLabels[i.locale].members },
        ]}
      />
      <DeskSearch value={search} onChange={filter} placeholder={c.search} />
      {editable && (
        <Button
          title={
            (remove
              ? l('Remove role', 'Quitar rol', 'Alisin ang tungkulin')
              : l('Assign role', 'Asignar rol', 'Italaga ang tungkulin')) +
            ' · ' +
            picked.length
          }
          disabled={!picked.length}
          loading={busy}
          onPress={() => save({ kind: remove?'remove':'add', id: profile.id, users: picked })}
        />
      )}
      {!remove && (
        <Text variant="footnote" color="textSecondary">
          {l(
            'This adds the role and keeps other assignments.',
            'Se añade el rol y se conservan las otras asignaciones.',
            'Idaragdag ito at mananatili ang ibang tungkulin.',
          )}
        </Text>
      )}
      <View>
        {options.slice(0, take).map((m) => (
          <CheckLine
            key={m.person.id}
            checked={picked.includes(m.person.id)}
            disabled={!editable || busy || (!picked.includes(m.person.id) && picked.length >= 250)}
            onPress={() => pick(toggleItem(picked, m.person.id))}
            label={m.person.name}
            meta={[i.t(`role.${m.role}`), m.department, profileFor(state, m.person.id)?.name].filter(Boolean).join(' · ')}
          />
        ))}
        {!options.length && (
          <Text color="textSecondary" variant="footnote">
            {l('No matching employees', 'Sin empleados coincidentes', 'Walang empleyadong tugma')}
          </Text>
        )}
      </View>
      <MoreRows take={take} count={options.length} show={() => limit(take + 25)} />
    </>
  );
}
const s = StyleSheet.create({ bar: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'center' } });

function EmployeeProfiles({state,userId,busy,save,editable}:Edit&{state:RoleCatalog;userId:string}){
 const l=useCopy(),i=useI18n(),c=orgLabels[i.locale];
 const initial=state.assignments.filter(a=>a.userId===userId).map(a=>a.id);
 const [ids,change]=useState(initial),[search,setSearch]=useState('');
 const roles=state.profiles.filter(p=>ids.includes(p.id));
 const combined=combineProfiles(roles);
 const sales=salesAccess(combined);
 const dirty=ids.length!==initial.length||initial.some(x=>!ids.includes(x));
 return <>
   <Text variant="headline">{l('Combined role settings','Combinación de roles','Pinagsamang mga tungkulin')} · {ids.length}</Text>
   <Text variant="footnote">{l('Sales access from roles','Ventas por rol','Benta ayon sa tungkulin')} · {sales==='view'?c.view:sales==='edit'?c.editSales:c.none}</Text>
   <Text variant="subhead">{l('Restricted by these roles','Restricciones de estos roles','Nililimitahan ng mga tungkulin')} · {combined?.blocked.map(key=>names(l)[key]).join(', ')||'—'}</Text>
   <Text color="textSecondary" variant="footnote">{l('Organization, department and personal restrictions also apply.','También se aplican las restricciones de empresa, departamento y persona.','Nalalapat pa rin ang mga limitasyon ng organisasyon, departamento at tao.')}</Text>
   <DeskSearch value={search} onChange={setSearch} placeholder={c.search}/>
   {state.profiles.filter(p=>matches(search,p.name)).map(p=><CheckLine key={p.id} label={p.name}
     checked={ids.includes(p.id)} disabled={!editable||busy||(!ids.includes(p.id)&&ids.length>=selectionLimit)}
     onPress={()=>change(toggleItem(ids,p.id))} meta={p.blocked.map(k=>names(l)[k]).join(', ')||'—'}/>)}
   {editable&&<Button disabled={!dirty} loading={busy} title={l('Save roles','Guardar roles','I-save ang mga tungkulin')} onPress={()=>save({kind:'set',ids,userId})}/>}
 </>;
}
