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
set local timezone='America/Los_Angeles';
update public.organizations set time_zone='Asia/Manila' where id=pg_temp.c('org');
insert into public.holidays(organization_id,date,kind,name) values(pg_temp.c('org'),'2026-01-07','special','Example holiday')
  on conflict (organization_id,date) do update set kind='special';
insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key)
select pg_temp.c('org'),pg_temp.u(4),t::public.attendance_event_type,d::timestamptz,'web',k from (values
 ('clock_in',   '2026-01-05 09:15:00+08','regular-session'),
 ('break_start','2026-01-05 12:00:00+08','meal-start'),
 ('break_end',  '2026-01-05 13:00:00+08','meal-end'),
 ('clock_out',  '2026-01-05 18:00:00.123456+08','normal-out'),
 ('clock_in',   '2026-01-06 22:00:00+08','night-in'),
 ('break_start','2026-01-07 02:00:00+08','night-meal'),
 ('break_end',  '2026-01-07 03:00:00+08','night-resume'),
 ('clock_out',  '2026-01-07 07:00:00+08','night-out'),
 ('clock_in',   '2026-01-07 17:00:00+08','next-shift'),
 ('clock_out',  '2026-01-07 22:00:00+08','next-out')
) v(t,d,k);
insert into app.activity_mark(organization_id,user_id,clock_in,happened_at,tag,paid,version,receipt,source)
 select pg_temp.c('org'),pg_temp.u(4),id,'2026-01-05 12:00:00+08','lunch',false,0,'meal-start','web'
 from public.attendance_events where user_id=pg_temp.u(4) and idempotency_key='regular-session';

create function pg_temp.day_row() returns jsonb language sql as $$
 select public.working_hours(pg_temp.c('org'),pg_temp.u(4),'2026-01-05','2026-01-11')
$$;
create function pg_temp.adjustment(k text,start_at text,end_at text,minutes int default 15,d date default '2026-01-05')
returns uuid language sql as $$
 select public.issue_time_ranges(pg_temp.c('org'),pg_temp.u(4),d,minutes,'Fictional technical review',k,
     jsonb_build_array(jsonb_build_object('start',start_at,'end',end_at)))
$$;
create function pg_temp.fill_gap() returns uuid language sql as $$
 select pg_temp.adjustment('work-gap-01','2026-01-05T09:00:00+08:00','2026-01-05T09:15:00+08:00')
$$;
select pg_temp.as_user(4);
select pg_temp.expect(public.working_hours_people(pg_temp.c('org'),pg_temp.u(4))->'people'='[]'::jsonb,
  'Employee cannot enumerate coworkers from the hours picker');
select pg_temp.denied($$select public.working_hours_people(pg_temp.c('org'),pg_temp.u(2))$$,'42501','Cannot borrow another viewer');
select pg_temp.denied($$select public.working_hours_people(pg_temp.c('other'),pg_temp.u(4))$$,'42501','Cannot switch tenants');
select pg_temp.as_user(2);
with data as (select public.working_hours_people(pg_temp.c('org'),pg_temp.u(2)) v)
select pg_temp.expect(v->>'organizationId'=pg_temp.c('org')::text and v->>'viewerId'=pg_temp.u(2)::text
  and jsonb_array_length(v->'people')=2
  and exists(select from jsonb_array_elements(v->'people') p where p->>'userId'=pg_temp.u(4)::text and jsonb_array_length(p->'managers')=2)
  and not exists(select from jsonb_array_elements(v->'people') p
      where p-array['userId','name','department','team','managers']<>'{}'::jsonb),
  'Manager sees only direct and indirect report labels without attendance or payroll fields') from data;
