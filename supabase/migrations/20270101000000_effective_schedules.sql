-- Pending. Changes are dated by the organization's local work date.
-- The directory keeps the latest template for editing. The timeline is
-- authoritative for calculations, including the first superseded template.
create table app.weekly_patterns(
  organization_id uuid not null,
  user_id uuid not null,
  effective date not null,
  revision bigint generated always as identity primary key,
  shift_start time not null,
  shift_end time not null,
  rest_days smallint[] not null,
  meal_start time,
  meal_minutes int check(meal_minutes between 0 and 180),
  saved_at timestamptz not null default clock_timestamp(),
  author uuid not null,
  foreign key (organization_id,user_id) references public.memberships(organization_id,user_id),
  foreign key (organization_id,author) references public.memberships(organization_id,user_id)
);
create index weekly_pattern_calendar on app.weekly_patterns(organization_id,user_id,effective desc,revision desc);
alter table app.weekly_patterns enable row level security;
revoke all on app.weekly_patterns from public,anon,authenticated,service_role;
create trigger retain_pattern before update or delete on app.weekly_patterns for each row execute function app.keep_time_evidence();

-- The same column redactions that apply to the current shift also apply
-- to every earlier/future template. Only the final revision per day is needed.
create function public.schedule_directory(p_organization_id uuid)
returns table (
 user_id uuid,membership_id uuid,display_name text,job_title text,location text,status public.membership_status,
 department_id uuid,department_name text,team_id uuid,team_name text,reports_to_user uuid,role_key text,
 shift_start time,shift_end time,rest_days smallint[],schedule_history jsonb
)
language sql stable security definer set search_path='' as $$
 select d.*,case when d.shift_start is not null and d.shift_end is not null and d.rest_days is not null then
    (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'effectiveFrom',nullif(h.effective,date '0001-01-01'),'start',to_char(h.shift_start,'HH24:MI'),
      'end',to_char(h.shift_end,'HH24:MI'),'restDays',h.rest_days,'mealMinutes',h.meal_minutes,
      'mealStart',to_char(h.meal_start,'HH24:MI'))) order by h.effective)
     from (select distinct on(w.effective) w.* from app.weekly_patterns w
        where w.organization_id=p_organization_id and w.user_id=d.user_id
        order by w.effective,w.revision desc) h) end
   from public.org_directory(p_organization_id) d
$$;
revoke all on function public.schedule_directory(uuid) from public,anon,authenticated,service_role;
grant execute on function public.schedule_directory(uuid) to authenticated;


create or replace function app.roster_planned_shifts(p_org uuid,p_user uuid,p_from date,p_to date,p_patch jsonb default '{}')
returns table(work_date date,kind text,duty jsonb,begins timestamptz,finishes timestamptz,source text,revision int,base_minutes int,base_rest boolean)
language sql stable set search_path='' set timezone='UTC' as $$
  with person as (
    select m.shift_start as initial_start,m.shift_end as initial_end,m.rest_days as initial_rest,o.time_zone,
      coalesce(nullif(btrim(left(regexp_replace(m.job_title,'[[:cntrl:]]','','g'),80)),''),'—') label,
      coalesce(nullif(btrim(left(regexp_replace(m.location,'[[:cntrl:]]','','g'),80)),''),'—') site
    from public.memberships m join public.organizations o on o.id=m.organization_id
    where m.organization_id=p_org and m.user_id=p_user and m.status='active'
  ), calendar as (
    select d,p.*,coalesce(w.shift_start,p.initial_start) shift_start,coalesce(w.shift_end,p.initial_end) shift_end,
      coalesce(w.rest_days,p.initial_rest) rest_days,w.meal_minutes,app.roster_paid_lunch(p_org,d) paid_lunch,coalesce(p_patch->d::text,a.duty,'"default"'::jsonb) as entry,
      a.source as origin,coalesce(a.revision,0) rev,
      exists(select from public.holidays h where h.organization_id=p_org and h.date=d and h.kind='regular') holiday,
      (select coalesce(q.payload->>'halfDay','full') from public.approval_requests q
        where q.organization_id=p_org and q.requester_id=p_user and q.status='approved'
          and q.kind in ('leave','day_off') and d::text between q.payload->>'start' and q.payload->>'end'
        order by (q.payload?'halfDay'),q.created_at desc,q.id limit 1) part
    from person p cross join generate_series(0,p_to-p_from) g
    cross join lateral (select p_from+g as d) dt
    left join lateral (select v.* from app.weekly_patterns v where v.organization_id=p_org and v.user_id=p_user and v.effective<=d
      order by v.effective desc,v.revision desc limit 1) w on true
    left join lateral (select r.duty,r.revision,r.source from app.roster_planner_day r
      where r.organization_id=p_org and r.user_id=p_user and r.work_date=d
      order by r.revision desc limit 1) a on true
  ), duty_base as (
    select *,entry='null' or (entry='"default"' and extract(isodow from d)::int=any(rest_days)) rest,
      case when jsonb_typeof(entry)='object' then (entry->>'start')::time else shift_start end st,
      case when jsonb_typeof(entry)='object' then (entry->>'end')::time else shift_end end et
    from calendar
  ), resolved as (
    select *,case when holiday then 'holiday'
        when part='full' or (part is not null and rest) then 'leave'
        when part is not null then 'partial'
        when rest then 'off' else 'shift' end k
    from duty_base
  ), slots as (
    select *, (d+st) at time zone time_zone s, (d+(et<=st)::int+et) at time zone time_zone e from resolved
  ), instants as (
    select *,case when k in ('shift','partial') then case when part='am' then s+meal+first_half else s end end a,
      case when k in ('shift','partial') then case when part='pm' then s+first_half else e end end b
    from slots
    cross join lateral (select case when paid_lunch then interval '0'
      when jsonb_typeof(entry)='object' then make_interval(mins=>(entry->>'breakMinutes')::int)
      when meal_minutes is not null then make_interval(mins=>meal_minutes)
      when e-s>interval '1 hour' then interval '1 hour' else interval '0' end meal) pause
    cross join lateral (select make_interval(mins=>floor(extract(epoch from e-s-meal)/120)::int) first_half) halves
  )
  select d,k,case when k='shift' and jsonb_typeof(entry)='object' then entry
    when a is not null then jsonb_build_object('start',to_char(a at time zone time_zone,'HH24:MI'),
      'end',to_char(b at time zone time_zone,'HH24:MI'),'breakMinutes',case when k='partial' then 0 else coalesce(meal_minutes,case when b-a<=interval '1 hour' then 0 else 60 end) end,
      'role',coalesce(entry->>'role',label),'location',coalesce(entry->>'location',site)) end,a,b,
    case when holiday or entry='"default"' then 'default' else coalesce(origin,'assign') end,rev,
    case when rest or holiday then 0 else greatest(0,floor(extract(epoch from e-s-meal)/60)::int) end,rest
  from instants order by d
