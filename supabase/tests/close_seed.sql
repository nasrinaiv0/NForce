-- One synthetic pay cycle. Only the local test runner calls this before dumping.
-- Server times for a historical shift are fixture inputs in the local auth shim.
\set ON_ERROR_STOP on
begin;
set local time zone 'UTC';
\ir close_helpers.sql

insert into auth.users(id) select pg_temp.u(i) from generate_series(1,6) i;
insert into public.organizations(id,name,time_zone) values(pg_temp.org(),'Closed week fixture','Asia/Manila');
insert into public.memberships(id,organization_id,user_id,status,shift_start,shift_end)
 select pg_temp.u(i+20),pg_temp.org(),pg_temp.u(i),'active','22:00','07:00' from generate_series(1,6) i;
update public.memberships set reports_to=pg_temp.u(20+boss)
 from (values(2,6),(6,5),(5,1)) v(i,boss)
 where user_id=pg_temp.u(i) and organization_id=pg_temp.org();
insert into public.membership_roles(membership_id,role_id)
 select pg_temp.u(i+20),r.id from (values
 (1,'owner'),(2,'staff'),(3,'payroll'),(4,'payroll'),(5,'manager'),(6,'supervisor')
 ) v(i,role_key) join public.roles r on r.key=role_key and r.organization_id is null;

select pg_temp.actor(1);
insert into app.ph_employment_history(organization_id,user_id,effective_on,recorded_at,status,pay_basis,rate_php,
 site_reference,wage_order_reference,evidence_reference,recorded_by)
select pg_temp.org(),pg_temp.u(i),'2026-01-01','2026-01-01Z',case when i=2 then 'employed' else 'separated' end,
 case when i=2 then 'daily' end,case when i=2 then 600 end,case when i=2 then 'site' end,case when i=2 then 'wage' end,
 'fictional history',pg_temp.u(1) from generate_series(1,6)i;
insert into app.ph_employment_history values(pg_temp.org(),pg_temp.u(2),'2026-01-13','2026-01-13Z','separated',null,null,null,null,'fixture separation',pg_temp.u(1));
insert into app.accounting_period_manifest values(pg_temp.org(),'2026-01-12','Asia/Manila','attested fictional roster',pg_temp.u(1),false);
insert into app.accounting_roster_day values(pg_temp.org(),'2026-01-12',pg_temp.u(2),'2026-01-12',480,0,'fixture policy');
select app.ph_record_workday(pg_temp.org(),'2026-01-12',pg_temp.u(2),'2026-01-12','2026-01-12 22:00+08',
 '{"2026-01-12":"ordinary","2026-01-13":"ordinary"}','fixture calendar');
update app.accounting_period_manifest set sealed=true where organization_id=pg_temp.org();

insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key) values
 (pg_temp.org(),pg_temp.u(2),'clock_in','2026-01-12 22:15+08','web','close-in'),
 (pg_temp.org(),pg_temp.u(2),'break_start','2026-01-13 02:00+08','web','close-lunch'),
 (pg_temp.org(),pg_temp.u(2),'break_end','2026-01-13 03:00+08','web','close-back'),
 (pg_temp.org(),pg_temp.u(2),'clock_out','2026-01-13 08:00+08','web','close-out');
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.org(),'synthetic review',pg_temp.u(1),now()+interval '1 day');
insert into app.week_review_access(organization_id,period_start,enabled_by,evidence,expires_at)
 values(pg_temp.org(),'2026-01-12',pg_temp.u(1),'single fictional week',now()+interval '1 day');

create function pg_temp.board(scope text default 'payroll') returns jsonb language sql as $$
 select public.week_review(pg_temp.org(),auth.uid(),'2026-01-12',scope)
