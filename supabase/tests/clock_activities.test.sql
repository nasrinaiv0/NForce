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

select pg_temp.expect(public.hours_settings(pg_temp.c('org'))->'rule'->'unpaid'='["lunch"]','default paid tags and unpaid lunch');
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),0,'{}')$$,'22023','empty policy');
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),0,public.hours_settings(pg_temp.c('org'))->'rule'||'{"unpaid":["work"]}')$$,'22023','work must stay paid');
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),0,public.hours_settings(pg_temp.c('org'))->'rule'||'{"enabled":["work","meeting","meeting"]}')$$,'22023','invalid tag duplicates');
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),0,public.hours_settings(pg_temp.c('org'))->'rule'||'{"regular":120}')$$,'22023','activity editor cannot change accounting thresholds');

reset role;
-- Today's duty deliberately differs from the employee's weekly default.
insert into app.roster_planner_event(organization_id,revision,actor,author_name,payload,outcome)
 values(pg_temp.c('org'),1,pg_temp.u(2),'Test manager','{"kind":"assign"}','published');
insert into app.roster_planner_day(organization_id,user_id,work_date,revision,source,duty)
 select id,pg_temp.u(4),(now() at time zone time_zone)::date,1,'assign',
  '{"start":"10:00","end":"18:00","breakMinutes":30,"role":"Dispatch","location":"A"}'
 from public.organizations where id=pg_temp.c('org');
create function pg_temp.target(expected int) returns boolean language sql as $$
 with current_day as (select (now() at time zone time_zone)::date d from public.organizations where id=pg_temp.c('org'))
 select public.clock_activities(pg_temp.c('org'))->'schedule'=jsonb_build_object('date',d,'minutes',
   case when exists(select from public.holidays where organization_id=pg_temp.c('org') and date=d and kind='regular')
    then 0 else expected end) from current_day
$$;
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.target(450),'Clock subtracts only the 30 minute meal from the published shift');
select pg_temp.denied($$select public.hours_settings(pg_temp.c('org'))$$,'42501','staff cannot manage rules');
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),0,'{}')$$,'42501','staff cannot write policy');
select pg_temp.denied($$select public.clock_activities(pg_temp.c('other'))$$,'42501','foreign clock');
select pg_temp.denied($$select * from app.activity_mark$$,'42501','no raw mark access');
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))->'active'='null','off state');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'clock_in','start-day-01','web');
insert into context select 'session',id from public.attendance_events where idempotency_key='start-day-01';
create function pg_temp.tag(activity text,receipt text) returns void language sql as $$
  select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),activity,receipt,'web',pg_temp.c('session'),(public.clock_activities(pg_temp.c('org'))->>'version')::int)
$$;
select pg_temp.tag('meeting','tag-paid-01');
select pg_temp.tag('meeting','tag-paid-01');
select pg_temp.denied($$select pg_temp.tag('break','tag-paid-01')$$,'23505','tag receipt is bound to action');
select pg_temp.denied($$select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),'break','tag-paid-02','web',pg_temp.u(2),0)$$,'22023','stale shift');
select pg_temp.denied($$select pg_temp.tag('meeting','second-meeting')$$,'22023','already active');
select pg_temp.tag('work','resume-work-01');
select pg_temp.tag('break','tag-paid-02');
select pg_temp.tag('special_project','tag-paid-03');
select pg_temp.tag('coaching','tag-paid-04');
select pg_temp.expect((select count(*)=1 from public.attendance_events where user_id=pg_temp.u(4)),'paid tags keep the work period intact');
select pg_temp.tag('lunch','tag-unpaid-01');
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))->>'active'='lunch','lunch tag in progress');
select pg_temp.expect((select count(*)=1 from public.attendance_events where user_id=pg_temp.u(4) and type='break_start'),'exactly one unpaid lunch pause');
select pg_temp.denied($$select pg_temp.tag('meeting','overlap-pause')$$,'22023','must resume to switch from unpaid');
select pg_temp.as_user(2);
select pg_temp.denied($$select pg_temp.tag('special_project','proxy-action')$$,'42501','manager cannot tag for report');
select pg_temp.as_user(1);
select public.save_hours_settings(pg_temp.c('org'),0,(public.hours_settings(pg_temp.c('org'))->'rule') ||
 '{"unpaid":["break","meeting","special_project","coaching"],"enabled":["work","lunch","break","meeting","special_project","coaching"]}');
select pg_temp.expect(public.hours_settings(pg_temp.c('org'))->>'version'='1','increment policy revision');
select pg_temp.expect(public.hours_settings(pg_temp.c('other'))->>'version'='0','independent tenant');
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),0,'{}')$$,'40001','stale policy');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.target(450),'A policy edit cannot rewrite the allowance of an existing duty');
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))->'items'->-1->'paid'='false','changing a rule does not change active lunch');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'break_end','resume-work-02','web');
select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),'lunch','tag-unpaid-01','web',pg_temp.c('session'),0);
select pg_temp.denied($$select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),'meeting','old-rule-tag','web',pg_temp.c('session'),0)$$,'40001','stale policy cannot silently start an unpaid activity');
select pg_temp.tag('lunch','paid-lunch-02');
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))->'items'->-1->'paid'='true','next lunch paid by custom rule');
select pg_temp.denied($$select pg_temp.tag('training','disabled-tag-01')$$,'42501','hidden tag blocked at server');
select pg_temp.tag('meeting','custom-pause-01');
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))->'items'->-1->'paid'='false','custom meeting unpaid');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'break_end','resume-work-03','web');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'clock_out','close-day-01','web');
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))->'active'='null','end active tag on clock out');
select pg_temp.denied($$select pg_temp.tag('break','off-clock-01')$$,'22023','no tag after clock out');
reset role;
select pg_temp.denied($$update app.activity_mark set paid=false$$,'42501','no historical rewrites');
select pg_temp.expect((select count(*)=2 from app.activity_mark where not paid),'two distinct unpaid activities');
-- Organization-defined activity codes and separate preview rules.
select pg_temp.as_user(1);
create function pg_temp.extend_catalog(patch jsonb) returns jsonb language sql as $$
 select public.save_hours_settings(pg_temp.c('org'),1,(public.hours_settings(pg_temp.c('org'))->'rule')||patch)
