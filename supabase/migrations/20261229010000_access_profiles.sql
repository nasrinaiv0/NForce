-- Named access profiles supplement the worker's fixed reporting role.
-- No profile can grant payroll, administration, private fields or approval authority.
create table app.access_profile_versions (
  org uuid primary key references public.organizations on delete cascade,
  revision int not null default 0
);
create table app.access_profiles (
  org uuid not null references public.organizations on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check (name=btrim(name) and length(name) between 2 and 64 and name !~ '[[:cntrl:]]'),
  sales text not null check (sales in ('inherit','view','edit')),
  blocked text[] not null check(blocked <@ array[
    'people.view.sensitive','people.create','people.manage','people.offboard','people.export',
    'work.create','work.assign','work.edit','work.export','schedule.manage','time.export','timeoff.request',
    'crm.view','crm.create','crm.edit','sales.export','reports.export','approvals.export','payroll.export'
  ] and array_position(blocked,null) is null),
  primary key(org,id)
);
create unique index profile_name_by_tenant on app.access_profiles(org,lower(name));
create table app.access_assignments (
  org uuid not null, profile_id uuid not null, membership_id uuid primary key references public.memberships(id) on delete cascade,
  foreign key(org,profile_id) references app.access_profiles(org,id)
);
create index profile_staff_by_tenant on app.access_assignments(org,profile_id);
revoke all on app.access_profiles,app.access_assignments,app.access_profile_versions from public,anon,authenticated,service_role;
alter table app.access_profiles enable row level security;
alter table app.access_assignments enable row level security;
alter table app.access_profile_versions enable row level security;

create function app.drop_access_assignment() returns trigger
language plpgsql security definer set search_path='' as $$
declare org_id uuid; member_id uuid;
begin
  if tg_table_name='memberships' then member_id:=old.id;
  else
    if not exists(select from public.roles r where r.id=new.role_id and r.key='owner' and r.organization_id is null) then return null; end if;
    member_id:=new.membership_id;
  end if;
  delete from app.access_assignments where membership_id=member_id returning org into org_id;
  if found then update app.access_profile_versions set revision=revision+1 where org=org_id; end if;
  return null;
end $$;
create trigger expire_custom_profile after update of status on public.memberships
  for each row when (new.status<>'active') execute function app.drop_access_assignment();
create trigger remove_profile_before_delete before delete on public.memberships
  for each row execute function app.drop_access_assignment();
create trigger remove_owner_profile after insert or update on public.membership_roles
  for each row execute function app.drop_access_assignment();
revoke all on function app.drop_access_assignment() from public,anon,authenticated,service_role;

create function app.member_profile(p_org uuid,p_member uuid) returns setof app.access_profiles
language sql stable security definer set search_path='' as $$
 select p.* from app.access_assignments a join app.access_profiles p on p.org=a.org and p.id=a.profile_id
   join public.memberships m on m.id=a.membership_id and m.organization_id=a.org and m.status='active'
   where a.org=p_org and a.membership_id=p_member
$$;
create function app.profile_allowed(p_org uuid,p_action text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from app.active_membership(p_org) m
    left join lateral app.member_profile(p_org,m.id) p on true
    where not (p_action=any(coalesce(p.blocked,'{}')))
      and (p_action<>'crm.manage' or (not ('crm.view'=any(coalesce(p.blocked,'{}')))
        and not (array['crm.create','crm.edit'] <@ coalesce(p.blocked,'{}')))))
$$;
revoke all on function app.member_profile(uuid,uuid),app.profile_allowed(uuid,text) from public,anon,authenticated,service_role;

-- Replace in place so all existing RLS policies still reference this function.
create or replace function app.has_permission(p_org uuid,p_permission text,p_subject uuid default null)
returns boolean language sql stable security definer set search_path='' as $$
  with me as (select * from app.active_membership(p_org)),
       grants as (
         select g.scope from public.membership_roles mr join public.role_grants g on g.role_id=mr.role_id
         where mr.membership_id=(select id from me) and g.permission=p_permission
         union all
         select d.scope from public.delegations d
         where d.membership_id=(select id from me) and d.permission=p_permission
           and now()>=d.starts_at and now()<d.expires_at
         union all
         select 'organization'::public.access_scope from app.workspace_limits l
           where l.org=p_org and l.scope='employee' and l.target=auth.uid()::text and
             ((p_permission='crm.view' and l.sales in ('view','edit')) or
              (p_permission='crm.manage' and l.sales='edit'))
         union all
         select 'organization'::public.access_scope from app.member_profile(p_org,(select id from me)) p
           where (p_permission='crm.view' and p.sales in ('view','edit')) or (p_permission='crm.manage' and p.sales='edit')
       )
  select exists (select 1 from me)
    and exists(select 1 from grants where scope>=app.relation_scope(p_org,p_subject))
    and case when p_permission in ('work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage')
      then not (p_permission=any(app.workspace_denials(p_org))) else true end
    and case when p_permission in ('work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage',
        'people.view.sensitive','timeoff.request','crm.view','payroll.export')
      then app.profile_allowed(p_org,p_permission) else true end
