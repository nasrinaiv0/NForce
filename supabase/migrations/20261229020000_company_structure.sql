-- Structured organizational units, tenant-defined staff fields and identifier policies.
-- Reporting lines and department links stay on memberships. This is an additional
-- dimension for a legal entity, branch or site, never a grant of access.
create table app.staff_config (
  org uuid primary key references public.organizations(id) on delete cascade,
  revision integer not null default 0,
  prefix text not null default 'NF-' check (prefix ~ '^[A-Z0-9_-]{0,16}$'),
  width int not null default 5 check (width between 2 and 10),
  next_no int not null default 1 check (next_no between 1 and 999999999)
);
create table app.company_nodes (
  org uuid not null references public.organizations(id) on delete cascade,
  id uuid not null default gen_random_uuid(), parent uuid,
  kind text not null check(kind in ('subsidiary','branch','site')),
  name text not null check(length(name) between 2 and 80 and name !~ '[[:cntrl:]]'),
  code text not null check(code ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
  address text not null check(length(address)<=200 and address !~ '[[:cntrl:]]'),
  primary key(org,id), unique(org,code),
  foreign key(org,parent) references app.company_nodes(org,id)
);
create table app.staff_fields (
  org uuid not null references public.organizations(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  kind text not null check(kind in ('text','number','date','choice')),
  label text not null check(length(label) between 2 and 80 and label !~ '[[:cntrl:]]'),
  audience text not null check(audience in ('private','self','chain')),
  options text[] not null,
  primary key(org,id)
);
create unique index unique_staff_field on app.staff_fields(org,lower(label));
create table app.staff_placements (
  org uuid not null, member uuid not null, node_id uuid not null,
  primary key(org,member), foreign key(org,node_id) references app.company_nodes(org,id),
  foreign key(org,member) references public.memberships(organization_id,id) on delete cascade
);
create table app.staff_values (
  org uuid not null, member uuid not null, field_id uuid not null,
  value text not null check(length(value) between 1 and 200 and value !~ '[[:cntrl:]]'),
  primary key(org,member,field_id),
  foreign key(org,field_id) references app.staff_fields(org,id),
  foreign key(org,member) references public.memberships(organization_id,id) on delete cascade
);
alter table app.staff_config enable row level security;
alter table app.company_nodes enable row level security;
alter table app.staff_fields enable row level security;
alter table app.staff_placements enable row level security;
alter table app.staff_values enable row level security;
revoke all on app.staff_config,app.company_nodes,app.staff_fields,app.staff_placements,app.staff_values from public,anon,authenticated,service_role;
create index lookup_employee_identifiers on app.employee_private_records(organization_id,lower(btrim(fields->>'employeeId')));

-- Detect changes through older forms as well as this workspace. Serialize ID checks
-- without invalidating installations that need a cleanup of legacy duplicates.
create function app.staff_revision() returns trigger language plpgsql security definer set search_path='' as $$
declare tenant uuid; ext text;
begin
  if tg_op='DELETE' then tenant:=old.organization_id; else tenant:=new.organization_id; end if;
  if not exists(select from public.organizations where id=tenant) then return null; end if;
  insert into app.staff_config(org,revision) values(tenant,1) on conflict(org) do update set revision=app.staff_config.revision+1;
  if tg_table_name='employee_private_records' and tg_op<>'DELETE' then
    ext:=lower(btrim(new.fields->>'employeeId'));
    if ext is not null and (tg_op='INSERT' or ext is distinct from lower(btrim(old.fields->>'employeeId')))
      and exists(select from app.employee_private_records r where r.organization_id=tenant
        and r.membership_id<>new.membership_id and lower(btrim(r.fields->>'employeeId'))=ext) then
      raise exception 'duplicate employee ID' using errcode='23505';
    end if;
  end if;
  return null;
end $$;
revoke all on function app.staff_revision() from public,anon,authenticated,service_role;
create trigger staff_directory_changed after insert or delete or update of status,job_title,reports_to,department_id
  on public.memberships for each row execute function app.staff_revision();
create trigger staff_team_changed after insert or delete or update on public.team_members for each row execute function app.staff_revision();
create trigger staff_record_changed after insert or delete or update on app.employee_private_records for each row execute function app.staff_revision();

create function public.company_structure(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; viewer uuid:=auth.uid(); admin boolean; hr boolean; leader boolean;
begin
  if not app.has_permission(tenant,'people.directory') then raise exception 'forbidden' using errcode='42501'; end if;
  admin:=app.has_permission(tenant,'admin.settings');
  hr:=app.has_permission(tenant,'people.view.sensitive') and app.has_permission(tenant,'people.view');
  leader:=app.has_role(tenant,viewer,array['manager','supervisor']);
  return jsonb_build_object(
    'version',coalesce((select revision from app.staff_config where org=tenant),0),
    'numbering',case when admin or hr then coalesce((select jsonb_build_object('prefix',prefix,'width',width,'next',next_no)
      from app.staff_config where org=tenant),'{"prefix":"NF-","width":5,"next":1}'::jsonb) end,
    'nodes',coalesce((select jsonb_agg(jsonb_build_object('id',id,'parentId',parent,'kind',kind,
      'name',name,'code',code,'address',address) order by code) from app.company_nodes where org=tenant),'[]'::jsonb),
    'fields',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'label',label,
      'options',options,'audience',audience) order by label) from app.staff_fields
      where org=tenant and (admin or hr or audience<>'private')),'[]'::jsonb),
    'records',coalesce((
      with eligible as materialized (
        select m.id,m.user_id from public.memberships m where m.organization_id=tenant and m.status='active'
         and (hr or m.user_id=viewer or (leader and exists(select from app.workforce_chain(tenant,m.user_id) c
           where viewer=any(c.managers) or viewer=any(c.supervisors))))
      )
      select jsonb_agg(jsonb_build_object('userId',m.user_id,'nodeId',p.node_id,'values',coalesce(v.entries,'{}')) ||
          case when (hr or m.user_id=viewer) and r.fields ? 'employeeId' then jsonb_build_object('employeeId',r.fields->>'employeeId') else '{}'::jsonb end
          order by m.user_id)
       from eligible m left join app.staff_placements p on p.org=tenant and p.member=m.id
       left join app.employee_private_records r on r.organization_id=tenant and r.membership_id=m.id and (hr or m.user_id=viewer)
       left join lateral (select jsonb_object_agg(s.field_id::text,s.value) entries from app.staff_values s
         join app.staff_fields f on f.id=s.field_id and f.org=s.org where s.org=tenant and s.member=m.id
           and (hr or f.audience='chain' or (f.audience='self' and m.user_id=viewer))) v on true
       where p.node_id is not null or v.entries is not null or r.fields ? 'employeeId'
    ),'[]'::jsonb));
