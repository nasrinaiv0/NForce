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
select public.add_member_by_email(pg_temp.c('org'),'person10@example.test','manager',pg_temp.u(1),null,'Other Manager');

create function pg_temp.change(d jsonb) returns jsonb language sql as $$
 select public.save_company_structure(pg_temp.c('org'),(public.company_structure(pg_temp.c('org'))->>'version')::int,d)
$$;
create function pg_temp.field(f text,kind text,a text) returns uuid language sql as $$
 select (x->>'id')::uuid from jsonb_array_elements(pg_temp.change(jsonb_build_object('kind','field','id',null,
   'data',jsonb_build_object('label',f,'kind',kind,'options','[]'::jsonb,'audience',a)))->'fields') x where x->>'label'=f
$$;
create function pg_temp.info(uid int) returns jsonb language sql as $$
 select x from jsonb_array_elements(public.company_structure(pg_temp.c('org'))->'records') x where x->>'userId'=pg_temp.u(uid)::text
$$;
insert into context values('self',pg_temp.field('Review date','date','self')),
 ('hrfield',pg_temp.field('Classification','text','private')),('team',pg_temp.field('Hours target','number','chain'));
insert into context select 'site',(pg_temp.change(
 '{"kind":"node","id":null,"data":{"kind":"site","name":"Ortigas","code":"O1","parentId":null,"address":"Service centre"}}')->'nodes'->0->>'id')::uuid;
select pg_temp.denied($$ select pg_temp.change(jsonb_build_object('kind','node','id',null,'data',
 jsonb_build_object('kind','branch','name','Invalid','code','B2','parentId',pg_temp.c('site'),'address','')))$$,'22023','site cannot parent a branch');
select pg_temp.change('{"kind":"numbering","data":{"prefix":"OPS-","width":4,"next":7}}');
select pg_temp.as_user(3);
select pg_temp.denied($$ select pg_temp.change('{"kind":"numbering","data":{"prefix":"OPS-","width":4,"next":7}}') $$,'42501','HR cannot change numbering');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('kind','edit','users',jsonb_build_array(pg_temp.u(4),pg_temp.u(6)),
 'patch',jsonb_build_object('nodeId',pg_temp.c('site'),'generate',true)))$$,'42501','reject full invalid batch');
select pg_temp.expect(pg_temp.info(4) is null,'failed batch leaves no placement');
select pg_temp.change(jsonb_build_object('kind','edit','users',jsonb_build_array(pg_temp.u(4),pg_temp.u(5)),
 'patch',jsonb_build_object('nodeId',pg_temp.c('site'),'generate',true,'values',
 jsonb_build_object(pg_temp.c('team'),'37.5',pg_temp.c('self'),'2027-07-10',pg_temp.c('hrfield'),'Internal only'))));
select pg_temp.expect((select array_agg(x->>'employeeId' order by x->>'employeeId')=array['OPS-0007','OPS-0008']
 from jsonb_array_elements(public.company_structure(pg_temp.c('org'))->'records') x),'unique generated IDs with no sequence loss');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('kind','edit','users',jsonb_build_array(pg_temp.u(4)),
 'patch',jsonb_build_object('employeeId',lower(pg_temp.info(5)->>'employeeId'))))$$,'23505','case-insensitive duplicate employee identifier');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('kind','edit','users',jsonb_build_array(pg_temp.u(4)),
 'patch',jsonb_build_object('values',jsonb_build_object(pg_temp.c('self'),'2027-02-29'))))$$,'22023','reject bad date');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.info(4)->'values' ? pg_temp.c('self')::text and not (pg_temp.info(4)->'values' ? pg_temp.c('hrfield')::text)
 and pg_temp.info(4) ? 'employeeId' and pg_temp.info(5) is null,'employee sees own approved fields only');
select pg_temp.as_user(2);
select pg_temp.expect(pg_temp.info(4)->'values'=jsonb_build_object(pg_temp.c('team'),'37.5') and not pg_temp.info(4) ? 'employeeId','manager only team-visible fields');
select pg_temp.as_user(10);
select pg_temp.expect(pg_temp.info(4) is null,'outside chain');
select pg_temp.as_user(9);
select pg_temp.expect(pg_temp.info(4) is null,'IT administrator cannot read HR data');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('kind','field','id',pg_temp.c('hrfield'),
 'data','{"kind":"text","audience":"chain","label":"Classification","options":[]}'::jsonb))$$,'22023','cannot widen visibility over populated records');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('kind','remove','target','node','id',pg_temp.c('site')))$$,'23503','cannot delete populated location');
select pg_temp.denied($$select public.company_structure(pg_temp.c('other'))$$,'42501','foreign structure');
select pg_temp.denied($$select * from app.staff_values$$,'42501','no direct read');
select pg_temp.denied($$select public.save_company_structure(pg_temp.c('org'),0,'{}')$$,'40001','optimistic conflict');
rollback;
