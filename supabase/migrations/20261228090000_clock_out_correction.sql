-- Date-only legacy reviews have no punch side effect. Every correction
-- that writes a clock-out must match an open shift at both decision points.
create function app.validate_clock_out() returns trigger language plpgsql security definer set search_path='' as $$
declare
  zone text;
  workday date;
  requested timestamptz;
  started timestamptz;
  prior public.attendance_event_type;
  following public.attendance_event_type;
begin
  if new.kind<>'correction' or not (new.payload?'requestedAt') or
    (tg_op='UPDATE' and new.status<>'approved') then return new; end if;
  perform app.accounting_tenant_lock(new.organization_id);
  select time_zone into zone from public.organizations where id=new.organization_id;
  workday:=(new.payload->>'date')::date;
  requested:=(new.payload->>'requestedAt')::timestamptz;
  if requested is null or workday is null or not isfinite(workday) or not isfinite(requested) or requested>now()
    or length(btrim(coalesce(new.payload->>'note',''))) not between 3 and 500 then
    raise exception 'Check the time and reason' using errcode='22023';
  end if;
  if app.workforce_locked(new.organization_id,new.requester_id,workday-extract(isodow from workday)::int+1) then
    raise exception 'Locked workday' using errcode='42501';
  end if;
  if exists(select from public.approval_requests r where r.organization_id=new.organization_id
    and r.requester_id=new.requester_id and r.kind='correction' and r.status='pending'
    and r.payload->>'date'=workday::text and r.id<>new.id) then
    raise exception 'Correction already pending' using errcode='23505';
  end if;
  select max(occurred_at) into started from public.attendance_events where organization_id=new.organization_id
    and user_id=new.requester_id and type='clock_in' and occurred_at<requested;
  select type into prior from public.attendance_events where organization_id=new.organization_id
    and user_id=new.requester_id and occurred_at<requested order by occurred_at desc,created_at desc,id desc limit 1;
  select type into following from public.attendance_events where organization_id=new.organization_id
    and user_id=new.requester_id and occurred_at>=requested order by occurred_at,created_at,id limit 1;
  if (started at time zone zone)::date is distinct from workday or requested-started>interval '24 hours'
    or prior='clock_out' or (following is not null and following<>'clock_in')
    or exists(select from public.attendance_events where organization_id=new.organization_id
      and user_id=new.requester_id and occurred_at=requested) then
    raise exception 'No matching open shift' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function app.validate_clock_out() from public,anon,authenticated,service_role;
create trigger check_clock_out before insert or update of status on public.approval_requests
 for each row execute function app.validate_clock_out();
