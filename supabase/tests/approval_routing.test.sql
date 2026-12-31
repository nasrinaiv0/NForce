-- Organization controls use only synthetic tenant data.
\set ON_ERROR_STOP on
begin;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
create function pg_temp.u(n int) returns uuid language sql as $$
 select ('a1400000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at)
select pg_temp.u(n),'person'||n||'@example.test',case when n<>6 then now() end from generate_series(1,10)n;
create temp table context (k text primary key, v uuid not null);
grant select,insert on context to authenticated;
create function pg_temp.c(k text) returns uuid language sql as $$ select v from context where context.k=c.k $$;
create function pg_temp.as_user(n int) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true);
 execute 'set local role authenticated';
end $$;
create function pg_temp.expect(ok boolean,label text) returns void language plpgsql as $$
begin
 if ok is not true then raise exception 'FAILED: %',label; end if;
 raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text,state text,label text) returns void language plpgsql as $$
begin
 begin
  execute stmt;
 exception when others then
  if sqlstate=state then raise notice 'ok - %',label; return; end if;
  raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm;
 end;
 raise exception 'FAILED: % (succeeded)',label;
end $$;

select pg_temp.as_user(1);
insert into context values ('org',public.create_organization('Local fleet')),('other',public.create_organization('Separate tenant'));
insert into context select 'owner',membership_id from public.my_workspaces() where organization_id=pg_temp.c('org');
insert into context select 'foreignDept',department_id from public.org_directory(pg_temp.c('other'));
insert into context select 'dept',department_id from public.org_directory(pg_temp.c('org'));
insert into context values
 ('manager',(public.add_member_by_email(pg_temp.c('org'),'person2@example.test','manager',pg_temp.u(1),null,'Manager')).id),
 ('hr',(public.add_member_by_email(pg_temp.c('org'),'person3@example.test','hr',pg_temp.u(1),null,'HR')).id),
 ('foreignMember',(public.add_member_by_email(pg_temp.c('other'),'person5@example.test','manager',pg_temp.u(1),null,'Manager')).id),
 ('operations',(public.add_member_by_email(pg_temp.c('org'),'person8@example.test','operations',pg_temp.u(1),null,'Planner')).id);
select public.add_member_by_email(pg_temp.c('org'),'person9@example.test','org_admin',pg_temp.u(1),null,'IT');

select public.add_member_by_email(pg_temp.c('org'),'person7@example.test','supervisor',pg_temp.u(2),null,'Support Lead');
select public.add_member_by_email(pg_temp.c('org'),'person4@example.test','staff',pg_temp.u(7),null,'Support');
select public.add_member_by_email(pg_temp.c('org'),'person10@example.test','staff',pg_temp.u(1),null,'Office');

select pg_temp.as_user(4);

create function pg_temp.rules() returns jsonb language sql as $$
 select public.approval_routing(pg_temp.c('org'))->'rules'
$$;
create function pg_temp.send_request(day date) returns uuid language sql as $$
 select (public.submit_request(pg_temp.c('org'),'overtime',jsonb_build_object('date',day,'minutes',15))).id
$$;
select pg_temp.expect(pg_temp.rules()->'overtime'='{"route":"standard","remind":24,"escalate":48}','standard route by default');
select pg_temp.denied($$select public.save_approval_routing(pg_temp.c('org'),pg_temp.u(4),0,pg_temp.rules())$$,'42501','staff cannot change routing');
select pg_temp.as_user(1);
select pg_temp.denied($$select public.save_approval_routing(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.rules()||'{"time_adjustment":{"route":"manager"}}')$$,
 '22023','time adjustment authority is not configurable');
select pg_temp.denied($$select public.save_approval_routing(pg_temp.c('org'),pg_temp.u(1),0,jsonb_set(pg_temp.rules(),'{leave,escalate}','8'))$$,
 '22023','escalation must follow reminder');
select public.save_approval_routing(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.rules()||'{"overtime":{"route":"sequential","remind":1,"escalate":2}}');
select pg_temp.denied($$select public.save_approval_routing(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.rules())$$,'40001','concurrent submission rejected');
select pg_temp.as_user(4);
insert into context values('one',pg_temp.send_request('2025-01-06')),('two',pg_temp.send_request('2025-01-07'));
select pg_temp.as_user(9);
select public.save_approval_routing(pg_temp.c('org'),pg_temp.u(9),1,jsonb_set(pg_temp.rules(),'{overtime,route}','"manager"'));
select pg_temp.as_user(4);
insert into context values('three',pg_temp.send_request('2025-01-08'));
select pg_temp.expect((select count(*)=2 from public.approval_steps where request_id=pg_temp.c('one')),'prior requests retain two steps');
select pg_temp.expect((select count(*)=1 and bool_and(approver_id=pg_temp.u(2) and status='pending') from public.approval_steps where request_id=pg_temp.c('three')),
 'manager-only skips the supervisor step');
reset role;
select app.reroute_pending_requests(pg_temp.c('org'));
update public.approval_requests set created_at=now()-interval '3 hours' where id=pg_temp.c('one');
set local role authenticated;
select pg_temp.as_user(1);
select pg_temp.denied($$select public.decide_request(pg_temp.c('one'),'approve')$$,'42501','sequential steps enforce the reviewer even for an owner');
select pg_temp.as_user(2);
select pg_temp.expect((select count(*)=1 from public.approval_steps where request_id=pg_temp.c('three')),'rerouting retains manager-only setting');
select pg_temp.denied($$select public.decide_request(pg_temp.c('one'),'approve')$$,'42501','sequential manager cannot skip first step');
select public.workforce_inbox(pg_temp.c('org'));
select public.workforce_inbox(pg_temp.c('org'));
select pg_temp.expect((select count(*)=1 from public.notifications where user_id=pg_temp.u(2) and reminder_date is not null and params->>'escalated'='1'),
 'one manager escalation without bypass');
create function pg_temp.batch(items text[],lvl text,decision text default 'approve',reason text default null) returns int language sql as $$
 select public.decide_request_batch(pg_temp.c('org'),auth.uid(),
  (select jsonb_agg(jsonb_build_object('id',pg_temp.c(k),'level',lvl,'requesterId',pg_temp.u(4))) from unnest(items) k),decision,reason)
$$;
select pg_temp.denied($$select pg_temp.batch(array['one','two'],'manager')$$,'40001','manager cannot bulk override');
select pg_temp.as_user(7);
select public.workforce_inbox(pg_temp.c('org'));
select pg_temp.expect((select count(*)=1 from public.notifications where user_id=pg_temp.u(7) and reminder_date is not null),
 'configured reminder after one hour');
select pg_temp.denied($$select pg_temp.batch(array['one','three'],'supervisor')$$,'40001','one assignment mismatch aborts batch');
select pg_temp.denied($$select pg_temp.batch(array['one','one'],'supervisor')$$,'22023','no duplicate entries');
select pg_temp.denied($$select pg_temp.batch(array['one','two'],'supervisor','return')$$,'22023','return requires reason');
select pg_temp.expect(pg_temp.batch(array['one','two'],'supervisor')=2,'batch review by current supervisor');
select pg_temp.as_user(2);
select pg_temp.expect(pg_temp.batch(array['one','two','three'],'manager')=3,'three confirmations through normal checks');
select pg_temp.denied($$select pg_temp.batch(array['one'],'manager')$$,'40001','stale batch cannot decide again');
select pg_temp.expect((select count(*)=3 from public.approval_requests where status='approved' and requester_id=pg_temp.u(4)),'three approved ordinary requests');
select pg_temp.denied($$select * from app.request_routing$$,'42501','private version history');
rollback;
