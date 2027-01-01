-- Pending. Keep the original links, RLS, private tables and membership-based authority.
alter table app.access_assignments
  drop constraint access_assignments_pkey,
  drop constraint access_assignments_membership_id_fkey,
  add primary key (membership_id,profile_id),
  add foreign key (org,membership_id) references public.memberships(organization_id,id) on delete cascade;

-- The existing suspension, deletion and owner promotion triggers call this once per member.
create or replace function app.drop_access_assignment() returns trigger
language plpgsql security definer set search_path='' as $$
declare tenant uuid; member_id uuid;
begin
  if tg_table_name='memberships' then
    tenant:=old.organization_id;
    member_id:=old.id;
  else
    if not exists(select from public.roles where id=new.role_id and key='owner' and organization_id is null)
      then return null; end if;
    member_id:=new.membership_id;
    select organization_id into tenant from public.memberships where id=member_id;
  end if;
  delete from app.access_assignments where org=tenant and membership_id=member_id;
  if found then update app.access_profile_versions set revision=revision+1 where org=tenant; end if;
  return null;
end $$;

-- member_profile still supplies individual grants to has_permission and checks each
-- invitation issuer restriction. All denials must be applied to the union of grants.
create function app.profile_denials(p_org uuid,p_member uuid) returns text[]
language sql stable set search_path='' as $$
  select array(select distinct op from app.member_profile(p_org,p_member) p
    cross join lateral unnest(p.blocked) op order by op)
