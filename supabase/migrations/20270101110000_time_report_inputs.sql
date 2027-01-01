-- Attendance lists already read raw punches. Send only dates that need extra
-- evidence for the current reporting line, plus shared policy exceptions.
-- Both daily and aggregate reports must apply the same approved intervals.
create function public.report_time_inputs(
 p_organization_id uuid,p_actor uuid,p_from date,p_to date,p_user_id uuid default null
) returns table(organization_id uuid,actor_id uuid,user_id uuid,work_date date,zone text,sampled_at timestamptz,evidence jsonb)
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
 tenant uuid:=p_organization_id;
 tz text;
 cutoff timestamptz:=statement_timestamp();
begin
 if p_actor is null or p_actor is distinct from auth.uid() or not app.is_member(tenant)
    or not app.has_permission(tenant,'attendance.view',p_actor) then
    raise exception 'forbidden' using errcode='42501'; end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
    or p_from<'1900-01-01' or p_to>'9998-12-31' or p_to<p_from or p_to-p_from>120 then
    raise exception 'Invalid report range' using errcode='22023'; end if;
 select o.time_zone into strict tz from public.organizations o where o.id=tenant;
 return query
 with rules as materialized (
   select p_from+i d,app.hour_rule(tenant,p_from+i) r from generate_series(0,p_to-p_from) i
   where exists(select from app.hour_rules h where h.org=tenant and h.effective<=p_to)
 ), affected as materialized (
   select a.user_id u,a.work_date d from app.workforce_time_state a
    where a.organization_id=tenant and a.status in ('approved','pending') and a.work_date between p_from and p_to
     and (p_user_id is null or a.user_id=p_user_id)
   union
   select r.user_id,r.work_date from app.roster_planner_day r
    where r.organization_id=tenant and r.work_date between p_from and p_to and (p_user_id is null or r.user_id=p_user_id)
   union
   select f.user_id,f.work_date from app.accounting_roster_day f
    where f.organization_id=tenant and f.work_date between p_from and p_to and (p_user_id is null or f.user_id=p_user_id)
   union
   select s.user_id,s.period_start+i from app.accounting_locked_snapshot s cross join generate_series(0,6) i
    where s.organization_id=tenant and s.period_start between p_from-6 and p_to and s.period_start+i between p_from and p_to
     and (p_user_id is null or s.user_id=p_user_id)
 ), visible as materialized (
   select s.user_id u from app.workforce_scope(tenant,p_user_id) s
    join (select distinct a.u from affected a) active on active.u=s.user_id
    where app.has_permission(tenant,'attendance.view',s.user_id) and app.has_permission(tenant,'timesheet.view',s.user_id)
 ), scoped as (
   select a.u,a.d,coalesce(s.reconciliation->>'timezone',m.time_zone,tz) z
    from affected a join visible v using(u)
    left join app.accounting_period_manifest m on m.organization_id=tenant and m.sealed
       and m.period_start=date_trunc('week',a.d::timestamp)::date
    left join app.accounting_locked_snapshot s on s.organization_id=tenant and s.period_start=m.period_start and s.user_id=a.u
 )
 select tenant,p_actor,null::uuid,r.d,tz,cutoff,r.r from rules r where r.r<>app.default_hour_rule()
 union all
 select tenant,p_actor,t.u,t.d,t.z,cutoff,
   app.hour_day(tenant,t.u,t.d,t.z,cutoff)||'{"tags":[],"tagsKnown":false}'::jsonb
   from scoped t;
end $$;
revoke all on function public.report_time_inputs(uuid,uuid,date,date,uuid) from public,anon,authenticated,service_role;
grant execute on function public.report_time_inputs(uuid,uuid,date,date,uuid) to authenticated;
