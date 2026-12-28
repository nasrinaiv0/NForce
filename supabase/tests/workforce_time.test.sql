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
insert into public.timesheets(organization_id,user_id,period_start,status)
select pg_temp.org(),pg_temp.u(i),'2025-01-06','returned' from unnest(array[4,6,9]) i;
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key)
select pg_temp.org(),pg_temp.u(4),kind::public.attendance_event_type,ts::timestamptz,'mobile','workforce-'||ts
from (values
 ('clock_in','2025-01-05 23:30+08'),('clock_out','2025-01-06 00:30+08'),
 ('clock_in','2025-01-06 01:00+08'),('break_start','2025-01-06 02:00+08'),
 ('break_end','2025-01-06 02:15+08'),('clock_out','2025-01-06 03:00+08'),
 ('clock_in','2025-01-06 22:00+08'),('clock_out','2025-01-07 02:00+08'),
 ('clock_in','2025-01-08 11:00+08'),('break_start','2025-01-08 11:05+08')
) v(kind,ts);

savepoint assignment_check;
set local role authenticated;
select pg_temp.login(3);
create temp table assignment as select (public.create_work_item(pg_temp.org(),'Assignment','normal',null,pg_temp.u(4))).id;
select pg_temp.denied($$select public.reassign_work_item(pg_temp.org(),(select id from assignment),pg_temp.u(4),pg_temp.u(6))$$,
  '42501','unrelated coworker outside assignment scope');
select pg_temp.expect((public.reassign_work_item(pg_temp.org(),(select id from assignment),pg_temp.u(4),pg_temp.u(5))).assignee_id=pg_temp.u(5),
  'assignment moved inside reporting chain');
select pg_temp.denied($$select public.reassign_work_item(pg_temp.org(),(select id from assignment),pg_temp.u(4),pg_temp.u(5))$$,
  '42501','stale assignment action is rejected');
rollback to assignment_check;
savepoint summary_check;
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key)
select pg_temp.org(),pg_temp.u(i),kind::public.attendance_event_type,
  (((now() at time zone 'Asia/Manila')::date-1)+tm::time) at time zone 'Asia/Manila','mobile','test-aggregate-'||i||kind
from unnest(array[1,2,3,4,5,6,7,9,10]) i cross join (values('clock_in','09:00'),('clock_out','17:00')) v(kind,tm);
set local role authenticated;
select pg_temp.login(14);
select pg_temp.expect(public.organization_time(pg_temp.org(),8)->0 @> '{"minutes":4320,"present":9,"people":13}'::jsonb,
  'executive sees nine worked person-days and 72 hours without raw punches');
select pg_temp.denied($$select public.organization_time(pg_temp.u(101),1)$$,'42501','no cross-tenant totals');
select pg_temp.login(4);
select pg_temp.denied($$select public.organization_time(pg_temp.org(),1)$$,'42501','staff cannot see organization totals');
rollback to summary_check;
set local role authenticated;
select pg_temp.login(2);
select pg_temp.expect(jsonb_array_length(public.my_team(pg_temp.org(),'2025-01-06'))=3
 and exists(select from jsonb_array_elements(public.my_team(pg_temp.org(),'2025-01-06')) r
   where r->>'userId'=pg_temp.u(4)::text and r->>'depth'='2' and jsonb_array_length(r->'days')=7
   and (r-array['userId','name','title','department','team','manager','depth','days'])='{}'::jsonb),
 'manager gets a limited roster across departments');
select pg_temp.login(14);
select pg_temp.expect(exists(select from jsonb_array_elements(public.my_team(pg_temp.org(),'2025-01-06')) r
 where r->>'userId'=pg_temp.u(4)::text),'upper reporting line sees the schedule');
select pg_temp.login(4);
select pg_temp.expect(public.my_team(pg_temp.org(),'2025-01-06')='[]'::jsonb,'staff cannot inspect a subordinate roster');
select pg_temp.denied($$select public.my_team(pg_temp.u(101),'2025-01-06')$$,'42501','roster rejects another tenant');
select pg_temp.login(2);
select pg_temp.expect((select array_agg(user_id)=array[pg_temp.u(4)] from public.timesheets
  where organization_id=pg_temp.org()),'raw timesheets cannot bypass the reporting chain via team, department or inactive link');
