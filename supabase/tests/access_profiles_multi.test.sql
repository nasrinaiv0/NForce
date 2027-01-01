-- Disposable local auth shim only. All people, accounts and organizations are fictional.
\set ON_ERROR_STOP on
begin;
create function pg_temp.u(i int) returns uuid language sql immutable as $$
 select ('f1050000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid
$$;
create function pg_temp.org() returns uuid language sql immutable as $$ select pg_temp.u(101) $$;
create function pg_temp.login(i int) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.u(i)::text,true)
$$;
create function pg_temp.expect(ok boolean,label text) returns void language plpgsql as $$
begin
 if ok is not true then raise exception 'FAILED: %',label; end if;
 raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text,expected text,label text) returns void language plpgsql as $$
begin
 begin
  execute stmt;
 exception when others then
  if sqlstate=expected then raise notice 'ok - %',label; return; end if;
  raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm;
 end;
 raise exception 'FAILED: % (succeeded)',label;
end $$;
create function pg_temp.catalog() returns jsonb language sql as $$ select public.access_profiles(pg_temp.org()) $$;
create function pg_temp.identity() returns jsonb language sql as $$ select public.organization_identity(pg_temp.org()) $$;
create function pg_temp.change(cmd jsonb) returns int language sql as $$
 select (public.save_access_profiles(pg_temp.org(), (pg_temp.catalog()->>'version')::int,cmd)->>'version')::int
$$;
create function pg_temp.batch(verb text,id int,variadic targets int[]) returns jsonb language sql as $$
 select jsonb_build_object('kind',verb,'id',pg_temp.u(id),'users',array(select pg_temp.u(n) from unnest(targets) n))
$$;
create function pg_temp.choose(person int,ids int[]) returns jsonb language sql as $$
 select jsonb_build_object('kind','set','userId',pg_temp.u(person),'ids',array(select pg_temp.u(n) from unnest(ids) n))
$$;
create function pg_temp.mode_for(person int) returns text language sql as $$
 select item->>'mode' from jsonb_array_elements(public.workforce_week(pg_temp.org(),'2026-12-14')) item
 where item->>'userId'=pg_temp.u(person)::text
$$;

insert into auth.users(id,email) select pg_temp.u(i),'profile'||i||'@example.test' from generate_series(1,11)i;
insert into public.organizations(id,name) values (pg_temp.org(),'Fictional office'),(pg_temp.u(102),'Other office');
insert into public.memberships(id,organization_id,user_id,status)
 select pg_temp.u(200+i),case when i=9 then pg_temp.u(102) else pg_temp.org() end,pg_temp.u(i),'active'
 from generate_series(1,11)i;
insert into public.memberships(id,organization_id,user_id,status) values
 (pg_temp.u(212),pg_temp.u(102),pg_temp.u(4),'active');
update public.memberships set reports_to=pg_temp.u(200+manager) from (values (2,1),(3,2),(4,3),(5,1),(6,1)) t(person,manager)
 where user_id=pg_temp.u(person) and organization_id=pg_temp.org();
insert into public.membership_roles(membership_id,role_id)
 select pg_temp.u(200+i),r.id from (values
  (1,'owner'),(2,'manager'),(3,'supervisor'),(4,'staff'),(5,'org_admin'),(6,'payroll'),
  (7,'hr'),(8,'staff'),(9,'owner'),(10,'staff'),(11,'owner'),(12,'staff')
 ) t(i,key) join public.roles r on r.organization_id is null and r.key=t.key;
-- A delegated permission alone must never turn an administrator into a profile writer.
insert into public.delegations(organization_id,membership_id,permission,scope,starts_at,expires_at,reason,created_by)
 values (pg_temp.org(),pg_temp.u(205),'org.manage','organization',now()-interval '1 hour',now()+interval '1 hour','Fixture',pg_temp.u(1));
-- Start with a legacy one-to-one link and a profile in a different organization.
insert into app.access_profiles(org,id,name,sales,blocked) values
 (pg_temp.org(),pg_temp.u(301),'New leads','edit',array['crm.edit','work.create','people.export','payroll.export']),
 (pg_temp.org(),pg_temp.u(302),'Review queue','view',array['crm.create','work.edit','people.export','people.create','schedule.manage']),
 (pg_temp.org(),pg_temp.u(303),'No pipeline','inherit',array['crm.view','timeoff.request','people.view.sensitive']),
 (pg_temp.u(102),pg_temp.u(304),'Foreign leads','edit','{}');