$$;

create or replace function public.organization_identity(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  return (select jsonb_strip_nulls(jsonb_build_object(
    'sales',case when 'crm.view'=any(p.blocked) then null
      when p.sales='edit' or l.sales='edit' then 'edit' when p.sales='view' or l.sales='view' then 'view' end,
    'name',o.name,'logo',coalesce(c.profile->>'logo',''),'color',coalesce(c.profile->>'color','navy'),
    'blocked',app.workspace_denials(o.id),'limits',p.blocked,'profileName',p.name))
    from public.organizations o join app.active_membership(p_organization_id) m on m.organization_id=o.id
    left join app.workspace_config c on c.org=o.id
    left join app.workspace_limits l on l.org=o.id and l.scope='employee' and l.target=auth.uid()::text
    left join lateral app.member_profile(o.id,m.id) p on true
    where o.id=p_organization_id);
end $$;

-- Check fine-grained create/edit permissions even for earlier RPCs and bulk writes.
create function app.check_profile_write() returns trigger language plpgsql security definer set search_path='' as $$
declare action text;
begin
  if auth.uid() is null then return new; end if;
  if tg_table_name='memberships' then
    if new.user_id=auth.uid() then return new; end if; -- initial owner or accepted invitation
    action:='people.create';
  elsif tg_table_name='crm_deals' then
    action:=case when tg_op='INSERT' then 'crm.create' else 'crm.edit' end;
  elsif tg_table_name='work_items' then
    action:='work.edit';
  end if;
  if exists(select from app.active_membership(new.organization_id))
    and not app.profile_allowed(new.organization_id,action) then raise exception 'forbidden' using errcode='42501'; end if;
  return new;
end $$;
revoke all on function app.check_profile_write() from public,anon,authenticated,service_role;
create trigger profiles_hire before insert on public.memberships for each row execute function app.check_profile_write();
create trigger profiles_sales before insert or update on public.crm_deals for each row execute function app.check_profile_write();
create trigger profiles_work before update of status on public.work_items for each row execute function app.check_profile_write();

-- Evaluate the invitation issuer, including if access changed after issuance.
create or replace function app.can_issue_employee_invitation(p_org uuid,p_issuer uuid,p_role uuid)
returns boolean language sql stable set search_path='' as $$
  with grants as (
    select g.permission,g.scope from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id
      join public.role_grants g on g.role_id=mr.role_id
      where m.organization_id=p_org and m.id=p_issuer and m.status='active'
  )
  select exists(select from grants where permission='people.manage' and scope='organization')
    and not exists(select from app.member_profile(p_org,p_issuer) p
      where p.blocked && array['people.create','people.manage'] or exists(
        select from public.role_grants r where r.role_id=p_role and r.permission=any(p.blocked)))
    and not exists(select from public.memberships m join app.workspace_limits l on l.org=m.organization_id
        and ((l.scope='employee' and l.target=m.user_id::text) or (l.scope='department' and l.target=m.department_id::text)
          or (l.scope='organization' and l.target='all') or (l.scope='role' and exists(
            select from public.membership_roles mr join public.roles r on mr.role_id=r.id
            where mr.membership_id=m.id and r.organization_id is null and r.key=l.target)))
        where m.id=p_issuer and 'people.manage'=any(l.blocked))
    and exists(select from public.roles where id=p_role and organization_id is null)
    and not exists(select from public.role_grants r where r.role_id=p_role
      and not exists(select from grants g where g.permission=r.permission and g.scope>=r.scope))
$$;

create function public.access_profiles(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare tenant uuid:=p_organization_id;
begin
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  return jsonb_build_object(
    'version',coalesce((select revision from app.access_profile_versions where org=tenant),0),
    'profiles',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'blocked',blocked,'sales',sales) order by name)
      from app.access_profiles where org=tenant),'[]'::jsonb),
    'assignments',coalesce((select jsonb_agg(jsonb_build_object('id',a.profile_id,'userId',m.user_id) order by m.user_id)
      from app.access_assignments a join public.memberships m on m.id=a.membership_id and m.organization_id=tenant and m.status='active'
      where a.org=tenant),'[]'::jsonb));
end $$;

