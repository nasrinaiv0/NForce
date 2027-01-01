-- Current reporting links, not a stale team or department assignment, grant
-- supervisors and managers access to personal schedules, time and leave.
-- Keep basic directory, work assignment and genuine organization grants intact.
create function app.reporting_access(org uuid,person uuid,action text) returns boolean
language sql stable set search_path='' as $$
  select case
    when person is null or person=auth.uid() or action not in
      ('attendance.view','attendance.correct','schedule.view','schedule.manage',
       'timeoff.view','timeoff.approve','timesheet.view','timesheet.approve','people.view') then true
    when not exists(select from app.active_membership(org) m join public.membership_roles a on a.membership_id=m.id
      join public.roles r on r.id=a.role_id where r.organization_id is null and r.key in ('supervisor','manager')) then true
    when exists(select from app.active_membership(org) m join public.membership_roles a on a.membership_id=m.id
      join public.roles r on r.id=a.role_id join public.role_grants g on g.role_id=r.id
      where r.organization_id is null and g.permission=action and g.scope='organization') then true
    else exists(select from app.workforce_chain(org,person) c
      where auth.uid()=any(c.managers) or auth.uid()=any(c.supervisors)) end
$$;
revoke all on function app.reporting_access(uuid,uuid,text) from public,anon,authenticated,service_role;

create or replace function app.has_permission(p_org uuid,p_permission text,p_subject uuid default null)
returns boolean language sql stable security definer set search_path='' as $$
  with me as (select * from app.active_membership(p_org)),
       grants as (
         select g.scope from public.membership_roles mr join public.role_grants g on g.role_id=mr.role_id
         where mr.membership_id=(select id from me) and g.permission=p_permission
         union all
         select d.scope from public.delegations d
         where d.membership_id=(select id from me) and d.permission=p_permission
           and now()>=d.starts_at and now()<d.expires_at
         union all
         select 'organization'::public.access_scope from app.workspace_limits l
           where l.org=p_org and l.scope='employee' and l.target=auth.uid()::text and
             ((p_permission='crm.view' and l.sales in ('view','edit')) or
              (p_permission='crm.manage' and l.sales='edit'))
         union all
         select 'organization'::public.access_scope from app.member_profile(p_org,(select id from me)) p
           where (p_permission='crm.view' and p.sales in ('view','edit')) or (p_permission='crm.manage' and p.sales='edit')
       )
  select exists (select 1 from me)
    and app.reporting_access(p_org,p_subject,p_permission)
    and exists(select 1 from grants where scope>=app.relation_scope(p_org,p_subject))
    and case when p_permission in ('work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage')
      then not (p_permission=any(app.workspace_denials(p_org))) else true end
    and case when p_permission in ('work.create','work.assign','schedule.manage','people.manage','people.offboard','crm.manage',
        'people.view.sensitive','timeoff.request','crm.view','payroll.export')
      then app.profile_allowed(p_org,p_permission) else true end
$$;

-- An old approver assignment is evidence of history, not an ongoing right
-- to access the request once an employee transfers or a reviewer is removed.
create or replace function app.can_view_request(p_request uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select from public.approval_requests r
    where r.id=p_request and app.is_member(r.organization_id) and (
      r.requester_id=auth.uid()
      or app.has_permission(r.organization_id,app.request_view_permission(r.kind),r.requester_id)
      or (exists(select from public.approval_steps s where s.request_id=r.id and s.approver_id=auth.uid())
        and app.has_permission(r.organization_id,app.request_decide_permission(r.kind),r.requester_id))
    )
  )
$$;
