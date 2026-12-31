-- Pending. Client-specific routing applies to NEW ordinary requests only.
-- Fixed-role time adjustments have their own immutable workflow.
-- The routing and dispute checks that use this helper require a built-in
-- role. A client role named like a template must not grant that authority.
create or replace function app.has_role(p_org uuid, p_user uuid, p_keys text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.roles r on r.id = mr.role_id
    where m.organization_id = p_org and m.user_id = p_user and m.status = 'active' and r.organization_id is null and r.key = any (p_keys)
  )
$$;

create table app.request_routing(
 organization_id uuid not null references public.organizations(id),
 version integer not null check(version>0),
 rules jsonb not null,
 actor uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,version),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
alter table app.request_routing enable row level security;
revoke all on app.request_routing from public,anon,authenticated,service_role;
create trigger retain_request_routing before update or delete on app.request_routing
 for each row execute function app.keep_time_evidence();
alter table public.approval_requests
 add column route_mode text not null default 'standard' check(route_mode in ('standard','sequential','manager')),
 add column remind_hours integer not null default 24 check(remind_hours between 1 and 168),
 add column escalate_hours integer not null default 48 check(escalate_hours>remind_hours and escalate_hours<=720);

create function app.approval_rules(tenant uuid) returns jsonb language sql stable set search_path='' as $$
 select coalesce((select jsonb_build_object('version',version,'rules',rules) from app.request_routing where organization_id=tenant
   order by version desc limit 1),jsonb_build_object('version',0,'rules',
    (select jsonb_object_agg(k::text,'{"route":"standard","remind":24,"escalate":48}'::jsonb)
      from unnest(enum_range(null::public.request_kind)) k)))
$$;
create function public.approval_routing(p_organization_id uuid)
returns jsonb language plpgsql security definer stable set search_path='' as $$
begin
 if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
 return app.approval_rules(p_organization_id);
end $$;