select pg_temp.expect(to_regprocedure('public.workforce_week(uuid,date)') is not null,
  'authenticated client can request one operational week');
create function pg_temp.week(i int, monday date default '2025-01-06') returns jsonb language sql stable as $$
  select r from jsonb_array_elements(public.workforce_week(pg_temp.org(),monday)) r
  where r->>'userId'=pg_temp.u(i)::text
$$;
select pg_temp.expect(jsonb_array_length(public.workforce_week(pg_temp.org(),'2025-01-06'))=4
  and pg_temp.week(2) @> '{"depth":0,"mode":"view","team":"Shared","status":"draft"}'
  and pg_temp.week(3) @> '{"depth":1,"mode":"direct"}'
  and pg_temp.week(5) @> '{"depth":3,"mode":"direct","manager":"Worker 4"}'
  and pg_temp.week(6) is null and pg_temp.week(9) is null,
  'manager gets self and active direct and indirect reports across departments only');
select pg_temp.expect(pg_temp.week(4) @> '{"name":"Worker 4","team":null,"manager":"Worker 3","depth":2,"status":"returned"}'
  and jsonb_array_length(pg_temp.week(4)->'days')=7
  and pg_temp.week(4)#>'{days,0}'='{"date":"2025-01-06","firstIn":"2025-01-05T17:00:00+00:00","lastOut":"2025-01-06T18:00:00+00:00","workedMinutes":345,"breakMinutes":15,"adjustmentMinutes":0,"open":false}'::jsonb
  and pg_temp.week(4)#>'{days,1}' @> '{"workedMinutes":0,"open":false}'
  and pg_temp.week(4)#>'{days,2}' @> '{"workedMinutes":0,"breakMinutes":0,"open":true,"lastOut":null}'
  and pg_temp.week(4)#>>'{days,6,date}'='2025-01-12',
  'Manila clock-in day excludes carry-in, sums closed sessions and breaks, and flags open work');
select pg_temp.denied($$ select public.workforce_week(pg_temp.org(),'2025-01-07') $$,'22023','only Mondays accepted');
select pg_temp.denied($$ select public.workforce_week(pg_temp.org(),null) $$,'22023','period required');
select pg_temp.login(3);
select pg_temp.expect(pg_temp.week(5) @> '{"mode":"submit","depth":2}' and pg_temp.week(6) is null,
  'supervisor can submit for indirect report only when a manager exists');
select pg_temp.login(4);
select pg_temp.expect(jsonb_array_length(public.workforce_week(pg_temp.org(),'2025-01-06'))=1 and pg_temp.week(5) is null,
  'staff with Manager job title and a report sees only self');
select pg_temp.login(11);
select pg_temp.expect(pg_temp.week(10) is null,'tenant role shadowing the manager template grants nothing');
select pg_temp.login(13);
select pg_temp.expect(pg_temp.week(12)->>'mode'='view','executive above supervisor cannot substitute for a Manager');
select pg_temp.login(14);
select pg_temp.expect(pg_temp.week(4) is null,'executive has no implicit oversight');
select pg_temp.login(7);
select pg_temp.expect(pg_temp.week(6) @> '{"mode":"view","depth":-1}' and pg_temp.week(8) is null,
  'independent payroll scope is read-only for active workers');
select pg_temp.login(8);
select pg_temp.denied($$ select public.workforce_week(pg_temp.org(),'2025-01-06') $$,'42501','inactive caller denied');
select pg_temp.login(15);
select pg_temp.denied($$ select public.workforce_week(pg_temp.org(),'2025-01-06') $$,'42501','cross-tenant read denied');
select pg_temp.login(null);
select pg_temp.denied($$ select public.workforce_week(pg_temp.org(),'2025-01-06') $$,'42501','missing identity denied');
reset role;
-- The supervisor change must be pending and visible only to the right actors.
set local role authenticated;
select pg_temp.login(3);
select pg_temp.expect(to_regprocedure('public.issue_time_adjustment(uuid,uuid,date,integer,text,text)') is not null,
  'supervisor can lodge a change with a replay key');
