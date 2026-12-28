-- New interruptions are ordinary server-timed events. Preserve the original
-- outcome of retries, including reviews that were submitted before this change.
create function public.sync_clock_event(p_organization_id uuid,p_actor uuid,p_type public.attendance_event_type,
  p_key text,p_source public.attendance_source)
returns text language plpgsql security definer set search_path='' as $$
declare
  org uuid:=p_organization_id;
  prior public.attendance_event_type;
  legacy app.clock_recovery;
  instant timestamptz;
begin
  if auth.uid() is null or p_actor is distinct from auth.uid() or not app.has_permission(org,'attendance.clock',p_actor) then
    raise exception 'Session changed or access denied' using errcode='42501';
  end if;
  if coalesce(length(p_key),0) not between 8 and 128 or p_type is null or p_source is null or p_source not in ('mobile','web') then
    raise exception 'Invalid receipt, action or source' using errcode='22023';
  end if;
  -- Serialize with ordinary punches, accounting close and corrections. Read
  -- the receipt after acquiring both locks in case the original call won.
  perform pg_advisory_xact_lock(hashtextextended(org::text || ':' || p_actor::text,0));
  perform app.accounting_tenant_lock(org);
  if not app.has_permission(org,'attendance.clock',p_actor) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  select type into prior from public.attendance_events
    where organization_id=org and user_id=p_actor and idempotency_key=p_key;
  if found then
    if prior is distinct from p_type then raise exception 'Receipt mismatch' using errcode='23505'; end if;
    return 'recorded';
  end if;
  select * into legacy from app.clock_recovery where organization_id=org and user_id=p_actor and receipt=p_key;
  if found then
    if legacy.event_type is distinct from p_type then raise exception 'Receipt mismatch' using errcode='23505'; end if;
    return (select status::text from public.approval_requests where id=legacy.request_id);
  end if;
  instant:=clock_timestamp();
  perform app.check_recovery(org,p_actor,p_type,instant);
  insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key,note)
    values(org,p_actor,p_type,instant,p_source,p_key,'Synced after reconnect');
  return 'recorded';
end $$;
revoke all on function public.sync_clock_event(uuid,uuid,public.attendance_event_type,text,public.attendance_source)
  from public,anon,authenticated,service_role;
grant execute on function public.sync_clock_event(uuid,uuid,public.attendance_event_type,text,public.attendance_source)
  to authenticated;

-- Rolling upgrade compatibility. Never use a legacy caller's device time.
create or replace function public.recover_clock_event(p_organization_id uuid,p_actor uuid,p_type public.attendance_event_type,
  p_key text,p_device_time timestamptz)
returns text language sql security definer set search_path='' as $$
  select public.sync_clock_event(p_organization_id,p_actor,p_type,p_key,'mobile');
$$;