$$;
revoke all on function app.profile_denials(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function app.profile_allowed(p_org uuid,p_action text) returns boolean
language sql stable security definer set search_path='' as $$
  with me as materialized (
    select app.profile_denials(p_org,m.id) denied from app.active_membership(p_org) m
  )
  select exists(select from me where p_action is not null and not p_action=any(denied)
    and (p_action<>'crm.manage' or (not 'crm.view'=any(denied) and not array['crm.create','crm.edit'] <@ denied)))
$$;

-- Sales-plan eligibility checks another member, so it cannot use the caller's
-- has_permission result. An explicit view denial also wins over direct grants.
create or replace function app.sales_reader(tenant uuid,person uuid) returns boolean
language sql stable set search_path='' as $$
 select exists(select from public.memberships m
   where m.user_id=person and m.organization_id=tenant and m.status='active'
    and not 'crm.view'=any(app.profile_denials(tenant,m.id))
    and (exists(select from app.member_profile(tenant,m.id) p where p.sales in ('view','edit'))
      or exists(select from app.workspace_limits l where l.org=tenant and l.scope='employee'
          and l.target=person::text and l.sales in ('view','edit'))
      or exists(select from public.membership_roles mr join public.role_grants g on g.role_id=mr.role_id
          where mr.membership_id=m.id and g.permission='crm.view' and g.scope='organization')
      or exists(select from public.delegations d where d.membership_id=m.id and d.permission='crm.view'
          and d.scope='organization' and now()>=d.starts_at and now()<d.expires_at)))
$$;

-- Preserve the single identity object (including its 64 UTF-16 unit label).
-- The full set of names and links stays in the settings-only catalog.
create or replace function public.organization_identity(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  tenant uuid:=p_organization_id;
  member_id uuid;
  title text;
  n int;
  limits text[];
  denied text[];
  extra boolean;
begin
  select id into member_id from app.active_membership(tenant);
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  select count(*),string_agg(p.name,' · ' order by p.id),bool_or(p.sales in ('view','edit'))
    into n,title,extra from app.member_profile(tenant,member_id) p;
  denied:=app.workspace_denials(tenant);
  if n>0 then
    if length(regexp_replace(title,U&'[^\0001-\ffff]','xx','g'))>64 then title:='× '||n; end if;
    limits:=app.profile_denials(tenant,member_id);
    denied:=array(select distinct op from unnest(denied||limits) op where op in
      ('work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage')
      union select 'crm.manage' where 'crm.view'=any(limits) or array['crm.create','crm.edit'] <@ limits);
  end if;
  return (select jsonb_strip_nulls(jsonb_build_object(
    'sales',case when (extra or l.sales in ('view','edit')) and app.has_permission(tenant,'crm.view') then
      case when app.has_permission(tenant,'crm.manage') then 'edit' else 'view' end end,
    'name',o.name,'logo',coalesce(c.profile->>'logo',''),'color',coalesce(c.profile->>'color','navy'),
    'blocked',denied,'limits',limits,'profileName',title))
    from public.organizations o
    left join app.workspace_config c on c.org=o.id
    left join app.workspace_limits l on l.org=o.id and l.scope='employee' and l.target=auth.uid()::text
    where o.id=tenant);
end $$;

-- A client may still have rows rendered after a sales add-on was revoked.
create or replace function public.authorize_table_export(p_organization_id uuid,p_area text,p_format text,p_count integer) returns void
language plpgsql security definer set search_path='' as $$
begin
  if coalesce(p_area,'') not in ('people','time','work','sales','approvals','payroll','reports')
    or coalesce(p_format,'') not in ('xlsx','pdf','csv') or coalesce(p_count,0) not between 1 and 50000
    then raise exception 'invalid export' using errcode='22023'; end if;
  if not app.profile_allowed(p_organization_id,p_area||'.export')
    or (p_area='sales' and not app.has_permission(p_organization_id,'crm.view'))
    then raise exception 'forbidden' using errcode='42501'; end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(p_organization_id,auth.uid(),'table.export','export',p_area,jsonb_build_object('format',p_format,'rows',p_count));
end $$;

-- assign retains the original replace / clear behavior. add and remove apply
-- one link per selected employee. set atomically edits one employee's entire set.
create or replace function public.save_access_profiles(p_organization_id uuid,p_version int,p_change jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  tenant uuid:=p_organization_id;
  verb text:=p_change->>'kind';
  item jsonb:=p_change->'profile';
  fields text[];
  pid uuid;
  current_rev int;
  ids uuid[];
  members uuid[];
  chosen uuid[];
  limits text[];
  title text;
begin
  if not app.has_role(tenant,auth.uid(),array['owner']) or not app.has_permission(tenant,'org.manage')
    then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(tenant);
  if not app.has_role(tenant,auth.uid(),array['owner']) or not app.has_permission(tenant,'org.manage')
    then raise exception 'forbidden' using errcode='42501'; end if;
  insert into app.access_profile_versions(org) values(tenant) on conflict do nothing;
  select revision into current_rev from app.access_profile_versions where org=tenant for update;
  if current_rev is distinct from p_version then raise exception 'role list changed' using errcode='40001'; end if;

  fields:=case
    when verb='save' then array['kind','id','profile']
    when verb='delete' then array['kind','id']
    when verb in ('assign','add','remove') then array['kind','id','users']
    when verb='set' then array['kind','userId','ids'] end;
  if fields is null or jsonb_typeof(p_change) is distinct from 'object' or octet_length(p_change::text)>24000
    or not p_change ?& fields or p_change-fields<>'{}'
    then raise exception 'invalid role change' using errcode='22023'; end if;
  pid:=(p_change->>'id')::uuid;
  if (pid is null and verb in ('add','remove','delete'))
    or (pid is not null and not exists(select from app.access_profiles where org=tenant and id=pid))
    then raise exception 'unknown role' using errcode='22023'; end if;
  if verb='save' then
    title:=btrim(item->>'name');
    if jsonb_typeof(item) is distinct from 'object' or item-array['name','sales','blocked']<>'{}' or
       jsonb_typeof(item->'name') is distinct from 'string' or length(title) not between 2 and 64 or
       length(regexp_replace(title,U&'[^\0001-\ffff]','xx','g'))>64 or
       title ~ '[[:cntrl:]]' or exists(select from public.roles r where r.organization_id is null
         and r.key=regexp_replace(lower(title),'[[:space:]]+','_','g')) or
       jsonb_typeof(item->'blocked') is distinct from 'array' or
       coalesce(item->>'sales','') not in ('inherit','view','edit')
    then raise exception 'invalid role' using errcode='22023'; end if;
    limits:=array(select distinct jsonb_array_elements_text(item->'blocked'));
    if cardinality(limits)<>jsonb_array_length(item->'blocked') then raise exception 'duplicate permission' using errcode='22023'; end if;
    -- Keep the original closed allowlist in the table check constraint.
    if pid is null then
      insert into app.access_profiles(org,name,sales,blocked) values(tenant,title,item->>'sales',limits) returning id into pid;
    else
      update app.access_profiles set name=title,sales=item->>'sales',blocked=limits where org=tenant and id=pid;
    end if;
  elsif verb='delete' then
    if exists(select from app.access_assignments where org=tenant and profile_id=pid) then
      raise exception 'unassign this role first' using errcode='23503'; end if;
    delete from app.access_profiles where org=tenant and id=pid;
  else
    if verb='set' then
      if jsonb_typeof(p_change->'ids') is distinct from 'array' or jsonb_array_length(p_change->'ids')>250
        or jsonb_typeof(p_change->'userId') is distinct from 'string'
        then raise exception 'invalid role selection' using errcode='22023'; end if;
      ids:=array[(p_change->>'userId')::uuid];
      chosen:=array(select value::uuid from jsonb_array_elements_text(p_change->'ids'));
      if (select count(*) from app.access_profiles where org=tenant and id=any(chosen))<>cardinality(chosen)
        then raise exception 'invalid role selection' using errcode='22023'; end if;
    else
      if jsonb_typeof(p_change->'users') is distinct from 'array' or jsonb_array_length(p_change->'users') not between 1 and 250
        then raise exception 'invalid employee selection' using errcode='22023'; end if;
      ids:=array(select value::uuid from jsonb_array_elements_text(p_change->'users'));
      if (select count(distinct u) from unnest(ids) u)<>cardinality(ids)
        then raise exception 'invalid employee selection' using errcode='22023'; end if;
      chosen:=case when pid is null then '{}'::uuid[] else array[pid] end;
    end if;

    members:=array(select m.id from public.memberships m where m.organization_id=tenant and m.status='active'
      and m.user_id=any(ids) and m.user_id<>auth.uid() and not app.has_role(tenant,m.user_id,array['owner'])
      order by m.id for update);
    if cardinality(members)<>cardinality(ids) then raise exception 'ineligible employee' using errcode='42501'; end if;
    if verb='add' then
      if exists(select from app.access_assignments where org=tenant and membership_id=any(members) and profile_id=pid)
        then raise exception 'role already assigned' using errcode='40001'; end if;
      if exists(select from app.access_assignments where org=tenant and membership_id=any(members)
          group by membership_id having count(*)>=250)
        then raise exception 'too many roles' using errcode='22023'; end if;
    elsif verb='remove' then
      if (select count(*) from app.access_assignments where org=tenant and membership_id=any(members) and profile_id=pid)
        <>cardinality(members) then raise exception 'role no longer assigned' using errcode='40001'; end if;
      delete from app.access_assignments where org=tenant and membership_id=any(members) and profile_id=pid;
    else
      delete from app.access_assignments where org=tenant and membership_id=any(members);
    end if;
    if verb<>'remove' then
      insert into app.access_assignments(org,profile_id,membership_id)
        select tenant,p,m from unnest(chosen) p cross join unnest(members) m;
    end if;
  end if;
  update app.access_profile_versions set revision=revision+1 where org=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'access.'||verb,'access_profile',coalesce(pid,tenant)::text,
      jsonb_strip_nulls(jsonb_build_object('revision',current_rev+1,'limits',limits,'sales',item->>'sales',
        'members',members,'profiles',chosen)));
  return public.access_profiles(tenant);
end $$;
