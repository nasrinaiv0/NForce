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


-- External delivery has two independent gates and no recipient overrides.
create function pg_temp.settings(n int) returns jsonb language sql as $$
  select public.notification_delivery(pg_temp.c('org'),pg_temp.u(n))
$$;
select pg_temp.expect(pg_temp.settings(1)#>'{admin}' @> '{"email":false,"invitations":false,"push":false,"emailReady":false,"pushReady":false}',
  'No implicit provider or external delivery');
select pg_temp.denied($$select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(1),'organization',0,true,false,true)$$,
 '22023','cannot activate unverified provider');
select pg_temp.denied($$select public.process_due_reminders(pg_temp.c('org'),null,20)$$,'42501','no operator functions in clients');
reset role;
grant select on context to service_role;
insert into app.delivery_provider(org,channel,route,valid_until)
  select pg_temp.c('org'),k,'sandbox-mailer',now()+interval '1 day' from unnest(array['email','push']) k;
insert into app.delivery_endpoint(org,user_id,route,handle,valid_until)
 values(pg_temp.c('org'),pg_temp.u(7),'sandbox-mailer',pg_temp.u(111),now()+interval '1 day');
select pg_temp.as_user(1);
select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(1),'organization',0,true,true,true);
select pg_temp.denied($$select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(1),'organization',0,true,true,true)$$,'40001','stale settings');
select pg_temp.expect(public.notification_delivery(pg_temp.c('other'),pg_temp.u(1))#>>'{admin,emailReady}'='false','no inherited providers');
insert into context select 'inv',public.create_employee_invitation(pg_temp.c('org'),'person6@example.test',
  jsonb_build_object('managerId',pg_temp.u(2),'role','staff','title','Clerk'));
select pg_temp.expect(public.pending_employee_invitations(pg_temp.c('org'))#>>'{0,delivery}'='queued','issuer sees queue status');
select pg_temp.as_user(7);
select pg_temp.denied($$select * from app.delivery_outbox$$,'42501','raw outbox private');
select pg_temp.denied($$select pg_temp.settings(2)$$,'42501','personal settings cannot be borrowed');
select pg_temp.denied($$select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(7),'organization',1,false,false,false)$$,'42501','only admins control channels');
select pg_temp.expect(pg_temp.settings(7) @> '{"admin":null,"email":false,"push":false,"canEmail":true,"canPush":true}',
 'external approval notices off until consent');
select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(7),'personal',0,true,true,false);
select pg_temp.as_user(2);
select pg_temp.denied($$select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(2),'personal',0,true,true,false)$$,'22023','no verified push device');
select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(2),'personal',0,true,false,false);
select pg_temp.as_user(4);
insert into context select 'task',(public.submit_request(pg_temp.c('org'),'overtime','{"date":"2025-01-06","minutes":15}')).id;
reset role;
update public.approval_requests set created_at=now()-interval '53 hours' where id=pg_temp.c('task');
select pg_temp.expect((select count(*)=3 from app.delivery_outbox),'only the authorized supervisor and invitation');
set local role service_role;
select public.process_due_reminders(pg_temp.c('org'),null,50);
select public.process_due_reminders(pg_temp.c('org'),null,50);
reset role;
select pg_temp.expect((select count(*)=2 from public.notifications where reminder_date is not null),'daily unique without inbox sync');
select pg_temp.expect((select count(*)=6 from app.delivery_outbox),'approval escalation and reminders fan out once');
select pg_temp.expect((select status='waiting' from public.approval_steps where request_id=pg_temp.c('task') and level='manager'),'escalation grants no authority');
create temp table claims (batch jsonb);
grant all on claims to service_role;
set local role service_role;
insert into claims select public.claim_notification_delivery(pg_temp.c('org'),10);
select pg_temp.expect(public.claim_notification_delivery(pg_temp.c('org'),10)='[]','exclusive leases');
reset role;
select pg_temp.expect((select jsonb_array_length(batch)=6 and batch::text !~ '(person|email|@|token|request|params|href|role|title)' from claims),'leases reveal only ids');
create function pg_temp.prepare(target uuid) returns jsonb language sql as $$
 select public.prepare_notification_delivery(org,id,lease) from app.delivery_outbox where id=target
$$;
select pg_temp.expect((select pg_temp.prepare(id) @> '{"template":"invitation","channel":"email","recipient":"person6@example.test"}'
 and pg_temp.prepare(id)::text !~ '(token|profile|role|href|request|params|title|Clerk)' from app.delivery_outbox where template='invitation'),
 'no invitation secret or employee details in transport');
select pg_temp.as_user(1);
select public.revoke_employee_invitation(pg_temp.c('org'),pg_temp.c('inv'));
reset role;
select pg_temp.expect((select pg_temp.prepare(id) is null from app.delivery_outbox where template='invitation'),'revocation between claim and send cancels');
select pg_temp.expect((select bool_and(pg_temp.prepare(id)->>'recipient'=pg_temp.u(111)::text) from app.delivery_outbox where channel='push'),'push uses only service handle');
select pg_temp.as_user(7);
select public.save_notification_delivery(pg_temp.c('org'),pg_temp.u(7),'personal',1,true,false,false);
reset role;
select pg_temp.expect((select bool_and(pg_temp.prepare(id) is null) from app.delivery_outbox where channel='push'),'revoked consent at dispatch');
insert into context select 'retry',id from app.delivery_outbox where user_id=pg_temp.u(2);
insert into context select 'old-lease',lease from app.delivery_outbox where id=pg_temp.c('retry');
select pg_temp.expect(pg_temp.prepare(pg_temp.c('retry')) @> '{"template":"approval","channel":"email","recipient":"person2@example.test"}','generic escalation');
select public.finish_notification_delivery(pg_temp.c('org'),pg_temp.c('retry'),pg_temp.c('old-lease'),'retry',null);
select pg_temp.expect(public.claim_notification_delivery(pg_temp.c('org'),1)='[]','backoff enforced');
update app.delivery_outbox set available_at=now()-interval '1 second' where id=pg_temp.c('retry');
select public.claim_notification_delivery(pg_temp.c('org'),1);
select pg_temp.denied($$select public.finish_notification_delivery(pg_temp.c('org'),pg_temp.c('retry'),pg_temp.c('old-lease'),'accepted','accepted-01')$$,
 '40001','expired lease cannot finish new attempt');
select pg_temp.expect(pg_temp.prepare(pg_temp.c('retry'))->>'id'=pg_temp.c('retry')::text,'idempotency survives retry');
select public.finish_notification_delivery(org,id,lease,'accepted','accepted-01') from app.delivery_outbox where id=pg_temp.c('retry');
select pg_temp.expect((select attempts=2 and state='accepted' and receipt='accepted-01' from app.delivery_outbox where id=pg_temp.c('retry')),'receipt confirmed once');
select pg_temp.as_user(7);
select public.decide_request(pg_temp.c('task'),'return','Declining the test request.');
reset role;
select pg_temp.expect((select bool_and(pg_temp.prepare(id) is null) from app.delivery_outbox where state='leased'),'no obsolete approvals');
select pg_temp.expect(not exists(select from app.delivery_outbox where state in ('leased','waiting')),'no orphaned requests');
rollback;
