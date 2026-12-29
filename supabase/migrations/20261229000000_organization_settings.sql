-- Private tenant configuration. Only the brand and caller's own limits are member-visible.
create table app.workspace_config (
  org uuid primary key references public.organizations(id) on delete cascade,
  version integer not null default 0,
  profile jsonb not null default '{"legalName":"","industry":"","phone":"","email":"","website":"","address":"","logo":"","color":"navy"}'
);
create table app.workspace_limits (
  org uuid not null references public.organizations(id) on delete cascade,
  scope text not null check (scope in ('organization','role','department','employee')),
  target text not null,
  sales text check (sales is null or (scope='employee' and sales in ('view','edit'))),
  blocked text[] not null check (blocked <@ array['work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage']),
  primary key (org,scope,target)
);
revoke all on app.workspace_config, app.workspace_limits from public, anon, authenticated, service_role;
alter table app.workspace_config enable row level security;
alter table app.workspace_limits enable row level security;

create function app.workspace_denials(p_org uuid) returns text[]
language sql stable security definer set search_path='' as $$
  select array(select distinct unnest(l.blocked) from app.active_membership(p_org) m
    join app.workspace_limits l on l.org=m.organization_id and (
      (l.scope='organization' and l.target='all') or
      (l.scope='department' and l.target=m.department_id::text) or
      (l.scope='employee' and l.target=m.user_id::text) or
      (l.scope='role' and exists(select from public.membership_roles mr
        join public.roles r on r.id=mr.role_id and r.organization_id is null
        where mr.membership_id=m.id and r.key=l.target))
    ))
$$;
revoke all on function app.workspace_denials(uuid) from public,anon,authenticated,service_role;

-- A departed employee must never regain an old add-on after reactivation.
create function app.expire_workspace_access() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from app.workspace_limits where org=old.organization_id and scope='employee' and target=old.user_id::text;
  return null;
end $$;
revoke all on function app.expire_workspace_access() from public,anon,authenticated,service_role;
create trigger expire_workspace_access after update of status on public.memberships
  for each row when (old.status='active' and new.status<>'active') execute function app.expire_workspace_access();
create trigger remove_workspace_access after delete on public.memberships
  for each row execute function app.expire_workspace_access();

-- Preserve the existing role, delegation, relationship and tenant checks.
create or replace function app.has_permission(p_org uuid,p_permission text,p_subject uuid default null)
returns boolean language sql stable security definer set search_path='' as $$
  with me as (select * from app.active_membership(p_org)),
       grants as (
         select g.scope from public.membership_roles mr
         join public.role_grants g on g.role_id = mr.role_id
         where mr.membership_id = (select id from me) and g.permission = p_permission
         union all
         select d.scope from public.delegations d
         where d.membership_id = (select id from me) and d.permission = p_permission
           and now() >= d.starts_at and now() < d.expires_at
         union all
         select 'organization'::public.access_scope from app.workspace_limits l
           where l.org=p_org and l.scope='employee' and l.target=auth.uid()::text and
             ((p_permission='crm.view' and l.sales in ('view','edit')) or
              (p_permission='crm.manage' and l.sales='edit'))
       )
  select exists (select 1 from me)
    and exists (select 1 from grants where scope >= app.relation_scope(p_org,p_subject))
    and case when p_permission in ('work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage')
      then not (p_permission = any(app.workspace_denials(p_org))) else true end
$$;

create function public.organization_identity(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  return (select jsonb_strip_nulls(jsonb_build_object('sales',(select l.sales from app.workspace_limits l where l.org=o.id and l.scope='employee' and l.target=auth.uid()::text),'name',o.name,'logo',coalesce(c.profile->>'logo',''),
    'color',coalesce(c.profile->>'color','navy'),'blocked',app.workspace_denials(o.id)))
    from public.organizations o left join app.workspace_config c on c.org=o.id where o.id=p_organization_id);
end $$;

create function public.organization_settings(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare tenant uuid := p_organization_id;
begin
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  return (select jsonb_build_object('version',coalesce(c.version,0),
    'profile',coalesce(c.profile,'{"legalName":"","industry":"","phone":"","email":"","website":"","address":"","logo":"","color":"navy"}'::jsonb)
      || jsonb_build_object('name',o.name),
    'departments',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'name',d.name) order by d.name)
      from public.departments d where d.organization_id=tenant),'[]'::jsonb),
    'rules',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('scope',l.scope,'id',l.target,'blocked',l.blocked,'sales',l.sales)) order by l.scope,l.target)
      from app.workspace_limits l where l.org=tenant),'[]'::jsonb))
    from public.organizations o left join app.workspace_config c on c.org=o.id where o.id=tenant);
end $$;

