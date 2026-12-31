-- Disposable synthetic organizations. No external services, storage or payroll releases.
\set ON_ERROR_STOP on
begin;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
create function pg_temp.uid(n int) returns uuid language sql as $$
  select ('da050000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at)
 select pg_temp.uid(n),'ops'||n||'@example.test',now() from generate_series(1,10)n;
create temp table people_ops_refs(label text primary key,id uuid not null);
grant select,insert on people_ops_refs to authenticated;
create function pg_temp.ref(k text) returns uuid language sql as $$ select id from people_ops_refs where label=k $$;
create function pg_temp.login(n int) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.uid(n)::text,true);
  perform set_config('test.people_ops_mode',case n when 1 then 'owner' when 2 then 'hr' else 'self' end,true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.expect(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %',label; end if;
  raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text,state text,label text) returns void language plpgsql as $$
begin
  begin execute stmt;
  exception when others then
    if sqlstate=state then raise notice 'ok - %',label;return; end if;
    raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm;
  end;
  raise exception 'FAILED: % succeeded',label;
end $$;
create function pg_temp.read_ops() returns jsonb language sql as $$
  select public.people_ops_workspace(pg_temp.ref('org'),auth.uid(),current_setting('test.people_ops_mode'))
$$;
create function pg_temp.send(change jsonb) returns jsonb language sql as $$
  select public.people_ops_save(pg_temp.ref('org'),auth.uid(),current_setting('test.people_ops_mode'),change)
$$;
create function pg_temp.reject(change jsonb,state text,label text) returns void language sql as $$
  select pg_temp.denied(format('select pg_temp.send(%L)',change),state,label)
$$;
create function pg_temp.action(k text,record text,v integer) returns jsonb language sql as $$
  select jsonb_build_object('kind',k,'id',pg_temp.ref(record),'version',v)
$$;
create function pg_temp.detail(k text,record text,v integer) returns jsonb language sql as $$
  select public.people_ops_detail(pg_temp.ref('org'),auth.uid(),current_setting('test.people_ops_mode'),pg_temp.action(k,record,v))
$$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'Asia/Manila')::date $$;
create function pg_temp.period() returns date language sql as $$ select date_trunc('month',pg_temp.today()::timestamp)::date $$;

select pg_temp.login(1);
insert into people_ops_refs values('org',public.create_organization('Example Workshop')),('other',public.create_organization('Other Workshop'));
select public.add_member_by_email(pg_temp.ref('org'),'ops2@example.test','hr',pg_temp.uid(1),null,'HR');
select public.add_member_by_email(pg_temp.ref('org'),'ops3@example.test','manager',pg_temp.uid(1),null,'Manager');
select public.add_member_by_email(pg_temp.ref('org'),'ops4@example.test','supervisor',pg_temp.uid(3),null,'Team lead');
select public.add_member_by_email(pg_temp.ref('org'),'ops5@example.test','staff',pg_temp.uid(4),null,'Specialist');
select public.add_member_by_email(pg_temp.ref('org'),'ops6@example.test','staff',pg_temp.uid(4),null,'Analyst');
select public.add_member_by_email(pg_temp.ref('other'),'ops7@example.test','staff',pg_temp.uid(1),null,'Foreign');
select public.add_member_by_email(pg_temp.ref('org'),'ops8@example.test','org_admin',pg_temp.uid(1),null,'IT');
select public.add_member_by_email(pg_temp.ref('org'),'ops9@example.test','payroll',pg_temp.uid(1),null,'Accountant');
select pg_temp.expect(pg_temp.read_ops()->>'access'='owner' and jsonb_array_length(pg_temp.read_ops()->'people')=8,
  'owner can administer own tenant');
select pg_temp.denied($$select public.people_ops_workspace(pg_temp.ref('org'),pg_temp.uid(2),'hr')$$,'42501','actor substitution');
select pg_temp.denied($$select public.people_ops_workspace(pg_temp.ref('org'),auth.uid(),'hr')$$,'42501','owner cannot select HR access');
select pg_temp.reject(jsonb_build_object('kind','openCase','employee',pg_temp.uid(5),'occurred',pg_temp.today(),
 'category','safety','note','secret case'),'42501','owners cannot create cases');

