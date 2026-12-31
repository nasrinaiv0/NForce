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
insert into public.work_items(organization_id,assignee_id,created_by,title,status,due)
values (pg_temp.c('org'),pg_temp.u(4),pg_temp.u(7),'Closed issue','done','2026-01-05'),
       (pg_temp.c('org'),pg_temp.u(4),pg_temp.u(7),'Open ticket','todo','2026-01-06'),
       (pg_temp.c('org'),pg_temp.u(4),pg_temp.u(7),'Outside window','todo','2025-12-31');
create function pg_temp.p() returns jsonb language sql as $$
 select public.performance_workspace(pg_temp.c('org'),auth.uid(),'2026-01-01','2026-01-31')
$$;
create function pg_temp.send(cmd jsonb,rcpt text) returns uuid language sql as $$
 select public.change_performance(pg_temp.c('org'),auth.uid(),cmd,rcpt)
$$;
create function pg_temp.open_review(n int) returns jsonb language sql as $$
 select jsonb_build_object('action','start','userId',pg_temp.u(n),'goalId',pg_temp.c('goal'),'from','2026-01-01','to','2026-01-31')
$$;
create function pg_temp.act(cmd jsonb,rcpt text) returns uuid language sql as $$
 select pg_temp.send(jsonb_build_object('id',pg_temp.c('cycle'))||cmd,rcpt)
$$;
select pg_temp.as_user(3);
select pg_temp.expect(pg_temp.p()->>'manage'='true','HR sets objectives');
select pg_temp.denied($$select pg_temp.send('{"action":"goal","metric":"tasks","title":"Wrong format","target":0.5,"departmentId":null}','invalid-1')$$,'22023','whole tasks');
select pg_temp.denied($$select pg_temp.send(jsonb_build_object('action','goal','metric','tasks','title','Wrong team','target',1,'departmentId',pg_temp.c('foreignDept')),'invalid-2')$$,'42501','foreign goal department');
insert into context values ('goal',pg_temp.send('{"action":"goal","metric":"completion","title":"Customer cases","target":90,"departmentId":null}','create-goal'));
select pg_temp.expect(pg_temp.send('{"action":"goal","metric":"completion","title":"Customer cases","target":90,"departmentId":null}','create-goal')=pg_temp.c('goal'),'exact retry');
select pg_temp.denied($$select pg_temp.send('{"action":"goal","metric":"tasks","title":"Changed","target":2,"departmentId":null}','create-goal')$$,'22023','receipt cannot be repurposed');
select pg_temp.as_user(7);
select pg_temp.expect(jsonb_array_length(pg_temp.p()->'people')=2 and (pg_temp.p()#>>'{summary,0,headcount}')::int=1,'supervisor sees self and one report, summary excludes self');
select pg_temp.denied($$select pg_temp.send(pg_temp.open_review(7),'start-self')$$,'42501','supervisor cannot open own review');
select pg_temp.denied($$select pg_temp.send(pg_temp.open_review(10),'outside-1')$$,'42501','peer cannot be reviewed');
select pg_temp.denied($$select pg_temp.send(pg_temp.open_review(4)||'{"observed":100}'::jsonb,'injected')$$,'22023','client cannot set baseline');
insert into context values ('cycle',pg_temp.send(pg_temp.open_review(4),'open-case'));
select pg_temp.expect((pg_temp.p()#>>'{rows,0,observed}')::numeric=50,'due task completion calculated on server');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.p()->'summary'='[]' and pg_temp.p()#>'{rows,0,actions}'='["reflect"]','personal scope');
select pg_temp.denied($$select pg_temp.act('{"action":"reflect","version":0,"note":"Too"}','tiny-note')$$,'22023','short comment');
select pg_temp.act('{"action":"reflect","version":0,"note":"Resolved one customer issue."}','self-note');
select pg_temp.as_user(7);
select pg_temp.denied($$select pg_temp.act('{"action":"feedback","version":0,"score":4,"note":"Draft score"}','wrong-ver')$$,'40001','stale review');
select pg_temp.act('{"action":"feedback","version":1,"score":4,"note":"Draft score"}','draft-score');
select pg_temp.denied($$select pg_temp.act('{"action":"publish","version":2}','own-draft')$$,'42501','supervisor cannot release');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.p()#>>'{rows,0,score}' is null and pg_temp.p()::text not like '%Draft score%','unpublished score and notes private');
select pg_temp.as_user(2);
select pg_temp.act('{"action":"return","version":2,"note":"Need details for sign off"}','send-back');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.p()::text not like '%sign off%','return reason private');
select pg_temp.as_user(2);
select pg_temp.act('{"action":"feedback","version":3,"score":5,"note":"Good resolution times"}','updated-score');
select pg_temp.denied($$select pg_temp.act('{"action":"publish","version":4}','own-draft')$$,'42501','independent publication required even for managers');
select pg_temp.as_user(3);
select pg_temp.act('{"action":"publish","version":4}','sign-off');
select pg_temp.send(jsonb_build_object('action','archive','id',pg_temp.c('goal')),'archive-1');
select pg_temp.denied($$select pg_temp.send(pg_temp.open_review(10),'after-end')$$,'42501','archived goal unavailable for new cycles');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.p()#>>'{rows,0,feedback}'='Good resolution times' and pg_temp.p()#>>'{rows,0,score}'='5','published employee result');
select pg_temp.act('{"action":"acknowledge","version":5}','ack-final');
select pg_temp.expect(pg_temp.p()#>>'{rows,0,stage}'='completed' and pg_temp.p()#>>'{goals,0,archived}'='true','historical evidence survives retirement of objective');
select pg_temp.denied($$select public.performance_workspace(pg_temp.c('org'),pg_temp.u(2),'2026-01-01','2026-01-31')$$,'42501','spoofed actor');
select pg_temp.denied($$select public.performance_workspace(pg_temp.c('other'),auth.uid(),'2026-01-01','2026-01-31')$$,'42501','other tenant');
select pg_temp.denied($$select public.performance_workspace(pg_temp.c('org'),auth.uid(),'2025-01-01','2026-01-31')$$,'22023','bounded report');
select pg_temp.as_user(8);
select pg_temp.expect(pg_temp.p()->>'scope'='organization' and pg_temp.p()->'rows'='[]' and jsonb_array_length(pg_temp.p()->'people')=1,'operations gets totals without individual feedback');
select pg_temp.as_user(10);
select pg_temp.expect(pg_temp.p()->'rows'='[]','peers have no access');
select pg_temp.denied($$select * from app.review_events$$,'42501','private history inaccessible');
reset role;
select pg_temp.denied($$delete from app.review_events$$,'42501','immutable feedback');
rollback;