$$;
create function pg_temp.act(op text,target int default null,d date default null) returns jsonb language sql as $$
 select public.apply_week_review(pg_temp.org(),auth.uid(),'2026-01-12',op,pg_temp.u(target),d,
  pg_temp.board(case when op='submit' then 'self' else 'payroll' end)->>'version',
  case when op='submit' then null else 'fictional supporting evidence' end,'close-week-'||op)
$$;
set local role authenticated;
select pg_temp.actor(2);
select public.submit_request(pg_temp.org(),'overtime','{"date":"2026-01-12","minutes":60}');
select pg_temp.actor(6);
select public.decide_request((select id from public.approval_requests where organization_id=pg_temp.org() and kind='overtime'),'approve');
select pg_temp.actor(5);
select public.decide_request((select id from public.approval_requests where organization_id=pg_temp.org() and kind='overtime'),'approve');
select pg_temp.actor(6);
select public.issue_time_ranges(pg_temp.org(),pg_temp.u(2),'2026-01-12',15,'Earlier start verified','close-time-adjustment',
 '[{"start":"2026-01-12T22:00:00+08:00","end":"2026-01-12T22:15:00+08:00"}]');
select pg_temp.actor(2);
select pg_temp.expect(pg_temp.board('self') @> '{"rows":[{"minutes":525,"state":"pending","canSubmit":false}]}',
 'pending correction prevents early submission');
select pg_temp.actor(5);
select public.decide_time_adjustment(pg_temp.org(),(public.workforce_adjustments(pg_temp.org())->0->>'id')::uuid,true);
select pg_temp.actor(3);
select pg_temp.act('review',2,'2026-01-12');
select pg_temp.actor(2);
select pg_temp.expect(pg_temp.board('self') @> '{"rows":[{"minutes":540,"canSubmit":true}]}','reviewed overnight shift includes approved time');
select pg_temp.act('submit',2);
select pg_temp.actor(6);
select public.decide_request((select id from public.approval_requests where organization_id=pg_temp.org() and kind='timesheet'),'approve');
select pg_temp.actor(5);
select public.decide_request((select id from public.approval_requests where organization_id=pg_temp.org() and kind='timesheet'),'approve');
select pg_temp.actor(3);
select pg_temp.act('prepare');
select pg_temp.actor(4);
select pg_temp.act('lock');
select pg_temp.expect(pg_temp.board() @> '{"locked":true,"rows":[{"minutes":540}]}','independent lock covers nine hours');
reset role;

\ir payroll_week_evidence.sql
select id as evidence from ev where kind='week' \gset
insert into app.payroll_posting_access(organization_id,attestation_id,purpose,verified_by,evidence,expires_at)
 values(pg_temp.org(),:'evidence','post',pg_temp.u(1),'one fictional record',now()+interval '1 day');
set local role authenticated;
select pg_temp.expect(pg_temp.post_week(:'evidence') @> '{"revision":1}','only the approved source posts');
select pg_temp.expect(pg_temp.finance() @> '{"external":false,"entries":[{"records":1,"holds":1,"differences":0}]}','unreleased week is on hold');
select public.payroll_audit_finish(pg_temp.org(),auth.uid(),'2026-01-12',pg_temp.u(2),1,'verified','restricted synthetic note');
select pg_temp.actor(2);
select pg_temp.expect(pg_temp.audit_row()->>'finding'='verified' and not pg_temp.audit_row()?'amounts','finding visible before release without amounts');
select pg_temp.denied('select pg_temp.statement()','P0001','no personal payslip until independent release');
select pg_temp.actor(4);
select public.payroll_release_request(pg_temp.org(),auth.uid(),'2026-01-12',pg_temp.u(2),1)->>'requestId' as release_id \gset
select pg_temp.actor(3);
select public.payroll_release_approve(pg_temp.org(),auth.uid(),'2026-01-12',pg_temp.u(2),1,:'release_id');
select pg_temp.expect(pg_temp.finance() @> '{"entries":[{"holds":0,"differences":0,"net":"44625"}]}',
 'release balances without sending any payments');
commit;