insert into app.access_profile_versions(org,revision) values(pg_temp.org(),1);
insert into app.access_assignments(org,profile_id,membership_id) values(pg_temp.org(),pg_temp.u(301),pg_temp.u(204));
set local role authenticated;
select pg_temp.login(1);
create temp table deal as select public.save_crm_deal(pg_temp.org(),null,null,'Sample','Example shop',1500,current_date,'lead',null) id;
select pg_temp.login(4);
select pg_temp.expect(pg_temp.identity()->>'profileName'='New leads' and app.has_permission(pg_temp.org(),'crm.manage'),
 'legacy identity and single add-on still work');
select (public.create_work_item(pg_temp.u(102),'Another tenant')).id;
select pg_temp.login(1);
create temp table task as select (public.create_work_item(pg_temp.org(),'Original task','normal',null,pg_temp.u(4))).id;
select pg_temp.expect(pg_temp.change(pg_temp.batch('add',302,4,2,3,6,7))=2,'one bulk addition keeps prior links');
select pg_temp.expect(pg_temp.change(pg_temp.batch('add',301,2,3,6,7))=3,'second bulk addition');
select pg_temp.expect(jsonb_array_length(pg_temp.catalog()->'assignments')=10,'all role and employee pairs visible');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('add',302,4,8))$$,'40001','no partially duplicate additions');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('remove',302,4,8))$$,'40001','no partially missing removals');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.org(),1,pg_temp.batch('remove',301,4))$$,'40001','stale remove');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('add',303,8,9))$$,'42501','foreign member aborts whole addition');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('remove',301,4,9))$$,'42501','foreign member aborts whole removal');
select pg_temp.denied($$select pg_temp.change(pg_temp.choose(4,array[301,304]))$$,'22023','foreign profile aborts whole selection');
select pg_temp.denied($$select pg_temp.change(pg_temp.choose(4,array[301,301]))$$,'22023','duplicate role');
select pg_temp.denied($$select pg_temp.change(pg_temp.choose(1,array[301]))$$,'42501','no self assignment');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('add',303,11))$$,'42501','no assignment to another owner');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('add',303,8,8))$$,'22023','duplicate employees');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('add',null,8))$$,'22023','null is not an addition');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('assign',null,4)||'{"ids":[]}'::jsonb)$$,'22023','reject ambiguous legacy clear');
select pg_temp.denied($$select pg_temp.change(pg_temp.choose(4,array[301])||'{"role":"owner"}'::jsonb)$$,'22023','no extra command fields');
select pg_temp.denied($$select pg_temp.change('{"kind":"save","id":null,"profile":{"name":"Operations team","blocked":[],"sales":"owner"}}')$$,
 '22023','bounded sales only');
select pg_temp.denied($$select pg_temp.change('{"kind":"save","id":null,"profile":{"name":"Payroll review","blocked":["timesheet.approve"],"sales":"edit"}}')$$,
 '23514','no new authority vocabulary');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('kind','delete','id',pg_temp.u(302)))$$,'23503','assigned role protected');
select pg_temp.expect(pg_temp.catalog()->>'version'='3' and jsonb_array_length(pg_temp.catalog()->'assignments')=10,'all failed batches rolled back');
select pg_temp.login(5);
select pg_temp.expect(pg_temp.catalog()->>'version'='3','settings administrator can preview');
select pg_temp.denied($$select pg_temp.change(pg_temp.choose(5,array[301]))$$,'42501','administrator cannot self-assign');
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('remove',301,4))$$,'42501','delegation cannot edit profiles');
select pg_temp.login(4);
select pg_temp.denied($$select public.access_profiles(pg_temp.org())$$,'42501','no enumeration');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.org(),3,pg_temp.choose(4,'{}'))$$,'42501','no self clearing');
select pg_temp.denied($$select * from app.access_assignments$$,'42501','no assignment reads');
select pg_temp.denied($$delete from app.access_assignments$$,'42501','no assignment writes');
select pg_temp.expect(pg_temp.identity()->>'profileName'='New leads · Review queue' and pg_temp.identity()->>'sales'='view'
 and pg_temp.identity()->'blocked' @> '["work.create","crm.manage","schedule.manage"]'
 and pg_temp.identity()->'limits' @> '["crm.create","crm.edit","work.edit","people.export","work.create"]'
 and jsonb_array_length(pg_temp.identity()->'limits')=8,'identity is deduplicated and bounded');
