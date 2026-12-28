-- Only record routing and disposition. Private reasons, amounts and findings
-- stay behind the authorization checks at the destination.
create policy active_inbox on public.notifications as restrictive for select to authenticated
  using (app.is_member(organization_id));
create function public.workforce_inbox(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not app.is_member(p_organization_id) then
    raise exception 'Membership required' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'kind', kind, 'at', created_at, 'read', read_at is not null,
    'params', params, 'href', href) order by created_at desc,id),'[]'::jsonb)
    from public.notifications where organization_id=p_organization_id and user_id=auth.uid());
end
$$;
revoke all on function public.workforce_inbox(uuid) from public,anon,authenticated,service_role;
grant execute on function public.workforce_inbox(uuid) to authenticated;

create function app.notify_workforce() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  issue app.workforce_time_issue;
  outcome text := 'approved';
  recipients uuid[];
begin
  if tg_table_name='workforce_time_issue' then
    if not new.direct then
      insert into public.notifications(organization_id,user_id,kind,params,href)
        select new.organization_id,unnest(c.managers),'approval_needed','{"count":"1"}','/more/approvals'
        from app.workforce_chain(new.organization_id,new.user_id) c;
      return new;
    end if;
    recipients := array[new.user_id];
  elsif tg_table_name='workforce_time_decision' then
    select * into strict issue from app.workforce_time_issue where id=new.issue_id;
    recipients := array[issue.user_id,issue.issued_by];
    if not new.approved then outcome := 'returned'; end if;
  else
    insert into public.notifications(organization_id,user_id,kind,params,href)
      values(new.organization_id,new.user_id,'request_decided',
        jsonb_build_object('kind',case when tg_table_name='ph_payroll_audit' then 'audit' else 'release' end,
          'status','completed'),'/more/payroll-audits');
    return new;
  end if;
  insert into public.notifications(organization_id,user_id,kind,params,href)
    select new.organization_id,unnest(recipients),'request_decided',
      jsonb_build_object('kind','adjustment','status',outcome),'/more/timesheets';
  return new;
end
$$;
revoke all on function app.notify_workforce() from public,anon,authenticated,service_role;
create trigger notify_time_issue after insert on app.workforce_time_issue for each row execute function app.notify_workforce();
create trigger notify_time_decision after insert on app.workforce_time_decision for each row execute function app.notify_workforce();
create trigger notify_audit after insert on app.ph_payroll_audit for each row execute function app.notify_workforce();
create trigger notify_release after insert on app.ph_employee_payroll_release for each row execute function app.notify_workforce();
