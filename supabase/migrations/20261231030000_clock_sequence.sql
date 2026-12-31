-- Pending. Retry an ordered set of interrupted actions for one shift.
-- One transaction, no device time, no partial insert and no cross-shift replay.
create table app.clock_sequences(
 organization_id uuid not null,
 user_id uuid not null,
 receipt text not null,
 actions jsonb not null check(jsonb_typeof(actions)='array' and jsonb_array_length(actions) between 1 and 24),
 clock_in uuid not null references public.attendance_events(id),
 synchronized_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,user_id,receipt),
 foreign key (organization_id,user_id) references public.memberships(organization_id,user_id)
);
alter table app.clock_sequences enable row level security;
revoke all on app.clock_sequences from public,anon,authenticated,service_role;
create trigger preserve_clock_sequence before update or delete on app.clock_sequences
 for each row execute function app.keep_time_evidence();

create function public.sync_clock_sequence(p_organization_id uuid,p_actor uuid,
 p_source public.attendance_source,p_actions jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
 tenant uuid:=p_organization_id;
 first_key text;
 original jsonb;
 action jsonb;
 idx int:=0;
 receipt text;
 kind text;
 expected jsonb;
 tag text;
 policy_version int;
 shift_id uuid;
 previous text;
 latest text;
 replay text;
begin
 if auth.uid() is null or auth.uid() is distinct from p_actor or not app.has_permission(tenant,'attendance.clock',p_actor)
  then raise exception 'forbidden' using errcode='42501'; end if;
 if p_source is null or p_source not in ('mobile','web') or jsonb_typeof(p_actions) is distinct from 'array'
   or pg_column_size(p_actions)>16384 then raise exception 'Invalid clock sequence' using errcode='22023'; end if;
 if jsonb_array_length(p_actions) not between 1 and 24 or
    (select count(distinct elem->>'key') from jsonb_array_elements(p_actions) elem)<>jsonb_array_length(p_actions)
   then raise exception 'Invalid clock receipts' using errcode='22023'; end if;
 first_key:=p_actions->0->>'key';
 perform pg_advisory_xact_lock(hashtextextended(tenant::text||':'||p_actor::text,0));
 perform app.accounting_tenant_lock(tenant);
 if not app.has_permission(tenant,'attendance.clock',p_actor) then raise exception 'forbidden' using errcode='42501'; end if;
 select s.actions into original from app.clock_sequences s where s.organization_id=tenant and s.user_id=p_actor and s.receipt=first_key;
 if found then
   if original is distinct from p_actions then raise exception 'Clock order changed' using errcode='23505'; end if;
   return 'recorded';
 end if;
 for action in select value from jsonb_array_elements(p_actions) loop
   idx:=idx+1;
   kind:=action->>'type';
   receipt:=action->>'key';
   if kind is null or kind not in ('clock_in','activity','break_end','clock_out') or length(btrim(receipt)) not between 8 and 128
      or length(receipt)>128 or (kind='clock_in' and idx<>1) or (kind='clock_out' and idx<>jsonb_array_length(p_actions))
     then raise exception 'Invalid clock action' using errcode='22023'; end if;
   expected:=jsonb_build_object('type',kind,'key',receipt);
   if kind='activity' then
     tag:=action->>'activity';
     if tag is null or coalesce(action->>'policyVersion','')!~'^[0-9]{1,9}$' then
        raise exception 'Invalid activity policy' using errcode='22023'; end if;
     policy_version:=(action->>'policyVersion')::int;
     expected:=expected||jsonb_build_object('activity',tag,'policyVersion',policy_version);
   end if;
   if idx=1 and kind<>'clock_in' then
     select id into shift_id from public.attendance_events where organization_id=tenant and user_id=p_actor and type='clock_in'
       order by occurred_at desc,created_at desc,id desc limit 1;
     if shift_id is null or shift_id::text is distinct from (action->>'clockInId')
       then raise exception 'The shift changed' using errcode='22023'; end if;
     expected:=expected||jsonb_build_object('clockInId',shift_id);
   end if;
   if action is distinct from expected then raise exception 'Unexpected clock fields' using errcode='22023'; end if;

   if idx>1 then
     -- The initial request may have reached the server. Refuse to append if
     -- another device has advanced attendance since that receipt.
     select k into latest from (
        (select e.idempotency_key k,e.occurred_at t from public.attendance_events e
           where e.organization_id=tenant and e.user_id=p_actor order by occurred_at desc,created_at desc,id desc limit 1)
        union all
        (select m.receipt,m.happened_at from app.activity_mark m where m.organization_id=tenant and m.user_id=p_actor
           and m.clock_in=shift_id order by m.happened_at desc limit 1)
     ) entries order by t desc limit 1;
     if latest is distinct from previous then raise exception 'Attendance changed on another device' using errcode='22023'; end if;
     if exists(select from public.attendance_events e where e.organization_id=tenant and e.user_id=p_actor and e.idempotency_key=receipt)
       or exists(select from app.activity_mark m where m.organization_id=tenant and m.user_id=p_actor and m.receipt=(action->>'key'))
       then raise exception 'Clock receipt already used' using errcode='23505'; end if;
   end if;
   if kind='activity' then
     perform public.tag_clock_activity(tenant,p_actor,tag,receipt,p_source,shift_id,policy_version);
   else
     replay:=public.sync_clock_event(tenant,p_actor,kind::public.attendance_event_type,receipt,p_source);
     if replay is distinct from 'recorded' then raise exception 'Pending review' using errcode='22023'; end if;
     if kind='clock_in' then
       select e.id into shift_id from public.attendance_events e where e.organization_id=tenant and e.user_id=p_actor
          and e.type='clock_in' and e.idempotency_key=receipt;
       if shift_id is null then raise exception 'Missing clock-in' using errcode='22023'; end if;
     end if;
   end if;
   previous:=receipt;
 end loop;
 insert into app.clock_sequences(organization_id,user_id,receipt,actions,clock_in)
    values(tenant,p_actor,first_key,p_actions,shift_id);
 return 'recorded';
end $$;
revoke all on function public.sync_clock_sequence(uuid,uuid,public.attendance_source,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sync_clock_sequence(uuid,uuid,public.attendance_source,jsonb) to authenticated;