select pg_temp.expect(app.has_permission(pg_temp.org(),'crm.view') and not app.has_permission(pg_temp.org(),'crm.manage')
 and (select count(*)=1 from public.crm_deals),'separate create and edit denials together mean read only');
select pg_temp.expect(not app.has_permission(pg_temp.org(),'payroll.view') and not app.has_permission(pg_temp.org(),'org.manage')
 and not app.has_permission(pg_temp.org(),'timesheet.approve',pg_temp.u(3)) and pg_temp.mode_for(3) is null,'no payroll or approval escalation');
select pg_temp.expect(not app.has_permission(pg_temp.u(102),'crm.view') and not public.organization_identity(pg_temp.u(102)) ? 'limits'
 and app.has_permission(pg_temp.u(102),'work.create',pg_temp.u(4)),'same user in a different organization is independent');
select pg_temp.denied($$select public.authorize_table_export(pg_temp.org(),'people','xlsx',1)$$,'42501','export deny survives overlap');
select pg_temp.denied($$select public.create_work_item(pg_temp.org(),'Forbidden')$$,'42501','task creation denied');
select pg_temp.denied($$select public.set_work_item_status((select id from task),'done')$$,'42501','task status denied');
select pg_temp.denied($$select public.save_crm_deal(pg_temp.org(),null,null,'Denied','Other shop',900,current_date,'lead',null)$$,'42501','creation denied');
select pg_temp.denied($$select public.move_deal((select id from deal),'proposal')$$,'42501','editing denied');
select pg_temp.login(2);
select pg_temp.expect(pg_temp.mode_for(4)='direct' and not app.has_permission(pg_temp.org(),'schedule.manage',pg_temp.u(4)),
 'manager retains in-line adjustment authority only');
select pg_temp.login(3);
select pg_temp.expect(pg_temp.mode_for(4)='submit','supervisor remains a proposer');
select pg_temp.login(6);
select pg_temp.expect(app.has_permission(pg_temp.org(),'payroll.view') and app.has_permission(pg_temp.org(),'payroll.prepare')
 and not app.has_permission(pg_temp.org(),'payroll.export') and pg_temp.mode_for(4)='view','payroll authority preserved with export denied');
select pg_temp.login(7);
select pg_temp.denied($$select public.create_employee_invitation(pg_temp.org(),'invite@example.test',
 '{"role":"staff","title":"Test","managerId":"f1050000-0000-0000-0000-000000000002"}')$$,'42501','invitation restrictions still apply');

select pg_temp.login(1);
select pg_temp.change(pg_temp.batch('remove',302,4));
select pg_temp.login(4);
select pg_temp.expect(app.has_permission(pg_temp.org(),'crm.manage') and pg_temp.identity()->>'profileName'='New leads',
 'targeted removal retains the other add-on');
