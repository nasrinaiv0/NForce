-- Hours-only projection. Do not copy approval reasons, tax / earnings fields,
-- pay codes, premium multipliers, grades or employee master data to this API.
create table app.hour_anchor(
 organization_id uuid not null,
 period_start date not null,
 user_id uuid not null,
 work_date date not null,
 zone text not null,
 rule jsonb not null,
 schedule jsonb,
 tags jsonb not null,
 primary key(organization_id,user_id,work_date),
 foreign key(organization_id,period_start,user_id) references app.accounting_locked_snapshot,
 check(work_date between period_start and period_start+6)
);
alter table app.hour_anchor enable row level security;
revoke all on app.hour_anchor from public,anon,authenticated,service_role;
create trigger retain_hour_anchor before update or delete on app.hour_anchor for each row execute function app.keep_time_evidence();

create function app.day_rule(tenant uuid,employee uuid,d date) returns jsonb language sql stable set search_path='' as $$
 select app.hour_rule(tenant,d)||coalesce((select jsonb_build_object('regular',regular_minutes,'minimumOT',minimum_ot_minutes)
   from app.accounting_roster_day where organization_id=tenant and user_id=employee and work_date=d),'{}')
$$;

create function app.shift_hours(tenant uuid,employee uuid,d date,policy jsonb) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
 with assignment as (
   select s.*,m.shift_start,m.shift_end,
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
 ) end from assignment
$$;
-- Preserve the exact assignment, approved time off, policy and deducted
-- pauses seen on locking. A historical lock without this evidence intentionally
-- has an unavailable schedule. Current schedules cannot rewrite a closed audit.
create function app.capture_work_plan() returns trigger language plpgsql security definer set search_path='' as $$
declare
 d date;
 z text;
 r jsonb;
 p jsonb;
begin
 z:=coalesce(new.reconciliation->>'timezone',
   (select time_zone from app.accounting_period_manifest where organization_id=new.organization_id and period_start=new.period_start),
   (select time_zone from public.organizations where id=new.organization_id));
 for i in 0..6 loop
   d:=new.period_start+i;
   r:=app.day_rule(new.organization_id,new.user_id,d);
   p:=app.shift_hours(new.organization_id,new.user_id,d,r);
   insert into app.hour_anchor(organization_id,period_start,user_id,work_date,zone,rule,schedule,tags)
    values(new.organization_id,new.period_start,new.user_id,d,z,r,p||'{"source":"snapshot"}',
      app.hour_tags(new.organization_id,new.user_id,d,z,clock_timestamp()));
 end loop;
 return new;
end $$;
create trigger save_hour_anchor after insert on app.accounting_locked_snapshot for each row execute function app.capture_work_plan();

create function app.hour_day(tenant uuid,employee uuid,d date,zone text,cutoff timestamptz)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
 mon date:=date_trunc('week',d::timestamp)::date;
 snapshot jsonb;
 frozen app.hour_anchor;
 plan jsonb;
 following jsonb;
 policy jsonb;
 markers jsonb;
 work jsonb;
 edits jsonb:='[]';
 ongoing boolean:=false;
 waiting boolean:=false;
 locked boolean;
 approved_ot int:=0;
 changed int:=0;
 unplaced int:=0;