create temp table receipts (k text primary key,id uuid);
insert into receipts values ('pending',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',15,E'\t Pilot break  ','test-key-one'));
create function pg_temp.change(k text) returns jsonb language sql stable as $$
  select x from jsonb_array_elements(public.workforce_adjustments(pg_temp.org())) x
  where x->>'id'=(select id::text from receipts where receipts.k=$1)
$$;
select pg_temp.expect(pg_temp.change('pending') @> '{"name":"Worker 4","status":"pending","reason":"Pilot break","workDate":"2025-01-06","deltaMinutes":15,"issuedBy":"Worker 3","direct":false,"canDecide":false,"decidedAt":null,"decidedBy":null,"decisionReason":null}'
  and pg_temp.week(4)#>'{days,0}' @> '{"workedMinutes":345,"adjustmentMinutes":0}',
  'pending change is trimmed, attributable and excluded from hours');
select pg_temp.expect(public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',15,'Pilot break','test-key-one')
  =(select id from receipts where k='pending'),'identical issue retry returns original receipt');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',16,'Pilot break','test-key-one') $$,
  '23505','same key with different minutes conflicts');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(5),'2025-01-06',15,'Pilot break','test-key-one') $$,
  '23505','same key for a different report conflicts');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),true) $$,
  '42501','supervisor cannot approve own issue');
select pg_temp.login(4);
select pg_temp.expect(pg_temp.change('pending')->>'canDecide'='false','affected worker sees pending changes');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),true) $$,
  '42501','affected employee cannot decide');
select pg_temp.login(6);
select pg_temp.expect(public.workforce_adjustments(pg_temp.org())='[]','shared team cannot read history');
select pg_temp.login(7);
select pg_temp.expect(pg_temp.change('pending')->>'canDecide'='false','payroll scope is read only');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),true) $$,
  '42501','payroll cannot approve operational changes');
select pg_temp.login(14);
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),true) $$,
  '42501','in-chain executive cannot approve');
select pg_temp.login(2);
select pg_temp.expect(pg_temp.change('pending')->>'canDecide'='true','nearest Manager can decide');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',15,'Other issue','test-key-one') $$,
  'P0001','pending change blocks even direct issue on the same day');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),false,E'\n  X  ') $$,
  '22023','return requires a meaningful reason');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),null) $$,
  '22023','null decision rejected');
select pg_temp.login(1);
select pg_temp.expect(pg_temp.change('pending')->>'canDecide'='true','higher Manager can also decide');
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),true);
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),true);
select pg_temp.expect(pg_temp.change('pending') @> '{"status":"approved","decidedBy":"Worker 1","direct":false,"canDecide":false}'
  and pg_temp.week(4)#>'{days,0}' @> '{"workedMinutes":345,"adjustmentMinutes":15}',
  'one final decision, retry does not double count');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='pending'),false,'Changed my mind') $$,
  '23505','conflicting second decision denied');
