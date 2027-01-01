\set ON_ERROR_STOP on
begin;
\ir p0_3_fixture.sql
create function pg_temp.login(n int) returns void language sql as $$select set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true)$$;
-- The same team and department contain a supervisor, a report and a peer.
insert into auth.users(id) select pg_temp.u(i) from generate_series(5,7)i;
insert into public.departments(id,organization_id,name) values(pg_temp.u(8),pg_temp.org(),'Example');
insert into public.teams(id,organization_id,name,department_id) values(pg_temp.u(9),pg_temp.org(),'Shared',pg_temp.u(8));
insert into public.memberships(organization_id,user_id,status) select pg_temp.org(),pg_temp.u(i),'active' from generate_series(5,7)i;
insert into public.membership_roles(membership_id,role_id)
 select m.id,r.id from public.memberships m join public.roles r on r.organization_id is null
 and r.key=case when m.user_id=pg_temp.u(5) then 'supervisor' when m.user_id=pg_temp.u(6) then 'manager' else 'hr' end
 where m.organization_id=pg_temp.org() and m.user_id in (pg_temp.u(5),pg_temp.u(6),pg_temp.u(7));
update public.memberships set department_id=pg_temp.u(8) where organization_id=pg_temp.org();
insert into public.team_members(organization_id,team_id,membership_id) select organization_id,pg_temp.u(9),id
 from public.memberships where organization_id=pg_temp.org();
update public.memberships set reports_to=(select id from public.memberships where user_id=pg_temp.u(5)) where user_id=pg_temp.u(2);
update public.memberships set reports_to=(select id from public.memberships where user_id=pg_temp.u(6)) where user_id=pg_temp.u(5);
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key)
 select pg_temp.org(),pg_temp.u(i),'clock_in','2026-02-01T00:00Z','mobile','new-test-clock-'||i from generate_series(2,3)i;
select pg_temp.login(2);
create temp table asked as select (public.submit_request(pg_temp.org(),'day_off','{"start":"2026-12-04","end":"2026-12-04"}')).id;
grant select on asked to authenticated;
set local role authenticated;
select pg_temp.login(5);
select pg_temp.expect(exists(select from public.attendance_events where user_id=pg_temp.u(2))
 and not exists(select from public.attendance_events where user_id=pg_temp.u(3)),'supervisor only sees a reporting employee');
select pg_temp.expect(exists(select from public.approval_requests where id=(select id from asked)),'current reviewer can see requests');
select pg_temp.login(6);
select pg_temp.expect(exists(select from public.attendance_events where user_id=pg_temp.u(2))
 and not exists(select from public.attendance_events where user_id=pg_temp.u(3)),'manager only sees reporting chain');
select pg_temp.expect((select shift_start is null and schedule_history is null and location='' and reports_to_user is null
 from public.schedule_directory(pg_temp.org()) where user_id=pg_temp.u(3)),'shared team does not expose private schedule');
select pg_temp.expect(not app.has_permission(pg_temp.org(),'schedule.manage',pg_temp.u(3)),'no schedule edit via department');
select pg_temp.login(7);
select pg_temp.expect((select count(distinct user_id)=2 from public.attendance_events where user_id in (pg_temp.u(2),pg_temp.u(3))),
 'HR reads authorized attendance');
reset role;
update public.memberships set reports_to=(select id from public.memberships where user_id=pg_temp.u(1)) where user_id=pg_temp.u(2);
set local role authenticated;
select pg_temp.login(5);
select pg_temp.expect(not exists(select from public.attendance_events where user_id=pg_temp.u(2))
 and not exists(select from public.approval_requests where id=(select id from asked))
 and not exists(select from public.approval_steps where request_id=(select id from asked)),'old reviewer no longer sees private records');
select pg_temp.login(6);
select pg_temp.expect(not app.has_permission(pg_temp.org(),'attendance.view',pg_temp.u(2)),'same department does not preserve access');
select pg_temp.login(2);
select pg_temp.expect(exists(select from public.approval_requests where id=(select id from asked)),'employee retains own request');
rollback;
