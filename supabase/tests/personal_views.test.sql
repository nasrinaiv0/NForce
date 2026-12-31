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

select pg_temp.expect(public.my_workspace_views(pg_temp.c('org'))->'pages'='{}','new user');
select pg_temp.expect(public.save_workspace_view(pg_temp.c('org'),'people',0,
  '{"active":{"hidden":["manager"],"filters":{"department":"Warehouse"}},"presets":[]}')=1,'own settings saved');
select pg_temp.denied($$select public.save_workspace_view(pg_temp.c('org'),'people',0,'{"active":{},"presets":[]}')$$,'40001','conflict');
select pg_temp.denied($$select public.save_workspace_view(pg_temp.c('org'),'people',1,'{"active":{},"presets":[{"name":"test"}]}')$$,'22023','invalid preset');
select pg_temp.expect(public.my_workspace_views(pg_temp.c('other'))->'pages'='{}','other organization unaffected');
select pg_temp.denied($$select public.set_department_dashboard(pg_temp.c('org'),0,jsonb_build_object('id',pg_temp.c('foreignDept'),
 'layout','{"order":[],"hidden":[]}'::jsonb))$$,'22023','foreign department');
select pg_temp.denied($$select public.set_department_dashboard(pg_temp.c('org'),0,jsonb_build_object('id',pg_temp.c('dept'),
 'layout','{"order":["admin"],"hidden":[]}'::jsonb))$$,'22023','unknown widget');
select public.set_department_dashboard(pg_temp.c('org'),0,jsonb_build_object('id',pg_temp.c('dept'),
 'layout','{"order":["my_work","next_shift"],"hidden":["org_metrics"]}'::jsonb));
select pg_temp.expect(public.my_workspace_views(pg_temp.c('org'))->'defaults'->'hidden'='["org_metrics"]','department default layout');
select pg_temp.as_user(2);
select pg_temp.expect(public.my_workspace_views(pg_temp.c('org'))->'pages'='{}','second employee cannot read first view');
select pg_temp.denied($$select * from app.employee_views$$,'42501','raw settings inaccessible');
select pg_temp.denied($$select public.department_dashboards(pg_temp.c('org'))$$,'42501','no catalog access');
select pg_temp.denied($$select public.my_workspace_views(pg_temp.c('other'))$$,'42501','unauthorized organization');
rollback;
