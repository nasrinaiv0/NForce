-- Run in the restored disposable copy, after comparing with the source.
\set ON_ERROR_STOP on
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','b8af0000-0000-0000-0000-000000000002',true);
do $$
declare tenant uuid; work_session uuid; h jsonb;
begin
 select id,organization_id into strict work_session,tenant from public.attendance_events
  where user_id=auth.uid() and idempotency_key='recovery-shift';
 h:=public.clock_activities(tenant);
 if h->>'active' is distinct from 'lunch' or h#>>'{items,-1,paid}' is distinct from 'false'
    or h#>>'{items,0,paid}' is distinct from 'true' or h->>'version' is distinct from '1'
    or h->'rule'->'unpaid' is distinct from '["meeting"]'::jsonb then
   raise exception 'Active shift or original paid flags missing'; end if;
 if exists(select from public.attendance_events where organization_id<>tenant or user_id<>auth.uid()) then
    raise exception 'Restored employee can see unrelated punches'; end if;
 begin
   perform 1 from app.activity_mark;
   raise exception 'Permission failure on restored private table';
 exception when insufficient_privilege then null; end;
 -- Replay the old receipt even though a different policy is now active.
 perform public.tag_clock_activity(tenant,auth.uid(),'lunch','recovery-lunch','web',work_session,0);
 if (select count(*) from public.attendance_events where type='break_start')<>1 then raise exception 'Duplicate pause'; end if;
 perform public.sync_clock_event(tenant,auth.uid(),'break_end','recovery-resume','web');
 perform public.sync_clock_event(tenant,auth.uid(),'clock_out','recovery-out','web');
 if (public.clock_activities(tenant)->'active') is distinct from 'null'::jsonb then raise exception 'Could not close restored shift'; end if;
 raise notice 'ok - restored active lunch, original paid flags, policy, receipt replay, employee isolation and new punches';
end $$;
rollback;
\ir p0_3_race_verify.sql
\ir p1_2_replay_race_verify.sql
\ir p1_4_receipt_race_verify.sql
\ir p1_4_maternity_race_verify.sql