create function public.save_approval_routing(p_organization_id uuid,p_actor uuid,p_version int,p_rules jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; key public.request_kind; item jsonb;
begin
 if auth.uid() is null or p_actor is distinct from auth.uid() or not app.has_permission(tenant,'admin.settings')
  then raise exception 'forbidden' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(tenant);
 if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
 if (app.approval_rules(tenant)->>'version')::int is distinct from p_version then
   raise exception 'routing_changed: Refresh approval settings.' using errcode='40001'; end if;
 if jsonb_typeof(p_rules) is distinct from 'object' or p_rules-array['leave','overtime','day_off','correction','timesheet']<>'{}'
   then raise exception 'Invalid request kinds' using errcode='22023'; end if;
 foreach key in array enum_range(null::public.request_kind) loop
   item:=p_rules->(key::text);
   if jsonb_typeof(item) is distinct from 'object' or item-array['route','remind','escalate']<>'{}'
    or coalesce(item->>'route','') not in ('standard','sequential','manager')
    or jsonb_typeof(item->'remind') is distinct from 'number' or jsonb_typeof(item->'escalate') is distinct from 'number'
    or (item->>'remind')!~'^[1-9][0-9]{0,2}$' or (item->>'escalate')!~'^[1-9][0-9]{0,2}$'
    or (item->>'remind')::int>168 or (item->>'escalate')::int>720 or (item->>'remind')::int>=(item->>'escalate')::int
    then raise exception 'Invalid approval route or deadlines' using errcode='22023'; end if;
 end loop;
 insert into app.request_routing(organization_id,version,rules,actor) values(tenant,p_version+1,p_rules,p_actor);
 insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
 values(tenant,p_actor,'approval.routing_changed','organization',tenant::text,jsonb_build_object('version',p_version+1));
 return jsonb_build_object('version',p_version+1,'rules',p_rules);
end $$;

-- Preserve the existing requester/permission checks, owner fallback, payload
-- validation, accounting triggers and request history when a report moves.
create or replace function app.reroute_pending_requests(p_org uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_sup uuid;
  v_mgr uuid;
  v_reviewed boolean;
  v_expected text;
  v_actual text;
  v_pos smallint;
  v_changed integer := 0;
begin
  for r in
    select q.id, q.requester_id, q.route_mode, m.status as member_status
    from public.approval_requests q
    join public.memberships m on m.organization_id = q.organization_id and m.user_id = q.requester_id
    where q.organization_id = p_org and q.status = 'pending'
    order by q.created_at
    for update of q
  loop
    if r.member_status <> 'active' then
      update public.approval_steps set status = 'skipped' where request_id = r.id and status in ('pending', 'waiting');
      update public.approval_requests set status = 'cancelled', decided_at = now() where id = r.id;
      v_changed := v_changed + 1;
      continue;
    end if;

    select a.supervisor_id, a.manager_id into v_sup, v_mgr from app.route_approvers(p_org, r.requester_id) a;
    if v_mgr is null then continue; end if; -- nobody can approve; owners can still override
    select exists (
      select 1 from public.approval_steps where request_id = r.id and level = 'supervisor' and status in ('approved', 'skipped')
    ) into v_reviewed;
    if v_reviewed or r.route_mode='manager' then v_sup := null; end if;

    v_expected := concat_ws(',',
      case when v_sup is not null then 'supervisor:' || v_sup || ':pending' end,
      'manager:' || v_mgr || ':' || case when v_sup is null then 'pending' else 'waiting' end);
    select string_agg(level || ':' || approver_id || ':' || status, ',' order by position) into v_actual
    from public.approval_steps where request_id = r.id and status in ('pending', 'waiting');
    if v_actual is not distinct from v_expected then continue; end if;

    delete from public.approval_steps where request_id = r.id and status in ('pending', 'waiting');
    select coalesce(max(position), 0) + 1 into v_pos from public.approval_steps where request_id = r.id;
    if v_sup is not null then
      insert into public.approval_steps (request_id, position, organization_id, level, approver_id, status)
      values (r.id, v_pos, p_org, 'supervisor', v_sup, 'pending');
      v_pos := v_pos + 1;
    end if;
    insert into public.approval_steps (request_id, position, organization_id, level, approver_id, status)
    values (r.id, v_pos, p_org, 'manager', v_mgr,
            case when v_sup is null then 'pending'::public.step_status else 'waiting'::public.step_status end);
    v_changed := v_changed + 1;
  end loop;
  return v_changed;
end $$;

-- ---------------------------------------------------------------------------
-- Requests: routing with owner fallback; approver authority re-checked
-- ---------------------------------------------------------------------------
create or replace function public.submit_request(p_organization_id uuid, p_kind public.request_kind, p_payload jsonb default '{}'::jsonb)
returns public.approval_requests
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_permission text := case
    when p_kind in ('leave', 'day_off') then 'timeoff.request'
    when p_kind = 'correction' then 'attendance.clock'
    else 'timesheet.submit' end;
  v_supervisor uuid;
  v_manager uuid;
  v_request public.approval_requests;
  policy jsonb;
  v_pos smallint := 1;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not app.has_permission(p_organization_id, v_permission, v_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  perform app.accounting_tenant_lock(p_organization_id);
  if not app.has_permission(p_organization_id,v_permission,v_user) then raise exception 'forbidden' using errcode='42501'; end if;
  policy:=app.approval_rules(p_organization_id)->'rules'->(p_kind::text);
  perform app.validate_request_payload(p_organization_id, p_kind, p_payload);

  select a.supervisor_id, a.manager_id into v_supervisor, v_manager from app.route_approvers(p_organization_id, v_user) a;
  if v_manager is null then
    raise exception 'no_approver: set a manager for this person or add a second organization owner' using errcode = 'P0001';
  end if;

  if policy->>'route'='manager' then v_supervisor:=null; end if;
  insert into public.approval_requests (organization_id, requester_id, kind, payload, route_mode, remind_hours, escalate_hours)
  values (p_organization_id, v_user, p_kind, p_payload, policy->>'route', (policy->>'remind')::int, (policy->>'escalate')::int) returning * into v_request;
  if v_supervisor is not null then
    insert into public.approval_steps (request_id, position, organization_id, level, approver_id, status)
    values (v_request.id, v_pos, p_organization_id, 'supervisor', v_supervisor, 'pending');
    v_pos := v_pos + 1;
  end if;
  insert into public.approval_steps (request_id, position, organization_id, level, approver_id, status)
  values (v_request.id, v_pos, p_organization_id, 'manager', v_manager,
          case when v_supervisor is null then 'pending'::public.step_status else 'waiting'::public.step_status end);
  insert into public.audit_events (organization_id, actor_id, action, entity, entity_id, data)
  values (p_organization_id, v_user, 'request.submitted', 'approval_request', v_request.id::text, jsonb_build_object('kind', p_kind));
  return v_request;
end $$;

create or replace function public.decide_request(p_request_id uuid, p_decision text, p_reason text default null)
returns public.approval_requests
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_request public.approval_requests;
  v_current public.approval_steps;
  v_final public.approval_steps;
  v_acting smallint;
  v_override boolean := false;
  v_reason text := nullif(btrim(p_reason), '');
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_decision is null or p_decision not in ('approve', 'return') then raise exception 'invalid decision' using errcode = '22023'; end if;

  select * into v_request from public.approval_requests where id = p_request_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if v_request.status <> 'pending' then raise exception 'closed: request already decided' using errcode = 'P0001'; end if;
  if v_request.requester_id = v_user then
    raise exception 'self_approval: you cannot decide your own request' using errcode = '42501';
  end if;
  if p_decision = 'return' and v_reason is null then raise exception 'reason_required' using errcode = 'P0001'; end if;
  if not app.is_member(v_request.organization_id) then raise exception 'inactive_membership' using errcode = '42501'; end if;

  select * into v_current from public.approval_steps where request_id = p_request_id and status = 'pending' order by position limit 1;
  select * into v_final from public.approval_steps where request_id = p_request_id order by position desc limit 1;

  if v_request.route_mode='sequential' and v_current.approver_id is distinct from v_user then
    raise exception 'step_required: The assigned reviewer must decide first.' using errcode='42501';
  end if;
  if v_current.approver_id = v_user then
    v_acting := v_current.position;
  elsif v_final.approver_id = v_user then
    v_acting := v_final.position;
  elsif app.has_permission(v_request.organization_id, 'org.manage') then
    v_acting := v_final.position; -- organization owner override
    v_override := true;
  else
    raise exception 'not_approver' using errcode = '42501';
  end if;
  -- Being named on a step is not enough: the approver must still hold the
  -- approval permission at a scope that reaches the requester.
  if not app.has_permission(v_request.organization_id, app.request_decide_permission(v_request.kind), v_request.requester_id) then
    raise exception 'forbidden: you no longer have approval access for this person' using errcode = '42501';
  end if;

  update public.approval_steps set status = 'skipped'
  where request_id = p_request_id and position < v_acting and status in ('waiting', 'pending');
  update public.approval_steps
  set status = case when p_decision = 'approve' then 'approved'::public.step_status else 'returned'::public.step_status end,
      decided_by = v_user, decided_at = now(), reason = v_reason
  where request_id = p_request_id and position = v_acting;

  if p_decision = 'approve' and v_acting < v_final.position then
    update public.approval_steps set status = 'pending' where request_id = p_request_id and position = v_acting + 1 and status = 'waiting';
  else
    update public.approval_requests
    set status = case when p_decision = 'approve' then 'approved'::public.request_status else 'returned'::public.request_status end,
        decided_at = now()
    where id = p_request_id;
  end if;

  insert into public.audit_events (organization_id, actor_id, action, entity, entity_id, data)
  values (v_request.organization_id, v_user, 'request.' || p_decision, 'approval_request', p_request_id::text,
          jsonb_build_object('step', v_acting, 'reason', v_reason, 'override', v_override));
  select * into v_request from public.approval_requests where id = p_request_id;
  return v_request;
end $$;

-- A manager receives an escalation on inbox refresh, never extra decision rights.
create or replace function public.workforce_inbox(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  org uuid := p_organization_id;
  today date;
  due integer;
  escalated integer;
begin
  if not app.is_member(org) then raise exception 'Membership required' using errcode='42501'; end if;
  select (now() at time zone time_zone)::date into today from public.organizations where id=org;
  if not exists(select 1 from public.notifications where organization_id=org and user_id=auth.uid() and reminder_date=today) then
    select count(*) into escalated from public.approval_steps s join public.approval_requests r on r.id=s.request_id
      where s.organization_id=org and r.organization_id=org and s.approver_id=auth.uid() and s.level='manager'
        and s.status='waiting' and r.status='pending' and r.created_at<=now()-make_interval(hours=>r.escalate_hours)
        and app.has_permission(org,app.request_decide_permission(r.kind),r.requester_id);
    select count(*) into due from (
      select r.id from public.approval_steps s join public.approval_requests r on r.id=s.request_id
        where s.organization_id=org and r.organization_id=org and s.approver_id=auth.uid()
          and s.status='pending' and r.status='pending' and r.created_at<=now()-make_interval(hours=>r.remind_hours)
          and app.has_permission(org,app.request_decide_permission(r.kind),r.requester_id)
      union all
      select a.id from app.workforce_time_state a cross join lateral app.workforce_chain(org,a.user_id) c
        where a.organization_id=org and a.status='pending' and a.issued_at<=now()-interval '24 hours'
          and auth.uid()=any(c.managers) and a.reporting_path=c.path
          and not app.workforce_locked(org,a.user_id,date_trunc('week',a.work_date::timestamp)::date)
    ) pending;
    if due+escalated>0 then
      insert into public.notifications(organization_id,user_id,kind,params,href,reminder_date)
        values(org,auth.uid(),'approval_needed',jsonb_build_object('count',(due+escalated)::text)||case when escalated>0 then jsonb_build_object('escalated',escalated::text) else '{}'::jsonb end,'/more/approvals',today)
        on conflict do nothing;
    end if;
  end if;
  return app.read_workforce_inbox(org);
end $$;

-- Only named current reviewers may batch ordinary steps. A manager override,
-- a time adjustment or a payroll release still requires individual review.
create function public.decide_request_batch(p_organization_id uuid,p_actor uuid,p_items jsonb,p_decision text,p_reason text)
returns int language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; item jsonb; n integer:=0; row_id uuid;
begin
 if auth.uid() is null or p_actor is distinct from auth.uid() or not app.is_member(tenant)
   then raise exception 'forbidden' using errcode='42501'; end if;
 if jsonb_typeof(p_items) is distinct from 'array' or pg_column_size(p_items)>14000
   or p_decision is null or p_decision not in ('approve','return') or length(coalesce(p_reason,''))>500
   or (p_decision='return' and coalesce(length(btrim(p_reason)),0)=0)
   then raise exception 'Invalid batch' using errcode='22023'; end if;
 if jsonb_array_length(p_items) not between 1 and 25
   or (select count(distinct x->>'id') from jsonb_array_elements(p_items)x)<>jsonb_array_length(p_items)
   then raise exception 'Choose up to 25 distinct requests' using errcode='22023'; end if;
 perform app.accounting_tenant_lock(tenant);
 for item in select value from jsonb_array_elements(p_items) order by value->>'id' loop
   select r.id into row_id from public.approval_requests r join public.approval_steps s on s.request_id=r.id
    where r.organization_id=tenant and s.organization_id=tenant and r.requester_id<>p_actor
      and r.status='pending' and s.status='pending' and s.approver_id=p_actor
      and r.id=(item->>'id')::uuid
      and item=jsonb_build_object('id',r.id,'requesterId',r.requester_id,'level',s.level)
    for update of r,s;
   if not found then raise exception 'review_changed: Refresh the selected requests.' using errcode='40001'; end if;
   perform public.decide_request(row_id,p_decision,p_reason);
   n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function app.approval_rules(uuid),app.reroute_pending_requests(uuid),
 public.approval_routing(uuid),public.save_approval_routing(uuid,uuid,int,jsonb),
 public.decide_request_batch(uuid,uuid,jsonb,text,text) from public,anon,authenticated,service_role;
grant execute on function public.approval_routing(uuid),public.save_approval_routing(uuid,uuid,int,jsonb),
 public.decide_request_batch(uuid,uuid,jsonb,text,text) to authenticated;