select pg_temp.login(2);
insert into receipts values('direct',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',-20,'Direct correction','test-key-one'));
select pg_temp.expect(pg_temp.change('direct') @> '{"status":"approved","issuedBy":"Worker 2","decidedBy":"Worker 2","direct":true,"canDecide":false}'
  and pg_temp.week(4)#>'{days,0}' @> '{"workedMinutes":345,"adjustmentMinutes":-5}',
  'direct change has no higher step and cumulative signed delta is applied once');
select pg_temp.login(3);
insert into receipts values('send-back',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',5,'Another correction','test-key-two'));
select pg_temp.login(2);
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='send-back'),false,'  Check logs  ');
select pg_temp.expect(pg_temp.change('send-back') @> '{"status":"returned","decisionReason":"Check logs","decidedBy":"Worker 2"}'
  and pg_temp.week(4)#>>'{days,0,adjustmentMinutes}'='-5','returned change has no effect on minutes');
select pg_temp.login(4);
select pg_temp.expect((pg_temp.week(4)#>>'{days,0,workedMinutes}')::int+(pg_temp.week(4)#>>'{days,0,adjustmentMinutes}')::int=340
  and (select count(*)=3 from jsonb_array_elements(public.workforce_adjustments(pg_temp.org())))
  and (select array_agg(key order by key)=array['canDecide','decidedAt','decidedBy','decisionReason','deltaMinutes','direct','id','issuedAt','issuedBy','name','reason','status','userId','workDate']
       from jsonb_object_keys(pg_temp.change('direct')) key),'worker sees effective hours and only the adjustment allowlist');
reset role;
select pg_temp.expect((select count(*)=10 from public.attendance_events where user_id=pg_temp.u(4))
  and not exists(select 1 from public.timesheets where worked_minutes<>0)
  and (select count(*)=5 from public.audit_events where entity='time_adjustment'),
  'changes and decisions are audited exactly once without rewriting punches or sheets');
-- Test invalid inputs, eligibility, intervening changes and independent pay locks.
set local role authenticated;
select pg_temp.login(2);
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(2),'2025-01-06',1,'Own issue','test-bad') $$,'42501','manager cannot issue for self');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(6),'2025-01-06',1,'Peer issue','test-bad') $$,'42501','shared team and department grant no write');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(9),'2025-01-06',1,'Broken link','test-bad') $$,'42501','inactive intermediary blocks write');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',-341,'Negative total','test-bad') $$,'22023','check effective day total after existing adjustments');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',1101,'Too much','test-bad') $$,'22023','more than one day rejected');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-08',1,'Open time','test-bad') $$,'P0001','open session blocks change');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),current_date+3,1,'In future','test-bad') $$,'22023','future date rejected');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',0,'Zero delta','test-bad') $$,'22023','zero delta rejected');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',1,'  ab ','test-bad') $$,'22023','reason length after trim');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',1,repeat('x',501),'test-bad') $$,'22023','overlong reason denied');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',1,'Key missing',null) $$,'22023','key required');
select pg_temp.login(11);
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(10),'2025-01-06',1,'Role alias','test-bad') $$,'42501','tenant role cannot issue');
select pg_temp.login(13);
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(12),'2025-01-06',1,'No manager','test-bad') $$,'42501','no manager in chain blocks submission');
select pg_temp.login(15);
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',1,'Other org','test-bad') $$,'42501','wrong tenant cannot issue');
select pg_temp.denied($$ select public.workforce_adjustments(pg_temp.org()) $$,'42501','wrong tenant cannot list');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.u(101),(select id from receipts where k='pending'),true) $$,'42501','wrong tenant cannot decide');
select pg_temp.login(3);
insert into receipts values('later',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(5),'2025-01-06',1440,'Full day','boundary'));
reset role;
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key) values
 (pg_temp.org(),pg_temp.u(5),'clock_in','2025-01-06 09:00+08','mobile','later-in');
select pg_temp.login(2);
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='later'),true) $$,'P0001','new open punch blocks approval');
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key) values
 (pg_temp.org(),pg_temp.u(5),'clock_out','2025-01-06 09:01+08','mobile','later-out');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='later'),true) $$,'22023','intervening attendance invalidates proposed total');
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='later'),false,'Attendance changed');
select pg_temp.login(3);
insert into receipts values('freeze',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(5),'2025-01-06',-1,'One minute','test-freeze'));
insert into public.timesheets(organization_id,period_start,user_id,status) values(pg_temp.org(),'2025-01-06',pg_temp.u(5),'locked');
select pg_temp.login(2);
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='freeze'),true) $$,'P0001','intervening locked sheet blocks decision');
select pg_temp.expect(pg_temp.change('freeze')->>'canDecide'='false' and pg_temp.week(5) @> '{"mode":"view","status":"locked"}','locked actions not advertised');
insert into public.payroll_periods(organization_id,period_start,locked_by) values(pg_temp.org(),'2024-12-30',pg_temp.u(7));
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-05',1,'Locked Sunday','test-blocked') $$,'P0001','whole payroll week locked even if sheet is absent');
select pg_temp.expect(not has_table_privilege('service_role','app.workforce_time_issue','SELECT')
  and not has_table_privilege('authenticated','app.workforce_time_decision','INSERT')
  and not has_function_privilege('service_role','public.workforce_week(uuid,date)','EXECUTE')
  and not has_function_privilege('anon','public.workforce_adjustments(uuid)','EXECUTE')
  and not has_function_privilege('service_role','public.issue_time_adjustment(uuid,uuid,date,integer,text,text)','EXECUTE')
  and not has_function_privilege('anon','public.decide_time_adjustment(uuid,uuid,boolean,text)','EXECUTE'),
  'API grants are authenticated-only and raw records stay private');