create function public.save_access_profiles(p_organization_id uuid,p_version int,p_change jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; verb text:=p_change->>'kind'; item jsonb:=p_change->'profile';
  pid uuid; current_rev int; ids uuid[]; members uuid[]; limits text[]; title text;
begin
  if not app.has_permission(tenant,'org.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(tenant);
  if not app.has_permission(tenant,'org.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  insert into app.access_profile_versions(org) values(tenant) on conflict do nothing;
  select revision into current_rev from app.access_profile_versions where org=tenant for update;
  if current_rev is distinct from p_version then raise exception 'role list changed' using errcode='40001'; end if;
  if jsonb_typeof(p_change) is distinct from 'object' or not p_change ? 'id' or octet_length(p_change::text)>24000
    then raise exception 'invalid input' using errcode='22023'; end if;
  pid:=(p_change->>'id')::uuid;
  if pid is not null and not exists(select from app.access_profiles where org=tenant and id=pid)
    then raise exception 'unknown role' using errcode='22023'; end if;
  if verb='save' then
    title:=btrim(item->>'name');
    if jsonb_typeof(item) is distinct from 'object' or item-array['name','sales','blocked']<>'{}' or
       jsonb_typeof(item->'name') is distinct from 'string' or length(title) not between 2 and 64 or
       title ~ '[[:cntrl:]]' or exists(select from public.roles r where r.organization_id is null
         and r.key=regexp_replace(lower(title),'[[:space:]]+','_','g')) or
       jsonb_typeof(item->'blocked') is distinct from 'array' or
       coalesce(item->>'sales','') not in ('inherit','view','edit')
    then raise exception 'invalid role' using errcode='22023'; end if;
    limits:=array(select distinct jsonb_array_elements_text(item->'blocked'));
    if cardinality(limits)<>jsonb_array_length(item->'blocked') then raise exception 'duplicate permission' using errcode='22023'; end if;
    if pid is null then
      insert into app.access_profiles(org,name,sales,blocked) values(tenant,title,item->>'sales',limits) returning id into pid;
    else
      update app.access_profiles set name=title,sales=item->>'sales',blocked=limits where org=tenant and id=pid;
    end if;
  elsif verb='assign' then
    if jsonb_typeof(p_change->'users') is distinct from 'array' or jsonb_array_length(p_change->'users') not between 1 and 250 then
      raise exception 'invalid employee selection' using errcode='22023'; end if;
    ids:=array(select value::uuid from jsonb_array_elements_text(p_change->'users'));
    members:=array(select m.id from public.memberships m where m.organization_id=tenant and m.status='active'
      and m.user_id=any(ids) and m.user_id<>auth.uid() and not exists(select from public.membership_roles mr
        join public.roles r on mr.role_id=r.id where mr.membership_id=m.id and r.key='owner' and r.organization_id is null)
      order by m.id for update);
    if cardinality(members)<>cardinality(ids) then raise exception 'ineligible employee' using errcode='42501'; end if;
    delete from app.access_assignments where org=tenant and membership_id=any(members);
    if pid is not null then
      insert into app.access_assignments(org,profile_id,membership_id) select tenant,pid,u from unnest(members) u;
    end if;
  elsif verb='delete' and pid is not null then
    if exists(select from app.access_assignments where org=tenant and profile_id=pid) then
      raise exception 'unassign this role first' using errcode='23503'; end if;
    delete from app.access_profiles where org=tenant and id=pid;
  else raise exception 'invalid role change' using errcode='22023';
  end if;
  update app.access_profile_versions set revision=revision+1 where org=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'access.'||verb,'access_profile',coalesce(pid,tenant)::text,
      jsonb_strip_nulls(jsonb_build_object('revision',current_rev+1,'limits',limits,'sales',item->>'sales','members',members)));
  return public.access_profiles(tenant);
end $$;

-- Logs the permission check, not an assertion that the browser wrote a file.
-- Export always uses the same filtered data already authorized by the source RPC.
create function public.authorize_table_export(p_organization_id uuid,p_area text,p_format text,p_count integer) returns void
language plpgsql security definer set search_path='' as $$
begin
  if coalesce(p_area,'') not in ('people','time','work','sales','approvals','payroll','reports')
    or coalesce(p_format,'') not in ('xlsx','pdf','csv') or coalesce(p_count,0) not between 1 and 50000
    then raise exception 'invalid export' using errcode='22023'; end if;
  if not app.profile_allowed(p_organization_id,p_area||'.export') then raise exception 'forbidden' using errcode='42501'; end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(p_organization_id,auth.uid(),'table.export','export',p_area,jsonb_build_object('format',p_format,'rows',p_count));
end $$;
revoke all on function public.access_profiles(uuid),public.save_access_profiles(uuid,int,jsonb),
  public.authorize_table_export(uuid,text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.access_profiles(uuid),public.save_access_profiles(uuid,int,jsonb),
  public.authorize_table_export(uuid,text,text,integer) to authenticated;