create function public.save_organization_settings(p_organization_id uuid,p_version integer,p_change jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  tenant uuid:=p_organization_id;
  section text:=p_change->>'kind';
  incoming jsonb:=p_change->'profile';
  rule jsonb:=p_change->'rule';
  scope_key text:=rule->>'scope';
  target_id text:=rule->>'id';
  limits text[];
  sales_access text:=rule->>'sales';
  current_version integer;
  title text;
  dept uuid;
  details jsonb;
begin
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  if jsonb_typeof(p_change) is distinct from 'object' or octet_length(p_change::text)>145000 then
    raise exception 'invalid settings' using errcode='22023';
  end if;
  perform 1 from public.organizations where id=tenant for update;
  insert into app.workspace_config(org) values(tenant) on conflict do nothing;
  select version into current_version from app.workspace_config where org=tenant for update;
  if p_version is distinct from current_version then raise exception 'settings changed' using errcode='40001'; end if;
  details:=jsonb_build_object('version',current_version+1);

  if section='profile' then
    if jsonb_typeof(incoming) is distinct from 'object' or not incoming ?& array['name','legalName','industry','email','phone','website','address','logo','color']
      or exists(select from jsonb_each(incoming) e where jsonb_typeof(e.value)<>'string' or e.value#>>'{}' ~ '[[:cntrl:]]'
        or length(e.value#>>'{}') > case e.key when 'name' then 96 when 'legalName' then 150 when 'industry' then 80
          when 'email' then 150 when 'phone' then 40 when 'website' then 180 when 'address' then 240
          when 'logo' then 135000 when 'color' then 10 else -1 end)
      or length(btrim(incoming->>'name'))<2 or incoming->>'color' not in ('navy','teal','plum','forest','slate')
      or incoming->>'email' !~ '^($|[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+)$'
      or incoming->>'website' !~ '^($|https://[^/[:space:]@?#]+(/[^[:space:]]*)?)$'
      or incoming->>'logo' !~ '^($|data:image/(png;base64,iVBORw0KGgo|jpeg;base64,/9j/)[A-Za-z0-9+/]+={0,2})$'
    then raise exception 'invalid profile' using errcode='22023'; end if;
    update public.organizations set name=btrim(incoming->>'name') where id=tenant;
    update app.workspace_config set profile=incoming-'name' where org=tenant;
  elsif section='department' then
    title:=btrim(p_change->>'name');
    if jsonb_typeof(p_change->'name') is distinct from 'string' or length(title) not between 2 and 96
       or title ~ '[[:cntrl:]]' or not p_change ? 'id' then raise exception 'invalid department' using errcode='22023'; end if;
    dept:=(p_change->>'id')::uuid;
    if exists(select from public.departments d where d.organization_id=tenant and d.id is distinct from dept
       and lower(btrim(d.name))=lower(title)) then raise exception 'duplicate department' using errcode='23505'; end if;
    if dept is null then
      insert into public.departments(organization_id,name) values(tenant,title) returning id into dept;
    else
      update public.departments set name=title where organization_id=tenant and id=dept;
      if not found then raise exception 'invalid department' using errcode='22023'; end if;
    end if;
    details:=details||jsonb_build_object('department',dept);
  elsif section='access' then
    if not app.has_permission(tenant,'org.manage') then raise exception 'forbidden' using errcode='42501'; end if;
    if jsonb_typeof(rule->'blocked') is distinct from 'array' or
      not coalesce(case scope_key
        when 'organization' then target_id='all'
        when 'role' then exists(select from public.roles where organization_id is null and key=target_id)
        when 'department' then exists(select from public.departments where organization_id=tenant and id::text=target_id)
        when 'employee' then exists(select from public.memberships where organization_id=tenant and user_id::text=target_id and status='active')
        else false end,false)
    then raise exception 'invalid access target' using errcode='22023'; end if;
    if sales_access is not null and (scope_key<>'employee' or sales_access not in ('view','edit')) then
      raise exception 'invalid extra access' using errcode='22023';
    end if;
    if scope_key='employee' then
      perform 1 from public.memberships where organization_id=tenant and user_id::text=target_id and status='active' for update;
      if not found then raise exception 'invalid access target' using errcode='22023'; end if;
    end if;
    limits:=array(select distinct jsonb_array_elements_text(rule->'blocked'));
    if cardinality(limits)<>jsonb_array_length(rule->'blocked') or array_position(limits,null) is not null
      or not limits <@ array['work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage']
    then raise exception 'invalid access controls' using errcode='22023'; end if;
    delete from app.workspace_limits where org=tenant and scope=scope_key and target=target_id;
    if cardinality(limits)>0 or sales_access is not null then
      insert into app.workspace_limits(org,scope,target,blocked,sales) values(tenant,scope_key,target_id,limits,sales_access);
    end if;
    details:=details||jsonb_build_object('scope',scope_key,'target',target_id,'blocked',limits,'sales',sales_access);
  else
    raise exception 'invalid settings action' using errcode='22023';
  end if;
  update app.workspace_config set version=current_version+1 where org=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'organization.'||section,'organization',tenant::text,details);
  return public.organization_settings(tenant);
end $$;
revoke all on function public.organization_identity(uuid),public.organization_settings(uuid),
  public.save_organization_settings(uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.organization_identity(uuid),public.organization_settings(uuid),
  public.save_organization_settings(uuid,integer,jsonb) to authenticated;