select pg_temp.denied($$ update app.workforce_time_issue set delta_minutes=1 $$,'42501','even privileged updates cannot rewrite issued minutes');
select pg_temp.denied($$ delete from app.workforce_time_decision $$,'42501','decision history is append only');
-- Stale work is explicitly returned, even if there is no longer any manager.
savepoint reporting_changes;
select pg_temp.login(3);
insert into receipts values('moved',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',5,'Before transfer','test-move'));
update public.memberships set reports_to=pg_temp.u(301) where id=pg_temp.u(304);
select pg_temp.expect(pg_temp.change('moved') is null,'old supervisor immediately loses report history');
select pg_temp.login(2);
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='moved'),true) $$,'42501','former manager cannot decide after transfer');
select pg_temp.login(1);
select pg_temp.expect(pg_temp.change('moved') @> '{"status":"returned","canDecide":false,"decidedBy":null,"decisionReason":"reporting_chain_changed"}',
  'transfer leaves an immutable system return rather than orphaning a pending item');
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='moved'),true) $$,'42501','even a common manager cannot accept a stale submission');
select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',10,'After transfer','new-chain');
select pg_temp.expect(pg_temp.week(4,'2024-12-16')#>'{days,0}' @> '{"workedMinutes":0,"adjustmentMinutes":10}','new manager can edit after transfer');
rollback to reporting_changes;
select pg_temp.login(3);
insert into receipts values('departed',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',5,'Old supervisor','test-depart'));
update public.memberships set status='ended' where id=pg_temp.u(303);
select pg_temp.login(1);
select pg_temp.expect(pg_temp.week(4) is null,'ended issuer stops higher authority');
select pg_temp.login(4);
select pg_temp.expect(pg_temp.change('departed')->>'status'='returned','issuer offboarding releases the pending day');
rollback to reporting_changes;
select pg_temp.login(3);
insert into receipts values ('revoked',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',5,'Before revocation','test-demote'));
delete from public.membership_roles where membership_id=pg_temp.u(302);
select pg_temp.login(2);
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='revoked'),true) $$,'42501','manager revocation removes decision authority');
select pg_temp.login(1);
select pg_temp.expect(pg_temp.change('revoked')->>'canDecide'='true','remaining manager keeps authority on unchanged reporting path');
delete from public.membership_roles where membership_id=pg_temp.u(303);
select pg_temp.expect(pg_temp.change('revoked')->>'status'='returned','supervisor role revocation releases pending items');
rollback to reporting_changes;
select pg_temp.login(3);
insert into receipts values('last',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',5,'Managers leaving','test-last'));
delete from public.membership_roles where membership_id in (pg_temp.u(301),pg_temp.u(302));
select pg_temp.expect(pg_temp.change('last')->>'status'='returned' and pg_temp.week(4)->>'mode'='view',
  'lost final manager does not strand a pending issue');
rollback to reporting_changes;
-- Outside the chain, both the exact payroll template and explicit read
-- grants are required, even when the general permission model says yes.
savepoint payroll_scope;
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.u(306),id from public.roles where organization_id is null and key='owner';
insert into public.delegations(organization_id,membership_id,permission,scope,starts_at,expires_at,reason,created_by)
select pg_temp.org(),pg_temp.u(310),perm,'organization',now()-interval '1 day',now()+interval '1 day','delegated fixture',pg_temp.u(6)
from unnest(array['timesheet.view','payroll.view']) perm;
set local role authenticated;
select pg_temp.login(6);
select pg_temp.expect(app.has_permission(pg_temp.org(),'payroll.view') and pg_temp.week(4) is null
  and public.workforce_adjustments(pg_temp.org())='[]' and not exists(select 1 from public.timesheets where user_id=pg_temp.u(4)),
  'owner permission gives no implicit employee time or adjustment access');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2025-01-06',1,'Owner override','test-bad') $$,'42501','owner cannot issue');
select pg_temp.login(10);
select pg_temp.expect(app.has_permission(pg_temp.org(),'payroll.view') and app.has_permission(pg_temp.org(),'timesheet.view')
  and pg_temp.week(4) is null and public.workforce_adjustments(pg_temp.org())='[]'
  and not exists(select 1 from public.timesheets where user_id=pg_temp.u(4)),'delegated permissions alone cannot read out-of-chain time');
reset role;
insert into public.roles(organization_id,key,name) values(pg_temp.org(),'payroll','Local payroll alias');
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.u(310),id from public.roles where organization_id=pg_temp.org() and key='payroll';
select pg_temp.expect(pg_temp.week(4) is null and public.workforce_adjustments(pg_temp.org())='[]',
  'named custom payroll role plus delegation does not substitute for template');
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.u(302),id from public.roles where organization_id is null and key='payroll';
select pg_temp.login(2);
select pg_temp.expect(pg_temp.week(4) @> '{"mode":"direct","depth":2}' and pg_temp.week(6) @> '{"mode":"view","depth":-1}',
  'dual assignment keeps chain depth and no payroll write shortcut');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(6),'2025-01-06',1,'Peer edit','test-bad') $$,'42501','dual assignee cannot edit a payroll-only peer');
