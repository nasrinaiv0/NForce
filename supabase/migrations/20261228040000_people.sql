-- People management. Use the existing organization lock, RBAC, owner protections,
-- approval routing, lifecycle capture and entitlement initialization.
create function public.employee_units(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not app.has_permission(p_organization_id,'people.manage') then
    raise exception 'forbidden' using errcode='42501';
  end if;
  return jsonb_build_object(
    'departments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id)
      from public.departments where organization_id=p_organization_id),'[]'),
    'teams',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'departmentId',department_id) order by name,id)
      from public.teams where organization_id=p_organization_id),'[]'));
end $$;

-- An omitted ID preserves the current selection. JSON null explicitly clears it.
-- Serialize name checks without imposing a new uniqueness constraint on legacy data.
create function app.employee_assignment(p_org uuid,p_changes jsonb,p_department uuid,p_team uuid)
returns table(department_id uuid,team_id uuid) language plpgsql set search_path='' as $$
declare v_name text;
begin
  if (p_changes ? 'newDepartment' and p_changes ? 'departmentId')
    or (p_changes ? 'newTeam' and p_changes ? 'teamId')
    or exists(select from jsonb_each(p_changes) f where f.key in ('newDepartment','newTeam','title','role','managerId')
      and jsonb_typeof(f.value)<>'string') then
    raise exception 'invalid: choose or create a single department and team' using errcode='22023';
  end if;
  department_id:=case when p_changes ? 'departmentId' then (p_changes->>'departmentId')::uuid else p_department end;
  team_id:=case when p_changes ? 'teamId' then (p_changes->>'teamId')::uuid else p_team end;
  if p_changes ? 'newDepartment' then
    v_name:=btrim(p_changes->>'newDepartment');
    if length(v_name) not between 1 and 120 then raise exception 'invalid: department name' using errcode='22023'; end if;
    if exists(select from public.departments d where d.organization_id=p_org and lower(btrim(d.name))=lower(v_name)) then
      raise exception 'duplicate_unit: choose the existing department' using errcode='23505';
    end if;
    insert into public.departments(organization_id,name) values(p_org,v_name) returning id into department_id;
    insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
      values(p_org,auth.uid(),'department.created','department',department_id::text);
  elsif department_id is not null and not exists(select from public.departments d where d.organization_id=p_org and d.id=department_id) then
    raise exception 'invalid: department unavailable' using errcode='22023';
  end if;
  if p_changes ? 'newTeam' then
    v_name:=btrim(p_changes->>'newTeam');
    if length(v_name) not between 1 and 120 then raise exception 'invalid: team name' using errcode='22023'; end if;
    if exists(select from public.teams t where t.organization_id=p_org and t.department_id is not distinct from employee_assignment.department_id
      and lower(btrim(t.name))=lower(v_name)) then
      raise exception 'duplicate_unit: choose the existing team' using errcode='23505';
    end if;
    insert into public.teams(organization_id,department_id,name) values(p_org,department_id,v_name) returning id into team_id;
    insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
      values(p_org,auth.uid(),'team.created','team',team_id::text);
  elsif team_id is not null and not exists(select from public.teams t where t.organization_id=p_org and t.id=team_id
    and t.department_id is not distinct from employee_assignment.department_id) then
    raise exception 'invalid: team unavailable for this department' using errcode='22023';
  end if;
  return next;
end $$;

-- Private fields never enter org_directory, membership rows or audit payloads.
-- Government identifiers and authentication addresses are not imported.
create table app.employee_private_records (
  organization_id uuid not null,
  membership_id uuid primary key,
  fields jsonb not null check(jsonb_typeof(fields)='object'),
  changed_at timestamptz not null default clock_timestamp(),
  changed_by uuid not null references auth.users(id),
  foreign key(organization_id,membership_id) references public.memberships(organization_id,id)
);
alter table app.employee_private_records enable row level security;
revoke all on app.employee_private_records from public,anon,authenticated,service_role;