begin
 select reconciliation into snapshot from app.accounting_locked_snapshot
   where organization_id=tenant and user_id=employee and period_start=mon;
 locked:=snapshot is not null or app.workforce_locked(tenant,employee,mon);
 if locked then
   select * into frozen from app.hour_anchor where organization_id=tenant and user_id=employee and work_date=d;
   policy:=coalesce(frozen.rule,app.default_hour_rule());
   plan:=frozen.schedule;
   markers:=coalesce(frozen.tags,'[]');
   if snapshot is null then raise exception 'Locked evidence unavailable' using errcode='P0001'; end if;
   if snapshot->>'classificationVersion'='4' and jsonb_typeof(snapshot->'payLines')='array' then
     select coalesce(jsonb_agg(jsonb_build_object(
       'start',(l->>'start')::timestamptz,'end',(l->>'end')::timestamptz,
       'final',jsonb_build_object('seconds',(l->>'seconds')::numeric,
          'ot',(l->>'code') ~ '(^|_)OT(_|$)','night',(l->>'code') ~ '(^|_)ND(_|$)','rest',(l->>'code') ~ '(^|_)RD(_|$)',
          'holiday',case when (l->>'code') ~ '^SH(_|$)' then 'special' when (l->>'code') ~ '^(RH|DH)(_|$)' then 'regular' end))
       order by (l->>'start')::timestamptz),'[]') into work
     from jsonb_array_elements(snapshot->'payLines') l where (l->>'workday')::date=d;
   else
     -- Older totals have no reliable placement for premiums.
     work:='[]';
     select coalesce(max((item->>'worked')::integer),0) into unplaced
       from jsonb_array_elements(snapshot->'days') item where (item->>'date')::date=d;
   end if;
   select coalesce(sum(delta_minutes),0) into changed from app.workforce_time_state
      where organization_id=tenant and user_id=employee and work_date=d and status='approved';
 else
   policy:=app.day_rule(tenant,employee,d);
   plan:=app.shift_hours(tenant,employee,d,policy);
   -- Keep a single workday, with calendar evidence for a shift or a
   -- proposed extension that crosses local midnight.
   following:=app.shift_hours(tenant,employee,d+1,app.day_rule(tenant,employee,d+1));
   markers:=app.hour_tags(tenant,employee,d,zone,cutoff);
   work:=app.hour_slots_json(app.raw_hour_slots(tenant,employee,d,zone,cutoff));
   ongoing:=exists(select from app.hour_sessions(tenant,employee,d,zone,cutoff) where still_open);
   select coalesce(bool_or(a.status='pending'),false),
      coalesce(jsonb_agg(jsonb_build_object('minutes',a.delta_minutes,'ranges',app.hour_slots_json(r.slots))
        order by a.decided_at,a.issued_at,a.id) filter(where a.status='approved'),'[]')
     into waiting,edits
     from app.workforce_time_state a left join app.workforce_ranges r on r.issue_id=a.id and r.organization_id=a.organization_id
     where a.organization_id=tenant and a.user_id=employee and a.work_date=d;
   select least(1440,coalesce(sum((payload->>'minutes')::int),0)) into approved_ot from public.approval_requests
     where organization_id=tenant and requester_id=employee and kind='overtime' and status='approved' and payload->>'date'=d::text;
 end if;
 return jsonb_build_object('date',d,'rule',policy,'schedule',plan,'work',work,'tags',markers,'adjustments',edits,'open',ongoing,
    'pending',waiting,'locked',locked,'approvedOT',approved_ot,'lockedAdjustment',changed,'unplaced',unplaced,
    'tagsKnown',not locked or frozen.work_date is not null) ||
    case when following is not null then jsonb_build_object('nextCalendar',
      jsonb_build_object('rest',following->'rest','holiday',following->'holiday')) else '{}'::jsonb end;
end $$;

create function public.working_hours(p_organization_id uuid,p_user_id uuid,p_from date,p_to date,p_revision integer default null)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 tenant uuid:=p_organization_id;
 actor uuid:=auth.uid();
 zone text;
 zones int;
 days jsonb;
 authority text;
 review_mode text;
 cutoff timestamptz;