delete from public.role_grants where role_id=(select id from public.roles where key='payroll' and organization_id is null) and permission='payroll.view';
select pg_temp.login(7);
select pg_temp.expect(pg_temp.week(4) is null and public.workforce_adjustments(pg_temp.org())='[]',
  'built-in payroll without its explicit read grant loses outside scope');
rollback to payroll_scope;
-- An independently attested PH workday. A late change crosses the 22:00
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
select pg_temp.login(3);
insert into receipts values('before-seal',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(5),'2024-12-09',1,'Other worker','test-roster'));
update app.accounting_period_manifest set sealed=true where organization_id=pg_temp.org() and period_start='2024-12-09';
insert into receipts values('for-review',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-09',15,'Missing end of shift','test-premium'));
select pg_temp.login(4);
select pg_temp.denied($$ select app.accounting_submit(pg_temp.org(),'2024-12-09') $$,'P0001',
  'pending adjustment blocks private accounting submission');
select pg_temp.login(2);
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='for-review'),true);
select pg_temp.denied($$ select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='before-seal'),true) $$,
  'P0001','intervening roster exclusion blocks acceptance');
select pg_temp.login(4);
select pg_temp.denied($$ select app.accounting_submit(pg_temp.org(),'2024-12-09') $$,'P0001',
  'accepted change cannot be silently left out of private submission');
select pg_temp.expect(not exists(select 1 from public.timesheets where period_start='2024-12-09'),
  'failed submission leaves no partial timesheet');
select pg_temp.login(2);
select pg_temp.denied($$ select app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09',
  '{["2024-12-09 21:45+08","2024-12-09 22:00+08")}', 'manager attestation') $$,'42501','manager cannot reconcile pay');
select pg_temp.login(7);
select pg_temp.denied($$ select app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09',
  '{["2024-12-09 21:45+08","2024-12-09 22:01+08")}', 'wrong duration') $$,'22023','attested interval must match net signed minutes exactly');
select pg_temp.denied($$ select app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09',
  '{["2024-12-09 20:45+08","2024-12-09 21:00+08")}', 'already worked') $$,'22023','cannot classify the same interval twice');
insert into receipts values('review',app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09',
  '{["2024-12-09 21:45+08","2024-12-09 22:00+08")}', 'fictional source one'));
select pg_temp.expect(app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09',
  '{["2024-12-09 21:45+08","2024-12-09 22:00+08")}', 'fictional source one')=(select id from receipts where k='review'),
  'identical payroll reconciliation retry preserves receipt');
