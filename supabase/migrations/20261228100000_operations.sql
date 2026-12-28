-- All CRM writers, including the original move_deal RPC, advance this revision.
alter table public.crm_deals add column version integer not null default 1;
create function app.advance_deal_version() returns trigger language plpgsql set search_path='' as $$
begin
  new.version := old.version + 1;
  return new;
end $$;
revoke all on function app.advance_deal_version() from public,anon,authenticated,service_role;
create trigger advance_deal_version before update on public.crm_deals
  for each row execute function app.advance_deal_version();

create function public.save_crm_deal(p_organization_id uuid,p_id uuid,p_version integer,p_name text,
  p_account text,p_amount_minor bigint,p_close_date date,p_stage public.deal_stage,p_reason text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  d public.crm_deals;
  account uuid;
  org uuid := p_organization_id;
begin
  if not app.has_permission(org,'crm.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  if p_amount_minor is null or p_amount_minor not between 0 and 9007199254740991
    or p_stage is null or not coalesce(isfinite(p_close_date),false)
    or coalesce(length(btrim(p_account)),0) not between 1 and 200
    or coalesce(length(btrim(p_name)),0) not between 1 and 200
    or (p_stage='lost' and nullif(btrim(p_reason),'') is null) then
    raise exception 'Invalid deal or missing loss reason' using errcode='22023';
  end if;
  if p_id is not null then
    select * into d from public.crm_deals where organization_id=org and id=p_id for update;
    if not found or d.version is distinct from p_version then
      raise exception 'Deal changed. Reopen it before saving.' using errcode='P0001';
    end if;
    if d.stage in ('won','lost') then raise exception 'closed_deal' using errcode='P0001'; end if;
  end if;
  -- Reassign this opportunity only. Other deals keep their original account.
  perform pg_advisory_xact_lock(hashtextextended(org::text || lower(btrim(p_account)),0));
  select id into account from public.crm_accounts where organization_id=org and lower(btrim(name))=lower(btrim(p_account))
    order by (id=d.account_id) desc,id limit 1;
  if account is null then
    insert into public.crm_accounts(organization_id,name) values(org,btrim(p_account)) returning id into account;
  end if;
  if p_id is null then
    insert into public.crm_deals(organization_id,account_id,owner_id,name,amount_minor,close_date,stage,lost_reason)
      values(org,account,auth.uid(),btrim(p_name),p_amount_minor,p_close_date,p_stage,
        case when p_stage='lost' then btrim(p_reason) end) returning * into d;
  else
    update public.crm_deals set name=btrim(p_name),amount_minor=p_amount_minor,account_id=account,
      close_date=p_close_date,stage=p_stage,lost_reason=case when p_stage='lost' then btrim(p_reason) end
      where id=p_id and organization_id=org returning * into d;
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(org,auth.uid(),case when p_id is null then 'crm.deal_created' else 'crm.deal_updated' end,
      'crm_deal',d.id::text,jsonb_build_object('stage',d.stage,'version',d.version));
  return d.id;
end $$;

create function public.crm_deal_activity(p_organization_id uuid,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not app.has_permission(p_organization_id,'crm.view') then raise exception 'forbidden' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('at',occurred_at,'stage',data->>'stage',
    'action',split_part(action,'.',2)) order by occurred_at desc,id desc),'[]'::jsonb)
    from public.audit_events where organization_id=p_organization_id and entity='crm_deal' and entity_id=p_id::text
      and action in ('crm.deal_created','crm.deal_moved','crm.deal_updated'));
end $$;

create function public.save_future_holiday(p_organization_id uuid,p_date date,p_name text,p_kind public.holiday_kind,
  p_expected_name text,p_expected_kind public.holiday_kind)
returns void language plpgsql security definer set search_path='' as $$
declare
  org uuid := p_organization_id;
  monday date := date_trunc('week',p_date::timestamp)::date;
  prior public.holidays;