create function public.employee_private_record(p_organization_id uuid,p_user_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_record app.employee_private_records;
begin
  if not app.is_member(p_organization_id) or not (auth.uid()=p_user_id or
    (app.has_permission(p_organization_id,'people.view',p_user_id) and
     app.has_permission(p_organization_id,'people.view.sensitive',p_user_id))) then return null; end if;
  select r.* into v_record from app.employee_private_records r
    join public.memberships m on m.organization_id=r.organization_id and m.id=r.membership_id
    where m.organization_id=p_organization_id and m.user_id=p_user_id and m.status='active';
  if not found or v_record.fields='{}' then return null; end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
    values(p_organization_id,auth.uid(),'employee_record.viewed','membership',v_record.membership_id::text);
  return v_record.fields;
end $$;

create function app.write_employee_record(p_target public.memberships,p_patch jsonb) returns void
language plpgsql set search_path='' as $$
declare v_fields jsonb; f record; v_text text;
begin
  perform app.assert_can_manage(p_target,array['people.manage']);
  if not app.has_permission(p_target.organization_id,'people.view',p_target.user_id)
    or not app.has_permission(p_target.organization_id,'people.view.sensitive',p_target.user_id) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if jsonb_typeof(p_patch)<>'object' or p_patch-array['employeeId','workEmail','mobile','hireDate',
    'employmentType','workArrangement','regularizedOn','payGrade','personalEmail','birthday','address',
    'emergencyName','emergencyRelationship','emergencyPhone']<>'{}' then
    raise exception 'invalid: unsupported HR field' using errcode='22023';
  end if;
  select fields into v_fields from app.employee_private_records where membership_id=p_target.id;
  v_fields:=jsonb_strip_nulls(coalesce(v_fields,'{}')||p_patch);
  for f in select * from jsonb_each(v_fields) loop
    v_text:=btrim(v_fields->>f.key);
    if jsonb_typeof(f.value)<>'string' or length(v_text) not between 1 and 200
      or (f.key in ('workEmail','personalEmail') and v_text!~'^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
      or (f.key='employmentType' and v_text not in ('regular','probationary','project'))
      or (f.key='workArrangement' and v_text not in ('onsite','hybrid','remote')) then
      raise exception 'invalid: check the HR fields' using errcode='22023';
    end if;
    if f.key in ('hireDate','birthday','regularizedOn') then
      if v_text!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or not pg_input_is_valid(v_text,'date') then
        raise exception 'invalid: check the HR dates' using errcode='22023';
      end if;
    end if;
    v_fields:=jsonb_set(v_fields,array[f.key],to_jsonb(v_text));
  end loop;
  if v_fields->>'regularizedOn'<v_fields->>'hireDate' or v_fields->>'birthday'>=v_fields->>'hireDate' then
    raise exception 'invalid: check the HR dates' using errcode='22023';
  end if;
  insert into app.employee_private_records(organization_id,membership_id,fields,changed_by)
    values(p_target.organization_id,p_target.id,v_fields,auth.uid())
    on conflict(membership_id) do update set fields=excluded.fields,changed_by=excluded.changed_by,changed_at=clock_timestamp();
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
    values(p_target.organization_id,auth.uid(),'employee_record.updated','membership',p_target.id::text);
end $$;

create function public.save_employee(p_organization_id uuid,p_membership_id uuid,p_email text,p_changes jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_target public.memberships; v_manager uuid; v_current_team uuid; v_team_count int;
  v_units record; v_title text:=btrim(p_changes->>'title'); v_role text:=p_changes->>'role';
  v_placement boolean:=p_changes ?| array['departmentId','teamId','newDepartment','newTeam'];
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(p_organization_id);
  if not app.has_permission(p_organization_id,'people.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}'
     or p_changes-array['title','role','managerId','departmentId','teamId','newDepartment','newTeam','record']<>'{}'
     or (v_title is not null and length(v_title) not between 2 and 120) then
    raise exception 'invalid: check the employee fields' using errcode='22023';
  end if;
  if p_membership_id is not null then
    select * into v_target from public.memberships where id=p_membership_id and organization_id=p_organization_id for update;
    if not found then raise exception 'not_found' using errcode='P0002'; end if;
    if v_target.status<>'active' then raise exception 'already_inactive' using errcode='P0001'; end if;
    perform app.assert_can_manage(v_target,array['people.manage']);
    if p_email is not null then raise exception 'invalid: cannot edit a sign-in address' using errcode='22023'; end if;
    select count(*),(array_agg(team_id order by team_id))[1] into v_team_count,v_current_team
      from public.team_members where organization_id=p_organization_id and membership_id=v_target.id;
    if v_placement and v_team_count>1 then
      raise exception 'multiple_teams: reconcile multiple teams before changing the assignment' using errcode='22023';
    end if;
    v_manager:=v_target.reports_to;
  elsif v_title is null or v_role is null or not (p_changes ? 'managerId')
     or coalesce(btrim(p_email),'')!~'^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid: an email, title, manager and role are required' using errcode='22023';
  end if;
  if p_changes ? 'managerId' then
    select id into v_manager from public.memberships where organization_id=p_organization_id
      and user_id=(p_changes->>'managerId')::uuid and status='active';
    if not found then raise exception 'invalid: manager unavailable' using errcode='22023'; end if;
  end if;
  select * into v_units from app.employee_assignment(p_organization_id,p_changes,v_target.department_id,v_current_team);
  if p_membership_id is null then
    v_target:=public.add_member_by_email(p_organization_id,p_email,v_role,(p_changes->>'managerId')::uuid,v_units.department_id,v_title);
  else
    update public.memberships set reports_to=v_manager,department_id=v_units.department_id,job_title=coalesce(v_title,job_title)
      where id=p_membership_id returning * into v_target;
  end if;
  if v_current_team is distinct from v_units.team_id then
    delete from public.team_members where organization_id=p_organization_id and membership_id=v_target.id and team_id=v_current_team;
    if v_units.team_id is not null then
      insert into public.team_members(organization_id,membership_id,team_id) values(p_organization_id,v_target.id,v_units.team_id);
    end if;
  end if;
  if p_changes ? 'record' then perform app.write_employee_record(v_target,p_changes->'record'); end if;
  if p_membership_id is not null then
    if v_role is not null then
      -- Enforces coverage of both roles and last-owner protection, then routes once against the final chart.
      perform public.assign_role(v_target.id,v_role);
    elsif v_placement or p_changes ? 'managerId' then
      perform app.reroute_pending_requests(p_organization_id);
    end if;
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(p_organization_id,auth.uid(),'member.assignment_saved','membership',v_target.id::text,
      jsonb_build_object('departmentId',v_units.department_id,'teamId',v_units.team_id,'reportsTo',v_manager,'jobTitle',v_target.job_title));
  return v_target.user_id;
end $$;

-- Publish the weekly pattern consumed by org_directory. Leave accounting history
-- and dated payroll evidence on their existing independent reconciliation path.
create or replace function public.set_member_schedule(p_membership_id uuid,p_shift_start time,p_shift_end time,p_rest_days smallint[])
returns public.memberships language plpgsql security definer set search_path='' as $$
declare v_org uuid; v_target public.memberships; v_rest smallint[];
begin
  select organization_id into v_org from public.memberships where id=p_membership_id;
  if not app.is_member(v_org) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(v_org);
  select * into v_target from public.memberships where organization_id=v_org and id=p_membership_id for update;
  if not found or v_target.status<>'active' then raise exception 'already_inactive' using errcode='P0001'; end if;
  perform app.assert_can_manage(v_target,array['schedule.manage']);
  v_rest:=coalesce(p_rest_days,v_target.rest_days);
  if p_shift_start is null or p_shift_end is null or p_shift_start=p_shift_end
    or p_shift_start='24:00' or p_shift_end='24:00' or extract(second from p_shift_start)<>0 or extract(second from p_shift_end)<>0
    or cardinality(v_rest)>6 or array_ndims(v_rest)>1 or not (v_rest <@ '{1,2,3,4,5,6,7}'::smallint[])
    or cardinality(v_rest)<>(select count(distinct x) from unnest(v_rest)x) then
    raise exception 'invalid: check the shift times and rest days' using errcode='22023';
  end if;
  v_rest:=array(select x from unnest(v_rest)x order by x);
  if (v_target.shift_start,v_target.shift_end,v_target.rest_days) is not distinct from (p_shift_start,p_shift_end,v_rest) then
    return v_target;
  end if;
  update public.memberships set shift_start=p_shift_start,shift_end=p_shift_end,rest_days=v_rest
    where id=p_membership_id returning * into v_target;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(v_org,auth.uid(),'schedule.updated','membership',v_target.id::text,
      jsonb_build_object('start',p_shift_start,'end',p_shift_end,'restDays',v_rest));
  return v_target;
end $$;

revoke all on function app.employee_assignment(uuid,jsonb,uuid,uuid),app.write_employee_record(public.memberships,jsonb)
  from public,anon,authenticated,service_role;
revoke all on function public.employee_units(uuid),public.employee_private_record(uuid,uuid),public.save_employee(uuid,uuid,text,jsonb),
  public.set_member_schedule(uuid,time,time,smallint[]) from public,anon,authenticated,service_role;
grant execute on function public.employee_units(uuid),public.employee_private_record(uuid,uuid),public.save_employee(uuid,uuid,text,jsonb),
  public.set_member_schedule(uuid,time,time,smallint[]) to authenticated;

-- An offer may predate the recipient's account. Never send a message, return a
-- token to the issuer, or trust the email in client metadata / a stale JWT.
create table app.employee_invitations (
  id uuid primary key default gen_random_uuid(),
  token uuid not null unique default gen_random_uuid(),
  organization_id uuid not null,
  issuer_id uuid not null,
  email text not null check(email=lower(btrim(email)) and length(email)<=254),
  role_id uuid not null references public.roles(id),
  manager_id uuid not null,
  job_title text not null check(length(job_title) between 2 and 120),
  department_id uuid, team_id uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '7 days',
  accepted_by uuid references auth.users(id), accepted_at timestamptz,
  revoked_by uuid references auth.users(id), revoked_at timestamptz,
  check(expires_at>created_at and expires_at<=created_at+interval '7 days'),
  check((accepted_by is null)=(accepted_at is null) and (revoked_by is null)=(revoked_at is null)
    and (accepted_at is null or revoked_at is null)),
  foreign key(organization_id,issuer_id) references public.memberships(organization_id,id),
  foreign key(organization_id,manager_id) references public.memberships(organization_id,id),
  foreign key(organization_id,department_id) references public.departments(organization_id,id),
  foreign key(organization_id,team_id) references public.teams(organization_id,id)
);
create index employee_invitations_pending on app.employee_invitations(email,organization_id,expires_at)
  where revoked_at is null and accepted_at is null;
alter table app.employee_invitations enable row level security;
revoke all on app.employee_invitations from public,anon,authenticated,service_role;

-- The recipient cannot call add_member as the issuer. Check the issuer's CURRENT
-- assigned grants (never a temporary delegation) against the exact offered template.
create function app.can_issue_employee_invitation(p_org uuid,p_issuer uuid,p_role uuid)
returns boolean language sql stable set search_path='' as $$
  with grants as (
    select g.permission,g.scope from public.memberships m
      join public.membership_roles mr on mr.membership_id=m.id
      join public.role_grants g on g.role_id=mr.role_id
      where m.organization_id=p_org and m.id=p_issuer and m.status='active'
  )
  select exists(select from grants where permission='people.manage' and scope='organization')
    and exists(select from public.roles where id=p_role and organization_id is null)
    and not exists(select from public.role_grants r where r.role_id=p_role
      and not exists(select from grants g where g.permission=r.permission and g.scope>=r.scope))
$$;

create function public.create_employee_invitation(p_organization_id uuid,p_email text,p_changes jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  v_email text:=lower(btrim(p_email)); v_issuer uuid; v_role uuid; v_manager uuid;
  v_units record; v_id uuid; v_title text:=btrim(p_changes->>'title');
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(p_organization_id);
  select id into v_issuer from app.active_membership(p_organization_id);
  select id into v_role from public.roles where key=p_changes->>'role' and organization_id is null;
  if not app.has_permission(p_organization_id,'people.manage') or not app.covers_role(p_organization_id,v_role)
    or not app.can_issue_employee_invitation(p_organization_id,v_issuer,v_role) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'object'
     or p_changes-array['title','role','managerId','departmentId','teamId','newDepartment','newTeam']<>'{}'
     or length(coalesce(v_title,'')) not between 2 and 120 or length(v_email)>254
     or coalesce(v_email,'')!~'^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid: check the invitation fields' using errcode='22023';
  end if;
  select id into v_manager from public.memberships where organization_id=p_organization_id
    and user_id=(p_changes->>'managerId')::uuid and status='active';
  if not found then raise exception 'invalid: manager unavailable' using errcode='22023'; end if;
  if exists(select from public.memberships m join auth.users u on u.id=m.user_id
    where m.organization_id=p_organization_id and lower(u.email)=v_email) then
    raise exception 'already_member' using errcode='23505';
  end if;
  if exists(select from app.employee_invitations where organization_id=p_organization_id and email=v_email
    and accepted_at is null and revoked_at is null and expires_at>clock_timestamp()) then
    raise exception 'already_invited' using errcode='23505';
  end if;
  select * into v_units from app.employee_assignment(p_organization_id,p_changes,null,null);
  insert into app.employee_invitations(organization_id,issuer_id,email,role_id,manager_id,job_title,department_id,team_id)
    values(p_organization_id,v_issuer,v_email,v_role,v_manager,v_title,v_units.department_id,v_units.team_id)
    returning id into v_id;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
    values(p_organization_id,auth.uid(),'invitation.created','invitation',v_id::text);
  return v_id;
end $$;

create function public.pending_employee_invitations(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not app.has_permission(p_organization_id,'people.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'email',i.email,'role',r.key,
      'title',i.job_title,'expiresAt',i.expires_at) order by i.created_at,i.id),'[]')
    from app.employee_invitations i join public.roles r on r.id=i.role_id
    where i.organization_id=p_organization_id and i.accepted_at is null and i.revoked_at is null and i.expires_at>now());
end $$;

create function public.revoke_employee_invitation(p_organization_id uuid,p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(p_organization_id);
  if not app.has_permission(p_organization_id,'people.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  update app.employee_invitations set revoked_by=auth.uid(),revoked_at=clock_timestamp()
    where organization_id=p_organization_id and id=p_id and accepted_at is null and revoked_at is null and expires_at>clock_timestamp()
      and app.covers_role(p_organization_id,role_id);
  if not found then raise exception 'not_found' using errcode='P0002'; end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
    values(p_organization_id,auth.uid(),'invitation.revoked','invitation',p_id::text);
end $$;

create function public.my_employee_invitations() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('token',i.token,'organizationName',o.name,
      'role',r.key,'title',i.job_title,'expiresAt',i.expires_at) order by i.created_at,i.id),'[]')
    from auth.users u join app.employee_invitations i on i.email=lower(u.email)
    join public.organizations o on o.id=i.organization_id
    join public.roles r on r.id=i.role_id
    join public.memberships m on m.id=i.manager_id and m.status='active'
    where u.id=auth.uid() and u.email_confirmed_at is not null
      and i.accepted_at is null and i.revoked_at is null and i.expires_at>now()
      and app.can_issue_employee_invitation(i.organization_id,i.issuer_id,i.role_id)
      and not exists(select from public.memberships x where x.user_id=u.id and x.organization_id=i.organization_id));
end $$;

create function public.accept_employee_invitation(p_token uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_email text; v_org uuid; v_inv app.employee_invitations; v_member uuid;
begin
  select lower(email) into v_email from auth.users where id=auth.uid() and email_confirmed_at is not null for share;
  select organization_id into v_org from app.employee_invitations where token=p_token and email=v_email;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(v_org);
  select * into v_inv from app.employee_invitations where token=p_token and organization_id=v_org and email=v_email
    and accepted_at is null and revoked_at is null and expires_at>clock_timestamp() for update;
  if not found or not app.can_issue_employee_invitation(v_org,v_inv.issuer_id,v_inv.role_id)
    or not exists(select from public.memberships where id=v_inv.manager_id and organization_id=v_org and status='active')
    or exists(select from public.memberships where user_id=auth.uid() and organization_id=v_org)
    or (v_inv.team_id is not null and not exists(select from public.teams where id=v_inv.team_id and organization_id=v_org
      and department_id is not distinct from v_inv.department_id)) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  insert into public.memberships(organization_id,user_id,status,department_id,reports_to,job_title)
    values(v_org,auth.uid(),'active',v_inv.department_id,v_inv.manager_id,v_inv.job_title) returning id into v_member;
  insert into public.membership_roles(membership_id,role_id) values(v_member,v_inv.role_id);
  if v_inv.team_id is not null then
    insert into public.team_members(organization_id,membership_id,team_id) values(v_org,v_member,v_inv.team_id);
  end if;
  perform app.seed_leave_balances(v_org,auth.uid());
  update app.employee_invitations set accepted_at=clock_timestamp(),accepted_by=auth.uid() where id=v_inv.id;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(v_org,auth.uid(),'invitation.accepted','invitation',v_inv.id::text,jsonb_build_object('membershipId',v_member));
  return v_org;
end $$;

revoke all on function app.can_issue_employee_invitation(uuid,uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.create_employee_invitation(uuid,text,jsonb),public.pending_employee_invitations(uuid),
  public.revoke_employee_invitation(uuid,uuid),public.my_employee_invitations(),public.accept_employee_invitation(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.create_employee_invitation(uuid,text,jsonb),public.pending_employee_invitations(uuid),
  public.revoke_employee_invitation(uuid,uuid),public.my_employee_invitations(),public.accept_employee_invitation(uuid) to authenticated;
