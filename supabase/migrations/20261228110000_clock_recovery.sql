-- A lost response and a punch that never arrived have different outcomes.
-- Keep the trusted link private: request JSON alone never authorizes a punch.
create table app.clock_recovery (
  organization_id uuid not null,
  user_id uuid not null,
  receipt text not null,
  event_type public.attendance_event_type not null,
  device_time timestamptz not null,
  request_id uuid not null unique references public.approval_requests(id) on delete cascade,
  primary key(organization_id,user_id,receipt)
);
alter table app.clock_recovery enable row level security;
revoke all on app.clock_recovery from public,anon,authenticated,service_role;

create function public.clock_for_actor(p_organization_id uuid,p_actor uuid,p_type public.attendance_event_type,
  p_idempotency_key text,p_source public.attendance_source)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or p_actor is distinct from auth.uid() then raise exception 'Session changed' using errcode='42501'; end if;
  perform public.record_attendance_event(p_organization_id,p_type,p_idempotency_key,p_source);
end $$;

-- An original HTTP call may finish after its recovery was submitted.
create function app.clock_receipt_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from app.clock_recovery c join public.approval_requests r on r.id=c.request_id
    where c.organization_id=new.organization_id and c.user_id=new.user_id and c.receipt=new.idempotency_key
      and (r.status<>'approved' or new.source<>'correction' or new.type<>c.event_type or new.occurred_at<>c.device_time)) then
    raise exception 'Clock action already sent for review' using errcode='23505';
  end if;
  return new;
end $$;
create trigger clock_receipt_guard before insert on public.attendance_events
  for each row execute function app.clock_receipt_guard();

-- Resolve only the most recent interruption. Never splice a delayed action
-- into an already recorded sequence or change an approved week.
create function app.check_recovery(org uuid,actor uuid,action public.attendance_event_type,instant timestamptz)
returns date language plpgsql set search_path='' as $$
declare
  prior public.attendance_events;
  zone text;
  start_at timestamptz;
  workday date;
  monday date;
begin
  if instant is null or not isfinite(instant) or instant>clock_timestamp() or action is null then
    raise exception 'Invalid device time or action' using errcode='22023';
  end if;
  select * into prior from public.attendance_events where organization_id=org and user_id=actor
    order by occurred_at desc,created_at desc,id desc limit 1;
  if prior.occurred_at>=instant or not coalesce(case
    when prior.type is null or prior.type='clock_out' then action='clock_in'
    when prior.type='break_start' then action in ('break_end','clock_out')
    else action in ('break_start','clock_out') end,false) then
    raise exception 'Attendance has changed. Ask your supervisor to review the timesheet.' using errcode='22023';
  end if;
  select time_zone into zone from public.organizations where id=org;
  if action='clock_in' then start_at:=instant;
  else
    select max(occurred_at) into start_at from public.attendance_events
      where organization_id=org and user_id=actor and type='clock_in';
    if start_at is null or instant-start_at>interval '24 hours' then raise exception 'No matching shift' using errcode='22023'; end if;
  end if;
  workday:=(start_at at time zone zone)::date;
  monday:=date_trunc('week',workday::timestamp)::date;
  if app.workforce_locked(org,actor,monday) or exists(select from public.timesheets
      where organization_id=org and user_id=actor and period_start=monday and status not in ('draft','returned'))
    or exists(select from app.accounting_period_manifest where organization_id=org and period_start=monday and sealed) then
    raise exception 'Week is under review or locked' using errcode='42501';
  end if;
  return workday;
end $$;

create function public.recover_clock_event(p_organization_id uuid,p_actor uuid,p_type public.attendance_event_type,
  p_key text,p_device_time timestamptz)
returns text language plpgsql security definer set search_path='' as $$
declare
  org uuid:=p_organization_id;
  prior public.attendance_event_type;
  saved app.clock_recovery;
  workday date;
  req public.approval_requests;
  label text;
begin
  if auth.uid() is null or p_actor is distinct from auth.uid() or not app.has_permission(org,'attendance.clock',p_actor) then
    raise exception 'Session changed or access denied' using errcode='42501';
  end if;
  if coalesce(length(p_key),0) not between 8 and 128 then raise exception 'Invalid receipt' using errcode='22023'; end if;
  perform app.accounting_tenant_lock(org);
  select type into prior from public.attendance_events where organization_id=org and user_id=p_actor and idempotency_key=p_key;
  if found then
    if prior is distinct from p_type then raise exception 'Receipt mismatch' using errcode='23505'; end if;
    return 'recorded';
  end if;
  select * into saved from app.clock_recovery where organization_id=org and user_id=p_actor and receipt=p_key;
  if found then
    if saved.event_type is distinct from p_type or saved.device_time is distinct from p_device_time then
      raise exception 'Receipt mismatch' using errcode='23505';
    end if;
    return (select status::text from public.approval_requests where id=saved.request_id);
  end if;
  workday:=app.check_recovery(org,p_actor,p_type,p_device_time);
  if exists(select from public.approval_requests r where organization_id=org and requester_id=p_actor
    and kind='correction' and status='pending' and r.payload->>'date'=workday::text) then
    raise exception 'A correction is already pending for this workday' using errcode='23505';
  end if;
  select 'Offline · '||replace(p_type::text,'_',' ')||' · '||
    to_char(p_device_time at time zone time_zone,'YYYY-MM-DD HH24:MI:SS')||' '||time_zone into label
    from public.organizations where id=org;
  req:=public.submit_request(org,'correction',jsonb_build_object('kind','correction','date',workday,'note',label));
  insert into app.clock_recovery values(org,p_actor,p_key,p_type,p_device_time,req.id);
  return 'pending';
end $$;

create function app.apply_recovered_clock() returns trigger language plpgsql security definer set search_path='' as $$
declare c app.clock_recovery;
begin
  select * into c from app.clock_recovery where request_id=new.id and organization_id=new.organization_id and user_id=new.requester_id;
  if not found then return new; end if;
  perform app.accounting_tenant_lock(c.organization_id);
  if not exists(select 1 from public.memberships where organization_id=c.organization_id and user_id=c.user_id and status='active') then
    raise exception 'Inactive member' using errcode='42501';
  end if;
  perform app.check_recovery(c.organization_id,c.user_id,c.event_type,c.device_time);
  insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key,note)
    values(c.organization_id,c.user_id,c.event_type,c.device_time,'correction',c.receipt,'Reviewed offline punch '||new.id::text);
  return new;
end $$;
create trigger apply_recovered_clock after update of status on public.approval_requests
  for each row when(old.status='pending' and new.status='approved' and new.kind='correction')
  execute function app.apply_recovered_clock();

revoke all on function app.clock_receipt_guard(),app.apply_recovered_clock(),
  app.check_recovery(uuid,uuid,public.attendance_event_type,timestamptz),
  public.clock_for_actor(uuid,uuid,public.attendance_event_type,text,public.attendance_source),
  public.recover_clock_event(uuid,uuid,public.attendance_event_type,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.clock_for_actor(uuid,uuid,public.attendance_event_type,text,public.attendance_source),
  public.recover_clock_event(uuid,uuid,public.attendance_event_type,text,timestamptz) to authenticated;
