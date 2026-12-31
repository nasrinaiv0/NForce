-- Personal table views and department dashboard defaults. Never use presentation
-- preferences to authorize a data read. Storage is private to a membership.
create table app.employee_views(
  org uuid not null, member uuid not null, page text not null check(page~'^[a-zA-Z0-9_-]{1,96}$'),
  revision int not null default 1, payload jsonb not null,
  primary key(org,member,page),foreign key(org,member) references public.memberships(organization_id,id) on delete cascade
);
create table app.department_dashboards(
  org uuid not null references public.organizations(id) on delete cascade, department uuid not null references public.departments(id) on delete cascade,
  layout jsonb not null,primary key(org,department)
);
create table app.dashboard_versions(org uuid primary key references public.organizations(id) on delete cascade,revision int not null default 0);
alter table app.employee_views enable row level security;
alter table app.department_dashboards enable row level security;
alter table app.dashboard_versions enable row level security;
revoke all on app.employee_views,app.department_dashboards,app.dashboard_versions from public,anon,authenticated,service_role;
create function app.clear_staff_views() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from app.employee_views where org=old.organization_id and member=old.id;
 return null;
end $$;
revoke all on function app.clear_staff_views() from public,anon,authenticated,service_role;
create trigger clear_expired_views after update of status on public.memberships for each row
 when (new.status<>'active') execute function app.clear_staff_views();

create function public.my_workspace_views(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare m public.memberships;
begin
  select * into m from app.active_membership(p_organization_id);
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  return jsonb_build_object(
    'pages',coalesce((select jsonb_object_agg(page,jsonb_build_object('version',revision,'value',payload))
     from app.employee_views where org=p_organization_id and member=m.id),'{}'),
    'defaults',(select layout from app.department_dashboards where org=p_organization_id and department=m.department_id));
end $$;

create function public.save_workspace_view(p_organization_id uuid,p_page text,p_version int,p_value jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare m uuid; rev int;
begin
 select id into m from public.memberships where organization_id=p_organization_id and user_id=auth.uid() and status='active' for update;
 if not found or not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
 if jsonb_typeof(p_value) is distinct from 'object' or octet_length(p_value::text)>80000
    or jsonb_typeof(p_value->'active') is distinct from 'object' or jsonb_typeof(p_value->'presets') is distinct from 'array'
    or p_value-array['active','presets']<>'{}' or jsonb_array_length(p_value->'presets')>10
    or exists(select from jsonb_array_elements(p_value->'presets') p where jsonb_typeof(p->'value') is distinct from 'object'
      or jsonb_typeof(p->'name') is distinct from 'string' or length(btrim(p->>'name')) not between 1 and 40)
   then raise exception 'invalid preferences' using errcode='22023'; end if;
 select revision into rev from app.employee_views where org=p_organization_id and member=m and page=p_page;
 if p_version is distinct from coalesce(rev,0) then raise exception 'view changed' using errcode='40001'; end if;
 if rev is null and (select count(*) from app.employee_views where org=p_organization_id and member=m)>=120
   then raise exception 'too many pages' using errcode='22023'; end if;
 insert into app.employee_views(org,member,page,payload) values(p_organization_id,m,p_page,p_value)
   on conflict(org,member,page) do update set revision=app.employee_views.revision+1,payload=excluded.payload returning revision into rev;
 return rev;
end $$;

create function public.department_dashboards(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not app.has_permission(p_organization_id,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
 return jsonb_build_object('version',coalesce((select revision from app.dashboard_versions where org=p_organization_id),0),
 'rows',coalesce((select jsonb_agg(jsonb_build_object('id',department,'layout',layout) order by department)
   from app.department_dashboards where org=p_organization_id),'[]'::jsonb));
end $$;
create function public.set_department_dashboard(p_organization_id uuid,p_version int,p_change jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; dept uuid:=(p_change->>'id')::uuid; data jsonb:=p_change->'layout'; rev int; part text;
begin
 if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
 insert into app.dashboard_versions(org) values(tenant) on conflict do nothing;
 select revision into rev from app.dashboard_versions where org=tenant for update;
 if rev is distinct from p_version then raise exception 'layout changed' using errcode='40001'; end if;
 if not exists(select from public.departments where id=dept and organization_id=tenant) then
    raise exception 'unknown department' using errcode='22023'; end if;
 if data='null' then
   delete from app.department_dashboards where org=tenant and department=dept;
 else
   if jsonb_typeof(data) is distinct from 'object' or data-array['order','hidden']<>'{}' or octet_length(data::text)>1024 then
     raise exception 'invalid layout' using errcode='22023'; end if;
   foreach part in array array['order','hidden'] loop
     if jsonb_typeof(data->part) is distinct from 'array' or
       jsonb_array_length(data->part)<>(select count(distinct value) from jsonb_array_elements_text(data->part)
         where value in ('clock','next_shift','my_work','balances','team_pulse','approvals','org_metrics'))
      then raise exception 'invalid widgets' using errcode='22023'; end if;
   end loop;
   insert into app.department_dashboards(org,department,layout) values(tenant,dept,data)
     on conflict(org,department) do update set layout=excluded.layout;
 end if;
 update app.dashboard_versions set revision=revision+1 where org=tenant;
 insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
   values(tenant,auth.uid(),'dashboard.updated','department',dept::text);
 return public.department_dashboards(tenant);
end $$;
revoke all on function public.my_workspace_views(uuid),public.save_workspace_view(uuid,text,int,jsonb),
 public.department_dashboards(uuid),public.set_department_dashboard(uuid,int,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.my_workspace_views(uuid),public.save_workspace_view(uuid,text,int,jsonb),
 public.department_dashboards(uuid),public.set_department_dashboard(uuid,int,jsonb) to authenticated;