with data as (select public.team_working_hours(pg_temp.c('org'),pg_temp.u(2),array[pg_temp.u(7),pg_temp.u(4)],'2026-01-05','2026-01-11') v)
select pg_temp.expect(jsonb_array_length(v)=2 and v#>>'{0,userId}'=pg_temp.u(7)::text and v#>>'{1,userId}'=pg_temp.u(4)::text
  and jsonb_array_length(v#>'{0,days}')=7 and v::text!~*'(cents|salary|gross|amount|multiplier|taxable|reason|minutesPay|reference|note)',
 'Team batch is ordered and includes no pay or personal data') from data;
select pg_temp.denied($$select public.team_working_hours(pg_temp.c('org'),pg_temp.u(2),array[pg_temp.u(4),pg_temp.u(10)],'2026-01-05','2026-01-11')$$,'42501','one unauthorized employee rejects the whole page');
select pg_temp.denied($$select public.team_working_hours(pg_temp.c('org'),pg_temp.u(2),array[pg_temp.u(4),pg_temp.u(4)],'2026-01-05','2026-01-11')$$,'22023','no duplicate people');
select pg_temp.denied($$select public.team_working_hours(pg_temp.c('org'),pg_temp.u(2),array[pg_temp.u(4)],'2026-01-05','2026-02-11')$$,'22023','no oversized page');
select pg_temp.denied($$select public.team_working_hours(pg_temp.c('org'),pg_temp.u(2),array[pg_temp.u(2)],'2026-01-05','2026-01-11')$$,'42501','viewer never in team results');
select pg_temp.as_user(7);
select pg_temp.denied($$select public.team_working_hours(pg_temp.c('org'),pg_temp.u(2),array[pg_temp.u(4)],'2026-01-05','2026-01-11')$$,'42501','forged manager');
with data as (select public.working_hours_people(pg_temp.c('org'),pg_temp.u(7))->'people' p)
select pg_temp.expect(jsonb_array_length(p)=1 and p#>>'{0,userId}'=pg_temp.u(4)::text
  and jsonb_array_length(p#>'{0,managers}')=1,'Supervisor names stop at the viewer') from data;
select pg_temp.expect(pg_temp.day_row()->>'mode'='submit','assigned supervisor');
select pg_temp.expect((select r->>'zone'='Asia/Manila' and jsonb_array_length(r->'days')=7 and
  r->'days'->0->'schedule' @> '{"unpaid":60,"pto":0,"rest":false,"source":"weekly","start":"2026-01-05T01:00:00+00:00"}'
  and jsonb_array_length(r->'days'->0->'work')=2 and r->'days'->0->'tags'->0 @> '{"tag":"lunch","paid":false}'
  and r->'days'->1->'work'->1->>'end'='2026-01-06T23:00:00+00:00'
  and r->'days'->1->'nextCalendar' @> '{"rest":false,"holiday":"special"}'
  and jsonb_array_length(r->'days'->2->'work')=1
  and r::text!~*'(cents|salary|gross|amount|multiplier|taxable|reason|minutesPay|reference|note)'
  from (select pg_temp.day_row() r) x),'schedule, unpaid lunch, next-day clock out and later shift are scoped');
select pg_temp.denied($$select public.working_hours(pg_temp.c('org'),pg_temp.u(10),'2026-01-05','2026-01-11')$$,'42501','sibling unavailable');
select pg_temp.denied($$select public.working_hours(pg_temp.c('other'),pg_temp.u(4),'2026-01-05','2026-01-11')$$,'42501','other organization');
select pg_temp.denied($$select public.working_hours(pg_temp.c('org'),pg_temp.u(4),'2026-01-05','2026-02-05')$$,'22023','bounded period');
select pg_temp.denied($$select public.working_hours(pg_temp.c('org'),pg_temp.u(4),'2026-01-05','2026-01-11',1)$$,'42501','no fake completed view');
select pg_temp.denied($$select pg_temp.adjustment('duplicate-range','2026-01-05T10:00Z','2026-01-05T10:15Z')$$,'22023','overlap with raw work');
select pg_temp.denied($$select pg_temp.adjustment('outside-range','2026-01-05T00:00Z','2026-01-05T00:15Z',-15)$$,'22023','cannot remove unworked time');
select pg_temp.denied($$select pg_temp.adjustment('wrong-minutes','2026-01-05T00:00Z','2026-01-05T00:25Z')$$,'22023','exact duration');
select pg_temp.denied($$select pg_temp.adjustment('foreign-shift','2026-01-07T05:00+08:00','2026-01-07T05:15+08:00',15,'2026-01-07')$$,'22023','overlap with previous overnight shift');
insert into context values('issue',pg_temp.fill_gap());
select pg_temp.expect(pg_temp.fill_gap()=pg_temp.c('issue'),'idempotent retry');
select pg_temp.denied($$select pg_temp.adjustment('work-gap-01','2026-01-05T00:00Z','2026-01-05T00:15Z')$$,'23505','no replacing the time on replay');
select pg_temp.expect(pg_temp.day_row()->'days'->0 @> '{"pending":true,"adjustments":[]}' and
  jsonb_array_length(pg_temp.day_row()->'days'->0->'adjustments')=0,'proposed time does not alter worked hours');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.day_row()->>'mode'='view','employee read only');
select pg_temp.denied($$select pg_temp.fill_gap()$$,'42501','self correction forbidden');
select pg_temp.denied($$select public.decide_time_adjustment(pg_temp.c('org'),pg_temp.c('issue'),true)$$,'42501','self approval forbidden');
select pg_temp.as_user(2);
select pg_temp.expect(public.workforce_adjustments(pg_temp.c('org'))->0->'ranges'->0->>'start'='2026-01-05T01:00:00+00:00','manager sees proposed interval');
select public.decide_time_adjustment(pg_temp.c('org'),pg_temp.c('issue'),true);
select pg_temp.expect(pg_temp.day_row()->>'mode'='direct' and pg_temp.day_row()->'days'->0 @>
 '{"pending":false,"adjustments":[{"minutes":15,"ranges":[{"start":"2026-01-05T01:00:00+00:00"}]}]}','approved change feeds the daily ledger');
select pg_temp.denied($$select pg_temp.fill_gap()$$,'22023','approved time cannot be counted twice');
select pg_temp.adjustment('end-adjust-01','2026-01-05T10:00:00.123456Z','2026-01-05T11:00:00.123456Z',60);
select pg_temp.adjustment('remove-adjust-02','2026-01-05T10:45:00.123456Z','2026-01-05T11:00:00.123456Z',-15);
select pg_temp.expect((select jsonb_array_length(r->'adjustments')=3 and r->'adjustments'->2->>'minutes'='-15'
   and not (r->>'pending')::boolean from (select pg_temp.day_row()->'days'->0 r) d),'manager applies precise direct additions and reductions');
select pg_temp.expect((select r->'days'->0 @>
    '{"firstIn":"2026-01-05T01:00:00+00:00","lastOut":"2026-01-05T10:45:00.123456+00:00","workedMinutes":465,"adjustmentMinutes":60,"breakMinutes":60}'
   from jsonb_array_elements(public.workforce_week(pg_temp.c('org'),'2026-01-05')) r where r->>'userId'=pg_temp.u(4)::text),
   'weekly timesheet uses the corrected bounds while keeping the signed change separate');
with changes as (select * from public.report_time_inputs(pg_temp.c('org'),auth.uid(),'2026-01-05','2026-01-11',pg_temp.u(4)))
select pg_temp.expect((select count(*)=1 and bool_and(evidence @>
 '{"pending":false,"tags":[],"tagsKnown":false,"adjustments":[{"minutes":15},{"minutes":60},{"minutes":-15}]}'
 and actor_id=auth.uid() and organization_id=pg_temp.c('org') and zone='Asia/Manila'
 and evidence::text!~*'(amount|cents|hourlyRate|gross|salary|reason|note|reference|taxable)') from changes where user_id is not null),
 'sparse attendance projection carries only approved changes and neutral time data');
select pg_temp.denied($$select public.report_time_inputs(pg_temp.c('org'),pg_temp.u(4),'2026-01-05','2026-01-11',null)$$,
 '42501','no report impersonation');
select pg_temp.denied($$select public.report_time_inputs(pg_temp.c('org'),auth.uid(),'2026-01-01','2026-05-30',null)$$,
 '22023','bounded attendance range');
select pg_temp.as_user(10);
select pg_temp.expect(not exists(select from public.report_time_inputs(pg_temp.c('org'),auth.uid(),'2026-01-05','2026-01-11',pg_temp.u(4))
 where user_id is not null),'no report inputs for a sibling');
select pg_temp.as_user(4);
select pg_temp.expect(exists(select from public.report_time_inputs(pg_temp.c('org'),auth.uid(),'2026-01-05','2026-01-11',null)
 where user_id=auth.uid() and jsonb_array_length(evidence->'adjustments')=3),'employee sees the same changes');
select pg_temp.as_user(2);
select pg_temp.denied($$select * from app.workforce_ranges$$,'42501','private range ledger');
select pg_temp.denied($$select * from app.hour_anchor$$,'42501','private frozen schedules');
reset role;
select pg_temp.expect((select sum(extract(epoch from upper(s)-lower(s)))=525*60+0.123456
 from unnest(app.corrected_slots(pg_temp.c('org'),pg_temp.u(4),'2026-01-05','Asia/Manila',now(),true))s),'precise corrected spans match total');
select pg_temp.denied($$update app.workforce_ranges set slots='{}'$$,'42501','immutable corrections');
-- Schedule, planner and ledger must use the same paid half-day. Check a
-- change in the lunch rule, including an overnight shift and odd minutes.
update public.memberships set shift_start='09:00',shift_end='18:00',rest_days='{6,7}'
 where organization_id=pg_temp.c('org') and user_id=pg_temp.u(4);
insert into public.approval_requests(organization_id,requester_id,kind,payload,status,decided_at)
 select pg_temp.c('org'),pg_temp.u(4),'leave',
   jsonb_build_object('start',d,'end',d,'days',0.5,'halfDay','am','leaveTypeId','sick'),'approved',now()
 from (values ('2026-03-02'),('2026-03-03'),('2026-03-04')) dates(d);
insert into app.hour_rules(org,version,rule,effective,author) values
 (pg_temp.c('org'),1,app.default_hour_rule()||'{"unpaid":[]}', '2026-03-03',pg_temp.u(1));
create function pg_temp.planned(d date) returns jsonb language sql as $$
 select app.shift_hours(pg_temp.c('org'),pg_temp.u(4),d,app.day_rule(pg_temp.c('org'),pg_temp.u(4),d))
$$;
select pg_temp.expect(pg_temp.planned('2026-03-02') @> '{"pto":240,"unpaid":0,"leave":"half"}'
 and (pg_temp.planned('2026-03-02')->>'start')::timestamptz='2026-03-02 14:00+08',
 'An unpaid meal is removed once before a half-day split');
select pg_temp.expect(pg_temp.planned('2026-03-03') @> '{"pto":270,"unpaid":0,"leave":"half"}'
 and (pg_temp.planned('2026-03-03')->>'start')::timestamptz='2026-03-03 13:30+08',
 'Paid meal is part of the scheduled time on each half');
update public.memberships set shift_start='22:00',shift_end='07:01'
 where organization_id=pg_temp.c('org') and user_id=pg_temp.u(4);
select pg_temp.expect(pg_temp.planned('2026-03-04') @> '{"pto":270,"unpaid":0,"leave":"half"}'
 and (pg_temp.planned('2026-03-04')->>'start')::timestamptz='2026-03-05 02:30+08'
 and (pg_temp.planned('2026-03-04')->>'end')::timestamptz='2026-03-05 07:01+08',
 'An odd minute is retained on the second half of an overnight shift');
-- Leave taken after publication uses the assigned shift, never a different
-- weekday pattern. Test the underlying paid total and the limited My team row.
insert into app.roster_planner_event(organization_id,revision,actor,author_name,payload,outcome)
 values(pg_temp.c('org'),1,pg_temp.u(2),'Test manager','{"kind":"pattern"}','published');
insert into app.roster_planner_day(organization_id,user_id,work_date,revision,source,duty)
 select pg_temp.c('org'),pg_temp.u(4),d::date,1,'pattern',
   '{"start":"10:00","end":"18:00","breakMinutes":30,"role":"Dispatch","location":"A"}'::jsonb
 from (values ('2026-02-23'),('2026-02-24'),('2026-02-25')) dates(d);
insert into public.approval_requests(organization_id,requester_id,kind,payload,status,decided_at) values
 (pg_temp.c('org'),pg_temp.u(4),'leave','{"start":"2026-02-23","end":"2026-02-23","halfDay":"am","days":0.5,"leaveTypeId":"sick"}','approved',now()),
 (pg_temp.c('org'),pg_temp.u(4),'leave','{"start":"2026-02-24","end":"2026-02-24","days":1,"leaveTypeId":"sick"}','approved',now());
select pg_temp.expect(pg_temp.planned('2026-02-23') @> '{"source":"planner","pto":225,"unpaid":0,"leave":"half"}'
 and (pg_temp.planned('2026-02-23')->>'start')::timestamptz='2026-02-23 14:15+08'
 and pg_temp.planned('2026-02-24') @> '{"source":"planner","pto":450,"unpaid":0,"leave":"full"}'
 and pg_temp.planned('2026-02-25') @> '{"source":"planner","pto":0,"unpaid":30}', 'PTO keeps the custom duty and break');
select pg_temp.as_user(1);
select pg_temp.expect(exists(select from jsonb_array_elements(public.my_team(pg_temp.c('org'),'2026-02-23')) row
 where row->>'userId'=pg_temp.u(4)::text and (row#>>'{days,0,start}')::timestamptz='2026-02-23 14:15+08'
 and (row#>>'{days,2,start}')::timestamptz='2026-02-25 10:00+08'
 and row#>>'{days,1,kind}'='leave'),'Upper management sees the published schedule without planner access');
rollback;
