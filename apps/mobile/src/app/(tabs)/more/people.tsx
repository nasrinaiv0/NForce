import {type FieldDef} from '@nforce/core';
import { router } from 'expo-router';
import { useMemo,useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { StaffEditor,useStructure } from '@/components/CompanyStructure';
import { Mark,MoreRows,toggleItem } from '@/components/DeskChoices';
import { DirectoryBatchPanel } from '@/components/DirectoryBatchPanel';
import { Avatar } from '@/components/Display';
import { GridTable,type GridColumn } from '@/components/GridTable';
import { Invitations } from '@/components/Invitations';
import { ListControls, useListView } from '@/components/ListView';
import { ReportingChart } from '@/components/ReportingChart';
import { EmptyState, ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Card } from '@/components/Surface';
import { Text } from '@/components/Text';
import { Touchable } from '@/components/Touchable';
import {DeskTabs,Notice,PersonCell} from '@/components/Workspace';
import { directoryFields } from '@/data/listFields';
import { errorMessage, useDirectory, useSession } from '@/data/queries';
import { nodePath,type Structure } from '@/data/structure';
import type { DirectoryEntry,SessionInfo } from '@/data/types';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { useCopy } from '@/i18n/copy';

type Edit={mode:'details'|'batch';users:string[];state:Structure};
export default function PeopleScreen(){
 const session=useSession();
 if(session.isError)return <Screen><ErrorState onRetry={()=>void session.refetch()}/></Screen>;
 if(!session.data)return <Screen><LoadingBlock/></Screen>;
 return <People session={session.data} key={[session.data.user.id,session.data.organization.id,session.data.role].join('|')}/>;
}
function People({session}:{session:SessionInfo}){
 const i=useI18n(),l=useCopy(),{isDesktop}=useResponsive();
 const [tab,setTab]=useState<'people'|'chart'>('people'),[picked,select]=useState<string[]>([]),[take,limit]=useState(50),[panel,edit]=useState<Edit>();
 const [note,notify]=useState('');
 const directory=useDirectory(),config=useStructure(session);
 const data=config.query.isError?undefined:config.query.data;
 const manage=session.capabilities.managePeople;
 const canAdd=manage&&!session.identity?.limits?.includes('people.create');
 const privateAccess=manage&&!session.identity?.limits?.includes('people.view.sensitive')&&!!data?.numbering;
 const people=useMemo(()=>directory.data??[],[directory.data]);
 const extras=useMemo(()=>new Map(data?.records.map(r=>[r.userId,r])),[data]);
 const locations=useMemo(()=>new Map(data?.records.flatMap(r=>r.nodeId?[[r.userId,nodePath(data.nodes,r.nodeId)] as const]:[])),[data]);
 const departments=useMemo(()=>[...new Set(people.map(p=>p.department))].sort(),[people]);
 const label=l('Location','Ubicación','Lokasyon'),code=l('Employee ID','Código de empleado','ID ng empleyado');
 const fields=useMemo(()=>{
   const result:FieldDef<DirectoryEntry>[]=directoryFields(i);
   if(data?.nodes.length)result.push({key:'location',label,kind:'text',get:p=>locations.get(p.person.id)});
   if(privateAccess)result.push({key:'identifier',label:code,kind:'text',get:p=>extras.get(p.person.id)?.employeeId});
   return result;
 },[i,label,code,locations,extras,privateAccess,data?.nodes.length]);
 const list=useListView({id:'people',fields,defaultSort:{key:'name',direction:'asc'},
  searchText:p=>[p.person.name,p.person.title,p.manager?.name,p.teamName,p.department,i.t(`role.${p.role}`),locations.get(p.person.id),privateAccess?extras.get(p.person.id)?.employeeId:undefined],
  quickFilters:[{value:'all',label:i.t('list.all')},...departments.map(d=>({value:'dept:'+d,label:d,test:(p:DirectoryEntry)=>p.department===d}))],
 });
 const rows=list.apply(people);
 const open=(p:DirectoryEntry)=>router.push({pathname:'/more/person/[id]',params:{id:p.person.id}});
 const canEdit=(p:DirectoryEntry)=>manage&&session.user.id!==p.person.id&&(p.role!=='owner'||session.capabilities.approveAnything);
 const eligible=rows.filter(canEdit).map(p=>p.person.id);
 const selected=eligible.filter(id=>picked.includes(id));
 const launch=(mode:Edit['mode'],users:string[])=>{if(data){notify('');config.change.reset();edit({mode,users,state:data})}};
 const close=()=>edit(undefined);
 const done=(n:number)=>{close();select([]);notify(l('Directory updated','Directorio actualizado','Na-update ang direktoryo')+' · '+n)};
 const cols:GridColumn<DirectoryEntry>[]=[];
 if(manage&&data)cols.push({key:'select',title:'',width:43,render:p=>canEdit(p)?
  <Touchable accessibilityRole="checkbox" accessibilityState={{checked:picked.includes(p.person.id)}}
    accessibilityLabel={l('Select ','Seleccionar ','Piliin ')+p.person.name} style={{alignSelf:'flex-start',paddingVertical:7,paddingRight:8}}
    onPress={e=>{e.stopPropagation();select(toggleItem(selected,p.person.id))}}>
    <Mark checked={selected.includes(p.person.id)}/></Touchable>:null});
 const definitions=fields.filter(f=>f.key!=='title');
 const value=(p:DirectoryEntry,key:string)=>key==='role'?i.t(`role.${p.role}`):String(fields.find(f=>f.key===key)?.get(p)??'');
 cols.push(...definitions.map((field):GridColumn<DirectoryEntry>=>({
  key:field.key,title:field.label,width:field.key==='name'?218:field.key==='manager'?141:field.key==='identifier'?96:115,sortKey:field.key,
  render:p=>field.key==='name'?<PersonCell name={p.person.name} meta={p.person.title}/>:<Text numberOfLines={2} variant="subhead">{value(p,field.key)||'—'}</Text>
 })));
 const directoryTitle=l('Employees','Empleados','Mga empleyado');
 return <Screen maxWidth={1510} onRefresh={()=>Promise.all([directory.refetch(),config.query.refetch()])} contentStyle={{gap:16}}>
 <View style={s.bar}>
  <DeskTabs value={tab} onChange={(v:typeof tab)=>{setTab(v);select([])}} options={[{id:'people',label:directoryTitle},{id:'chart',label:l('Org chart','Organigrama','Istruktura')}]}/>
  {canAdd&&<View style={s.row}>
   <Button title={l('Import','Importar','Mag-import')} disabled={!data} size="small" variant="tonal" onPress={()=>launch('batch',[])}/>
   <Button title={i.t('people.form.add')} size="small" icon="add" onPress={()=>router.push('/employee-form')}/>
  </View>}
 </View>
 {manage&&<Invitations org={session.organization.id}/>}
 {note?<Notice>{note}</Notice>:null}
 {config.query.isError&&<ErrorState onRetry={config.refresh} message={l('Additional employee fields are unavailable.','Campos adicionales no disponibles.','Hindi makuha ang dagdag na detalye.')}/>}
 <ListControls state={list} searchPlaceholder={i.t('people.search')} resultCount={rows.length}
  quickCounts={{all:people.length,...Object.fromEntries(departments.map(d=>['dept:'+d,people.filter(p=>p.department===d).length]))}}/>
 {directory.isError?<ErrorState onRetry={()=>void directory.refetch()} message={errorMessage(directory.error,i.t('common.errorBody'))}/>:
 !directory.data?<LoadingBlock rows={6} height={60}/>:!rows.length?<EmptyState icon="people" title={i.t('list.noMatches')}/>:
 tab==='chart'?<ReportingChart rows={rows} open={open} locations={locations} transfer={manage&&data?p=>canEdit(p)?launch('batch',[p.person.id]):open(p):undefined}/>:
 <>
 {manage&&data&&isDesktop&&eligible.length>0&&<View style={s.row}>
 <Button title={selected.length?l('Clear selection','Quitar selección','Alisin ang pinili')+' · '+selected.length:
   l('Select all','Seleccionar todo','Piliin lahat')+' · '+Math.min(100,eligible.length)}
 size="small" variant="plain" onPress={()=>select(selected.length?[]:eligible.slice(0,100))}/>
 {selected.length>0&&<>
 <Button title={l('Transfer','Transferir','Ilipat')} size="small" variant="tonal" disabled={selected.length>100} onPress={()=>launch('batch',selected)}/>
 {privateAccess&&<Button title={l('Employee fields','Campos de personal','Mga detalye ng empleyado')} size="small" variant="tonal" disabled={selected.length>250} onPress={()=>launch('details',selected)}/>}
 </>}
 </View>}
 {isDesktop?<GridTable columns={cols} rows={rows.slice(0,take)} rowKey={p=>p.person.id} rowLabel={p=>p.person.name} onRowPress={open}
  caption={directoryTitle} sort={list.sort} onSort={list.setSort}
  tools={{id:'people',area:'people',count:rows.length,title:directoryTitle,source:shown=>{
    const chosen=fields.filter(f=>shown.includes(f.key)||(f.key==='title'&&shown.includes('name')));
    return {title:directoryTitle,headers:chosen.map(f=>f.label),rows:rows.map(p=>chosen.map(f=>value(p,f.key)))}
  }}}/>:
 <View style={{gap:10}}>{rows.slice(0,take).map(p=><Card key={p.person.id} onPress={()=>open(p)} style={s.row} accessibilityLabel={p.person.name}>
 <Avatar initials={p.person.initials} hue={p.person.hue} size={40}/>
 <View style={{flex:1}}><PersonCell name={p.person.name} meta={[p.person.title,p.department].filter(Boolean).join(' · ')}/></View>
 </Card>)}</View>}
 <MoreRows count={rows.length} take={take} show={()=>limit(take+50)}/>
 </>}
 {panel?.mode==='batch'&&<DirectoryBatchPanel session={session} staff={people} users={panel.users} version={panel.state.version} close={close} done={done}/>}
 {panel?.mode==='details'&&<StaffEditor users={panel.users} state={panel.state} config={config} close={()=>{close();select([])}}/>}
 </Screen>
}
const row={flexDirection:'row' as const,alignItems:'center' as const,flexWrap:'wrap' as const,gap:10};
const s=StyleSheet.create({bar:{...row,justifyContent:'space-between'},row});
