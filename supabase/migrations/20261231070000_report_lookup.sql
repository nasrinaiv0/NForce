-- Pending. Bounded directory search for the same active reporting tree as My team.
create function app.active_reports(tenant uuid)
returns table(membership_id uuid,employee_id uuid,depth int)
language sql stable set search_path='' as $$
 with recursive team as (
   select a.id,a.user_id,0 tier,array[a.id] seen
   from app.active_membership(tenant) a
   where exists(select from public.membership_roles mr join public.roles r on r.id=mr.role_id and r.organization_id is null
    where mr.membership_id=a.id and r.key in ('supervisor','manager','operations','executive','owner'))
   union all
   select m.id,m.user_id,t.tier+1,t.seen||m.id from team t join public.memberships m
     on m.reports_to=t.id and m.organization_id=tenant and m.status='active' and not m.id=any(t.seen)
 ) select id,user_id,tier from team where tier>0
$$;
create function public.find_reports(p_organization_id uuid,p_actor uuid,p_query text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; needle text:=lower(btrim(p_query));
begin
 if p_actor is distinct from auth.uid() or auth.uid() is null or not app.is_member(tenant)
   then raise exception 'forbidden' using errcode='42501'; end if;
 if needle is null or length(needle) not between 2 and 64 then raise exception 'Enter 2 to 64 characters' using errcode='22023'; end if;
 return (
  with candidates as (
   select t.employee_id,p.display_name label,m.job_title title,d.name department,tm.name team
   from app.active_reports(tenant) t
   join public.memberships m on m.id=t.membership_id and m.organization_id=tenant
   join public.profiles p on p.id=t.employee_id
   left join public.departments d on d.id=m.department_id and d.organization_id=tenant
   left join lateral (
    select b.name from public.team_members a join public.teams b on b.organization_id=tenant and b.id=a.team_id
    where a.membership_id=m.id and a.organization_id=tenant order by a.team_id limit 1
   ) tm on true
  ), matches as (
   select c.*,case when lower(label)=needle then 0 when starts_with(lower(label),needle) then 1 else 2 end rank
   from candidates c where strpos(lower(concat_ws(' ',label,title,department,team)),needle)>0
   order by rank,label,employee_id limit 12
  )
  select coalesce(jsonb_agg(jsonb_build_object('userId',employee_id,'name',label,'title',title,'team',team,'department',department)
    order by rank,label,employee_id),'[]') from matches);
end $$;
revoke all on function app.active_reports(uuid),public.find_reports(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.find_reports(uuid,uuid,text) to authenticated;

-- Display the same effective schedule to all authorized reporting levels.
-- Return only working bounds and day type, never leave reasons or payroll.
create or replace function public.my_team(p_organization_id uuid,p_period_start date) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare tenant uuid:=p_organization_id;
begin
 if not app.is_member(tenant) then raise exception 'Membership required' using errcode='42501'; end if;
 if p_period_start is null or p_period_start not between '1900-01-01'::date and '9998-12-31'::date
     or extract(isodow from p_period_start)<>1 then raise exception 'Invalid week' using errcode='22023'; end if;
 return (
   select coalesce(jsonb_agg(jsonb_build_object(
     'userId',m.user_id,'name',coalesce(p.display_name,'Member'),'title',coalesce(m.job_title,''),
     'manager',boss.display_name,'depth',r.depth,'department',dep.name,'team',team.name,
     'days',(select jsonb_agg(jsonb_build_object('date',s.work_date,
       'kind',case s.kind when 'partial' then 'shift' when 'off' then 'rest' else s.kind end,
       'start',s.begins,'end',s.finishes) order by s.work_date)
       from app.roster_planned_shifts(tenant,r.employee_id,p_period_start,p_period_start+6) s)
   ) order by p.display_name,m.user_id),'[]'::jsonb)
   from app.active_reports(tenant) r join public.memberships m on m.id=r.membership_id and m.organization_id=tenant
   join public.memberships parent on parent.id=m.reports_to and parent.organization_id=tenant
   left join public.profiles boss on boss.id=parent.user_id
   left join public.profiles p on p.id=m.user_id
   left join public.departments dep on dep.id=m.department_id and dep.organization_id=tenant
   left join lateral (select t.name from public.team_members tm join public.teams t on t.id=tm.team_id and t.organization_id=tenant
     where tm.membership_id=m.id and tm.organization_id=tenant order by tm.team_id limit 1) team on true
 );
end $$;