begin
 if not app.is_member(tenant) or p_user_id is null or actor is null then raise exception 'forbidden' using errcode='42501'; end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
   or p_from<'1900-01-01'::date or p_to>'9998-12-31'::date or p_to<p_from or p_to-p_from>30
   or (p_revision is not null and p_revision<1) then raise exception 'Choose up to 31 days' using errcode='22023'; end if;
 perform app.accounting_tenant_lock(tenant);
 select s.mode into authority from app.workforce_scope(tenant,p_user_id) s;
 if authority is null or not app.has_permission(tenant,'timesheet.view',p_user_id)
   then raise exception 'forbidden' using errcode='42501'; end if;
 if p_revision is not null then
    review_mode:=app.payroll_audit_scope(tenant,actor);
    if (p_user_id<>actor and review_mode not in ('payroll','team')) or not exists(
      select from app.payroll_audit_records a where a.organization_id=tenant and a.user_id=p_user_id
      and a.period_start=p_from and a.pay_date=p_to and a.revision=p_revision and a.completed_at is not null
    ) then raise exception 'audit unavailable' using errcode='42501'; end if;
    authority:='view';
 end if;
 if actor=p_user_id then authority:='view'; end if;
 cutoff:=clock_timestamp();
 select count(distinct time_zone),min(time_zone) into zones,zone from (
   select coalesce(s.reconciliation->>'timezone',m.time_zone,o.time_zone) time_zone
   from public.organizations o cross join generate_series(0,p_to-p_from) i
   left join app.accounting_locked_snapshot s on s.organization_id=o.id and s.user_id=p_user_id
     and s.period_start=date_trunc('week',(p_from+i)::timestamp)::date
   left join app.accounting_period_manifest m on m.organization_id=o.id and m.sealed
     and m.period_start=date_trunc('week',(p_from+i)::timestamp)::date
   where o.id=tenant
 ) scope;
 if zones<>1 then raise exception 'Split this period by timezone' using errcode='22023'; end if;
 select jsonb_agg(app.hour_day(tenant,p_user_id,p_from+i,zone,cutoff) order by i) into days
  from generate_series(0,p_to-p_from) i;
 if p_revision is not null and exists(select from jsonb_array_elements(days) j where (j->>'locked')::boolean is not true)
   then raise exception 'audit unavailable' using errcode='42501'; end if;
 return jsonb_build_object('organizationId',tenant,'viewerId',actor,'userId',p_user_id,'from',p_from,'to',p_to,
    'at',cutoff,'zone',zone,'mode',authority,'revision',p_revision,'days',days);
end $$;
revoke all on function app.day_rule(uuid,uuid,date),app.shift_hours(uuid,uuid,date,jsonb),app.capture_work_plan(),
 app.hour_day(uuid,uuid,date,text,timestamptz),public.working_hours(uuid,uuid,date,date,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.working_hours(uuid,uuid,date,date,integer) to authenticated;

-- The employee picker needs labels for filtering, never everybody's punches.
-- Apply the same reporting-chain and permission checks as working_hours.
create function public.working_hours_people(p_organization_id uuid,p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare tenant uuid:=p_organization_id;
begin
 if auth.uid() is null or auth.uid() is distinct from p_actor or not app.is_member(tenant)
   then raise exception 'forbidden' using errcode='42501'; end if;
 return jsonb_build_object('organizationId',tenant,'viewerId',p_actor,'people',(
   select coalesce(jsonb_agg(jsonb_build_object(
     'userId',s.user_id,'name',coalesce(p.display_name,'Member'),'department',d.name,'team',team.name,
     'managers',array(
       select coalesce(boss.display_name,'Member') from unnest(s.path) with ordinality path(id,n)
       join public.profiles boss on boss.id=path.id
       where path.n>1 and (s.depth<0 or path.n<=s.depth+1) order by path.n
     )
   ) order by p.display_name,s.user_id),'[]'::jsonb)
   from app.workforce_scope(tenant) s
   join public.memberships m on m.organization_id=tenant and m.user_id=s.user_id and m.status='active'
   left join public.profiles p on p.id=s.user_id
   left join public.departments d on d.id=m.department_id and d.organization_id=tenant
   left join lateral (
     select t.name from public.team_members a join public.teams t on t.organization_id=tenant and t.id=a.team_id
     where a.organization_id=tenant and a.membership_id=m.id order by t.id limit 1
   ) team on true
   where s.user_id<>p_actor and app.has_permission(tenant,'timesheet.view',s.user_id)
 ));
end $$;
revoke all on function public.working_hours_people(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.working_hours_people(uuid,uuid) to authenticated;
