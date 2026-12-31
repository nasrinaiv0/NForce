-- Operational corrections keep the existing reporting chain, fixed role
-- decisions, signed delta, ledger audit and independent payroll controls.
create table app.workforce_ranges (
  organization_id uuid not null,
  issue_id uuid primary key,
  slots tstzmultirange not null check(not isempty(slots)),
  foreign key(organization_id,issue_id) references app.workforce_time_issue(organization_id,id)
);
alter table app.workforce_ranges enable row level security;
revoke all on app.workforce_ranges from public,anon,authenticated,service_role;
create trigger retain_workforce_ranges before update or delete on app.workforce_ranges
 for each row execute function app.keep_time_evidence();

create function app.hour_sessions(tenant uuid,employee uuid,d date,zone text,cutoff timestamptz)
returns table(clock_in uuid,started timestamptz,finished timestamptz,still_open boolean)
language sql stable set search_path='' as $$
 select e.id,e.occurred_at,
    least(coalesce(f.occurred_at,cutoff),e.occurred_at+interval '24 hours'), f.type is distinct from 'clock_out' or f.occurred_at>e.occurred_at+interval '24 hours'
 from public.attendance_events e
 left join lateral (
   select type,occurred_at from public.attendance_events
   where organization_id=tenant and user_id=employee and type in ('clock_out','clock_in')
     and occurred_at>e.occurred_at and occurred_at<=cutoff order by occurred_at,created_at,id limit 1
 ) f on true
 where e.organization_id=tenant and e.user_id=employee and e.type='clock_in'
  and e.occurred_at>=d::timestamp at time zone zone and e.occurred_at<(d+1)::timestamp at time zone zone and e.occurred_at<=cutoff
 order by e.occurred_at
$$;
create function app.raw_hour_slots(tenant uuid,employee uuid,d date,zone text,cutoff timestamptz)
returns tstzmultirange language sql stable set search_path='' as $$
 with slots as (
    select e.occurred_at a,lead(e.occurred_at,1,c.finished) over (partition by c.clock_in order by e.occurred_at,e.created_at,e.id) b,
      e.type
    from app.hour_sessions(tenant,employee,d,zone,cutoff) c join public.attendance_events e
      on e.organization_id=tenant and e.user_id=employee and e.occurred_at>=c.started and e.occurred_at<c.finished
 )
 select coalesce(range_agg(tstzrange(a,b,'[)')),'{}') from slots where type in ('clock_in','break_end') and b>a
$$;
create function app.hour_tags(tenant uuid,employee uuid,d date,zone text,cutoff timestamptz)
returns jsonb language sql stable set search_path='' set timezone='UTC' as $$
 with tags as (
   select h.activity,h.paid,h.stamp a,lead(h.stamp,1,c.finished) over (partition by c.clock_in order by h.stamp) b
   from app.hour_sessions(tenant,employee,d,zone,cutoff) c
   cross join lateral app.activity_log(tenant,employee,c.clock_in,c.finished) h
 )
 select coalesce(jsonb_agg(jsonb_build_object('start',a,'end',b,'tag',activity,'paid',paid) order by a),'[]')
 from tags where activity<>'work' and b>a
$$;
create function app.hour_slots_json(p tstzmultirange) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
 select coalesce(jsonb_agg(jsonb_build_object('start',lower(r),'end',upper(r)) order by lower(r)),'[]') from unnest(p) r