end $$;

create function app.edit_staff_details(p_org uuid,p_target public.memberships,p_patch jsonb)
returns void language plpgsql set search_path='' as $$
declare node uuid; f app.staff_fields; entry record; value_text text; c app.staff_config; number_value text;
begin
  if p_target.status<>'active' or p_target.organization_id<>p_org or not app.has_permission(p_org,'people.view.sensitive')
    or not app.has_permission(p_org,'people.view') then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.assert_can_manage(p_target,array['people.manage']);
  if jsonb_typeof(p_patch) is distinct from 'object' or p_patch='{}' or p_patch-array['nodeId','values','generate','employeeId']<>'{}'
    or (p_patch ? 'values' and jsonb_typeof(p_patch->'values')<>'object')
    or (p_patch ? 'employeeId' and jsonb_typeof(p_patch->'employeeId') not in ('string','null'))
    or (p_patch ? 'generate' and (p_patch->'generate'<>'true'::jsonb or p_patch ? 'employeeId'))
  then raise exception 'invalid employee details' using errcode='22023'; end if;
  if p_patch ? 'nodeId' then
    node:=(p_patch->>'nodeId')::uuid;
    delete from app.staff_placements where org=p_org and member=p_target.id;
    if node is not null then
      insert into app.staff_placements(org,member,node_id) values(p_org,p_target.id,node);
    end if;
  end if;
  for entry in select * from jsonb_each(p_patch->'values') loop
    select * into f from app.staff_fields where org=p_org and id=entry.key::uuid;
    if not found then raise exception 'invalid field' using errcode='22023'; end if;
    if entry.value='null' then
      delete from app.staff_values where org=p_org and member=p_target.id and field_id=f.id;
    else
      value_text:=btrim(entry.value#>>'{}');
      if jsonb_typeof(entry.value)<>'string' or
        (f.kind='number' and value_text!~'^-?(0|[1-9][0-9]{0,11})([.][0-9]{1,4})?$') or
        (f.kind='date' and (value_text!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or not pg_input_is_valid(value_text,'date'))) or
        (f.kind='choice' and not value_text=any(f.options))
      then raise exception 'invalid custom value' using errcode='22023'; end if;
      insert into app.staff_values(org,member,field_id,value) values(p_org,p_target.id,f.id,value_text)
        on conflict(org,member,field_id) do update set value=excluded.value;
    end if;
  end loop;
  if p_patch ? 'employeeId' then
    perform app.write_employee_record(p_target,jsonb_build_object('employeeId',p_patch->'employeeId'));
  elsif p_patch ? 'generate' and not exists(select from app.employee_private_records r
    where r.organization_id=p_org and r.membership_id=p_target.id and r.fields ? 'employeeId') then
    select * into c from app.staff_config where org=p_org for update;
    loop
      number_value:=c.prefix||lpad(c.next_no::text,greatest(c.width,length(c.next_no::text)),'0');
      c.next_no:=c.next_no+1;
      exit when not exists(select from app.employee_private_records r
        where r.organization_id=p_org and lower(btrim(r.fields->>'employeeId'))=lower(number_value));
    end loop;
    update app.staff_config set next_no=c.next_no where org=p_org;
    perform app.write_employee_record(p_target,jsonb_build_object('employeeId',number_value));
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
    values(p_org,auth.uid(),'staff.details_updated','membership',p_target.id::text);
end $$;
revoke all on function app.edit_staff_details(uuid,public.memberships,jsonb) from public,anon,authenticated,service_role;

create function app.staff_lock(p_org uuid,p_version int) returns void language plpgsql set search_path='' as $$
declare rev int;
begin
  if not app.is_member(p_org) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(p_org);
  insert into app.staff_config(org) values(p_org) on conflict do nothing;
  select revision into rev from app.staff_config where org=p_org for update;
  if rev is distinct from p_version then raise exception 'directory changed' using errcode='40001'; end if;
end $$;
revoke all on function app.staff_lock(uuid,int) from public,anon,authenticated,service_role;

create function public.save_company_structure(p_organization_id uuid,p_version int,p_change jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; action text:=p_change->>'kind'; v jsonb:=p_change->'data';
  item uuid; parent_id uuid; kind_key text:=v->>'kind'; k text; type_order text[]:=array['subsidiary','branch','site'];
  levels text[]:=array['private','self','chain']; title text; opts text[]; f app.staff_fields;
  members uuid[]; m public.memberships; processed int:=0;
begin
  perform app.staff_lock(tenant,p_version);
  if jsonb_typeof(p_change) is distinct from 'object' or octet_length(p_change::text)>128000 then
    raise exception 'invalid change' using errcode='22023'; end if;
  if action='edit' then
    if not app.has_permission(tenant,'people.manage') or not app.has_permission(tenant,'people.view.sensitive')
      then raise exception 'forbidden' using errcode='42501'; end if;
    if jsonb_typeof(p_change->'users') is distinct from 'array' or jsonb_array_length(p_change->'users') not between 1 and 250
      or (jsonb_array_length(p_change->'users')>1 and p_change->'patch' ? 'employeeId')
      then raise exception 'invalid selection' using errcode='22023'; end if;
    members:=array(select value::uuid from jsonb_array_elements_text(p_change->'users'));
    for m in select * from public.memberships where organization_id=tenant and user_id=any(members) and status='active' order by id for update loop
      perform app.edit_staff_details(tenant,m,p_change->'patch');
      processed:=processed+1;
    end loop;
    if processed<>cardinality(members) then raise exception 'invalid selection' using errcode='42501'; end if;
  else
    if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
    item:=(p_change->>'id')::uuid;
    if action<>'numbering' and not p_change ? 'id' then raise exception 'missing id' using errcode='22023'; end if;
    if action='node' then
      if not v ? 'parentId' or jsonb_typeof(v->'name') is distinct from 'string'
        or jsonb_typeof(v->'address') is distinct from 'string' or jsonb_typeof(v->'code') is distinct from 'string'
        then raise exception 'invalid site' using errcode='22023'; end if;
      parent_id:=(v->>'parentId')::uuid;
      if parent_id is not null and not exists(select from app.company_nodes n where n.org=tenant and n.id=parent_id
        and array_position(type_order,n.kind)<array_position(type_order,kind_key)) then
        raise exception 'invalid parent' using errcode='22023'; end if;
      if item is null then
        insert into app.company_nodes(org,parent,kind,name,code,address)
          values(tenant,parent_id,kind_key,btrim(v->>'name'),upper(btrim(v->>'code')),btrim(v->>'address')) returning id into item;
      else
        update app.company_nodes set name=btrim(v->>'name'),code=upper(btrim(v->>'code')),parent=parent_id,address=btrim(v->>'address')
          where org=tenant and id=item and kind=kind_key;
        if not found then raise exception 'invalid unit' using errcode='22023'; end if;
      end if;
    elsif action='field' then
      title:=btrim(v->>'label');
      if jsonb_typeof(v->'options') is distinct from 'array' or jsonb_typeof(v->'label') is distinct from 'string'
        or exists(select from jsonb_array_elements(v->'options') o where jsonb_typeof(o)<>'string' or
          length(btrim(o#>>'{}')) not between 1 and 64 or o#>>'{}' ~ '[[:cntrl:]]')
      then raise exception 'invalid options' using errcode='22023'; end if;
      opts:=array(select btrim(value) from jsonb_array_elements_text(v->'options'));
      if (kind_key='choice' and cardinality(opts) not between 2 and 30)
        or (kind_key<>'choice' and cardinality(opts)>0)
        or cardinality(opts)<>(select count(distinct lower(e)) from unnest(opts) e)
        then raise exception 'invalid choices' using errcode='22023'; end if;
      if item is null then
        insert into app.staff_fields(org,kind,label,options,audience) values(tenant,kind_key,title,opts,v->>'audience') returning id into item;
      else
        select * into f from app.staff_fields where org=tenant and id=item;
        if not found then raise exception 'invalid field' using errcode='22023'; end if;
        if (f.kind<>kind_key or not f.options <@ opts or array_position(levels,v->>'audience')>array_position(levels,f.audience))
          and exists(select from app.staff_values where org=tenant and field_id=item)
          then raise exception 'field in use' using errcode='22023'; end if;
        update app.staff_fields set label=title,kind=kind_key,options=opts,audience=v->>'audience' where org=tenant and id=item;
      end if;
    elsif action='numbering' then
      if jsonb_typeof(v->'prefix') is distinct from 'string' or jsonb_typeof(v->'next') is distinct from 'number'
        or jsonb_typeof(v->'width') is distinct from 'number' then raise exception 'invalid sequence' using errcode='22023'; end if;
      update app.staff_config set prefix=upper(btrim(v->>'prefix')),width=(v->>'width')::int,next_no=(v->>'next')::int where org=tenant;
    elsif action='remove' then
      k:=p_change->>'target';
      if k='node' then delete from app.company_nodes where org=tenant and id=item;
      elsif k='field' then delete from app.staff_fields where org=tenant and id=item;
      else raise exception 'invalid target' using errcode='22023'; end if;
      if not found then raise exception 'invalid item' using errcode='22023'; end if;
    else raise exception 'invalid operation' using errcode='22023'; end if;
  end if;
  update app.staff_config set revision=revision+1 where org=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'structure.'||action,'staff_config',coalesce(item,tenant)::text,jsonb_build_object('count',processed));
  return public.company_structure(tenant);
end $$;
revoke all on function public.company_structure(uuid),public.save_company_structure(uuid,int,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.company_structure(uuid),public.save_company_structure(uuid,int,jsonb) to authenticated;