select pg_temp.login(4);
insert into receipts values('sheet',app.accounting_submit(pg_temp.org(),'2024-12-09'));
select pg_temp.login(2);
select public.decide_request((select id from receipts where k='sheet'),'approve');
select pg_temp.login(7);
select pg_temp.denied($$ select app.accounting_lock(pg_temp.org(),'2024-12-09') $$,'P0001',
  'a pending issue outside the roster also blocks private lock');
select pg_temp.expect(not exists(select 1 from app.accounting_locked_snapshot where period_start='2024-12-09'),
  'failed lock leaves no partial snapshot');
select pg_temp.login(2);
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='before-seal'),false,'Check eligibility');
select pg_temp.login(3);
insert into receipts values('late',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-09',15,'Night attendance','test-late'));
select pg_temp.login(7);
select pg_temp.denied($$ select app.accounting_lock(pg_temp.org(),'2024-12-09') $$,'P0001','pending change after approval blocks lock');
select pg_temp.login(1);
select public.decide_time_adjustment(pg_temp.org(),(select id from receipts where k='late'),true);
select pg_temp.login(7);
select pg_temp.denied($$ select app.accounting_lock(pg_temp.org(),'2024-12-09') $$,'P0001','old review cannot cover new accepted minutes');
select app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09',
  '{["2024-12-09 21:45+08","2024-12-09 22:15+08")}', 'fictional source two');
select pg_temp.expect((select status='returned' and worked_minutes=480 from public.timesheets where period_start='2024-12-09'),
  'stale unlocked approval is returned without changing its submitted totals');
select pg_temp.expect(app.accounting_reconcile(pg_temp.org(),'2024-12-09',pg_temp.u(4))
  @> '{"worked":495,"overtime":15,"unapprovedOvertime":15,"workedSeconds":29700,"exactOvertimeReviewSeconds":900,
       "payLines":[{"code":"REG_OT_ND","seconds":900}]}',
  'night premium and exact overtime are reclassified and require separate OT approval');
select pg_temp.login(4);
select public.submit_request(pg_temp.org(),'overtime','{"date":"2024-12-09","minutes":15}');
select pg_temp.login(2);
select public.decide_request((select id from public.approval_requests where kind='overtime' and requester_id=pg_temp.u(4)),'approve');
select pg_temp.login(4);
insert into receipts values('resubmit',app.accounting_submit(pg_temp.org(),'2024-12-09'));
select pg_temp.login(7);
select pg_temp.denied($$ select app.accounting_lock(pg_temp.org(),'2024-12-09') $$,'P0001','new sheet requires fresh approval');
select pg_temp.login(2);
select public.decide_request((select id from receipts where k='resubmit'),'approve');
select pg_temp.login(7);
select app.accounting_lock(pg_temp.org(),'2024-12-09');
select pg_temp.expect((select reconciliation @> '{"worked":495,"approvedOvertime":15,"workedSeconds":29700,"overtimeSeconds":900,"exactOvertimeReviewSeconds":0}'
  and jsonb_array_length(reconciliation->'events')=2 and jsonb_array_length(reconciliation#>'{timeAdjustments,0,issueIds}')=2
  from app.accounting_locked_snapshot where period_start='2024-12-09'),
  'lock preserves both issue identities, exact approved time and unmodified punch evidence');
select pg_temp.denied($$ select app.workforce_reconcile_day(pg_temp.org(),pg_temp.u(4),'2024-12-09','{}','after lock') $$,'P0001',
  'private reconciliation cannot alter locked payroll');
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key) values
  (pg_temp.org(),pg_temp.u(4),'clock_in','2024-12-09 23:00+08','mobile','post-lock-punch');
set local role authenticated;
select pg_temp.login(2);
select pg_temp.expect(pg_temp.week(4,'2024-12-09') @> '{"status":"locked","mode":"view"}'
  and pg_temp.week(4,'2024-12-09')#>'{days,0}' @> '{"workedMinutes":465,"adjustmentMinutes":30,"open":false,"lastOut":"2024-12-09T13:45:00+00:00"}'
  and (select array_agg(key order by key)=array['days','depth','manager','mode','name','status','team','userId']
       from jsonb_object_keys(pg_temp.week(4,'2024-12-09')) key),
  'locked projection ignores new punches, splits delta once and excludes all payroll fields');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-09',1,'After lock','after-lock') $$,'P0001','no manager bypass of canonical lock');