$$;
create function app.hour_slots(p jsonb) returns tstzmultirange language plpgsql stable set search_path='' as $$
declare result tstzmultirange:='{}'; x jsonb; s timestamptz; e timestamptz; part tstzrange;
begin
 if jsonb_typeof(p) is distinct from 'array' then raise exception 'Invalid time ranges' using errcode='22023'; end if;
 if jsonb_array_length(p) not between 1 and 32 then raise exception 'Invalid time ranges' using errcode='22023'; end if;
 for x in select * from jsonb_array_elements(p) loop
   if jsonb_typeof(x) is distinct from 'object' or x-array['start','end']<>'{}' or not x ?& array['start','end']
     or (x->>'start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
     or (x->>'end' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$') is not true
    then raise exception 'Expected ISO timestamps with offsets' using errcode='22023'; end if;
   s:=(x->>'start')::timestamptz; e:=(x->>'end')::timestamptz;
   if s>=e or e-s>interval '24 hours' or mod(extract(epoch from e-s),60)<>0 then
      raise exception 'Use positive whole minutes' using errcode='22023'; end if;
   part:=tstzrange(s,e,'[)');
   if result && part then raise exception 'Overlapping ranges' using errcode='22023'; end if;
   result:=result+tstzmultirange(part);
 end loop;
 return result;
end $$;
create function app.corrected_slots(tenant uuid,employee uuid,d date,zone text,cutoff timestamptz,strict_day boolean,exclude_id uuid default null)
returns tstzmultirange language plpgsql stable set search_path='' as $$
declare result tstzmultirange:=app.raw_hour_slots(tenant,employee,d,zone,cutoff); item record;
begin
 for item in select a.delta_minutes,r.slots from app.workforce_time_state a
  left join app.workforce_ranges r on r.issue_id=a.id and r.organization_id=a.organization_id
  where a.organization_id=tenant and a.user_id=employee and a.work_date=d and a.status='approved' and a.id is distinct from exclude_id
  order by a.decided_at,a.issued_at,a.id
 loop
   if item.slots is null then
     if strict_day then raise exception 'An earlier correction needs payroll review' using errcode='22023'; end if;
   elsif item.delta_minutes>0 then
     if result && item.slots then raise exception 'Attendance changed' using errcode='22023'; end if;
     result:=result+item.slots;
   else
     if not result @> item.slots then raise exception 'Attendance changed' using errcode='22023'; end if;
     result:=result-item.slots;
   end if;
 end loop;
 return result;
end $$;

create function app.check_hour_ranges(tenant uuid,employee uuid,d date,mins integer,proposed tstzmultirange,exclude_id uuid default null)
returns void language plpgsql stable set search_path='' as $$
declare
  zone text:=(select time_zone from public.organizations where id=tenant);
  cutoff timestamptz:=statement_timestamp();
  current_work tstzmultirange;
  combined tstzmultirange;
begin
 if isempty(proposed) or proposed is null or lower(proposed)<d::timestamp at time zone zone
    or upper(proposed)>(d+2)::timestamp at time zone zone or upper(proposed)>cutoff
    or (select sum(extract(epoch from upper(s)-lower(s))) from unnest(proposed) s)<>abs(mins)*60
    or exists(select from app.hour_sessions(tenant,employee,d,zone,cutoff) where still_open)
   then raise exception 'Invalid intervals or open shift' using errcode='22023'; end if;
 current_work:=app.corrected_slots(tenant,employee,d,zone,cutoff,true,exclude_id);
 if (mins<0 and not current_work @> proposed) or
   (mins>0 and (current_work && proposed or app.corrected_slots(tenant,employee,d-1,zone,cutoff,false) && proposed
     or app.corrected_slots(tenant,employee,d+1,zone,cutoff,false) && proposed)) then
    raise exception 'Time conflicts with recorded work' using errcode='22023';
 end if;
 combined:=case when mins>0 then current_work+proposed else current_work-proposed end;
 if upper(combined)-lower(combined)>interval '24 hours'
     or (not isempty(combined) and (lower(combined) at time zone zone)::date<>d and not exists(
       select from app.hour_sessions(tenant,employee,d,zone,cutoff)
       union all select from app.roster_planned_shifts(tenant,employee,d,d) s where (s.finishes at time zone zone)::date>d
     )) then raise exception 'Hours must match the work date' using errcode='22023'; end if;
end $$;
create function public.issue_time_ranges(p_organization_id uuid,p_user_id uuid,p_work_date date,p_delta_minutes integer,
  p_reason text,p_key text,p_ranges jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; old_id uuid; issue uuid; proposed tstzmultirange;
begin
 if not app.is_member(tenant) then raise exception 'forbidden' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(tenant);
 select id into old_id from app.workforce_time_issue where organization_id=tenant and issued_by=auth.uid()
   and idempotency_key=regexp_replace(p_key,'^[[:space:]]+|[[:space:]]+$','','g');
 -- The existing routine checks role, reporting path, open/locked state,
 -- idempotency, concurrent proposals and the resulting daily minutes.
 issue:=public.issue_time_adjustment(tenant,p_user_id,p_work_date,p_delta_minutes,p_reason,p_key);
 proposed:=app.hour_slots(p_ranges);
 if old_id is not null then
   if old_id<>issue or not exists(select from app.workforce_ranges where organization_id=tenant and issue_id=issue and slots=proposed)
     then raise exception 'Adjustment interval conflict' using errcode='23505'; end if;
   return issue;
 end if;
 -- Exclude this new direct issue until its intervals have been attached.
 perform app.check_hour_ranges(tenant,p_user_id,p_work_date,p_delta_minutes,proposed,issue);
 insert into app.workforce_ranges values(tenant,issue,proposed);
 return issue;
end $$;

create function app.check_approved_ranges() returns trigger language plpgsql set search_path='' as $$
declare item record;
begin
 if new.approved then
   select i.*,r.slots into item from app.workforce_time_issue i join app.workforce_ranges r on i.id=r.issue_id
    where i.id=new.issue_id and i.organization_id=new.organization_id;
   if found then perform app.check_hour_ranges(item.organization_id,item.user_id,item.work_date,item.delta_minutes,item.slots); end if;
 end if;
 return new;
end $$;
create trigger check_approved_time_ranges before insert on app.workforce_time_decision for each row execute function app.check_approved_ranges();
revoke all on function app.hour_sessions(uuid,uuid,date,text,timestamptz),app.raw_hour_slots(uuid,uuid,date,text,timestamptz),
 app.hour_tags(uuid,uuid,date,text,timestamptz),app.hour_slots_json(tstzmultirange),app.hour_slots(jsonb),
 app.corrected_slots(uuid,uuid,date,text,timestamptz,boolean,uuid),app.check_hour_ranges(uuid,uuid,date,integer,tstzmultirange,uuid),
 app.check_approved_ranges(),public.issue_time_ranges(uuid,uuid,date,integer,text,text,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.issue_time_ranges(uuid,uuid,date,integer,text,text,jsonb) to authenticated;

-- Keep the original scope, exposing only approved/reviewable interval boundaries.
create or replace function public.workforce_adjustments(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  return (
    with visible as (
      select a.*,r.slots,s.mode,s.path,p.display_name,
        row_number() over (partition by (a.status='pending') order by a.decided_at desc,a.id) recency
      from app.workforce_scope(p_organization_id) s
      join app.workforce_time_state a on a.organization_id=p_organization_id and a.user_id=s.user_id
      left join app.workforce_ranges r on r.issue_id=a.id and r.organization_id=a.organization_id
      left join public.profiles p on p.id=s.user_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',v.id,'userId',v.user_id,'name',coalesce(v.display_name,'Member'),'workDate',v.work_date,
      'deltaMinutes',v.delta_minutes,'reason',v.reason,'status',v.status,
      'issuedBy',v.issued_name,'issuedAt',v.issued_at,'decidedBy',v.decided_name,'decidedAt',v.decided_at,
      'decisionReason',v.decision_reason,'direct',v.direct,
      'canDecide',v.status='pending' and v.mode='direct' and v.issued_by<>auth.uid()
        and v.path=v.reporting_path and not app.workforce_locked(p_organization_id,v.user_id,
          v.work_date-(extract(isodow from v.work_date)::integer-1))
    ) || case when v.slots is null then '{}'::jsonb else jsonb_build_object('ranges',app.hour_slots_json(v.slots)) end order by (v.status='pending') desc,coalesce(v.decided_at,v.issued_at) desc,v.id),'[]'::jsonb)
    from visible v where v.status='pending' or v.recency<=100
  );
end $$;

-- Mirror the effective bounds on the employee week. Keep physical break
-- evidence and the signed change separate so clients count it once. No
-- replay of a locked week from today's rules, roster or raw punches.
create or replace function public.workforce_week(p_organization_id uuid,p_period_start date)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if p_period_start is null or not isfinite(p_period_start) or extract(isodow from p_period_start)<>1 then
    raise exception 'Monday required' using errcode='22023';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'userId',s.user_id,'name',coalesce(p.display_name,'Member'),'team',team.name,'manager',boss.display_name,
      'depth',s.depth,'mode',case when s_locked then 'view' else s.mode end,
      'status',case when s_locked then 'locked' else coalesce(t.status,'draft') end,
      'days',(select jsonb_agg(jsonb_build_object(
        -- Clients add the signed delta once. Private validation uses the effective total.
        'date',d.work_date,
        'firstIn',case when amended.slots is null then d.first_in else lower(amended.slots) end,
        'lastOut',case when amended.slots is null then d.last_out else upper(amended.slots) end,
        'workedMinutes',d.worked_minutes-d.adjustment_minutes,
        'breakMinutes',d.break_minutes,'adjustmentMinutes',d.adjustment_minutes,'open',d.is_open
      ) order by d.work_date) from app.workforce_days(p_organization_id,s.user_id,p_period_start) d
        cross join lateral (
          select case when not d.is_open and exists (
            select from app.workforce_time_state r join app.workforce_ranges f
               on f.organization_id=r.organization_id and f.issue_id=r.id
            where r.organization_id=m.organization_id and r.user_id=m.user_id
              and r.work_date=d.work_date and r.status='approved'
          ) then case when s_locked then (
            select coalesce(range_agg(tstzrange((l->>'start')::timestamptz,(l->>'end')::timestamptz,'[)')),'{}')
            from app.accounting_locked_snapshot a cross join lateral jsonb_array_elements(a.reconciliation->'payLines') l
            where a.organization_id=m.organization_id and a.user_id=m.user_id and a.period_start=p_period_start
              and (l->>'workday')::date=d.work_date
          ) else app.corrected_slots(m.organization_id,m.user_id,d.work_date,o.time_zone,statement_timestamp(),false) end end slots
        ) amended
      )
    ) order by (s.depth=0) desc,p.display_name,s.user_id),'[]'::jsonb)
    from app.workforce_scope(p_organization_id) s
    join public.memberships m on m.organization_id=p_organization_id and m.user_id=s.user_id
    join public.organizations o on o.id=m.organization_id
    left join public.profiles p on p.id=s.user_id
    left join public.profiles boss on boss.id=s.path[2]
    left join lateral (
      select t.name from public.team_members tm join public.teams t on t.id=tm.team_id
      where tm.membership_id=m.id and tm.organization_id=m.organization_id order by t.id limit 1
    ) team on true
    left join public.timesheets t on t.organization_id=m.organization_id
      and t.user_id=s.user_id and t.period_start=p_period_start
    cross join lateral (select app.workforce_locked(m.organization_id,s.user_id,p_period_start) s_locked) guard
    where app.has_permission(p_organization_id,'timesheet.view',s.user_id)
  );
end $$;
revoke all on function public.workforce_week(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.workforce_week(uuid,date) to authenticated;
