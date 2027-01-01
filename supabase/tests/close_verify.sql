-- Run solely against the restored copy in the disposable local cluster.
\set ON_ERROR_STOP on
begin;
set local time zone 'America/Los_Angeles';
\ir close_helpers.sql

select id as evidence from app.ph_payroll_attestation
 where organization_id=pg_temp.org() and kind='week' \gset
set local role authenticated;
select pg_temp.actor(4);
select pg_temp.expect(pg_temp.post_week(:'evidence') @> '{"revision":1}',
 'replaying the posted receipt after restore is idempotent');
select pg_temp.expect(pg_temp.finance() @> '{"external":false,"entries":[{"net":"44625","debit":"190625","credit":"190625",
 "records":1,"holds":0,"disputes":0,"differences":0,"replacements":0}]}','restored accrual balances to the cent');
select pg_temp.expect(pg_temp.audit_row() @> '{"scope":"payroll","amounts":{"netCents":"44625"},
 "releaseStatus":"released","privateNote":"restricted synthetic note"}','payroll retains its private evidence');

select pg_temp.actor(2);
select pg_temp.expect(pg_temp.statement() @> '{"summary":{"netCents":"44625","revision":1},"paymentConfirmed":false}',
 'employee sees released pay without claiming a transfer');
select pg_temp.expect(pg_temp.audit_row() @> '{"scope":"self","amounts":{"netCents":"44625"},"workedSeconds":"32400"}'
 and not pg_temp.audit_row()?'privateNote','own hours and released amount only');
select pg_temp.denied('select pg_temp.finance()','42501','employee cannot inspect the payroll register');

do $$
declare leader int; report jsonb; hours jsonb;
begin
 foreach leader in array array[5,6] loop
   perform pg_temp.actor(leader);
   report:=pg_temp.audit_row();
   perform pg_temp.expect(report @> '{"scope":"team","finding":"verified","workedSeconds":"32400","overtimeSeconds":"3600","revision":1}'
     and report-array['scope','userId','name','periodStart','periodEnd','revision','workedSeconds','overtimeSeconds','finding','completedAt']='{}',
     'restored manager and supervisor see only hours and the finding');
   hours:=public.working_hours(pg_temp.org(),pg_temp.u(2),'2026-01-12','2026-01-18',1);
   perform pg_temp.expect(hours->>'mode'='view' and jsonb_array_length(hours->'days')=7 and hours#>'{days,0}' @>
     '{"date":"2026-01-12","schedule":{"source":"snapshot"},"locked":true,"lockedAdjustment":15,"tagsKnown":true}'
      and (select sum((item#>>'{final,seconds}')::numeric)=32400
        and sum((item#>>'{final,seconds}')::numeric) filter(where (item#>>'{final,night}')::boolean)=25200
        and sum((item#>>'{final,seconds}')::numeric) filter(where (item#>>'{final,ot}')::boolean)=3600
        from jsonb_array_elements(hours#>'{days,0,work}') item),
      'locked overnight shift has nine worked, seven night and one overtime hour');
   perform pg_temp.expect((select count(*)=7 and bool_and(e.evidence->>'locked'='true') and
      bool_and(e.evidence->'tags'='[]' and e.evidence->>'tagsKnown'='false') and
      min((e.evidence->>'lockedAdjustment')::int)=0 and max((e.evidence->>'lockedAdjustment')::int)=15
      from public.report_time_inputs(pg_temp.org(),auth.uid(),'2026-01-12','2026-01-18',pg_temp.u(2)) e
      where e.user_id=pg_temp.u(2)), 'attendance report reads the frozen week without activity history');
   perform pg_temp.denied('select pg_temp.finance()','42501','reporting chain has no monetary register');
 end loop;
end $$;

reset role;
select pg_temp.expect((select count(*)=4 and min(occurred_at)='2026-01-12 22:15+08'
 from public.attendance_events where organization_id=pg_temp.org()),'original late clock-in and lunch are preserved');
select pg_temp.expect((select count(*)=1 from app.ph_monetary_snapshot where organization_id=pg_temp.org())
 and (select count(*)=1 from app.ph_payroll_journal where organization_id=pg_temp.org())
 and (select count(*)=1 from app.ph_employee_payroll_release where organization_id=pg_temp.org()),
 'exactly one snapshot, journal and private release after replay');
-- A recovered snapshot does not freeze permission to read an employee.
update public.memberships set reports_to=null where user_id=pg_temp.u(2) and organization_id=pg_temp.org();
set local role authenticated;
select pg_temp.actor(5);
select pg_temp.expect(not exists(select from public.report_time_inputs(pg_temp.org(),auth.uid(),'2026-01-12','2026-01-18',null)
 where user_id=pg_temp.u(2)),'reports omit a transferred employee after restore');
select pg_temp.expect(pg_temp.audit_row() is null,'report transfer removes audit access after recovery');
select pg_temp.denied($$select public.working_hours(pg_temp.org(),pg_temp.u(2),'2026-01-12','2026-01-18',1)$$,
 '42501','former manager cannot reopen the daily drilldown after restore');
rollback;
