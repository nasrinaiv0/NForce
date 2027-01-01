import { UserId, type RoleTemplate } from '@nforce/core';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '@/data/mockApi';
import { identitySchema } from '@/data/organization';
import {
  profileFor,
  roleCatalogSchema,
  roleChangeSchema,
  salesAccess,
  type AccessProfile,
  type RoleCatalog,
} from '@/data/roleProfiles';

const userId = 'u_jordan';
const creator: AccessProfile = {
  id: 'a', name: 'New leads', sales: 'edit', blocked: ['crm.edit', 'people.export', 'work.create'],
};
const reviewer: AccessProfile = {
  id: 'b', name: 'Review queue', sales: 'view', blocked: ['crm.create', 'people.export', 'work.edit'],
};
const contact: AccessProfile = {
  id: 'c', name: 'No pipeline', sales: 'inherit', blocked: ['crm.view', 'timeoff.request'],
};
const records: RoleCatalog = {
  version: 1, profiles: [creator,reviewer,contact],
  assignments: [{ userId, id: 'b' }, {userId: 'elsewhere', id:'c'}, { userId, id:'a' }],
};
const forbidden = {code: 'forbidden'};

async function setup(){
  let role:RoleTemplate='owner';
  const api=createMockApi({getPersona:()=>role,latencyMs:0,now:()=>new Date('2026-12-21T04:00:00Z')});
  const ids:string[]=[];
  for(const {name,sales,blocked} of [creator,reviewer,contact]){
    const next=await api.updateRoles(ids.length,{kind:'save',id:null,profile:{name,sales,blocked}});
    ids.push(next.profiles.find(p=>p.name===name)!.id);
  }
  return {api,as:(next:RoleTemplate)=>{role=next;},a:ids[0]!,b:ids[1]!,c:ids[2]!};
}

