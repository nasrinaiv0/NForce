-- Fictional operational time, permissions and canonical accounting. Run on the local shim.
\set ON_ERROR_STOP on
begin;
set local timezone = 'America/Los_Angeles';

create function pg_temp.expect(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAILED: %',label; end if;
  raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text, state text, label text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate <> state then raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm; end if;
    raise notice 'ok - %',label;
    return;
  end;
  raise exception 'FAILED: % (no error)',label;
end $$;
create function pg_temp.u(i int) returns uuid language sql immutable as $$
  select ('fb280000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid
$$;
create function pg_temp.org() returns uuid language sql immutable as $$ select pg_temp.u(100) $$;
create function pg_temp.login(i int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',coalesce(pg_temp.u(i)::text,''),true)
$$;

-- A cross-department chain, an unrelated peer sharing team AND department,
-- a broken chain, a tenant role named "manager", and an executive with reports.
insert into auth.users(id,raw_user_meta_data)
select pg_temp.u(i),jsonb_build_object('full_name','Worker '||i) from generate_series(1,15) i;
insert into public.organizations(id,name,time_zone) values
  (pg_temp.org(),'Workforce fixture','Asia/Manila'), (pg_temp.u(101),'Other tenant','UTC');
insert into public.departments(id,organization_id,name)
values (pg_temp.u(201),pg_temp.org(),'A'),(pg_temp.u(202),pg_temp.org(),'B');
insert into public.memberships(id,organization_id,user_id,status,department_id,job_title)
select pg_temp.u(300+i),case when i=15 then pg_temp.u(101) else pg_temp.org() end,
       pg_temp.u(i),case when i=8 then 'suspended' else 'active' end::public.membership_status,
       case when i<>15 then pg_temp.u(case when i in (4,5,9) then 202 else 201 end) end,'Manager'
from generate_series(1,15) i;
update public.memberships m set reports_to=pg_temp.u(300+boss)
from (values (2,1),(3,2),(4,3),(5,4),(8,2),(9,8),(10,11),(12,13),(13,14),(1,14)) v(person,boss)
where m.user_id=pg_temp.u(person);
insert into public.teams(id,organization_id,name) values(pg_temp.u(401),pg_temp.org(),'Shared');
insert into public.team_members select pg_temp.org(),pg_temp.u(401),pg_temp.u(300+i) from unnest(array[2,3,6]) i;
insert into public.roles(organization_id,key,name) values(pg_temp.org(),'manager','Local alias');
insert into public.membership_roles(membership_id,role_id)
select pg_temp.u(300+i),r.id from (values
  (1,'manager'),(2,'manager'),(3,'supervisor'),(4,'staff'),(5,'staff'),(6,'staff'),
  (7,'payroll'),(8,'supervisor'),(9,'staff'),(10,'staff'),(11,'manager'),
  (12,'staff'),(13,'supervisor'),(14,'executive'),(15,'manager')
) v(i,role_key) join public.roles r on r.key=role_key
  and r.organization_id is not distinct from case when i=11 then pg_temp.org() end;

update public.profiles set display_name='Search Match '||right(id::text,2) where id in(select pg_temp.u(i) from generate_series(1,15)i);
set local role authenticated;
select pg_temp.login(2);
select pg_temp.expect((select jsonb_array_length(x)=3 and x @> jsonb_build_array(jsonb_build_object('userId',pg_temp.u(5)))
  from (select public.find_reports(pg_temp.org(),auth.uid(),'search') x) q),
 'direct and indirect reports only, excluding suspended paths, other companies and team peers');
select pg_temp.expect((select x-array['userId','name','team','department','title']='{}'::jsonb
 from jsonb_array_elements(public.find_reports(pg_temp.org(),auth.uid(),'Match 04')) x),'limited search fields');
select pg_temp.expect(public.find_reports(pg_temp.org(),auth.uid(),'%%')='[]','wildcards are literal');
select pg_temp.denied($$select public.find_reports(pg_temp.org(),pg_temp.u(4),'match')$$,'42501','same session required');
select pg_temp.denied($$select public.find_reports(pg_temp.org(),auth.uid(),' ')$$,'22023','no blank search');
select pg_temp.login(4);
select pg_temp.expect(public.find_reports(pg_temp.org(),auth.uid(),'match')='[]','staff with direct report cannot search');
select pg_temp.login(11);
select pg_temp.expect(not app.has_role(pg_temp.org(),auth.uid(),array['manager']),'client role alias cannot substitute for fixed approver role');
select pg_temp.expect(public.find_reports(pg_temp.org(),auth.uid(),'match')='[]','custom manager alias cannot search');
select pg_temp.login(7);
select pg_temp.expect(public.find_reports(pg_temp.org(),auth.uid(),'match')='[]','payroll has no general team search');
select pg_temp.denied($$select * from app.active_reports(pg_temp.org())$$,'42501','raw hierarchy not exported');
rollback;
