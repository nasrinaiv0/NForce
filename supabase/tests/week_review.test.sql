-- Fictional operational time, permissions and canonical accounting. Run on the local shim.
\set ON_ERROR_STOP on
begin;
set local timezone = 'America/Los_Angeles';

create function pg_temp.expect(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAILED: %',label; end if;
  raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text, state text, label text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate <> state then raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm; end if;
    raise notice 'ok - %',label;
    return;
  end;
  raise exception 'FAILED: % (no error)',label;
end $$;
create function pg_temp.u(i int) returns uuid language sql immutable as $$
  select ('fb280000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid
$$;
create function pg_temp.org() returns uuid language sql immutable as $$ select pg_temp.u(100) $$;
create function pg_temp.login(i int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',coalesce(pg_temp.u(i)::text,''),true)
$$;

-- A cross-department chain, an unrelated peer sharing team AND department,
-- a broken chain, a tenant role named "manager", and an executive with reports.
insert into auth.users(id,raw_user_meta_data)
select pg_temp.u(i),jsonb_build_object('full_name','Worker '||i) from generate_series(1,15) i;
insert into public.organizations(id,name,time_zone) values
  (pg_temp.org(),'Workforce fixture','Asia/Manila'), (pg_temp.u(101),'Other tenant','UTC');
insert into public.departments(id,organization_id,name)
values (pg_temp.u(201),pg_temp.org(),'A'),(pg_temp.u(202),pg_temp.org(),'B');
insert into public.memberships(id,organization_id,user_id,status,department_id,job_title)
select pg_temp.u(300+i),case when i=15 then pg_temp.u(101) else pg_temp.org() end,
       pg_temp.u(i),case when i=8 then 'suspended' else 'active' end::public.membership_status,
       case when i<>15 then pg_temp.u(case when i in (4,5,9) then 202 else 201 end) end,'Manager'
from generate_series(1,15) i;
update public.memberships m set reports_to=pg_temp.u(300+boss)
from (values (2,1),(3,2),(4,3),(5,4),(8,2),(9,8),(10,11),(12,13),(13,14),(1,14)) v(person,boss)
where m.user_id=pg_temp.u(person);
insert into public.teams(id,organization_id,name) values(pg_temp.u(401),pg_temp.org(),'Shared');
insert into public.team_members select pg_temp.org(),pg_temp.u(401),pg_temp.u(300+i) from unnest(array[2,3,6]) i;
insert into public.roles(organization_id,key,name) values(pg_temp.org(),'manager','Local alias');
insert into public.membership_roles(membership_id,role_id)
select pg_temp.u(300+i),r.id from (values
  (1,'manager'),(2,'manager'),(3,'supervisor'),(4,'staff'),(5,'staff'),(6,'staff'),
  (7,'payroll'),(8,'supervisor'),(9,'staff'),(10,'staff'),(11,'manager'),
  (12,'staff'),(13,'supervisor'),(14,'executive'),(15,'manager')
) v(i,role_key) join public.roles r on r.key=role_key
  and r.organization_id is not distinct from case when i=11 then pg_temp.org() end;
-- night boundary. The server must retain the original punches and classify
-- the additional interval, without turning an operational approval into pay.
set local timezone='UTC';
insert into app.ph_employment_history values
  (pg_temp.org(),pg_temp.u(4),'2024-01-01','2024-01-01Z','employed','daily',600,'site','wage','fictional employment',pg_temp.u(7));
insert into app.accounting_period_manifest values
  (pg_temp.org(),'2024-12-09','Asia/Manila','fictional week',pg_temp.u(7),false);
insert into app.accounting_roster_day values
  (pg_temp.org(),'2024-12-09',pg_temp.u(4),'2024-12-09',480,0,'fixture policy');
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.u(306),id from public.roles where organization_id is null and key='owner';
select pg_temp.login(6);
select app.ph_record_workday(pg_temp.org(),'2024-12-09',pg_temp.u(4),'2024-12-09','2024-12-09 14:00+08',
  '{"2024-12-09":"ordinary","2024-12-10":"ordinary"}','fictional workday evidence');
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key) values
  (pg_temp.org(),pg_temp.u(4),'clock_in','2024-12-09 14:00+08','mobile','ph-workforce-in'),
  (pg_temp.org(),pg_temp.u(4),'clock_out','2024-12-09 21:45+08','mobile','ph-workforce-out');

update app.accounting_period_manifest set sealed=true where organization_id=pg_temp.org() and period_start='2024-12-09';
insert into public.membership_roles(membership_id,role_id)
 select pg_temp.u(312),id from public.roles where organization_id is null and key='payroll';
create function pg_temp.board(scope text default 'payroll') returns jsonb language sql as $$
 select public.week_review(pg_temp.org(),auth.uid(),'2024-12-09',scope)
$$;
create function pg_temp.act(op text, tgt int, day date, receipt text, expected text default null) returns jsonb language sql as $$
 select public.apply_week_review(pg_temp.org(),auth.uid(),'2024-12-09',op,pg_temp.u(tgt),day,
  coalesce(expected,pg_temp.board(case when op='submit' then 'self' else 'payroll' end)->>'version'),
  case when op='submit' then null else 'fictional review evidence' end,receipt)
$$;
select pg_temp.login(7);
select pg_temp.denied($$select pg_temp.board()$$,'42501','no default access');
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.org(),'fiction only',pg_temp.u(14),now()+interval '2 days');
select pg_temp.denied($$select pg_temp.board()$$,'42501','read-only accounting grant insufficient');
insert into app.week_review_access(organization_id,period_start,enabled_by,evidence,expires_at)
 values(pg_temp.org(),'2024-12-09',pg_temp.u(14),'test week only',now()+interval '1 day');
set local role authenticated;
select pg_temp.denied($$select public.week_review(pg_temp.org(),pg_temp.u(4),'2024-12-09','payroll')$$,'42501','actor must match the active session');
select pg_temp.denied($$select * from app.week_review_access$$,'42501','private gate');
select pg_temp.denied($$select * from app.week_actions$$,'42501','private receipts');
select pg_temp.denied($$select public.week_review(pg_temp.org(),auth.uid(),'2024-12-16','payroll')$$,'42501','no adjacent access');
select pg_temp.login(2);
select pg_temp.denied($$select pg_temp.board()$$,'42501','Manager has no payroll permission');
select pg_temp.denied($$select pg_temp.board('self')$$,'42501','outside employee list');
select pg_temp.login(15);
select pg_temp.denied($$select pg_temp.board()$$,'42501','other tenant denied');
select pg_temp.login(4);
select pg_temp.expect(pg_temp.board('self') @> '{"rows":[{"minutes":465,"state":"draft","canSubmit":true}]}','own closed week only');
select pg_temp.denied($$select pg_temp.act('submit',5,null,'forged-submit')$$,'42501','cannot submit for a colleague');
create temp table memo as select pg_temp.board('self')->>'version' prior;
select pg_temp.login(3);
select public.issue_time_ranges(pg_temp.org(),pg_temp.u(4),'2024-12-09',30,'Worked past shift','add-late-evening',
 '[{"start":"2024-12-09T21:45:00+08:00","end":"2024-12-09T22:15:00+08:00"}]');
select pg_temp.login(4);
select pg_temp.denied($$select pg_temp.act('submit',4,null,'stale-version',(select prior from memo))$$,'40001','concurrent changes require refresh');
select pg_temp.expect(pg_temp.board('self')@>'{"rows":[{"state":"pending","canSubmit":false}]}','supervisor issue blocks submission');
select pg_temp.login(2);
select public.decide_time_adjustment(pg_temp.org(),(public.workforce_adjustments(pg_temp.org())->0->>'id')::uuid,true);
select public.issue_time_ranges(pg_temp.org(),pg_temp.u(4),'2024-12-09',-30,'Correct start','remove-afternoon',
 '[{"start":"2024-12-09T14:00:00+08:00","end":"2024-12-09T14:30:00+08:00"}]');
select pg_temp.login(7);
select pg_temp.expect(pg_temp.board() @> '{"rows":[{"state":"review","minutes":465,"changes":[{"delta":0,"state":"review","canReview":true}]}]}',
 'zero-net movement needs independent review');
select pg_temp.expect(jsonb_array_length(pg_temp.board()#>'{rows,0,changes,0,added}')=1 and
 jsonb_array_length(pg_temp.board()#>'{rows,0,changes,0,removed}')=1,'preserve both signs in the preview');
update memo set prior=pg_temp.board()->>'version';
select pg_temp.act('review',4,'2024-12-09','signed-review');
select pg_temp.act('review',4,'2024-12-09','signed-review',(select prior from memo));
select pg_temp.denied($$select pg_temp.act('review',4,'2024-12-09','signed-review')$$,'23505','no change under same key');
select pg_temp.login(4);
select pg_temp.act('submit',4,null,'my-submission');
select pg_temp.expect(pg_temp.board('self')@>'{"rows":[{"state":"submitted","canSubmit":false}]}','approved adjustments allow submit');
select pg_temp.login(2);
select public.decide_request((select id from public.approval_requests where kind='timesheet' and requester_id=pg_temp.u(4) and status='pending'),'approve');
select pg_temp.login(7);
select pg_temp.expect((pg_temp.board()->>'canPrepare')::boolean,'ready after approval');
select pg_temp.act('prepare',null,null,'prepare-snapshot');
select pg_temp.denied($$select pg_temp.act('lock',null,null,'lock-own-snapshot')$$,'42501','separate payroll reviewer required');
select pg_temp.login(12);
savepoint revoked_maker;
reset role;
delete from public.membership_roles where membership_id=pg_temp.u(307)
 and role_id=(select id from public.roles where organization_id is null and key='payroll');
set local role authenticated;
select pg_temp.denied($$select pg_temp.act('lock',null,null,'former-preparer')$$,'42501','cannot lock after maker loses payroll access');
rollback to revoked_maker;
select pg_temp.expect((pg_temp.board()->>'canLock')::boolean,'checker sees the same approved snapshot');
select pg_temp.act('lock',null,null,'lock-reviewed');
select pg_temp.expect(pg_temp.board()@>'{"locked":true,"canLock":false,"rows":[{"state":"locked","minutes":465}]}','final week read-only');
reset role;
select pg_temp.expect((select count(*)=1 from app.workforce_time_review where user_id=pg_temp.u(4)),'one receipt after retry');
select pg_temp.expect((select sum((l->>'seconds')::numeric) filter(where l->>'code' like '%ND')=900 and
 sum((l->>'seconds')::numeric)=27900 from app.accounting_locked_snapshot s cross join lateral jsonb_array_elements(s.reconciliation->'payLines') l),
 'night classification changed even though net total did not');
select pg_temp.expect((select count(*)=2 from public.attendance_events where user_id=pg_temp.u(4)),'punches never modified');
select pg_temp.denied($$delete from app.week_actions$$,'42501','immutable decisions');
delete from app.week_review_access;
select pg_temp.denied($$select pg_temp.board()$$,'42501','revocation closes access');
rollback;