describe('combined custom access',()=>{
  it('unions denies without regard to input ordering and keeps names within the existing identity contract',()=>{
    const effective=profileFor(records,userId);
    expect(effective?.blocked.slice().sort()).toEqual(['crm.create','crm.edit','people.export','work.create','work.edit']);
    expect(effective?.name).toBe('New leads · Review queue');
    expect(salesAccess(effective,'edit')).toBe('view');
    expect(profileFor({...records,profiles:records.profiles.slice().reverse(),assignments:records.assignments.slice().reverse()},userId)).toEqual(effective);
    expect(profileFor(records,'missing')).toBeUndefined();
    const long=profileFor({...records,profiles:[{...creator,name:'A'.repeat(64)},{...reviewer,name:'B'.repeat(64)},contact]},userId);
    expect(long?.name).toBeTruthy();
    expect(identitySchema.safeParse({name:'Fictional',logo:'',color:'navy',blocked:[],profileName:long?.name,limits:long?.blocked}).success).toBe(true);
  });

  it('keeps all links unique, rejects malformed catalogs and limits commands to the closed permission list',()=>{
    expect(roleCatalogSchema.safeParse(records).success).toBe(true);
    for(const assignment of [{userId,id:'a'},{userId,id:'unknown'}]){
      expect(roleCatalogSchema.safeParse({...records,assignments:[...records.assignments,assignment]}).success).toBe(false);
    }
    expect(roleCatalogSchema.safeParse({...records,profiles:[...records.profiles,creator]}).success).toBe(false);
    for(const change of [
      {kind:'add',id:null,users:[userId]}, {kind:'remove',id:'a',users:[]},
      {kind:'add',id:'a',users:[userId,userId]}, {kind:'set',ids:['a','a'],userId},
      {kind:'set',ids:Array.from({length:251},(_,i)=>String(i)),userId},
      {kind:'add',id:'a',users:Array.from({length:251},(_,i)=>String(i))},
      {kind:'assign',id:null,users:[userId],ids:['a']},
      {kind:'set',ids:['a'],userId,role:'owner'},
      {kind:'save',id:null,profile:{name:'Sales',sales:'owner',blocked:[]}},
      {kind:'save',id:null,profile:{name:'Sales',sales:'edit',blocked:['timesheet.approve']}},
      {kind:'save',id:null,profile:{name:'Sales',sales:'edit',blocked:[],grants:['payroll.view']}},
    ]) expect(roleChangeSchema.safeParse(change).success).toBe(false);
  });

  it('adds and removes just one role across a group, detects stale writes and preserves legacy replace and clear',async()=>{
    const {api,as,a,b}=await setup();
    const users=[userId,'u_maya'];
    await api.updateRoles(3,{kind:'assign',id:a,users});
    const both=await api.updateRoles(4,{kind:'add',id:b,users});
    expect(both.assignments).toHaveLength(4);
    await expect(api.updateRoles(5,{kind:'add',id:b,users:[userId,'u_lea']})).rejects.toMatchObject({code:'conflict'});
    await expect(api.updateRoles(5,{kind:'remove',id:b,users:[userId,'u_lea']})).rejects.toMatchObject({code:'conflict'});
    await expect(api.updateRoles(4,{kind:'remove',id:b,users})).rejects.toMatchObject({code:'conflict'});
    await expect(api.updateRoles(5,{kind:'delete',id:b})).rejects.toMatchObject({code:'conflict'});
    as('staff');
    const session=await api.session();
    expect(session.identity?.limits?.slice().sort()).toEqual(['crm.create','crm.edit','people.export','work.create','work.edit']);
    expect(session.identity?.blocked).toEqual(expect.arrayContaining(['work.create','crm.manage']));
    expect(session.capabilities.manageDeals).toBe(false);
    expect(session.identity?.sales).toBe('view');
    expect((await api.deals()).length).toBeGreaterThan(0);
    await expect(api.moveDeal('deal_1','negotiation')).rejects.toMatchObject(forbidden);
    await expect(api.saveDeal({name:'Test deal',account:'New account',amountMinor:900,stage:'lead',closeDate:'2026-12-28'})).rejects.toMatchObject(forbidden);
    await expect(api.authorizeExport('people','pdf',3)).rejects.toMatchObject(forbidden);
    await expect(api.createTask({title:'Follow up',priority:'normal'})).rejects.toMatchObject(forbidden);
    await expect(api.setTaskDone((await api.tasks())[0]!.id,true)).rejects.toMatchObject(forbidden);
    as('owner');
    const single=await api.updateRoles(5,{kind:'remove',id:b,users:[userId]});
    expect(single.assignments).toHaveLength(3);
    expect(profileFor(single,userId)?.name).toBe('New leads');
    as('staff');
    await api.saveDeal({name:'Test deal',account:'New account',amountMinor:900,stage:'lead',closeDate:'2026-12-28'});
    await expect(api.moveDeal('deal_1','negotiation')).rejects.toMatchObject(forbidden);
    await expect(api.authorizeExport('people','pdf',3)).rejects.toMatchObject(forbidden);
    as('owner');
    const replaced=await api.updateRoles(6,{kind:'assign',id:b,users});
    expect(replaced.assignments).toEqual(users.map(userId=>({id:b,userId})));
    await api.updateRoles(7,{kind:'add',id:a,users});
    expect((await api.updateRoles(8,{kind:'assign',id:null,users})).assignments).toEqual([]);
    as('staff');
    await expect(api.deals()).rejects.toMatchObject(forbidden);
    await expect(api.authorizeExport('sales','xlsx',1)).rejects.toMatchObject(forbidden);
  });

  it('combines employee and workspace rules, respects territory scope and re-evaluates edits and revocation immediately',async()=>{
    const {api,as,a,b,c}=await setup();
    await api.updateOrganization(0,{kind:'access',rule:{scope:'employee',id:userId,sales:'edit',blocked:[]}});
    await api.updateRoles(3,{kind:'set',userId,ids:[b,c]});
    expect((await api.salesWorkspace()).members.find(m=>m.id===userId)?.enabled).toBe(false);
    as('staff');
    expect((await api.session()).modules).not.toContain('crm');
    expect((await api.session()).identity?.sales).toBeUndefined();
    await expect(api.deals()).rejects.toMatchObject(forbidden);
    await expect(api.authorizeExport('sales','pdf',2)).rejects.toMatchObject(forbidden);
    as('owner');
    await api.updateRoles(4,{kind:'save',id:c,profile:{name:'Revised limits',blocked:['work.create'],sales:'inherit'}});
    as('staff');
    expect((await api.session()).capabilities.manageDeals).toBe(true);
    await api.moveDeal('deal_1','negotiation');
    as('owner');
    await api.updateOrganization(1,{kind:'access',rule:{scope:'department',id:'dept_ops',blocked:['crm.manage']}});
    await api.updateRoles(5,{kind:'set',userId,ids:[a,c]});
    as('staff');
    expect((await api.session()).identity?.sales).toBe('view');
    expect((await api.session()).capabilities.manageDeals).toBe(false);
    as('owner');
    await api.salesChange({action:'scope',id:userId,limited:true,version:0},'local-scope');
    await api.updateRoles(6,{kind:'set',userId,ids:[]});
    as('staff');
    expect((await api.session()).identity?.limits).toBeUndefined();
    expect((await api.session()).modules).toContain('crm');
    expect(await api.deals()).toEqual([]);
  });

  it('keeps reporting modes and payroll authority tied to the fixed role',async()=>{
    const {api,as,a,b}=await setup();
    await api.updateRoles(3,{kind:'add',id:a,users:[userId,'u_elena','u_maya','u_paulo']});
    await api.updateRoles(4,{kind:'add',id:b,users:[userId,'u_elena','u_maya','u_paulo']});
    for(const [role,mode] of [['staff','view'],['supervisor','submit'],['manager','direct'],['payroll','view']] as const){
      as(role);
      const session=await api.session();
      expect(session.role).toBe(role);
      expect(session.capabilities.approveAnything).toBe(false);
      expect(session.modules.includes('payroll')).toBe(role==='payroll');
      const week=await api.workforceWeek('2026-12-14');
      expect(week.find(r=>r.userId===userId)?.mode).toBe(mode);
      if(role==='staff'){
        expect(week).toHaveLength(1);
        await expect(api.payroll()).rejects.toMatchObject(forbidden);
      }
    }
  });

  it('rejects owner, self, unknown, inactive and unauthorized changes atomically and expires all roles on promotion or exit',async()=>{
    const {api,as,a,b}=await setup();
    await api.updateRoles(3,{kind:'set',userId,ids:[a,b]});
    await api.updateRoles(4,{kind:'set',userId:'u_priya',ids:[a,b]});
    for(const id of ['u_sofia','outside']){
      await expect(api.updateRoles(5,{kind:'add',id:a,users:['u_lea',id]})).rejects.toMatchObject(forbidden);
      await expect(api.updateRoles(5,{kind:'remove',id:a,users:[userId,id]})).rejects.toMatchObject(forbidden);
      await expect(api.updateRoles(5,{kind:'set',ids:[a],userId:id})).rejects.toMatchObject(forbidden);
    }
    await expect(api.updateRoles(5,{kind:'set',userId,ids:[a,'foreign']})).rejects.toMatchObject({code:'not_found'});
    as('org_admin');
    expect((await api.roleCatalog()).assignments).toHaveLength(4);
    await expect(api.updateRoles(5,{kind:'set',ids:[a],userId:'u_alex'})).rejects.toMatchObject(forbidden);
    as('owner');
    await api.updateEmployee(UserId('u_priya'),{role:'owner'});
    expect((await api.roleCatalog()).version).toBe(6);
    await expect(api.updateRoles(6,{kind:'set',ids:[a],userId:'u_priya'})).rejects.toMatchObject(forbidden);
    await api.offboardEmployee(UserId(userId));
    expect(await api.roleCatalog()).toMatchObject({version:7,assignments:[]});
    await expect(api.updateRoles(7,{kind:'add',id:a,users:[userId]})).rejects.toMatchObject(forbidden);
    await api.updateRoles(7,{kind:'delete',id:b});
  });
});
