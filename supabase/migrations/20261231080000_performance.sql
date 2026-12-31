-- Pending. Review goals, frozen observations and append-only feedback.
-- Employee review text never enters a team report or a payroll calculation.
create table app.review_goals(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations,
 department_id uuid,
 title text not null check(length(btrim(title)) between 3 and 100),
 metric text not null check(metric in ('tasks','completion','hours')),
 target numeric(10,2) not null check(target>0 and target<=100000 and (metric<>'completion' or target<=100)),
 created_by uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 unique(organization_id,id),
 foreign key(organization_id,created_by) references public.memberships(organization_id,user_id),
 foreign key(organization_id,department_id) references public.departments(organization_id,id)
);
create table app.review_goal_archive(
 organization_id uuid not null,
 goal_id uuid primary key,
 archived_by uuid not null,
 archived_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,goal_id) references app.review_goals(organization_id,id),
 foreign key(organization_id,archived_by) references public.memberships(organization_id,user_id)
);
create table app.review_cycles(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 user_id uuid not null,
 goal_id uuid not null,
 period_start date not null,
 period_end date not null check(period_end>=period_start and period_end-period_start<366),
 observed numeric,
 opened_by uuid not null check(opened_by<>user_id),
 opened_at timestamptz not null default clock_timestamp(),
 unique(organization_id,id),
 unique(organization_id,user_id,goal_id,period_start,period_end),
 foreign key(organization_id,user_id) references public.memberships(organization_id,user_id),
 foreign key(organization_id,opened_by) references public.memberships(organization_id,user_id),
 foreign key(organization_id,goal_id) references app.review_goals(organization_id,id)
);
create table app.review_events(
 organization_id uuid not null,
 cycle_id uuid not null,
 sequence integer not null check(sequence>=1),
 action text not null check(action in ('reflect','feedback','return','publish','acknowledge')),
 actor uuid not null,
 note text check(length(note) between 8 and 2000),
 rating int check(rating between 1 and 5),
 happened_at timestamptz not null default clock_timestamp(),
 primary key(cycle_id,sequence),
 foreign key(organization_id,cycle_id) references app.review_cycles(organization_id,id),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
create table app.review_receipts(
 organization_id uuid not null,
 actor uuid not null,
 receipt text not null check(length(btrim(receipt)) between 8 and 128),
 fingerprint bytea not null,
 result uuid not null,
 primary key(organization_id,actor,receipt),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
do $$
declare t text;
begin
 foreach t in array array['review_goals','review_goal_archive','review_cycles','review_events','review_receipts'] loop
   execute format('alter table app.%I enable row level security',t);
   execute format('revoke all on app.%I from public,anon,authenticated,service_role',t);
   execute format('create trigger review_preserve before update or delete on app.%I for each row execute function app.forbid_mutation()',t);
   execute format('create trigger review_barrier before insert on app.%I for each row execute function app.accounting_write_barrier()',t);
 end loop;
end $$;

create function app.review_hr(tenant uuid) returns boolean language sql stable set search_path='' as $$
 select app.has_role(tenant,auth.uid(),array['owner','hr'])
   and app.has_permission(tenant,'people.manage') and app.has_permission(tenant,'people.view.sensitive')
$$;
create function app.review_people(tenant uuid)
 returns table(employee uuid,name text,department_id uuid,department text,authority text)
 language sql stable set search_path='' as $$
 with me as (
  select app.review_hr(tenant) hr,app.has_role(tenant,auth.uid(),array['manager']) mgr,
   app.has_role(tenant,auth.uid(),array['supervisor']) sup
 )
 select m.user_id,coalesce(p.display_name,'Member'),m.department_id,coalesce(d.name,'—'),
  case when m.user_id=auth.uid() then 'self' when me.hr then 'hr' when me.mgr then 'manager' else 'supervisor' end
 from public.memberships m cross join me join public.profiles p on p.id=m.user_id
 left join public.departments d on d.id=m.department_id and d.organization_id=tenant
 where m.organization_id=tenant and m.status='active' and (
    m.user_id=auth.uid() or me.hr or ((me.mgr or me.sup)
      and m.user_id in (select employee_id from app.active_reports(tenant))
      and app.has_permission(tenant,'reports.team',m.user_id)))
$$;
-- Counts tasks due in the period and full approved/locked weeks inside it.
-- The completion rate is unknown if there were no due tasks.
create function app.department_measures(tenant uuid,first_day date,last_day date)
 returns table(employee uuid,department_id uuid,department text,due bigint,finished bigint,approved_minutes bigint)
 language sql stable set search_path='' as $$
  with work as (
   select assignee_id,count(*) due,count(*)filter(where status='done') finished from public.work_items
   where organization_id=tenant and due between first_day and last_day group by assignee_id
  ), time as (
   select user_id,sum(worked_minutes) total from public.timesheets
   where organization_id=tenant and status in ('approved','locked')
     and period_start between first_day and last_day-6 group by user_id
  )
  select m.user_id,m.department_id,coalesce(d.name,'—'),coalesce(w.due,0),coalesce(w.finished,0),coalesce(t.total,0)::bigint
   from public.memberships m left join public.departments d on d.id=m.department_id and d.organization_id=tenant
   left join work w on w.assignee_id=m.user_id left join time t on t.user_id=m.user_id
   where m.organization_id=tenant and m.status='active'
$$;
create function app.review_state(tenant uuid,review_id uuid,access_mode text)
returns jsonb language plpgsql stable set search_path='' as $$
declare
 latest app.review_events;
 feedback app.review_events;
 stage text;
 released boolean;
 own boolean:=access_mode='self';
 actions jsonb:='[]';
begin
 if access_mode is null or access_mode not in ('self','supervisor','manager','hr') then
   raise exception 'forbidden' using errcode='42501'; end if;
 select * into latest from app.review_events where organization_id=tenant and cycle_id=review_id order by sequence desc limit 1;
 select * into feedback from app.review_events where organization_id=tenant and cycle_id=review_id and action='feedback' order by sequence desc limit 1;
 stage:=case latest.action when 'reflect' then 'feedback' when 'return' then 'feedback'
   when 'feedback' then 'publish' when 'publish' then 'acknowledge' when 'acknowledge' then 'completed' else 'reflect' end;
 released:=stage in ('acknowledge','completed');
 if own and stage in ('reflect','acknowledge') then actions:=jsonb_build_array(stage);
 elsif not own and stage='feedback' then actions:='["feedback"]';
 elsif stage='publish' and access_mode in ('manager','hr') and feedback.actor<>auth.uid() then
   actions:='["publish","return"]';
 end if;
 return jsonb_build_object('stage',case when own and stage='publish' then 'feedback' else stage end,
   'version',coalesce(latest.sequence,0),'actions',actions,
   'reflection',(select note from app.review_events where cycle_id=review_id and action='reflect' limit 1),
   'feedback',case when not own or released then feedback.note end,
   'score',case when not own or released then feedback.rating end,
   'returned',case when not own and latest.action='return' then latest.note end);
end $$;

create function app.review_period(tenant uuid,first_day date,last_day date)
returns void language plpgsql stable set search_path='' as $$
begin
 if first_day is null or last_day is null or not isfinite(first_day) or not isfinite(last_day)
  or first_day<date '1900-01-01' or last_day<first_day
  or last_day>(select (statement_timestamp() at time zone time_zone)::date from public.organizations where id=tenant)
  or last_day-first_day>=366 then
  raise exception 'Choose a period of up to 366 days through today' using errcode='22023'; end if;
end $$;

create function public.performance_workspace(p_organization_id uuid,p_actor uuid,p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 tenant uuid:=p_organization_id;
 manage boolean;
 org_summary boolean;
begin
 if p_actor is distinct from auth.uid() or auth.uid() is null or not app.is_member(tenant)
   then raise exception 'forbidden' using errcode='42501'; end if;
 perform app.review_period(tenant,p_from,p_to);
 manage:=app.review_hr(tenant);
 org_summary:=(app.has_role(tenant,p_actor,array['owner','hr','operations']) and app.has_permission(tenant,'reports.team'))
    or (app.has_role(tenant,p_actor,array['executive']) and app.has_permission(tenant,'reports.organization'));
 return (
 with people as materialized (select * from app.review_people(tenant)),
 cycles as materialized (
   select r.*,app.review_state(tenant,r.id,p.authority) as state
   from app.review_cycles r join people p on r.user_id=p.employee
   where r.organization_id=tenant
 ),
 visible as materialized (
   select * from cycles where period_end between p_from and p_to or state->>'stage'<>'completed'
 ),
 goals as (
   select g.*,(a.goal_id is not null) archived from app.review_goals g
   left join app.review_goal_archive a on g.id=a.goal_id and a.organization_id=tenant
   where g.organization_id=tenant and (
     exists(select from visible v where v.goal_id=g.id) or
     (a.goal_id is null and (manage or g.department_id is null or
      exists(select from people p where p.department_id=g.department_id)))))
 ,totals as (
   select m.department_id,m.department,count(*) headcount,sum(m.due) due,sum(m.finished) finished,sum(m.approved_minutes) minutes
   from app.department_measures(tenant,p_from,p_to) m
   where org_summary or exists(select from people p where p.employee=m.employee and p.authority<>'self')
   group by m.department_id,m.department
 )
 select jsonb_build_object(
   'organizationId',tenant,'userId',p_actor,'from',p_from,'to',p_to,'manage',manage,
   'scope',case when org_summary then 'organization' when exists(select from people where authority<>'self') then 'reports' else 'personal' end,
   'people',coalesce((select jsonb_agg(jsonb_build_object('id',employee,'name',name,'departmentId',department_id,
       'department',department,'authority',authority) order by name,employee) from people),'[]'),
   'departments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id)
     from public.departments where organization_id=tenant and manage),'[]'),
   'goals',coalesce((select jsonb_agg(jsonb_build_object('id',id,'departmentId',department_id,'title',title,
       'metric',metric,'target',target,'archived',archived) order by title,id) from goals),'[]'),
   'rows',coalesce((select jsonb_agg(jsonb_build_object('id',id,'userId',user_id,'goalId',goal_id,'from',period_start,
       'to',period_end,'observed',observed)||state order by period_end desc,opened_at desc,id) from visible),'[]'),
   'summary',coalesce((select jsonb_agg(jsonb_build_object('departmentId',department_id,'department',department,
       'headcount',headcount,'due',due,'finished',finished,'approvedMinutes',minutes) order by department,department_id) from totals),'[]')
 ));
end $$;

create function public.change_performance(p_organization_id uuid,p_actor uuid,p_command jsonb,p_receipt text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
 tenant uuid:=p_organization_id;
 a text:=p_command->>'action';
 allowed text[];
 rid uuid;
 subj uuid;
 g app.review_goals;
 r app.review_cycles;
 prior app.review_receipts;
 fp bytea:=sha256(convert_to(p_command::text,'UTF8'));
 first_day date;
 last_day date;
 measure numeric;
 mode text;
 state jsonb;
 body text;
 stars numeric;
 goal_target numeric;
 dept uuid;
begin
 if p_actor is distinct from auth.uid() or auth.uid() is null or not app.is_member(tenant)
  then raise exception 'forbidden' using errcode='42501'; end if;
 if p_receipt is null or length(btrim(p_receipt)) not between 8 and 128
    or p_command is null or jsonb_typeof(p_command)<>'object' or a is null or octet_length(p_command::text)>16000 then
   raise exception 'Invalid review request' using errcode='22023'; end if;
 perform app.accounting_tenant_lock(tenant);
 if not app.is_member(tenant) then raise exception 'forbidden' using errcode='42501'; end if;
 select * into prior from app.review_receipts where organization_id=tenant and actor=p_actor and receipt=p_receipt;
 if found then
   if prior.fingerprint<>fp then raise exception 'Receipt conflict' using errcode='22023'; end if;
   return prior.result;
 end if;
 allowed:=case a
   when 'goal' then array['title','metric','target','departmentId']
   when 'archive' then array['id']
   when 'start' then array['userId','goalId','from','to']
   when 'feedback' then array['id','version','note','score']
   when 'reflect' then array['id','version','note']
   when 'return' then array['id','version','note']
   when 'publish' then array['id','version']
   when 'acknowledge' then array['id','version'] end;
 if allowed is null or p_command-'action'-allowed<>'{}' or not p_command ?& allowed then
   raise exception 'Unexpected fields' using errcode='22023'; end if;
 if a in ('goal','archive') then
   if not app.review_hr(tenant) then raise exception 'forbidden' using errcode='42501'; end if;
   if a='goal' then
     dept:=(p_command->>'departmentId')::uuid;
     if dept is not null and not exists(select from public.departments where organization_id=tenant and id=dept) then
       raise exception 'forbidden' using errcode='42501'; end if;
     goal_target:=(p_command->>'target')::numeric;
     if jsonb_typeof(p_command->'target')<>'number' or goal_target<=0 or goal_target>100000
       or round(goal_target,2)<>goal_target or jsonb_typeof(p_command->'title')<>'string'
       or length(btrim(p_command->>'title')) not between 3 and 100 or coalesce(p_command->>'metric','') not in ('completion','tasks','hours')
       or ((p_command->>'metric')='completion' and goal_target>100)
       or ((p_command->>'metric')='tasks' and goal_target<>round(goal_target)) then
        raise exception 'Invalid goal' using errcode='22023'; end if;
     insert into app.review_goals(organization_id,department_id,title,metric,target,created_by)
     values(tenant,dept,btrim(p_command->>'title'),p_command->>'metric',goal_target,p_actor) returning id into rid;
   else
     rid:=(p_command->>'id')::uuid;
     if not exists(select from app.review_goals where organization_id=tenant and id=rid) then
       raise exception 'forbidden' using errcode='42501'; end if;
     insert into app.review_goal_archive values(tenant,rid,p_actor,default);
   end if;
 elsif a='start' then
   subj:=(p_command->>'userId')::uuid;
   select goals.* into g from app.review_goals goals join app.review_people(tenant) p
     on p.employee=subj and p.authority<>'self' and (goals.department_id is null or p.department_id=goals.department_id)
     where goals.organization_id=tenant and goals.id=(p_command->>'goalId')::uuid
       and not exists(select from app.review_goal_archive ar where ar.goal_id=goals.id);
   if not found then raise exception 'forbidden' using errcode='42501'; end if;
   if (p_command->>'from') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (p_command->>'to') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
     raise exception 'Invalid period' using errcode='22023'; end if;
   first_day:=(p_command->>'from')::date; last_day:=(p_command->>'to')::date;
   perform app.review_period(tenant,first_day,last_day);
   select case g.metric when 'tasks' then m.finished
     when 'completion' then round(m.finished*100::numeric/nullif(m.due,0),2)
     when 'hours' then round(m.approved_minutes/60::numeric,2) end
   into measure from app.department_measures(tenant,first_day,last_day) m where m.employee=subj;
   insert into app.review_cycles(organization_id,user_id,goal_id,period_start,period_end,observed,opened_by)
    values(tenant,subj,g.id,first_day,last_day,measure,p_actor) returning id into rid;
 else
   rid:=(p_command->>'id')::uuid;
   select * into r from app.review_cycles where organization_id=tenant and id=rid;
   select authority into mode from app.review_people(tenant) where employee=r.user_id;
   state:=app.review_state(tenant,rid,mode);
   if not (state->'actions' ? a) then raise exception 'forbidden' using errcode='42501'; end if;
   if (state->'version') is distinct from (p_command->'version') then
     raise exception 'Review changed. Refresh and try again.' using errcode='40001'; end if;
   if a in ('feedback','reflect','return') then
     body:=btrim(p_command->>'note');
     if jsonb_typeof(p_command->'note')<>'string' or length(body) not between 8 and 2000 or length(regexp_replace(body,'[[:space:]]','','g'))<2
      then raise exception 'Enter 8 to 2000 characters' using errcode='22023'; end if;
   end if;
   if a='feedback' then
     stars:=(p_command->>'score')::numeric;
     if jsonb_typeof(p_command->'score')<>'number' or stars not between 1 and 5 or round(stars)<>stars then
       raise exception 'Rating must be an integer from 1 to 5' using errcode='22023'; end if;
   end if;
   insert into app.review_events(organization_id,cycle_id,sequence,action,actor,note,rating)
   values(tenant,rid,(state->>'version')::int+1,a,p_actor,body,stars::int);
 end if;
 insert into app.review_receipts values(tenant,p_actor,p_receipt,fp,rid);
 return rid;
end $$;

revoke all on function app.review_hr(uuid),app.review_people(uuid),app.department_measures(uuid,date,date),app.review_state(uuid,uuid,text),
 app.review_period(uuid,date,date),public.performance_workspace(uuid,uuid,date,date),public.change_performance(uuid,uuid,jsonb,text)
 from public,anon,authenticated,service_role;
grant execute on function public.performance_workspace(uuid,uuid,date,date),public.change_performance(uuid,uuid,jsonb,text) to authenticated;