select pg_temp.login(2);
select pg_temp.denied($$select public.people_ops_workspace(pg_temp.ref('other'),auth.uid(),'hr')$$,'42501','foreign tenant read');
select pg_temp.denied($$select * from app.people_ops_documents$$,'42501','no direct private document access');
select pg_temp.denied($$select app.people_ops_employees(pg_temp.ref('org'))$$,'42501','no helper access');
select pg_temp.reject('{"kind":"wipe"}','22023','unknown action');
select pg_temp.reject('{"kind":"apply","name":"Applicant","contact":null,"position":"Ops"}','22023','null field');
select pg_temp.reject('{"kind":"apply","name":"Applicant","contact":"private","position":"Ops","salary":42}','22023','unknown field');
select pg_temp.reject(jsonb_build_object('kind','start','employee',pg_temp.uid(7),'direction','offboarding','due',pg_temp.today()),
  '42501','cross-tenant target');
select pg_temp.reject(jsonb_build_object('kind','start','employee',pg_temp.uid(1),'direction','offboarding','due',pg_temp.today()),
  '42501','owner protected');
select pg_temp.reject(jsonb_build_object('kind','start','employee',pg_temp.uid(2),'direction','onboarding','due',pg_temp.today()),
  '42501','no self-management');
insert into people_ops_refs select 'candidate',(pg_temp.send('{"kind":"apply","name":"Tala","position":"Support","contact":"tala@example.test"}')
  ->'candidates'->0->>'id')::uuid;
select pg_temp.reject('{"kind":"apply","name":"Tala","position":"Support","contact":"TALA@example.test"}','23505','active candidate uniqueness');
select pg_temp.reject(pg_temp.action('advance','candidate',1)||'{"stage":"offer"}','22023','no skipping stages');
select pg_temp.send(pg_temp.action('advance','candidate',1)||'{"stage":"screening"}');
select pg_temp.reject(pg_temp.action('advance','candidate',1)||'{"stage":"rejected"}','40001','stale recruitment edit');
select pg_temp.send(pg_temp.action('advance','candidate',2)||'{"stage":"interview"}');
select pg_temp.send(pg_temp.action('advance','candidate',3)||'{"stage":"offer"}');
select pg_temp.reject(pg_temp.action('hire','candidate',4)||jsonb_build_object('employee',pg_temp.uid(7),'due',pg_temp.today()),
  '42501','handoff requires active member of this organization');
select pg_temp.expect(pg_temp.read_ops()->'candidates'->0->>'stage'='offer','failed hire rolled back');
insert into people_ops_refs select 'list',(pg_temp.send(pg_temp.action('hire','candidate',4)
  ||jsonb_build_object('employee',pg_temp.uid(5),'due',pg_temp.today()+5))->'checklists'->0->>'id')::uuid;
select pg_temp.expect(pg_temp.read_ops()->'candidates'->0->>'stage'='hired' and
  jsonb_array_length(pg_temp.read_ops()->'checklists'->0->'tasks')=4,'hire starts real checklist');
select pg_temp.reject(jsonb_build_object('kind','start','employee',pg_temp.uid(5),'direction','offboarding','due',pg_temp.today()),
  '23505','no overlapping clearance');
select pg_temp.reject(pg_temp.action('clear','list',1),'22023','incomplete clearance');
select pg_temp.reject(pg_temp.action('task','list',1)||'{"task":"profile","done":true}','42501','HR cannot attest employee tasks');
select pg_temp.send(pg_temp.action('task','list',1)||'{"task":"provision","done":true}');
select pg_temp.send(pg_temp.action('task','list',2)||'{"task":"intro","done":true}');
select pg_temp.login(5);
select pg_temp.expect(jsonb_array_length(pg_temp.read_ops()->'checklists'->0->'tasks')=2 and
  pg_temp.read_ops()->'candidates'='[]','own assigned tasks only');