select public.save_crm_deal(pg_temp.org(),null,null,'New lead','Example shop',1500,current_date,'lead',null);
select pg_temp.denied($$select public.move_deal((select id from deal),'proposal')$$,'42501','remaining edit deny enforced at write');
select pg_temp.denied($$select public.authorize_table_export(pg_temp.org(),'people','pdf',2)$$,'42501','remaining export deny');
select pg_temp.login(1);
select public.save_organization_settings(pg_temp.org(),0,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','employee','id',pg_temp.u(4),'blocked','[]'::jsonb,'sales','edit')));
select pg_temp.change(pg_temp.choose(4,array[303,301]));
select pg_temp.expect((select (m->>'enabled')::boolean is false from jsonb_array_elements(public.sales_workspace(pg_temp.org(),pg_temp.u(1))->'members') m
 where m->>'id'=pg_temp.u(4)::text),'sales eligibility honors all profile denials');
select pg_temp.login(4);
select pg_temp.expect(not app.has_permission(pg_temp.org(),'crm.view') and not app.has_permission(pg_temp.org(),'crm.manage')
 and not app.has_permission(pg_temp.org(),'timeoff.request',pg_temp.u(4)) and not pg_temp.identity() ? 'sales',
 'view denial overrides role and individual sales grants');
select pg_temp.expect((select count(*)=0 from public.crm_deals) and (select count(*)=0 from public.crm_accounts),'sales RLS closes');
select pg_temp.denied($$select public.authorize_table_export(pg_temp.org(),'sales','csv',2)$$,'42501','cached sales export denied');
select pg_temp.login(1);
select pg_temp.change(jsonb_build_object('kind','save','id',pg_temp.u(303),'profile',jsonb_build_object(
 'name',repeat('X',64),'sales','inherit','blocked',array['work.assign'])));
select pg_temp.login(4);
select pg_temp.expect(length(pg_temp.identity()->>'profileName')<=64 and app.has_permission(pg_temp.org(),'crm.manage')
 and pg_temp.identity()->'limits' @> '["work.assign","crm.edit"]','editing an assigned profile takes effect immediately');
select pg_temp.login(1);
select public.save_organization_settings(pg_temp.org(),1,'{"kind":"access","rule":{"scope":"role","id":"staff","blocked":["crm.manage"]}}');
select pg_temp.login(4);
select pg_temp.expect(pg_temp.identity()->>'sales'='view' and not app.has_permission(pg_temp.org(),'crm.manage'),'workspace denial survives role grant');
select pg_temp.login(1);
select pg_temp.change(pg_temp.choose(4,'{}'));
select pg_temp.login(4);
select pg_temp.expect(not pg_temp.identity() ? 'limits' and not pg_temp.identity() ? 'profileName'
 and app.has_permission(pg_temp.org(),'crm.view') and not app.has_permission(pg_temp.org(),'crm.manage'),
 'clearing all custom roles preserves individual access and workspace denials');
select pg_temp.login(1);
select public.save_organization_settings(pg_temp.org(),2,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','employee','id',pg_temp.u(4),'blocked','[]'::jsonb)));
select pg_temp.change(pg_temp.batch('assign',301,4));
select pg_temp.change(pg_temp.batch('add',302,4));
select pg_temp.change(pg_temp.batch('assign',303,4));
select pg_temp.login(4);
select pg_temp.expect(pg_temp.identity()->'limits'='["work.assign"]','legacy replacement replaces the entire set');
select pg_temp.login(1);
select pg_temp.change(pg_temp.batch('assign',null,4));
select pg_temp.change(jsonb_build_object('kind','delete','id',pg_temp.u(303)));
select pg_temp.login(4);
select pg_temp.expect(not app.has_permission(pg_temp.org(),'crm.view') and not pg_temp.identity() ? 'limits','last sales add-on revoked');
select pg_temp.denied($$select public.authorize_table_export(pg_temp.org(),'sales','pdf',1)$$,'42501','export rechecks revoked grant');
select pg_temp.login(1);
select pg_temp.change(pg_temp.choose(8,array[301,302]));
select pg_temp.change(pg_temp.choose(10,array[301,302]));
create temp table prior as select (pg_temp.catalog()->>'version')::int v;
select public.assign_role(pg_temp.u(208),'owner');
select pg_temp.expect((pg_temp.catalog()->>'version')::int=(select v+1 from prior)
 and not (pg_temp.catalog()->'assignments' @> jsonb_build_array(jsonb_build_object('userId',pg_temp.u(8)))),
 'promotion expires all links in one revision');
reset role;
update public.memberships set status='suspended' where id=pg_temp.u(210);
set local role authenticated;
select pg_temp.denied($$select pg_temp.change(pg_temp.batch('add',301,10))$$,'42501','no suspended target');
reset role;
update public.memberships set status='active' where id=pg_temp.u(210);
select pg_temp.denied($$insert into app.access_assignments(org,profile_id,membership_id)
 values(pg_temp.org(),pg_temp.u(301),pg_temp.u(209))$$,'23503','composite membership foreign key');
select pg_temp.expect((select count(*)=1 from public.audit_events where organization_id=pg_temp.org() and action='access.remove'
 and actor_id=pg_temp.u(1) and data->'members'=jsonb_build_array(pg_temp.u(204))),'only a successful targeted removal is audited');
set local role authenticated;
select pg_temp.expect((pg_temp.catalog()->>'version')::int=(select v+2 from prior),'suspension bumps revision once');
select pg_temp.login(10);
select pg_temp.expect(not app.has_permission(pg_temp.org(),'crm.view') and not pg_temp.identity() ? 'limits','reactivation restores no old links');
select pg_temp.login(9);
select pg_temp.denied($$select pg_temp.catalog()$$,'42501','other owner cannot enumerate');
select pg_temp.denied($$select public.save_access_profiles(pg_temp.org(),0,pg_temp.batch('add',301,4))$$,'42501','other owner cannot write');
rollback;
