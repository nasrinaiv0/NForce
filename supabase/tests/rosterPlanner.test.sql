-- Isolated, synthetic, rolling dates. Run only in a disposable local database.
\set ON_ERROR_STOP on
begin;
set local timezone='America/Los_Angeles';
create function pg_temp.u(i int) returns uuid language sql immutable as $$
  select ('dbea0300-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid
$$;
create function pg_temp.org() returns uuid language sql immutable as $$select pg_temp.u(100)$$;
create function pg_temp.mon() returns date language sql stable as $$
  select date_trunc('week',now() at time zone 'Asia/Manila')::date+14
$$;
create function pg_temp.expect(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'FAILED: %',label; end if;
  raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text,code text,label text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate<>code and sqlerrm<>code then raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm; end if;
    raise notice 'ok - %',label;
    return;
  end;
  raise exception 'FAILED: % (unexpected success)',label;
end $$;
create function pg_temp.login(i int) returns void language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.u(i)::text,true)
$$;
-- Manager 1 > Supervisor 2 > Staff 3/4. Peer 5 shares their team and department
-- but reports to manager 6. Manager 7 is in a second tenant. 8 has a custom role.
insert into auth.users(id,raw_user_meta_data)
  select pg_temp.u(i),jsonb_build_object('full_name','Planner fixture '||i) from generate_series(1,10) i;
insert into public.organizations(id,name,time_zone) values(pg_temp.org(),'Sample A','Asia/Manila'),(pg_temp.u(101),'Sample B','UTC');
insert into public.departments(id,organization_id,name) values(pg_temp.u(200),pg_temp.org(),'Support');
insert into public.memberships(id,organization_id,user_id,status,department_id,job_title,shift_start,shift_end,rest_days)
  select pg_temp.u(300+i),case when i=7 then pg_temp.u(101) else pg_temp.org() end,pg_temp.u(i),'active',
    case when i<>7 then pg_temp.u(200) end,'Manager','09:00','18:00',
    case when i=4 then '{1,7}' else '{6,7}' end::smallint[] from generate_series(1,10) i;
update public.memberships m set reports_to=pg_temp.u(300+boss)
  from (values(2,1),(3,2),(4,2),(5,6),(9,8)) v(i,boss) where m.id=pg_temp.u(300+i);
insert into public.teams(id,organization_id,department_id,name) values(pg_temp.u(400),pg_temp.org(),pg_temp.u(200),'Desk');
insert into public.team_members select pg_temp.org(),pg_temp.u(400),pg_temp.u(i+300) from generate_series(1,6) i;
insert into public.roles(organization_id,key,name) values(pg_temp.org(),'manager','Alias');
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.u(i+300),r.id from (values(1,'manager'),(2,'supervisor'),(3,'staff'),(4,'staff'),(5,'staff'),
    (6,'manager'),(7,'manager'),(8,'manager'),(9,'staff'),(10,'payroll')) v(i,role_key)
  join public.roles r on r.key=v.role_key and r.organization_id is not distinct from case when i=8 then pg_temp.org() end;
create function pg_temp.board(r text,d date default pg_temp.mon()) returns jsonb language sql as $$
  select public.roster_planner(pg_temp.org(),auth.uid(),r,d,7)
$$;
create function pg_temp.save(r text,c jsonb,d date default pg_temp.mon()) returns int language plpgsql as $$
declare b jsonb:=pg_temp.board(r,d);
begin
  return public.save_roster_plan(pg_temp.org(),auth.uid(),r,d,7,(b->>'version')::int,b->>'basis',c);
end $$;
create function pg_temp.slot(s text default '10:00',e text default '18:00') returns jsonb language sql as $$
  select jsonb_build_object('start',s,'end',e,'role','Desk support','location','West','breakMinutes',30)
$$;
create function pg_temp.assign(i int,n int default 0,duty jsonb default pg_temp.slot()) returns jsonb language sql as $$
  select jsonb_build_object('kind','assign','userId',pg_temp.u(i),'date',pg_temp.mon()+n,'shift',duty)
$$;
create function pg_temp.review(r text,outcome text,partner int default null) returns jsonb language sql as $$
  select jsonb_build_object('kind','decide','id',pg_temp.board(r)#>>'{history,0,id}','outcome',outcome,'partner',pg_temp.u(partner))
$$;
create function pg_temp.cell(b jsonb,i int,n int default 0) returns jsonb language sql as $$
  select p->'days'->(n+6) from jsonb_array_elements(b->'people') p where p->>'id'=pg_temp.u(i)::text
$$;
create temp table original as select user_id,shift_start,shift_end,rest_days from public.memberships where organization_id=pg_temp.org();
set local role anon;
select pg_temp.denied($$select pg_temp.board('staff')$$,'42501','anonymous RPC rejected');
set local role authenticated;
select pg_temp.login(7);
select pg_temp.denied($$select pg_temp.board('manager')$$,'42501','second tenant cannot inspect');
select pg_temp.login(8);
select pg_temp.denied($$select pg_temp.board('manager')$$,'42501','tenant role cannot imitate fixed manager');
select pg_temp.login(1);
select pg_temp.denied($$select public.roster_planner(pg_temp.org(),pg_temp.u(2),'manager',pg_temp.mon(),7)$$,'42501','viewer mismatch');
select pg_temp.denied($$select pg_temp.board('supervisor')$$,'42501','stale role');
select pg_temp.denied($$select * from app.roster_planned_shifts(pg_temp.org(),pg_temp.u(3),pg_temp.mon(),pg_temp.mon())$$,'42501','helper private');
select pg_temp.denied($$select * from app.roster_planner_event$$,'42501','no direct log access');
select pg_temp.denied($$delete from app.roster_planner_day$$,'42501','no direct calendar writes');
select pg_temp.expect(jsonb_array_length(pg_temp.board('manager')->'people')=4,'only self and active reports');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(5))$$,'42501','same-team peer blocked');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(1))$$,'42501','self publication blocked');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(3)||'{"pay":10}')$$,'22023','strict command fields');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(3,0,pg_temp.slot()||'{"note":"x"}'))$$,'22023','strict shift fields');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(3,0,pg_temp.slot('22:00','10:00')))$$,'overlap','overlap blocked');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(3,6,pg_temp.slot('21:00','06:00')))$$,'rest','next week boundary protected');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.assign(3,-14),pg_temp.mon()-14)$$,'future','past edit blocked');
select pg_temp.login(2);
select pg_temp.expect(pg_temp.save('supervisor',pg_temp.assign(3))=1,'supervisor proposes');
select pg_temp.expect(pg_temp.cell(pg_temp.board('supervisor'),3)->>'source'='default','pending has no day rows');
select pg_temp.denied($$select pg_temp.save('supervisor',pg_temp.assign(3))$$,'23505','duplicate proposal');
select pg_temp.denied($$select pg_temp.save('supervisor',pg_temp.review('supervisor','approved'))$$,'42501','no supervisor decision');
select pg_temp.login(3);
select pg_temp.expect(jsonb_array_length(pg_temp.board('staff')->'people')=1 and pg_temp.board('staff')->'history'='[]','private staff view');
select pg_temp.denied($$select pg_temp.save('staff',pg_temp.assign(4))$$,'42501','staff cannot publish');
select pg_temp.login(6);
select pg_temp.expect(pg_temp.board('manager')->'history'='[]','another manager has no decision');
select pg_temp.login(1);
select pg_temp.expect(pg_temp.save('manager',pg_temp.review('manager','approved'))=2,'in-chain manager approves');
select pg_temp.expect(pg_temp.cell(pg_temp.board('manager'),3)#>>'{shift,start}'='10:00','approved shift active');
select pg_temp.denied($$select public.save_roster_plan(pg_temp.org(),auth.uid(),'manager',pg_temp.mon(),7,1,
  pg_temp.board('manager')->>'basis',pg_temp.assign(3))$$,'40001','stale version rejected');
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.review('manager','approved'))$$,'42501','decision cannot replay');
select pg_temp.login(3);
select pg_temp.expect(pg_temp.cell(pg_temp.board('staff'),3)->>'revision'='2','employee sees approved result');
select pg_temp.expect(pg_temp.save('staff',jsonb_build_object('kind','swap','userId',auth.uid(),
  'date',pg_temp.mon(),'wanted',pg_temp.mon()+5))=3,'employee requests swap');
select pg_temp.login(1);
select pg_temp.denied($$select pg_temp.save('manager',pg_temp.review('manager','approved',5))$$,'42501','out-of-chain partner');
select pg_temp.expect(pg_temp.save('manager',pg_temp.review('manager','approved',4))=4,'manager matches partner');
select pg_temp.expect(pg_temp.cell(pg_temp.board('manager'),3)->>'kind'='off' and
  pg_temp.cell(pg_temp.board('manager'),4,5)->>'kind'='off' and
  pg_temp.cell(pg_temp.board('manager'),4)#>>'{shift,start}'='10:00' and
  pg_temp.cell(pg_temp.board('manager'),3,5)#>>'{shift,start}'='09:00','atomic four-day exchange');
select pg_temp.login(3);
select pg_temp.expect(position(pg_temp.u(4)::text in pg_temp.board('staff')::text)=0 and
  pg_temp.board('staff')#>>'{history,0,outcome}'='approved','worker sees result without partner identity');
reset role;
rollback;