select pg_temp.reject(pg_temp.action('task','list',3)||'{"task":"intro","done":false}','42501','no employee edits to HR tasks');
select pg_temp.send(pg_temp.action('task','list',3)||'{"task":"profile","done":true}');
select pg_temp.reject(pg_temp.action('task','list',3)||'{"task":"orientation","done":true}','40001','stale checklist');
select pg_temp.send(pg_temp.action('task','list',4)||'{"task":"orientation","done":true}');
select pg_temp.reject(pg_temp.action('clear','list',5),'42501','employee cannot sign off');
select pg_temp.login(2);
select pg_temp.send(pg_temp.action('clear','list',5));
select pg_temp.reject(pg_temp.action('task','list',6)||'{"task":"intro","done":false}','22023','closed checklist sealed');
select pg_temp.send(jsonb_build_object('kind','start','employee',pg_temp.uid(5),'direction','offboarding','due',pg_temp.today()));
select pg_temp.expect(pg_temp.read_ops()->'checklists'->0->>'direction'='offboarding' and
  exists(select from public.org_directory(pg_temp.ref('org')) where user_id=pg_temp.uid(5) and status='active'),
  'exit checklist does not offboard');

select pg_temp.reject(jsonb_build_object('kind','issue','employee',pg_temp.uid(5),'category','letter','title','Memo',
  'body','Private memo','shared',true,'url','https://example.test'),'22023','no file URL fields');
insert into people_ops_refs select 'document',(pg_temp.send(jsonb_build_object('kind','issue','employee',pg_temp.uid(5),
  'category','policy','title','Handbook','body',E'Private memo\nSecond paragraph','shared',true))->'documents'->0->>'id')::uuid;
select pg_temp.expect(pg_temp.read_ops()->'documents'->0->>'retainUntil'=(pg_temp.today()+365)::text and
  pg_temp.read_ops()::text not like '%Private memo%','fixed retention and body-free projection');
select pg_temp.send(jsonb_build_object('kind','issue','employee',pg_temp.uid(5),
  'category','letter','title','Private file','body','File for authorized staff only','shared',false));
insert into people_ops_refs select 'incident',(pg_temp.send(jsonb_build_object('kind','openCase','employee',pg_temp.uid(5),
  'category','safety','occurred',pg_temp.today(),'note','Restricted finding'))->'cases'->0->>'id')::uuid;
select pg_temp.reject(pg_temp.action('recordCase','incident',1)||'{"state":"closed","note":"Done"}','22023','review before closure');
select pg_temp.send(pg_temp.action('recordCase','incident',1)||'{"state":"investigating","note":"Checked facts"}');
select pg_temp.send(pg_temp.action('recordCase','incident',2)||'{"state":"closed","note":"Resolved. No action."}');
select pg_temp.expect(pg_temp.read_ops()::text not like '%Restricted finding%' and
  jsonb_array_length(pg_temp.detail('case','incident',3)->'notes')=3,'audited case timeline on demand');
select pg_temp.reject(pg_temp.action('recordCase','incident',3)||'{"state":"investigating","note":"Changed"}','22023','no editing closed cases');
select pg_temp.login(1);
select pg_temp.expect(pg_temp.read_ops()->'cases'='[]','owner list excludes cases');
select pg_temp.denied($$select pg_temp.detail('case','incident',3)$$,'42501','owner cannot read case notes');
select pg_temp.login(3);
select pg_temp.expect(jsonb_array_length(pg_temp.read_ops()->'people')=1 and pg_temp.read_ops()->'cases'='[]' and
  pg_temp.read_ops()->'documents'='[]' and pg_temp.read_ops()->'checklists'='[]','manager sees only personal results');
select pg_temp.denied($$select pg_temp.detail('document','document',1)$$,'42501','reporting line does not grant document access');
select pg_temp.login(4);
select pg_temp.reject(pg_temp.action('acknowledge','document',1),'42501','no third-party acknowledgment');
select pg_temp.login(5);
select pg_temp.expect(jsonb_array_length(pg_temp.read_ops()->'documents')=1 and pg_temp.read_ops()->'cases'='[]',
  'only shared current document, no case metadata');