begin
  if not app.has_permission(org,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  if not coalesce(isfinite(p_date),false) or p_date <= (select (now() at time zone time_zone)::date from public.organizations where id=org)
     or coalesce(length(btrim(p_name)),0) not between 1 and 120 or p_kind is null then
    raise exception 'Choose a future date, name and holiday type' using errcode='22023';
  end if;
  perform app.accounting_tenant_lock(org);
  if exists(select 1 from public.payroll_periods where organization_id=org and period_start=monday)
    or exists(select 1 from public.timesheets where organization_id=org and period_start=monday and status<>'draft')
    or exists(select 1 from app.accounting_locked_snapshot where organization_id=org and period_start=monday) then
    raise exception 'Week is already in review or locked';
  end if;
  select * into prior from public.holidays where organization_id=org and date=p_date for update;
  if prior.name is distinct from p_expected_name or prior.kind is distinct from p_expected_kind then
    raise exception 'Calendar changed. Reopen the date before saving.';
  end if;
  if (coalesce(prior.kind='regular',false) <> (p_kind='regular')) and exists(
    select from public.approval_requests r where r.organization_id=org and r.kind='leave' and r.status in ('pending','approved')
      and p_date between (r.payload->>'start')::date and (r.payload->>'end')::date) then
    raise exception 'Reconcile leave on this date before changing the calendar';
  end if;
  insert into public.holidays(organization_id,date,name,kind) values(org,p_date,btrim(p_name),p_kind)
    on conflict(organization_id,date) do update set name=excluded.name,kind=excluded.kind;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(org,auth.uid(),'calendar.holiday_saved','holiday',p_date::text,
      jsonb_build_object('priorKind',prior.kind,'kind',p_kind,'priorName',prior.name,'name',btrim(p_name)));
end $$;

revoke all on function public.save_crm_deal(uuid,uuid,integer,text,text,bigint,date,public.deal_stage,text),
  public.crm_deal_activity(uuid,uuid),public.save_future_holiday(uuid,date,text,public.holiday_kind,text,public.holiday_kind)
  from public,anon,authenticated,service_role;
grant execute on function public.save_crm_deal(uuid,uuid,integer,text,text,bigint,date,public.deal_stage,text),
  public.crm_deal_activity(uuid,uuid),public.save_future_holiday(uuid,date,text,public.holiday_kind,text,public.holiday_kind)
  to authenticated;

-- Inbox sync creates at most one daily reminder for overdue work, even with concurrent clients.
alter table public.notifications add column reminder_date date;
create unique index notification_daily_reminder on public.notifications(organization_id,user_id,reminder_date)
  where reminder_date is not null;
alter function public.workforce_inbox(uuid) rename to read_workforce_inbox;
alter function public.read_workforce_inbox(uuid) set schema app;
revoke all on function app.read_workforce_inbox(uuid) from public,anon,authenticated,service_role;
create function public.workforce_inbox(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  org uuid := p_organization_id;
  today date;
  due integer;
begin
  if not app.is_member(org) then raise exception 'Membership required' using errcode='42501'; end if;
  select (now() at time zone time_zone)::date into today from public.organizations where id=org;
  if not exists(select 1 from public.notifications where organization_id=org and user_id=auth.uid() and reminder_date=today) then
    select count(*) into due from (
      select r.id from public.approval_steps s join public.approval_requests r on r.id=s.request_id
        where s.organization_id=org and r.organization_id=org and s.approver_id=auth.uid()
          and s.status='pending' and r.status='pending' and r.created_at<=now()-interval '24 hours'
          and app.has_permission(org,app.request_decide_permission(r.kind),r.requester_id)
      union all
      select a.id from app.workforce_time_state a cross join lateral app.workforce_chain(org,a.user_id) c
        where a.organization_id=org and a.status='pending' and a.issued_at<=now()-interval '24 hours'
          and auth.uid()=any(c.managers) and a.reporting_path=c.path
          and not app.workforce_locked(org,a.user_id,date_trunc('week',a.work_date::timestamp)::date)
    ) pending;
    if due>0 then
      insert into public.notifications(organization_id,user_id,kind,params,href,reminder_date)
        values(org,auth.uid(),'approval_needed',jsonb_build_object('count',due::text),'/more/approvals',today)
        on conflict do nothing;
    end if;
  end if;
  return app.read_workforce_inbox(org);
end $$;
revoke all on function public.workforce_inbox(uuid) from public,anon,authenticated,service_role;
grant execute on function public.workforce_inbox(uuid) to authenticated;
