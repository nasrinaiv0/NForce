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
reset role;
update public.organizations set time_zone='Asia/Manila' where id=pg_temp.c('org');
insert into context values ('emp',(select id from public.memberships where organization_id=pg_temp.c('org') and user_id=pg_temp.u(4)));
create function pg_temp.today() returns date language sql stable as $$select (statement_timestamp() at time zone 'Asia/Manila')::date$$;
create function pg_temp.snapshot(n int) returns jsonb language sql as $$
 select public.working_hours(pg_temp.c('org'),pg_temp.u(4),pg_temp.today()+n,pg_temp.today()+n)->'days'->0->'schedule'
$$;
select pg_temp.as_user(2);
create temp table history as select n,pg_temp.snapshot(n) plan from generate_series(-7,0)n;
select public.set_member_schedule(pg_temp.c('emp'),'10:00','19:00','{6,7}');
select pg_temp.expect((select bool_and(pg_temp.snapshot(n)=plan) from history),'weekly change preserves all earlier and current days');
select pg_temp.as_user(1);
select public.save_hours_settings(pg_temp.c('org'),0,public.hours_settings(pg_temp.c('org'))->'rule'||'{"unpaid":[]}');
reset role;
select pg_temp.expect(app.roster_paid_lunch(pg_temp.c('org'),pg_temp.today())=false and app.roster_paid_lunch(pg_temp.c('org'),pg_temp.today()+1),
 'new lunch targets begin with tomorrow in the organization');
select pg_temp.as_user(1);
select public.save_hours_settings(pg_temp.c('org'),1,public.hours_settings(pg_temp.c('org'))->'rule'||'{"unpaid":["lunch"]}');
select pg_temp.as_user(2);
select public.publish_weekly_schedule(pg_temp.c('emp'),'22:00','07:00','{}',pg_temp.today()+3,'01:00',30);
select pg_temp.expect((select bool_and(pg_temp.snapshot(n)=plan) from history),'past shifts stay unchanged after another change');
select pg_temp.expect((select schedule_history->-1->>'mealStart'='01:00' and jsonb_array_length(schedule_history)=3 from public.schedule_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)), 'date and lunch history visible to authorized Manager');
select pg_temp.denied($$select public.publish_weekly_schedule(pg_temp.c('emp'),'22:00','07:00','{}',pg_temp.today(),'01:00',30)$$,'22023','reject same day');
select pg_temp.denied($$select public.publish_weekly_schedule(pg_temp.c('emp'),'22:00','07:00','{}',pg_temp.today()+2,'01:00',30)$$,'22023','cannot silently replace a later change');
select pg_temp.denied($$select public.publish_weekly_schedule(pg_temp.c('emp'),'22:00','07:00','{}',pg_temp.today()+5,'06:45',30)$$,'22023','meal fits in shift');
select pg_temp.denied($$select * from app.weekly_patterns$$,'42501','private version history');
select pg_temp.as_user(4);
select pg_temp.expect((select bool_and((pg_temp.snapshot(n)->>'mealStart')::timestamptz=((pg_temp.today()+n+1+time '01:00') at time zone 'Asia/Manila') and
 (pg_temp.snapshot(n)->>'unpaid')::int=30) from generate_series(3,9)n where pg_temp.snapshot(n)->>'start' is not null),'overnight lunch belongs to work date');
select pg_temp.denied($$select public.publish_weekly_schedule(pg_temp.c('emp'),'22:00','07:00','{}',pg_temp.today()+5,'01:00',30)$$,'42501','employee cannot change own shift');
select pg_temp.as_user(10);
select pg_temp.expect(not exists(select from public.schedule_directory(pg_temp.c('org')) where user_id=pg_temp.u(4) and schedule_history is not null),'peer cannot load schedule history');
rollback;
