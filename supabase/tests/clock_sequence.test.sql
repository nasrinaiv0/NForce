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
create function pg_temp.steps() returns jsonb language sql immutable as $$
 select '[{"type":"clock_in","key":"example-start"},
 {"type":"activity","activity":"meeting","key":"example-meeting","policyVersion":0},
 {"type":"activity","activity":"lunch","key":"example-lunch","policyVersion":0},
 {"type":"break_end","key":"example-resume"},
 {"type":"activity","activity":"break","key":"example-pause","policyVersion":0},
 {"type":"clock_out","key":"example-finish"}]'::jsonb
$$;
create function pg_temp.recover(data jsonb) returns text language sql as $$
 select public.sync_clock_sequence(pg_temp.c('org'),pg_temp.u(4),'web',data)
$$;
select pg_temp.denied($$select public.sync_clock_sequence(pg_temp.c('other'),pg_temp.u(4),'web',pg_temp.steps())$$,'42501','foreign tenant');
select pg_temp.denied($$select public.sync_clock_sequence(pg_temp.c('org'),pg_temp.u(7),'web',pg_temp.steps())$$,'42501','another employee');
select pg_temp.denied($$select pg_temp.recover('[]')$$,'22023','empty batch');
select pg_temp.denied($$select pg_temp.recover(jsonb_set(pg_temp.steps(),'{1,occurredAt}','"2021-01-01T10:00Z"'))$$,'22023','no local timestamp accepted');
select pg_temp.denied($$select pg_temp.recover(jsonb_set(pg_temp.steps(),'{2,key}','"example-start"'))$$,'22023','no duplicate receipts in one sync');
select pg_temp.denied($$select pg_temp.recover(jsonb_set(pg_temp.steps(),'{4,policyVersion}','3'))$$,'40001','late policy failure rolls back all new actions');
select pg_temp.expect(not exists(select from public.attendance_events where user_id=pg_temp.u(4)),'nothing partially posted');
-- The original call did arrive, even though the employee had a timeout.
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'clock_in','example-start','web');
insert into context select 'original',id from public.attendance_events where idempotency_key='example-start';
select pg_temp.expect(pg_temp.recover(pg_temp.steps())='recorded','recover clock in, meeting, lunch, resume, paid break, out');
select pg_temp.expect(pg_temp.recover(pg_temp.steps())='recorded','whole batch replay');
select pg_temp.expect((select count(*)=4 and min(occurred_at)>=transaction_timestamp() and max(occurred_at)<=clock_timestamp()
  and count(*) filter(where id=pg_temp.c('original'))=1 and
  array_agg(type::text order by occurred_at)=array['clock_in','break_start','break_end','clock_out']
  from public.attendance_events where user_id=pg_temp.u(4)),'preserved first receipt, single pause, sorted server timestamps');
select pg_temp.denied($$select pg_temp.recover(jsonb_set(pg_temp.steps(),'{1,activity}','"coaching"'))$$,'23505','batch replay cannot change the payload');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'clock_in','new-shift-02','web');
insert into context select 'new',id from public.attendance_events where idempotency_key='new-shift-02';
select pg_temp.expect(pg_temp.recover(pg_temp.steps())='recorded','idempotent replay after a later clock-in');
select pg_temp.denied($$select pg_temp.recover(jsonb_build_array(jsonb_build_object('clockInId',pg_temp.c('original'),'key','late-clock-out','type','clock_out')))$$,'22023','queued clock-out cannot close another shift');
select pg_temp.expect(pg_temp.recover(jsonb_build_array(jsonb_build_object('clockInId',pg_temp.c('new'),'key','new-lunch','type','activity','activity','lunch','policyVersion',0),
 '{"type":"break_end","key":"again-resume"}'::jsonb,'{"type":"clock_out","key":"again-finish"}'::jsonb))='recorded','continue an existing, verified shift');
select pg_temp.denied($$select * from app.clock_sequences$$,'42501','private sequence ledger');
reset role;
select pg_temp.expect((select count(*)=4 and count(*) filter(where paid)=2 from app.activity_mark where user_id=pg_temp.u(4)),'unchanged activity history');
select pg_temp.denied($$delete from app.clock_sequences$$,'42501','immutable receipt evidence');
rollback;