select pg_temp.denied($$select pg_temp.detail('case','incident',3)$$,'42501','employee cannot read case');
select pg_temp.reject(pg_temp.action('acknowledge','document',1),'22023','must open the revision first');
select pg_temp.expect(pg_temp.detail('document','document',1)->>'body'=E'Private memo\nSecond paragraph','private document read');
select pg_temp.expect(pg_temp.send(pg_temp.action('acknowledge','document',1))->'documents'->0->>'acknowledged' is not null,
  'personal acknowledgment recorded');
select pg_temp.reject(pg_temp.action('acknowledge','document',1),'42501','acknowledgment cannot be overwritten');
select pg_temp.login(2);
select pg_temp.reject(pg_temp.action('archive','document',1),'40001','stale archive blocked');
select pg_temp.send(pg_temp.action('archive','document',2));
select pg_temp.login(5);
select pg_temp.denied($$select pg_temp.detail('document','document',3)$$,'42501','archived document not employee-readable');


select pg_temp.login(2);
insert into people_ops_refs select 'plan',(pg_temp.send('{"kind":"plan","name":"Learning","description":"Course access","eligibility":"all","wait":0}')
  ->'plans'->0->>'id')::uuid;
select pg_temp.reject('{"kind":"plan","name":"learning","description":"Conflict","eligibility":"all","wait":0}','23505','unique benefit names');
insert into people_ops_refs select 'wait', (x->>'id')::uuid from jsonb_array_elements(pg_temp.send(
 '{"kind":"plan","name":"Care","description":"Care options","eligibility":"all","wait":90}')->'plans') x where x->>'name'='Care';
insert into people_ops_refs select 'regular', (x->>'id')::uuid from jsonb_array_elements(pg_temp.send(
 '{"kind":"plan","name":"Study","description":"Training access","eligibility":"regular","wait":0}')->'plans') x where x->>'name'='Study';
select pg_temp.login(5);
select pg_temp.reject(pg_temp.action('elect','wait',1)||'{"enrollmentVersion":0,"state":"requested"}','22023','service period required');
select pg_temp.reject(pg_temp.action('elect','regular',1)||'{"enrollmentVersion":0,"state":"requested"}','22023','missing eligibility data fails closed');
select pg_temp.reject(pg_temp.action('elect','plan',1)||jsonb_build_object('enrollmentVersion',0,'state','requested','employee',pg_temp.uid(6)),
  '22023','cannot enroll someone else');
insert into people_ops_refs select 'enrollment',(pg_temp.send(pg_temp.action('elect','plan',1)||
  '{"enrollmentVersion":0,"state":"requested"}')->'enrollments'->0->>'id')::uuid;
select pg_temp.reject(pg_temp.action('elect','plan',1)||'{"enrollmentVersion":0,"state":"requested"}','40001','no duplicate request');
select pg_temp.login(3);
select pg_temp.expect(pg_temp.read_ops()->'enrollments'='[]','manager cannot see benefits of others');
select pg_temp.reject(pg_temp.action('review','enrollment',1)||'{"state":"enrolled","note":"","planVersion":1}',
 '42501','manager cannot issue coverage');
select pg_temp.login(2);
select pg_temp.send(pg_temp.action('availability','plan',1)||'{"open":false}');
select pg_temp.reject(pg_temp.action('review','enrollment',1)||'{"state":"enrolled","note":"","planVersion":1}',
 '40001','stale plan at review');
select pg_temp.reject(pg_temp.action('review','enrollment',1)||'{"state":"enrolled","note":"","planVersion":2}',
 '22023','eligibility rechecked');
select pg_temp.send(pg_temp.action('availability','plan',2)||'{"open":true}');
select pg_temp.reject(pg_temp.action('review','enrollment',1)||'{"state":"declined","note":"","planVersion":3}',
 '22023','decline explanation required');
select pg_temp.send(pg_temp.action('review','enrollment',1)||'{"state":"enrolled","note":"Welcome","planVersion":3}');
select pg_temp.login(5);
select pg_temp.expect(pg_temp.read_ops()->'enrollments'->0->>'state'='enrolled','employee sees own benefit decision');
select pg_temp.send(pg_temp.action('elect','plan',3)||'{"state":"withdrawn","enrollmentVersion":2}');
select pg_temp.expect(pg_temp.read_ops()->'enrollments'->0->>'state'='withdrawn','employee withdrawal');
select pg_temp.login(2);

