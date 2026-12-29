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
select pg_temp.expect((public.organization_settings(pg_temp.c('org'))->>'version')::int=0,'first version');
select pg_temp.expect(public.save_organization_settings(pg_temp.c('org'),0,jsonb_build_object(
 'kind','profile','profile',(public.organization_settings(pg_temp.c('org'))->'profile') ||
 '{"name":"Field Service","color":"forest","email":"office@example.test"}'::jsonb))->'profile'->>'name'='Field Service','profile save');
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),0,'{"kind":"department","name":"West","id":null}')$$,'40001','stale settings');
select pg_temp.expect(public.save_organization_settings(pg_temp.c('org'),1,
 '{"kind":"department","name":"West","id":null}')->'departments' @> '[{"name":"West"}]','add unit');
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),2,'{"kind":"department","name":"west","id":null}')$$,'23505','case-insensitive department uniqueness');
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),2,
 jsonb_build_object('kind','department','id',pg_temp.c('foreignDept'),'name','Foreign'))$$,'22023','cross tenant edit');
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),2,
 jsonb_build_object('kind','access','rule',jsonb_build_object('scope','employee','id',pg_temp.u(5),'blocked',jsonb_build_array('work.create'))))$$,'22023','cross tenant policy');
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),2,
 '{"kind":"access","rule":{"scope":"organization","id":"all","blocked":["org.manage"]}}')$$,'22023','cannot remove owner protections');
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),2,
 jsonb_build_object('kind','profile','profile',(public.organization_settings(pg_temp.c('org'))->'profile') ||
 '{"logo":"https://external.invalid/image.png"}'::jsonb))$$,'22023','no remote tracking images');
select public.save_organization_settings(pg_temp.c('org'),2,
 '{"kind":"access","rule":{"scope":"role","id":"manager","blocked":["work.create"]}}');
select public.save_organization_settings(pg_temp.c('org'),3,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','employee','id',pg_temp.u(2),'blocked',jsonb_build_array('work.assign'))));
select public.save_organization_settings(pg_temp.c('org'),4,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','department','id',pg_temp.c('dept'),'blocked',jsonb_build_array('schedule.manage'))));
select pg_temp.expect(not app.has_permission(pg_temp.c('org'),'schedule.manage',pg_temp.u(2)),'department limits affect members including owner');
select pg_temp.expect(app.has_permission(pg_temp.c('other'),'schedule.manage',pg_temp.u(5)),'other tenant unaffected');
select pg_temp.as_user(2);
select pg_temp.expect((public.organization_identity(pg_temp.c('org'))->'blocked') @> '["work.create","work.assign"]','role and user restrictions combine');
select pg_temp.expect(not public.organization_identity(pg_temp.c('org')) ? 'email','member identity excludes company contacts');
select pg_temp.denied($$select public.create_work_item(pg_temp.c('org'),'Blocked task')$$,'42501','actual task write denied');
select pg_temp.denied($$select public.organization_settings(pg_temp.c('org'))$$,'42501','restricted details');
select pg_temp.denied($$select public.organization_identity(pg_temp.c('other'))$$,'42501','foreign identity');
select pg_temp.denied($$select * from app.workspace_limits$$,'42501','private limits');
select pg_temp.as_user(9);
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),5,
 '{"kind":"access","rule":{"scope":"role","id":"manager","blocked":[]}}')$$,'42501','IT cannot lift access limits');
select pg_temp.as_user(1);
select public.save_organization_settings(pg_temp.c('org'),5,
 '{"kind":"access","rule":{"scope":"role","id":"manager","blocked":[]}}');
select pg_temp.as_user(2);
select public.create_work_item(pg_temp.c('org'),'Allowed again');
select pg_temp.expect(not app.has_permission(pg_temp.c('org'),'work.assign',pg_temp.u(2)),'other limits survive');
reset role;
select pg_temp.expect((select count(*)=6 and not bool_or(data::text like '%office@example.test%')
 from public.audit_events where organization_id=pg_temp.c('org') and action in ('organization.profile','organization.access','organization.department')),
 'atomic audit without contact or logo');
select pg_temp.as_user(1);
select pg_temp.denied($$select public.save_organization_settings(pg_temp.c('org'),6,
 '{"kind":"access","rule":{"scope":"role","id":"staff","blocked":[],"sales":"edit"}}')$$,'22023','cannot mass grant sales access');
select public.save_organization_settings(pg_temp.c('org'),6,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','employee','id',pg_temp.u(2),'blocked','[]'::jsonb,'sales','view')));
select pg_temp.as_user(2);
select pg_temp.expect(app.has_permission(pg_temp.c('org'),'crm.view') and not app.has_permission(pg_temp.c('org'),'crm.manage'),'view-only sales');
select pg_temp.as_user(1);
select public.save_organization_settings(pg_temp.c('org'),7,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','employee','id',pg_temp.u(2),'blocked','[]'::jsonb,'sales','edit')));
select pg_temp.as_user(2);
select pg_temp.expect(app.has_permission(pg_temp.c('org'),'crm.manage') and not app.has_permission(pg_temp.c('org'),'payroll.view')
  and not app.has_permission(pg_temp.c('other'),'crm.manage'),'sales editing is scoped and cannot grant payroll');
reset role;
update public.memberships set status='suspended' where id=pg_temp.c('manager');
update public.memberships set status='active' where id=pg_temp.c('manager');
select pg_temp.as_user(2);
select pg_temp.expect(not app.has_permission(pg_temp.c('org'),'crm.view'),'no stale grant on reactivation');
rollback;