$$;

create or replace function app.shift_hours(tenant uuid,employee uuid,d date,policy jsonb) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
 with assignment as (
   select s.*,m.shift_start,m.shift_end,
     (select (d+(v.meal_start<v.shift_start)::int+v.meal_start) at time zone o.time_zone
       from app.weekly_patterns v join public.organizations o on o.id=v.organization_id
       where v.organization_id=tenant and v.user_id=employee and v.effective<=d
       order by v.effective desc,v.revision desc limit 1) meal_at,
     (select kind::text from public.holidays h where h.organization_id=tenant and h.date=d order by h.kind limit 1) special,
     exists(select from public.approval_requests q where q.organization_id=tenant and q.requester_id=employee
        and q.status='approved' and q.kind='leave' and d::text between q.payload->>'start' and q.payload->>'end') pto,
     not (policy->'unpaid'?'lunch') paid_meal
    from public.memberships m
    cross join lateral app.roster_planned_shifts(tenant,employee,d,d) s
    where m.organization_id=tenant and m.user_id=employee and m.status='active'
 )
 select case when shift_start is null or shift_end is null then null else jsonb_build_object(
   'start',begins,'end',finishes,
   'unpaid',case when paid_meal then 0 else coalesce((duty->>'breakMinutes')::int,0) end,
   'pto',case when pto and kind='leave' then least(1440,base_minutes)
     when kind='partial' and pto then least(1440,greatest(0,base_minutes-(extract(epoch from finishes-begins)/60)::int)) else 0 end,
   'rest',base_rest,
   'holiday',special,'leave',case when kind='partial' then 'half' when kind='leave' then case when pto then 'full' else 'day_off' end else 'none' end,
   'source',case when source='default' then 'weekly' else 'planner' end
 ) || case when kind='shift' and source='default' and not paid_meal and meal_at>begins and
       meal_at+make_interval(mins=>(duty->>'breakMinutes')::int)<finishes
       then jsonb_build_object('mealStart',meal_at) else '{}'::jsonb end end from assignment
$$;


create or replace function public.save_hours_settings(p_organization_id uuid,p_version integer,p_rule jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id;
begin
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(tenant);
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  if p_version is distinct from coalesce((select max(version) from app.hour_rules where org=tenant),0) then
    raise exception 'Refresh organization settings' using errcode='40001';
  end if;
  if app.valid_hour_rule(p_rule) is not true then raise exception 'Invalid activity policy' using errcode='22023'; end if;
  insert into app.hour_rules(org,version,rule,effective,author)
    select tenant,p_version+1,p_rule,(clock_timestamp() at time zone time_zone)::date+1,auth.uid()
    from public.organizations where id=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'time.policy_updated','organizations',tenant,jsonb_build_object('version',p_version+1));
  return public.hours_settings(tenant);
