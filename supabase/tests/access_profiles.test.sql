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

select pg_temp.as_user(3);
select public.create_employee_invitation(pg_temp.c('org'),'person7@example.test',
 jsonb_build_object('role','staff','title','Clerk','managerId',pg_temp.u(2)));
select pg_temp.as_user(7);
insert into context select 'token',(public.my_employee_invitations()->0->>'token')::uuid;
select pg_temp.as_user(1);
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),0,
 '{"kind":"save","id":null,"profile":{"name":"Manager","blocked":[],"sales":"edit"}}')$$,'22023','protect fixed role names');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),0,
 '{"kind":"save","id":null,"profile":{"name":"Advisor","blocked":["org.manage"],"sales":"edit"}}')$$,'23514','closed permissions');
insert into context select 'profile',(public.save_access_profiles(pg_temp.c('org'),0,
 '{"kind":"save","id":null,"profile":{"name":"Advisor","blocked":["people.create","work.create","people.view.sensitive","crm.create","people.export"],"sales":"edit"}}')->'profiles'->0->>'id')::uuid;
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),0,
 jsonb_build_object('kind','delete','id',pg_temp.c('profile')))$$,'40001','stale catalog');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),1,
 jsonb_build_object('kind','assign','id',pg_temp.c('profile'),'users',jsonb_build_array(pg_temp.u(2),pg_temp.u(5))))$$,'42501','no partial writes with foreign assignment');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),1,
 jsonb_build_object('kind','assign','id',pg_temp.c('profile'),'users',jsonb_build_array(pg_temp.u(1))))$$,'42501','owner protection');
select pg_temp.expect(jsonb_array_length(public.save_access_profiles(pg_temp.c('org'),1,
 jsonb_build_object('kind','assign','id',pg_temp.c('profile'),'users',jsonb_build_array(pg_temp.u(2),pg_temp.u(3))))->'assignments')=2,'bulk assignment');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),2,
 jsonb_build_object('kind','delete','id',pg_temp.c('profile')))$$,'23503','no deletion while assigned');
select pg_temp.as_user(2);
select pg_temp.expect(app.has_permission(pg_temp.c('org'),'crm.view') and app.has_permission(pg_temp.c('org'),'crm.manage'),'add on');
select pg_temp.expect(not app.has_permission(pg_temp.c('org'),'work.create',pg_temp.u(2)),'restriction overrides underlying role');
select pg_temp.expect(public.organization_identity(pg_temp.c('org'))->>'profileName'='Advisor','profile identity');
select pg_temp.denied($$select public.save_crm_deal(pg_temp.c('org'),null,null,'Visit','Office',2000,current_date,'lead',null)$$,'42501','separate create and edit');
select pg_temp.denied($$select public.authorize_table_export(pg_temp.c('org'),'people','pdf',2)$$,'42501','export restriction');
select public.authorize_table_export(pg_temp.c('org'),'time','xlsx',20);
select pg_temp.denied($$select public.authorize_table_export(pg_temp.c('other'),'time','xlsx',20)$$,'42501','no foreign exports');
select pg_temp.denied($$select public.access_profiles(pg_temp.c('org'))$$,'42501','no role enumeration');
select pg_temp.denied($$select * from app.access_assignments$$,'42501','no direct reads');
select pg_temp.as_user(3);
select pg_temp.expect(not app.has_permission(pg_temp.c('org'),'people.view.sensitive',pg_temp.u(2)),'disable private fields');
select pg_temp.denied($$select public.add_member_by_email(pg_temp.c('org'),'person4@example.test','staff',pg_temp.u(1),null,'Crew')$$,'42501','restrict direct onboarding');
select pg_temp.as_user(7);
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('token'))$$,'42501','recheck current issuer limits');
select pg_temp.as_user(9);
select pg_temp.denied($$select public.save_access_profiles(pg_temp.c('org'),2,
 jsonb_build_object('kind','delete','id',pg_temp.c('profile')))$$,'42501','admins cannot escalate');
select pg_temp.as_user(1);
select public.save_access_profiles(pg_temp.c('org'),2,
 jsonb_build_object('kind','assign','id',null,'users',jsonb_build_array(pg_temp.u(2),pg_temp.u(3))));
select pg_temp.expect(public.save_access_profiles(pg_temp.c('org'),3,
 jsonb_build_object('kind','delete','id',pg_temp.c('profile')))->'profiles'='[]','delete unused role');
select pg_temp.as_user(2);
select pg_temp.expect(not app.has_permission(pg_temp.c('org'),'crm.view'),'revoked sales grant');
rollback;