reset role;
select pg_temp.expect(not has_function_privilege('authenticated','app.workforce_reconcile_day(uuid,uuid,date,tstzmultirange,text)','EXECUTE')
  and not has_function_privilege('service_role','app.accounting_reconcile(uuid,date,uuid)','EXECUTE')
  and not has_function_privilege('authenticated','app.accounting_submit(uuid,date)','EXECUTE')
  and not has_function_privilege('authenticated','app.accounting_lock(uuid,date)','EXECUTE'),
  'review bridge and existing accounting entry points remain private');
-- Imported P1.5 cutoffs may have only exact pay lines, without "days"
-- or punch events. Use their workday (not the calendar date of a split).
insert into app.accounting_period_manifest values(pg_temp.org(),'2024-11-25','Asia/Manila','imported month',pg_temp.u(7),false);
insert into app.accounting_roster_day values(pg_temp.org(),'2024-11-25',pg_temp.u(4),'2024-11-25',480,0,'import');
update app.accounting_period_manifest set sealed=true where period_start='2024-11-25';
with sheet as (
  insert into public.timesheets(organization_id,user_id,period_start,status) values(pg_temp.org(),pg_temp.u(4),'2024-11-25','locked') returning id
), submitted as (
  insert into app.accounting_submission select pg_temp.org(),'2024-11-25',pg_temp.u(4),
    '{"classificationVersion":4,"payLines":[
       {"workday":"2024-11-25","date":"2024-11-25","code":"REG_ND","seconds":7200,"multiplier":1.1},
       {"workday":"2024-11-25","date":"2024-11-26","code":"REG_ND","seconds":21600,"multiplier":1.1}]}',
    id from sheet returning *
) insert into app.accounting_locked_snapshot select organization_id,period_start,user_id,reconciliation from submitted;
select pg_temp.expect(pg_temp.week(4,'2024-11-25')#>'{days,0}' @> '{"workedMinutes":480,"adjustmentMinutes":0,"open":false,"firstIn":null,"lastOut":null}'
  and pg_temp.week(4,'2024-11-25')#>>'{days,1,workedMinutes}'='0',
  'older locked exact lines retain hours without fabricated punches or duplicate overnight minutes');
select pg_temp.denied($$ select public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',10,'Too short','short') $$,
  '22023','replay keys must have 8 to 128 characters like the client');
savepoint extension;
update public.memberships set reports_to=null where id=pg_temp.u(308);
update public.memberships set reports_to=pg_temp.u(308) where id=pg_temp.u(314);
select pg_temp.login(3);
insert into receipts values('extension',public.issue_time_adjustment(pg_temp.org(),pg_temp.u(4),'2024-12-16',5,'Before activation','extension'));
update public.memberships set status='active' where id=pg_temp.u(308);
select pg_temp.expect(pg_temp.change('extension')->>'status'='returned','reactivating a new ancestor cannot orphan a stale submission');
rollback to extension;
set local role authenticated;
select pg_temp.login(4);
select pg_temp.expect(exists(select from jsonb_array_elements(public.workforce_inbox(pg_temp.org())) x
  where x->'params'->>'kind'='adjustment' and x->>'href'='/more/timesheets'
  and not (x->'params' ? 'reason')),'employee receives durable, redacted adjustment notice');
select pg_temp.expect(public.mark_notifications_read(array(select (x->>'id')::uuid from
 jsonb_array_elements(public.workforce_inbox(pg_temp.org())) x))>0,'saves receipts');
select pg_temp.login(2);
select pg_temp.expect(exists(select from jsonb_array_elements(public.workforce_inbox(pg_temp.org())) x
  where x->>'kind'='approval_needed' and x->>'read'='false'),'manager has separate inbox');
select pg_temp.login(4);
select pg_temp.expect(not exists(select from jsonb_array_elements(public.workforce_inbox(pg_temp.org())) x
  where x->>'read'='false'),'receipts persist across identity changes');
select pg_temp.denied($$ select public.workforce_inbox(pg_temp.u(101)) $$,'42501','inbox is tenant scoped');
reset role;
rollback;