$$;
select pg_temp.denied($$select pg_temp.extend_catalog('{"enabled":["work","custom_01"]}')$$,'22023','unnamed tag');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_25":"Support"}}')$$,'22023','unknown tag');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_01":"Paid","custom_02":"paid"}}')$$,'22023','duplicate labels');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_01":"Lunch"}}')$$,'22023','reserved name');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_01":"=POWER(2,4)"}}')$$,'22023','unsafe label');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"work":"Unpaid"}}')$$,'22023','regular work fixed');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_01":"Cafe\u0301","custom_02":"CAFÉ"}}')$$,'22023','same name in alternate Unicode spelling');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_01":"Reunio\u0301n"}}')$$,'22023','alternate spelling of a reserved name');
select pg_temp.denied($$select pg_temp.extend_catalog('{"labels":{"custom_01":12345}}')$$,'22023','normalization keeps types strict');
savepoint pasted_label;
select pg_temp.expect(pg_temp.extend_catalog('{"labels":{"custom_01":"Cafe\u0301"}}')#>>'{rule,labels,custom_01}'='Café','canonical Unicode title');
rollback to pasted_label;
select pg_temp.extend_catalog('{"labels":{"custom_01":"Quality review","meeting":"Briefing"},"enabled":["work","custom_01","meeting"]}');
select pg_temp.expect(public.hours_settings(pg_temp.c('other'))->'rule'->'labels' is null,'tenant catalog separate');
select pg_temp.as_user(4);
select pg_temp.denied($$select public.save_work_thresholds(pg_temp.c('org'),2,'{}')$$,'42501','staff cannot write thresholds');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'clock_in','custom-start-01','web');
insert into context select 'shift2',id from public.attendance_events where idempotency_key='custom-start-01';
select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),'custom_01','custom-tag-01','web',pg_temp.c('shift2'),2);
select pg_temp.as_user(1);
select pg_temp.denied($$select public.save_hours_settings(pg_temp.c('org'),2,
 ((public.hours_settings(pg_temp.c('org'))->'rule')-'labels')||'{"enabled":["work"]}')$$,'22023','never recycle a named custom code');
select public.save_hours_settings(pg_temp.c('org'),2,(public.hours_settings(pg_temp.c('org'))->'rule')||
 '{"labels":{"custom_01":"Client review"},"unpaid":["custom_01"]}');
select pg_temp.denied($$select public.save_work_thresholds(pg_temp.c('org'),2,'{}')$$,'40001','stale threshold editor');
select pg_temp.denied($$select public.save_work_thresholds(pg_temp.c('org'),3,'{"regular":450,"minimumOT":15,"nightStart":360,"nightEnd":360}')$$,'22023','overlapping night times');
select pg_temp.denied($$select public.save_work_thresholds(pg_temp.c('org'),3,'{"regular":450,"minimumOT":15,"nightStart":1200,"nightEnd":360,"unpaid":[]}')$$,'22023','threshold command refuses activity fields');
select public.save_work_thresholds(pg_temp.c('org'),3,'{"regular":450,"minimumOT":15,"nightStart":1260,"nightEnd":300}');
select pg_temp.expect(public.hours_settings(pg_temp.c('org'))#>>'{rule,labels,custom_01}'='Client review','thresholds preserve catalog');
select pg_temp.as_user(4);
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))#>'{items,-1}' @> '{"tag":"custom_01","paid":true,"label":"Quality review"}','started tag frozen');
select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),'work','custom-resume-01','web',pg_temp.c('shift2'),4);
select public.tag_clock_activity(pg_temp.c('org'),pg_temp.u(4),'custom_01','custom-tag-02','web',pg_temp.c('shift2'),4);
select pg_temp.expect(public.clock_activities(pg_temp.c('org'))#>'{items,-1}' @> '{"tag":"custom_01","paid":false,"label":"Client review"}','new tag unpaid');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'break_end','custom-finish-01','web');
select public.sync_clock_event(pg_temp.c('org'),pg_temp.u(4),'clock_out','custom-out-01','web');
select pg_temp.as_user(7);
select pg_temp.expect(public.working_hours_people(pg_temp.c('org'),pg_temp.u(7))#>>'{labels,custom_01}'='Client review','scoped picker receives tag names');
reset role;
select pg_temp.expect((select app.hour_rule(id,(now() at time zone time_zone)::date)->>'regular'='480' and
 app.hour_rule(id,(now() at time zone time_zone)::date+1) @> '{"regular":450,"minimumOT":15,"nightStart":1260,"nightEnd":300}'
 from public.organizations where id=pg_temp.c('org')),'future local shifts only');
select pg_temp.expect((select app.hour_tags(id,pg_temp.u(4),(now() at time zone time_zone)::date,time_zone,clock_timestamp())
 @> '[{"label":"Quality review","paid":true},{"label":"Client review","paid":false}]'
 from public.organizations where id=pg_temp.c('org')),'tag history uses original version');
rollback;
