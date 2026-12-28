-- Executives see aggregate time across the entire active workforce. No row
-- filters or employee keys can be supplied by the caller.
create function public.organization_time(p_organization_id uuid,p_weeks integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  today date;
begin
  if not app.has_permission(p_organization_id,'reports.organization') then
    raise exception 'Unauthorized' using errcode='42501';
  end if;
  if p_weeks is null or p_weeks not in (1,4,8) then
    raise exception 'Invalid range' using errcode='22023';
  end if;
  select (now() at time zone o.time_zone)::date into today from public.organizations o where o.id=p_organization_id;
  return (
    with weeks as (
      select today-(p_weeks*14) first_day,today-1 last_day
    ), days as materialized (
      select d.work_date,d.worked_minutes,d.is_open
      from weeks w cross join generate_series(0,p_weeks*2) n
      join public.memberships m on m.organization_id=p_organization_id and m.status='active'
      cross join lateral app.workforce_days(m.organization_id,m.user_id,
        w.first_day-extract(isodow from w.first_day)::int+1+n*7) d
      where d.work_date between w.first_day and w.last_day
    ), ranges as (
      select today-7*p_weeks*(n+1) a,today-1-7*p_weeks*n b from generate_series(0,1) n
    )
    select jsonb_agg(jsonb_build_object('start',a,'end',b,'people',s.people,'present',s.present,
      'minutes',t.minutes,'open',t.unclosed) order by a desc)
    from ranges cross join lateral (
      select coalesce(sum(headcount),0) people,coalesce(sum(present_person_days),0) present
      from public.report_attendance_summary(p_organization_id,a,b)
    ) s cross join lateral (
      select coalesce(sum(worked_minutes),0) minutes,count(*) filter(where is_open) unclosed
      from days where work_date between a and b
    ) t);
end $$;
revoke all on function public.organization_time(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.organization_time(uuid,integer) to authenticated;

-- The balance ledger must use the same roster as the preview. Reject
-- mismatched or stale client amounts at submission and on final approval.
create function app.validate_roster_leave() returns trigger language plpgsql security definer set search_path='' as $$
declare
  a date;
  b date;
  allowed boolean;
  expected numeric;
  limit_days integer;
  rest smallint[];
begin
  if new.kind<>'leave' or (tg_op='UPDATE' and new.status<>'approved') then return new; end if;
  a:=(new.payload->>'start')::date;
  b:=(new.payload->>'end')::date;
  select t.allow_half_days,t.max_consecutive_days,m.rest_days into allowed,limit_days,rest
    from public.leave_types t join public.memberships m on m.organization_id=t.organization_id
    where t.organization_id=new.organization_id and t.key=new.payload->>'leaveTypeId'
      and m.user_id=new.requester_id and m.status='active';
  if not found or a is null or b is null or not isfinite(a) or not isfinite(b) or b<a or b-a>=limit_days then
    raise exception 'Invalid leave range' using errcode='22023';
  end if;
  select count(*) into expected from generate_series(0,b-a) n
    where not extract(isodow from a+n)::int=any(rest)
      and not exists(select from public.holidays h where h.organization_id=new.organization_id and h.date=a+n and h.kind='regular');
  if new.payload?'halfDay' then
    if a<>b or not allowed or expected<>1 or coalesce(new.payload->>'halfDay','') not in ('am','pm') then
      raise exception 'Invalid half shift' using errcode='22023';
    end if;
    expected:=0.5;
  end if;
  if expected=0 or (new.payload->>'days')::numeric is distinct from expected then
    raise exception 'Leave days disagree with schedule' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function app.validate_roster_leave() from public,anon,authenticated,service_role;
create trigger validate_roster_leave before insert or update of status on public.approval_requests
 for each row execute function app.validate_roster_leave();