end $$;


create function public.publish_weekly_schedule(p_membership_id uuid,p_shift_start time,p_shift_end time,p_rest_days smallint[],
   p_effective date,p_meal_start time,p_meal_minutes integer)
returns public.memberships language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 v_org uuid; v_target public.memberships; v_rest smallint[]; last_version app.weekly_patterns;
 today date; starts date; span int; meal int; placement int;
begin
  select organization_id into v_org from public.memberships where id=p_membership_id;
  if not app.is_member(v_org) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(v_org);
  select * into v_target from public.memberships where organization_id=v_org and id=p_membership_id for update;
  if not found or v_target.status<>'active' then raise exception 'already_inactive' using errcode='P0001'; end if;
  perform app.assert_can_manage(v_target,array['schedule.manage']);
  select (clock_timestamp() at time zone o.time_zone)::date into strict today from public.organizations o where o.id=v_org;
  starts:=coalesce(p_effective,today+1);
  select * into last_version from app.weekly_patterns w where w.organization_id=v_org and w.user_id=v_target.user_id
    order by w.effective desc,w.revision desc limit 1;
  if starts<=today or starts>today+366 or starts<last_version.effective then
    raise exception 'Use a future work date on or after the latest schedule, within 366 days' using errcode='22023';
  end if;
  v_rest:=coalesce(p_rest_days,v_target.rest_days);
  if p_shift_start is null or p_shift_end is null or p_shift_start=p_shift_end
    or p_shift_start='24:00' or p_shift_end='24:00' or extract(second from p_shift_start)<>0 or extract(second from p_shift_end)<>0
    or cardinality(v_rest)>6 or array_ndims(v_rest)>1 or not (v_rest <@ '{1,2,3,4,5,6,7}'::smallint[])
    or cardinality(v_rest)<>(select count(distinct x) from unnest(v_rest)x) then
    raise exception 'invalid: check the shift times and rest days' using errcode='22023';
  end if;
  v_rest:=array(select x from unnest(v_rest)x order by x);
  span:=mod(1440+(extract(epoch from p_shift_end-p_shift_start)/60)::int,1440);
  meal:=coalesce(p_meal_minutes,case when span>60 then 60 else 0 end);
  placement:=mod(1440+(extract(epoch from p_meal_start-p_shift_start)/60)::int,1440);
  if meal<0 or meal>180 or meal>=span or (p_meal_start is not null and
    (extract(second from p_meal_start)<>0 or p_meal_start='24:00' or placement<=0 or meal=0 or placement+meal>=span)) then
   raise exception 'Invalid lunch placement or length' using errcode='22023';
  end if;
  if (v_target.shift_start,v_target.shift_end,v_target.rest_days,last_version.meal_start,last_version.meal_minutes)
    is not distinct from (p_shift_start,p_shift_end,v_rest,p_meal_start,p_meal_minutes) then return v_target; end if;
  if last_version.revision is null then
    insert into app.weekly_patterns(organization_id,user_id,effective,shift_start,shift_end,rest_days,author)
      values(v_org,v_target.user_id,'0001-01-01',v_target.shift_start,v_target.shift_end,v_target.rest_days,auth.uid());
  end if;
  insert into app.weekly_patterns(organization_id,user_id,effective,shift_start,shift_end,rest_days,meal_start,meal_minutes,author)
    values(v_org,v_target.user_id,starts,p_shift_start,p_shift_end,v_rest,p_meal_start,p_meal_minutes,auth.uid());
  update public.memberships set shift_start=p_shift_start,shift_end=p_shift_end,rest_days=v_rest
    where id=p_membership_id returning * into v_target;
  if exists(select from (
     select s.begins,lag(s.finishes) over(order by s.work_date) prior_end
       from app.roster_planned_shifts(v_org,v_target.user_id,starts-1,starts) s) pair where pair.prior_end>pair.begins)
  then raise exception 'Adjacent shifts overlap' using errcode='22023'; end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(v_org,auth.uid(),'schedule.updated','membership',v_target.id::text,
     jsonb_build_object('start',p_shift_start,'end',p_shift_end,'restDays',v_rest,'effectiveFrom',starts,
       'mealStart',p_meal_start,'mealMinutes',meal));
  return v_target;
end $$;

create or replace function public.set_member_schedule(p_membership_id uuid,p_shift_start time,p_shift_end time,p_rest_days smallint[])
returns public.memberships language sql security definer set search_path='' as $$
 select public.publish_weekly_schedule(p_membership_id,p_shift_start,p_shift_end,p_rest_days,null,null,null)
$$;
revoke all on function public.publish_weekly_schedule(uuid,time,time,smallint[],date,time,integer) from public,anon,authenticated,service_role;
grant execute on function public.publish_weekly_schedule(uuid,time,time,smallint[],date,time,integer) to authenticated;
