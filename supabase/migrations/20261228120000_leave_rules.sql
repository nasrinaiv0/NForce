alter table public.leave_types add column version integer not null default 1;
create function public.save_leave_policy(p_organization_id uuid,p_key text,p_version integer,
  p_annual_days numeric,p_notice integer,p_max_days integer,p_half_days boolean)
returns void language plpgsql security definer set search_path='' as $$
declare
  org uuid:=p_organization_id;
  prior public.leave_types;
  updated public.leave_types;
begin
  if not app.has_permission(org,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(org);
  if not coalesce(p_annual_days between 0 and 366 and p_annual_days*2=trunc(p_annual_days*2)
      and p_notice between 0 and 366 and p_max_days between 1 and 366 and p_half_days is not null,false) then
    raise exception 'Check the day limits. Starting credit must use whole or half days.' using errcode='22023';
  end if;
  select * into prior from public.leave_types where organization_id=org and key=p_key for update;
  if not found or prior.version is distinct from p_version then raise exception 'Reopen the current policy before saving'; end if;
  if exists(select from public.approval_requests r where r.organization_id=org and r.status='pending'
    and r.kind='leave' and r.payload->>'leaveTypeId'=p_key and
       ((not p_half_days and r.payload?'halfDay') or (r.payload->>'end')::date-(r.payload->>'start')::date>=p_max_days)) then
    raise exception 'Resolve outstanding requests affected by this rule first';
  end if;
  -- The existing onboarding routine reads annual_days. Never rewrite ledger entries.
  update public.leave_types set version=version+1,annual_days=p_annual_days,min_notice_days=p_notice,
    max_consecutive_days=p_max_days,allow_half_days=p_half_days
    where organization_id=org and key=p_key returning * into updated;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(org,auth.uid(),'leave.policy_updated','leave_type',p_key,
      jsonb_build_object('name',prior.name,'prior',to_jsonb(prior),'updated',to_jsonb(updated)));
end $$;
revoke all on function public.save_leave_policy(uuid,text,integer,numeric,integer,integer,boolean) from public,anon,authenticated,service_role;
grant execute on function public.save_leave_policy(uuid,text,integer,numeric,integer,integer,boolean) to authenticated;

-- Check notice at submission only. An approver may review after the start date.
create function app.check_leave_notice() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from public.leave_types t join public.organizations o on o.id=t.organization_id
    where t.organization_id=new.organization_id and t.key=new.payload->>'leaveTypeId'
      and t.min_notice_days>0 and (new.payload->>'start')::date < (statement_timestamp() at time zone o.time_zone)::date + t.min_notice_days) then
    raise exception 'Insufficient leave notice' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function app.check_leave_notice() from public,anon,authenticated,service_role;
create trigger check_leave_notice before insert on public.approval_requests for each row
  when(new.kind='leave') execute function app.check_leave_notice();