create function pg_temp.rule(k text,amount numeric,cap numeric) returns jsonb language sql as $$
  select jsonb_build_object('kind','schedule','employee',pg_temp.uid(5),'leaveType',k,'next',pg_temp.period(),'amount',amount,'cap',cap)
$$;
create function pg_temp.post(k text,v integer,b numeric) returns jsonb language sql as $$
  select pg_temp.action('accrue',k,v)||jsonb_build_object('period',pg_temp.period(),'balance',b)
$$;
select pg_temp.reject(pg_temp.rule('vacation',1,20)||jsonb_build_object('employee',pg_temp.uid(2)),'42501','cannot award own credits');
select pg_temp.reject(pg_temp.rule('vacation',1,20)||jsonb_build_object('employee',pg_temp.uid(7)),'42501','no foreign accrual');
select pg_temp.reject(pg_temp.rule('vacation',1,20)||jsonb_build_object('next',pg_temp.period()-1),'22023','no backdated schedule');
select pg_temp.reject(pg_temp.rule('vacation',0.25,20),'22023','reject non-half days');
select pg_temp.reject(pg_temp.rule('wellness',0.5,3),'22023','respect whole-day leave type');
select pg_temp.reject(pg_temp.rule('unlisted',1,20),'22023','only configured leave types');
insert into people_ops_refs select 'schedule',(pg_temp.send(pg_temp.rule('vacation',2,15.5))->'schedules'->0->>'id')::uuid;
select pg_temp.reject(pg_temp.rule('vacation',1,20),'23505','one recurring rule per employee and leave type');
select pg_temp.reject(pg_temp.post('schedule',1,15)||jsonb_build_object('period',(pg_temp.period()+interval '1 month')::date),
 '22023','no skipped/future period');
select pg_temp.reject(pg_temp.post('schedule',1,14),'40001','changed balance invalidates preview');
select pg_temp.login(5);
select pg_temp.reject(pg_temp.post('schedule',1,15),'42501','employee cannot release credit');
select pg_temp.login(2);
select pg_temp.expect(pg_temp.send(pg_temp.post('schedule',1,15))->'schedules'->0->>'next'=
  (pg_temp.period()+interval '1 month')::date::text,'one calendar month at a time');
select pg_temp.expect((pg_temp.send(pg_temp.post('schedule',1,15))->'credits'->0->>'days')::numeric=0.5,
 'same intent retried safely and award capped');
select pg_temp.reject(pg_temp.post('schedule',1,14),'40001','altered replay rejected');
select pg_temp.login(5);
select pg_temp.expect((select available_days=15.5 and entitled_days=15.5 from public.leave_balances
  where organization_id=pg_temp.ref('org') and leave_type='vacation' and user_id=auth.uid()),'canonical balance credited once');
select pg_temp.expect(jsonb_array_length(pg_temp.read_ops()->'credits')=1,'employee sees own credit');
select pg_temp.login(6);
select pg_temp.expect(pg_temp.read_ops()->'credits'='[]' and pg_temp.read_ops()->'schedules'='[]','no other credits');
select pg_temp.login(2);
insert into people_ops_refs select 'capped',(x->>'id')::uuid from
 jsonb_array_elements(pg_temp.send(pg_temp.rule('sick',1,7))->'schedules') x where x->>'leaveType'='sick';
select pg_temp.send(pg_temp.action('pause','capped',1)||'{"active":false}');
select pg_temp.reject(pg_temp.post('capped',2,7),'22023','paused rules cannot post');
select pg_temp.send(pg_temp.action('pause','capped',2)||'{"active":true}');
select pg_temp.send(pg_temp.post('capped',3,7));
select pg_temp.send(pg_temp.post('capped',3,7));
select pg_temp.login(8);
select pg_temp.expect(pg_temp.read_ops()->'cases'='[]' and pg_temp.read_ops()->'documents'='[]','IT cannot see HR records');
select pg_temp.denied($$select * from app.people_ops_audit$$,'42501','no private HR audit access for IT');
select pg_temp.login(9);
select pg_temp.expect(pg_temp.read_ops()->'enrollments'='[]' and pg_temp.read_ops()->'cases'='[]','payroll denied HR access');
reset role;
select pg_temp.expect((select count(*)=2 and count(txn)=1 and sum(days)=0.5 from app.people_ops_credits where org=pg_temp.ref('org')),
 'zero-credit month consumed exactly once without zero transaction');
