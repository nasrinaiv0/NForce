-- Read-only management projection. Do not expose compensation, document data,
-- leave reasons, personal contact information, private notes or HR identifiers.
create function public.my_team(p_organization_id uuid,p_period_start date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  zone text;
begin
  if not app.is_member(p_organization_id) then
    raise exception 'Membership required' using errcode='42501';
  end if;
  if p_period_start is null or not isfinite(p_period_start) or extract(isodow from p_period_start)<>1 then
    raise exception 'Invalid week' using errcode='22023';
  end if;
  if not exists(select from app.active_membership(p_organization_id) a
    join public.membership_roles mr on mr.membership_id=a.id
    join public.roles r on r.id=mr.role_id and r.organization_id is null
    where r.key in ('supervisor','manager','operations','executive','owner')) then return '[]'; end if;
  select time_zone into zone from public.organizations where id=p_organization_id;
  return (
    with recursive reports as (
      select a.id,0 as depth,array[a.id] seen from app.active_membership(p_organization_id) a
      union all
      select m.id,r.depth+1,r.seen||m.id from reports r
        join public.memberships m on m.reports_to=r.id and m.status='active'
          and m.organization_id=p_organization_id and not m.id=any(r.seen)
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'userId',m.user_id,'name',coalesce(p.display_name,'Member'),'title',coalesce(m.job_title,''),
      'manager',boss.display_name,'depth',r.depth,'department',dep.name,'team',team.name,
      'days',(select jsonb_agg(jsonb_build_object('date',d,'kind',k,
        'start',case when k='shift' then case when part='am' then ends-half else starts end end,
        'end',case when k='shift' then case when part='pm' then starts+half else ends end end) order by d)
        from generate_series(0,6) i cross join lateral (select p_period_start+i as d) dt
        left join lateral (
          select coalesce(q.payload->>'halfDay','full') part from public.approval_requests q
          where q.organization_id=p_organization_id and q.requester_id=m.user_id and q.status='approved'
            and q.kind in ('leave','day_off') and d::text between q.payload->>'start' and q.payload->>'end'
          order by q.created_at desc,q.id limit 1
        ) leave_part on true
        cross join lateral (select
          case when (i+1)=any(m.rest_days) then 'rest'
            when exists(select from public.holidays h where h.organization_id=p_organization_id and h.date=d and h.kind='regular') then 'holiday'
            when part='full' then 'leave' else 'shift' end k,
          (d+m.shift_start) at time zone zone as starts,
          (d+(m.shift_end<=m.shift_start)::int+m.shift_end) at time zone zone as ends) w
        cross join lateral (select (ends-starts-case when ends-starts>interval '1 hour' then interval '1 hour' else interval '0' end)/2 half) duration
      )
    ) order by p.display_name,m.user_id),'[]'::jsonb)
    from reports r join public.memberships m on m.id=r.id
    join public.memberships parent on parent.id=m.reports_to
    left join public.profiles boss on boss.id=parent.user_id
    left join public.profiles p on p.id=m.user_id
    left join public.departments dep on dep.id=m.department_id
    left join lateral (select t.name from public.team_members tm join public.teams t on t.id=tm.team_id
      where tm.membership_id=m.id order by tm.team_id limit 1) team on true
    where r.depth>0);
end $$;
revoke all on function public.my_team(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.my_team(uuid,date) to authenticated;
