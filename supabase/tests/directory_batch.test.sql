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

select public.add_member_by_email(pg_temp.c('org'),'person4@example.test','staff',pg_temp.u(2),null,'Support');
select public.add_member_by_email(pg_temp.c('org'),'person5@example.test','staff',pg_temp.u(2),null,'Help');
create function pg_temp.batch(batch jsonb) returns integer language sql as $$
 select public.apply_directory_batch(pg_temp.c('org'),(public.company_structure(pg_temp.c('org'))->>'version')::int,batch)
$$;
create function pg_temp.inv(n int) returns jsonb language sql as $$
 select jsonb_build_object('email','person'||n||'@example.test','title','Clerk','managerId',pg_temp.u(2),'role','staff')
$$;
select pg_temp.as_user(3);
select pg_temp.denied($$select pg_temp.batch(jsonb_build_object('kind','invite','rows',jsonb_build_array(pg_temp.inv(7),pg_temp.inv(4))))$$,'23505','duplicate row rolls back invitations');
select pg_temp.expect(public.pending_employee_invitations(pg_temp.c('org'))='[]','rejected batch leaves no pending row');
select pg_temp.expect(pg_temp.batch(jsonb_build_object('kind','invite','rows',jsonb_build_array(pg_temp.inv(7),pg_temp.inv(10))))=2,
 'batch invites verified account recipients');
select pg_temp.expect(pg_temp.batch(jsonb_build_object('kind','transfer','users',jsonb_build_array(pg_temp.u(4),pg_temp.u(5)),
 'change',jsonb_build_object('title','Support specialist','managerId',pg_temp.u(1))))=2,'transfer both');
select pg_temp.denied($$select pg_temp.batch(jsonb_build_object('kind','transfer','users',jsonb_build_array(pg_temp.u(4),pg_temp.u(6)),
 'change',jsonb_build_object('title','Editor')))$$,'42501','inactive employee blocks entire edit');
select pg_temp.denied($$select pg_temp.batch(jsonb_build_object('kind','transfer','users',jsonb_build_array(pg_temp.u(4)),
 'change',jsonb_build_object('placement','{"teamId":null,"departmentId":null,"role":"owner"}'::jsonb)))$$,'22023','transfer never reassigns roles');
select pg_temp.as_user(4);
select pg_temp.denied($$select pg_temp.batch(jsonb_build_object('kind','invite','rows',jsonb_build_array(pg_temp.inv(6))))$$,'42501','ordinary member cannot import');
select pg_temp.as_user(7);
select pg_temp.expect(public.accept_employee_invitation((public.my_employee_invitations()->0->>'token')::uuid) is not null,'accept an individual offer');
reset role;
select pg_temp.expect(count(*)=2,'prior transfer retained after failed batch') from public.memberships
 where organization_id=pg_temp.c('org') and job_title='Support specialist' and reports_to=pg_temp.c('owner');
rollback;