select pg_temp.expect((select count(*)=1 from public.leave_transactions where organization_id=pg_temp.ref('org')
 and note like 'Monthly accrual %' and request_id is null and kind='accrual'),'only one immutable ledger entry');
select pg_temp.expect((select count(*)=1 from app.people_ops_documents where org=pg_temp.ref('org') and archived and
  acknowledged is not null and body like 'Private memo%'),'archive preserves content and acknowledgment');
select pg_temp.expect((select count(*)=2 from app.people_ops_audit where org=pg_temp.ref('org') and action in ('caseRead','documentRead'))
 and (select count(*)=2 from app.people_ops_audit where org=pg_temp.ref('org') and action='accrue'),
 'private read and post audits without replay duplicates');
select pg_temp.expect(not exists(select from public.audit_events where organization_id=pg_temp.ref('org') and
 (data::text like '%Restricted finding%' or data::text like '%Private memo%' or data::text like '%tala@example.test%')),
 'no private data copied into shared audits');
select pg_temp.expect(not has_function_privilege('anon','public.people_ops_workspace(uuid,uuid,text)','execute') and
 not has_function_privilege('service_role','public.people_ops_save(uuid,uuid,text,jsonb)','execute') and
 not has_function_privilege('authenticated','app.people_ops_leave(uuid,uuid,date,jsonb)','execute'),
 'no anonymous reads, privileged API shortcut or direct internal writes');
select pg_temp.expect(not exists(select from pg_class t join pg_namespace n on n.oid=t.relnamespace
 where n.nspname='app' and t.relname like 'people_ops_%' and t.relkind='r' and
 (not t.relrowsecurity or has_table_privilege('authenticated',t.oid,'select,insert,update,delete'))),
 'all HR tables deny direct access with RLS enabled');
-- Simulate expiry and a membership change without a real calendar wait.
update app.people_ops_documents set shared=true,issued=pg_temp.today()-1095,retain_until=pg_temp.today()
  where org=pg_temp.ref('org') and title='Private file';
select pg_temp.login(5);
select pg_temp.expect(pg_temp.read_ops()->'documents'='[]','retention is exclusive in tenant time');
reset role;
update public.memberships set status='suspended' where organization_id=pg_temp.ref('org') and user_id=pg_temp.uid(5);
select pg_temp.login(5);
select pg_temp.denied($$select pg_temp.read_ops()$$,'42501','inactive member denied');
select pg_temp.login(2);
select pg_temp.reject(pg_temp.post('schedule',1,15),'42501','inactivity checked even on replay');
select pg_temp.login(1);
select public.save_organization_settings(pg_temp.ref('org'),0,'{"kind":"access","rule":{"scope":"role","id":"hr","blocked":["people.offboard"]}}');
select pg_temp.login(2);
select pg_temp.reject(jsonb_build_object('kind','start','employee',pg_temp.uid(6),'direction','offboarding','due',pg_temp.today()),
  '42501','offboarding denial enforced');
select pg_temp.login(1);
select public.save_organization_settings(pg_temp.ref('org'),1,'{"kind":"access","rule":{"scope":"role","id":"hr","blocked":["people.manage"]}}');
select pg_temp.login(2);
select pg_temp.denied($$select pg_temp.read_ops()$$,'42501','revoked HR session cannot read');
select pg_temp.denied($$select pg_temp.detail('case','incident',3)$$,'42501','revoked HR detail denied');
select pg_temp.expect(public.people_ops_workspace(pg_temp.ref('org'),auth.uid(),'self')->'cases'='[]','personal scope remains usable');
rollback;
