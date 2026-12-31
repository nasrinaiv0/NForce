-- Only called by scripts/test-db.sh, inside its disposable socket-only cluster.
-- Keep one shift paused across the dump and change the policy during lunch.
\set ON_ERROR_STOP on
begin;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
insert into auth.users(id,email,email_confirmed_at) values
 ('b8af0000-0000-0000-0000-000000000001','test-owner@recovery.example',now()),
 ('b8af0000-0000-0000-0000-000000000002','test-employee@recovery.example',now());
set local role authenticated;
select set_config('request.jwt.claim.sub','b8af0000-0000-0000-0000-000000000001',true);
select public.create_organization('Restore rehearsal') as org \gset
select public.add_member_by_email(:'org','test-employee@recovery.example','staff',auth.uid(),null,'Tester');
select set_config('request.jwt.claim.sub','b8af0000-0000-0000-0000-000000000002',true);
select public.sync_clock_event(:'org',auth.uid(),'clock_in','recovery-shift','web');
select id as work_session from public.attendance_events where organization_id=:'org'
 and user_id=auth.uid() and idempotency_key='recovery-shift' \gset
select public.tag_clock_activity(:'org',auth.uid(),'meeting','recovery-meeting','web',:'work_session',0);
select public.tag_clock_activity(:'org',auth.uid(),'lunch','recovery-lunch','web',:'work_session',0);
select set_config('request.jwt.claim.sub','b8af0000-0000-0000-0000-000000000001',true);
select public.save_hours_settings(:'org',0,(public.hours_settings(:'org')->'rule')||'{"unpaid":["meeting"]}');
commit;
