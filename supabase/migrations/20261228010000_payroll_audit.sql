-- Review and publication of existing PH snapshots only. Nothing here opens
-- accounting_review_access, locks a period, posts a journal or issues payment.
-- Match JS String.trim regardless of the server's character classification locale.
create function app.payroll_audit_trim(value text) returns text
language sql immutable strict set search_path='' as $$
  select btrim(value,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
$$;
revoke all on function app.payroll_audit_trim(text) from public,anon,authenticated,service_role;

create table app.ph_payroll_audit (
  organization_id uuid not null,
  period_start date not null,
  user_id uuid not null,
  revision integer not null,
  audit_id uuid not null unique default gen_random_uuid(),
  finding text not null check (finding in ('verified','time_discrepancy','overtime_discrepancy','leave_discrepancy')),
  private_note text not null check (private_note=app.payroll_audit_trim(private_note) and char_length(private_note) between 8 and 500),
  completed_by uuid not null references auth.users(id) check (completed_by <> user_id),
  completed_at timestamptz not null default clock_timestamp(),
  primary key (organization_id,period_start,user_id,revision),
  foreign key (organization_id,period_start,user_id,revision) references app.ph_monetary_snapshot
);

-- A disqualified maker's request can be superseded, never edited. The current
-- request ID must accompany approval, even if the two requests share a revision.
create table app.ph_payroll_release_request (
  organization_id uuid not null,
  period_start date not null,
  user_id uuid not null,
  revision integer not null,
  ordinal bigint generated always as identity,
  request_id uuid not null unique default gen_random_uuid(),
  prepared_by uuid not null references auth.users(id) check (prepared_by <> user_id),
  requested_at timestamptz not null default clock_timestamp(),
  primary key (organization_id,period_start,user_id,revision,ordinal),
  foreign key (organization_id,period_start,user_id,revision) references app.ph_payroll_audit
);

alter table app.ph_payroll_audit enable row level security;
alter table app.ph_payroll_release_request enable row level security;
revoke all on app.ph_payroll_audit, app.ph_payroll_release_request from public,anon,authenticated,service_role;
revoke all on sequence app.ph_payroll_release_request_ordinal_seq from public,anon,authenticated,service_role;
create trigger payroll_audit_immutable before update or delete on app.ph_payroll_audit
  for each row execute function app.forbid_mutation();
create trigger payroll_request_immutable before update or delete on app.ph_payroll_release_request
  for each row execute function app.forbid_mutation();
create trigger payroll_audit_barrier before insert on app.ph_payroll_audit
  for each row execute function app.accounting_write_barrier();
create trigger payroll_request_barrier before insert on app.ph_payroll_release_request
  for each row execute function app.accounting_write_barrier();

-- Caller ID is an assertion about the current session, never a source of authority.
create function app.payroll_audit_scope(p_org uuid,p_actor uuid) returns text
language plpgsql set search_path='' as $$
declare
  payroll boolean;
  team boolean;
begin
  if p_org is null or p_actor is null or auth.uid() is distinct from p_actor then
    raise exception 'audit unavailable' using errcode='42501';
  end if;
  perform app.accounting_tenant_lock(p_org);
  if not exists (select 1 from app.accounting_review_access g where g.organization_id=p_org
    and g.enabled_at<=clock_timestamp() and g.expires_at>clock_timestamp()) then
    raise exception 'audit unavailable' using errcode='42501';
  end if;
  select bool_or(r.organization_id is null and r.key='payroll'),
         bool_or(r.organization_id is null and r.key in ('supervisor','manager'))
    into payroll,team
  from app.active_membership(p_org) m
  join public.membership_roles mr on mr.membership_id=m.id
  join public.roles r on r.id=mr.role_id and (r.organization_id is null or r.organization_id=p_org);
  if payroll is null then raise exception 'audit unavailable' using errcode='42501'; end if;
  if payroll and app.has_permission(p_org,'payroll.prepare') then return 'payroll'; end if;
  return case when team then 'team' else 'self' end;
end $$;

-- Verify *both* release participants, including the maker at approval time.
-- A delegation can supply a permission, never the required payroll role.
create function app.payroll_release_actor(p_org uuid,p_user uuid) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id and r.organization_id is null and r.key='payroll'
    where m.organization_id=p_org and m.user_id=p_user and m.status='active'
      and not exists (
        select 1 from (values ('payroll.prepare'),('timesheet.lock')) required(permission)
        where not exists (
          select 1 from public.membership_roles a join public.role_grants g on g.role_id=a.role_id
          where a.membership_id=m.id and g.permission=required.permission and g.scope='organization'
          union all
          select 1 from public.delegations d where d.organization_id=p_org and d.membership_id=m.id
            and d.permission=required.permission and d.scope='organization'
            and d.starts_at<=clock_timestamp() and d.expires_at>clock_timestamp()
        )
      )
  )
$$;

-- Reconcile every covered weekly lock before counting its in-period lines.
-- Cutoffs may start midweek. Paid leave and salary lines are not work time.
create function app.payroll_audit_time(p_org uuid,p_user uuid,p_start date,p_end date)
returns table (worked_seconds numeric,overtime_seconds numeric)
language plpgsql stable rows 1 set search_path='' as $$
declare
  first_week date := p_start - (extract(isodow from p_start)::int - 1);
begin
  return query
    select sum(lines.worked),sum(lines.ot)
    from app.accounting_locked_snapshot s
    join app.accounting_period_manifest f using (organization_id,period_start)
    join public.payroll_periods p using (organization_id,period_start)
    join app.accounting_submission sub using (organization_id,period_start,user_id)
    join public.timesheets t on t.id=sub.sheet_id and t.status='locked'
      and (t.organization_id,t.period_start,t.user_id)=(s.organization_id,s.period_start,s.user_id)
    cross join lateral (
      select coalesce(sum(seconds) filter (where workday between p_start and p_end),0) worked,
        coalesce(sum(seconds) filter (where workday between p_start and p_end and is_ot),0) ot,
        coalesce(sum(seconds),0) week_worked, coalesce(sum(seconds) filter (where is_ot),0) week_ot,
        count(*) filter (where (workday between s.period_start and s.period_start+6
          and code ~ '^(REG|RD|SH|SH_RD|RH|RH_RD|DH|DH_RD)(_OT)?(_ND)?$'
          and seconds>0 and seconds<=86400 and seconds=round(seconds,6)) is not true) invalid
      from (
        select (l->>'workday')::date workday, l->>'code' code,
          (l->>'code') ~ '(^|_)OT(_|$)' is_ot, (l->>'seconds')::numeric seconds
        from jsonb_array_elements(s.reconciliation->'payLines') l
      ) segments
    ) lines
    where s.organization_id=p_org and s.user_id=p_user and s.period_start between first_week and p_end
      and f.sealed and sub.reconciliation=s.reconciliation
      and s.reconciliation->>'classificationVersion'='4'
      and (s.reconciliation->>'exactOvertimeReviewSeconds')::numeric=0
      and coalesce((s.reconciliation->>'unapprovedOvertime')::int,0)=0
      and jsonb_typeof(s.reconciliation->'payLines')='array' and lines.invalid=0
      and (s.reconciliation->>'workedSeconds')::numeric=lines.week_worked
      and (s.reconciliation->>'overtimeSeconds')::numeric=lines.week_ot
    having count(*)=(p_end-first_week)/7+1 and sum(lines.worked)<=(p_end-p_start+1)*86400;
exception when data_exception then
  -- Corrupt or incomplete evidence cannot become a reviewable record.
  return;
end $$;

-- The posting path verifies each journal at insertion. Match its exact key,
-- approved source and effective revision. No caller-supplied payroll figures.
create view app.payroll_audit_records with (security_invoker=true) as
select m.organization_id,m.period_start,m.user_id,m.revision,m.pay_date,
  m.gross,m.employee_contributions,m.employer_contributions,m.withholding,m.net,m.taxable,m.exempt,
  h.worked_seconds,h.overtime_seconds,
  a.finding,a.completed_at,a.completed_by,a.private_note,
  r.released_at,r.reviewed_by,r.evidence_reference,
  q.request_id,q.prepared_by
from app.ph_effective_monetary m
join public.memberships employee on employee.organization_id=m.organization_id and employee.user_id=m.user_id
  and employee.status='active'
join app.ph_payroll_journal j on (j.organization_id,j.period_start,j.user_id,j.revision)=(m.organization_id,m.period_start,m.user_id,m.revision)
join app.ph_payroll_attestation att on att.organization_id=m.organization_id and att.user_id=m.user_id
  and att.scope_date=m.period_start and att.id::text=m.evidence->>'attestation'
  and att.kind=case when m.frequency='weekly' then case m.revision when 1 then 'week' else 'weekly_replay' end
                    else case m.revision when 1 then 'period' else 'replay' end end
join app.ph_payroll_attestation_decision d on d.attestation_id=att.id and d.checker not in (att.maker,m.user_id)
cross join lateral app.payroll_audit_time(m.organization_id,m.user_id,m.period_start,m.pay_date) h
left join app.ph_payroll_audit a
  on (a.organization_id,a.period_start,a.user_id,a.revision)=(m.organization_id,m.period_start,m.user_id,m.revision)
left join app.ph_employee_payroll_release r
  on (r.organization_id,r.period_start,r.user_id,r.revision)=(m.organization_id,m.period_start,m.user_id,m.revision)
left join lateral (
  select req.request_id,req.prepared_by from app.ph_payroll_release_request req
  where (req.organization_id,req.period_start,req.user_id,req.revision)=(m.organization_id,m.period_start,m.user_id,m.revision)
  order by req.ordinal desc limit 1
) q on true
where m.period_start>=date '2026-01-01' and m.pay_date<=date '2026-11-24'
  and j.debit_total=m.gross+m.employer_contributions and j.credit_total=j.debit_total
  and exists (select 1 from public.membership_roles mr where mr.membership_id=employee.id)
  and not exists (select 1 from app.accounting_adjustment_proposal x where x.organization_id=m.organization_id
    and x.user_id=m.user_id and x.period_start between m.period_start-6 and m.pay_date);

revoke all on app.payroll_audit_records from public,anon,authenticated,service_role;
revoke all on function app.payroll_audit_scope(uuid,uuid),app.payroll_release_actor(uuid,uuid),
  app.payroll_audit_time(uuid,uuid,date,date) from public,anon,authenticated,service_role;

create function public.payroll_audits(
  p_organization_id uuid,p_actor_id uuid,p_period_start date default null,
  p_cursor_period date default null,p_cursor_user uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  access_mode text := app.payroll_audit_scope(p_organization_id,p_actor_id);
  can_release boolean := access_mode='payroll' and app.payroll_release_actor(p_organization_id,p_actor_id);
  entry record;
  item jsonb;
  personal jsonb;
  pending boolean;
  result jsonb := '[]';
  next_page jsonb;
begin
  if (p_cursor_period is null)<>(p_cursor_user is null)
    or (p_period_start is not null and p_cursor_period<>p_period_start) then
    raise exception 'invalid payroll cursor' using errcode='22023';
  end if;
  for entry in
    with recursive reports(id,user_id) as (
      select m.id,m.user_id from app.active_membership(p_organization_id) m where access_mode='team'
      union
      select m.id,m.user_id from reports boss join public.memberships m on m.reports_to=boss.id
      where m.organization_id=p_organization_id and m.status='active'
    )
    select a.*,coalesce(nullif(app.payroll_audit_trim(p.display_name),''),'Member') as name
    from app.payroll_audit_records a left join public.profiles p on p.id=a.user_id
    where a.organization_id=p_organization_id and (p_period_start is null or a.period_start=p_period_start)
      and (p_cursor_period is null or a.period_start<p_cursor_period
        or (a.period_start=p_cursor_period and a.user_id>p_cursor_user))
      and (
        (access_mode='payroll' and a.user_id<>p_actor_id)
        or (a.completed_at is not null and (a.user_id=p_actor_id
          or (a.user_id in (select user_id from reports)
            and app.has_permission(p_organization_id,'timesheet.view',a.user_id))))
      )
    order by a.period_start desc,a.user_id limit 101
  loop
    if jsonb_array_length(result)=100 then
      next_page:=jsonb_build_object('periodStart',item->'periodStart','userId',item->'userId');
      exit;
    end if;
    -- Exact allowlist for reports. No release state, free text, money, pay
    -- codes, rates, evidence, decision maker IDs or actions in the team branch.
    item:=jsonb_build_object(
      'scope',case when entry.user_id=p_actor_id then 'self' else access_mode end,
      'userId',entry.user_id,'name',entry.name,'periodStart',entry.period_start,'periodEnd',entry.pay_date,
      'revision',entry.revision,'workedSeconds',trim_scale(entry.worked_seconds)::text,
      'overtimeSeconds',trim_scale(entry.overtime_seconds)::text,
      'finding',entry.finding,'completedAt',entry.completed_at
    );
    if entry.user_id=p_actor_id then
      if entry.released_at is not null then
        -- Reuse all existing personal-release checks, including contributions.
        personal:=public.payroll_self_snapshot(p_organization_id,entry.period_start);
        if (personal->>'revision')::int is distinct from entry.revision then
          raise exception 'audit unavailable' using errcode='42501';
        end if;
        item:=item||jsonb_build_object('releasedAt',entry.released_at,'amounts',jsonb_build_object(
          'grossCents',personal->'grossCents','employeeContributionCents',personal->'employeeContributionCents',
          'withholdingCents',personal->'withholdingCents','netCents',personal->'netCents'));
      end if;
    elsif access_mode='payroll' then
      pending:=entry.released_at is null and entry.request_id is not null
        and app.payroll_release_actor(p_organization_id,entry.prepared_by);
      item:=item||jsonb_build_object(
        'privateNote',entry.private_note,
        'releaseStatus',case when entry.released_at is not null then 'released'
                             when pending then 'pending' else 'unreleased' end,
        'requestId',case when pending then entry.request_id end,
        'canFinish',entry.completed_at is null,
        'canRequestRelease',can_release and entry.finding is not distinct from 'verified'
          and entry.released_at is null and not pending,
        'canApproveRelease',can_release and pending and entry.prepared_by<>p_actor_id,
        'amounts',jsonb_build_object(
          'grossCents',(entry.gross*100)::numeric(30,0)::text,
          'employeeContributionCents',(entry.employee_contributions*100)::numeric(30,0)::text,
          'withholdingCents',(entry.withholding*100)::numeric(30,0)::text,
          'netCents',(entry.net*100)::numeric(30,0)::text,
          'employerContributionCents',(entry.employer_contributions*100)::numeric(30,0)::text,
          'employerCostCents',((entry.gross+entry.employer_contributions)*100)::numeric(30,0)::text,
          'taxableCents',(entry.taxable*100)::numeric(30,0)::text,
          'exemptCents',(entry.exempt*100)::numeric(30,0)::text
        )
      );
    end if;
    result:=result||jsonb_build_array(item);
  end loop;
  return jsonb_build_object('organizationId',p_organization_id,'actorId',p_actor_id,'scope',access_mode,
    'periodStart',p_period_start,'rows',result,'next',next_page);
end $$;
revoke all on function public.payroll_audits(uuid,uuid,date,date,uuid) from public,anon,authenticated,service_role;
grant execute on function public.payroll_audits(uuid,uuid,date,date,uuid) to authenticated;

-- Check authority, the active employee and the exact effective revision again
-- inside the same serialized transaction as each write.
create function app.payroll_audit_target(
  p_org uuid,p_actor uuid,p_start date,p_user uuid,p_revision integer,p_release boolean
) returns app.payroll_audit_records language plpgsql set search_path='' as $$
declare
  target app.payroll_audit_records;
begin
  if app.payroll_audit_scope(p_org,p_actor)<>'payroll' or p_user is null or p_user=p_actor then
    raise exception 'audit unavailable' using errcode='42501';
  end if;
  if p_release and (not app.has_permission(p_org,'timesheet.lock') or not app.payroll_release_actor(p_org,p_actor)) then
    raise exception 'release unavailable' using errcode='42501';
  end if;
  select a.* into target from app.payroll_audit_records a
    where (a.organization_id,a.period_start,a.user_id,a.revision)=(p_org,p_start,p_user,p_revision);
  if not found or (p_release and target.finding is distinct from 'verified') then
    raise exception 'record unavailable' using errcode='22023';
  end if;
  return target;
end $$;
revoke all on function app.payroll_audit_target(uuid,uuid,date,uuid,integer,boolean)
  from public,anon,authenticated,service_role;

create function public.payroll_audit_finish(
  p_organization_id uuid,p_actor_id uuid,p_period_start date,p_user_id uuid,p_revision integer,
  p_finding text,p_private_note text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target app.payroll_audit_records;
  note text;
  audit uuid;
begin
  target:=app.payroll_audit_target(p_organization_id,p_actor_id,p_period_start,p_user_id,p_revision,false);
  note:=app.payroll_audit_trim(p_private_note);
  if p_finding is null or p_finding not in ('verified','time_discrepancy','overtime_discrepancy','leave_discrepancy')
    or note is null or char_length(note) not between 8 and 500 then
    raise exception 'invalid finding or note' using errcode='22023';
  end if;
  if target.completed_at is null then
    insert into app.ph_payroll_audit(organization_id,period_start,user_id,revision,finding,private_note,completed_by)
      values(p_organization_id,p_period_start,p_user_id,p_revision,p_finding,note,p_actor_id)
      returning audit_id into audit;
    insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
      values(p_organization_id,p_actor_id,'payroll.audit_completed','payroll_audit',audit::text);
  elsif (target.completed_by,target.finding,target.private_note) is distinct from (p_actor_id,p_finding,note) then
    raise exception 'review already completed' using errcode='23505';
  end if;
  return jsonb_build_object('organizationId',p_organization_id,'actorId',p_actor_id,'periodStart',p_period_start,
    'userId',p_user_id,'revision',p_revision,'status','completed');
end $$;
revoke all on function public.payroll_audit_finish(uuid,uuid,date,uuid,integer,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.payroll_audit_finish(uuid,uuid,date,uuid,integer,text,text) to authenticated;

create function public.payroll_release_request(
  p_organization_id uuid,p_actor_id uuid,p_period_start date,p_user_id uuid,p_revision integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target app.payroll_audit_records;
  request uuid;
begin
  target:=app.payroll_audit_target(p_organization_id,p_actor_id,p_period_start,p_user_id,p_revision,true);
  if target.released_at is not null then raise exception 'already released' using errcode='23505'; end if;
  if target.request_id is null or not app.payroll_release_actor(p_organization_id,target.prepared_by) then
    insert into app.ph_payroll_release_request(organization_id,period_start,user_id,revision,prepared_by)
      values(p_organization_id,p_period_start,p_user_id,p_revision,p_actor_id)
      returning request_id into request;
    insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
      values(p_organization_id,p_actor_id,'payroll.release_requested','payroll_release_request',request::text);
  elsif target.prepared_by=p_actor_id then
    request:=target.request_id;
  else
    raise exception 'release already requested' using errcode='23505';
  end if;
  return jsonb_build_object('organizationId',p_organization_id,'actorId',p_actor_id,'periodStart',p_period_start,
    'userId',p_user_id,'revision',p_revision,'requestId',request,'status','pending');
end $$;

create function public.payroll_release_approve(
  p_organization_id uuid,p_actor_id uuid,p_period_start date,p_user_id uuid,p_revision integer,p_request_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target app.payroll_audit_records;
  evidence text := 'payroll-audit/'||p_request_id::text;
begin
  target:=app.payroll_audit_target(p_organization_id,p_actor_id,p_period_start,p_user_id,p_revision,true);
  if p_request_id is null or target.request_id is distinct from p_request_id then
    raise exception 'request unavailable' using errcode='22023';
  end if;
  if target.prepared_by=p_actor_id or not app.payroll_release_actor(p_organization_id,target.prepared_by) then
    raise exception 'independent active preparer required' using errcode='42501';
  end if;
  if target.released_at is null then
    insert into app.ph_employee_payroll_release(
      organization_id,period_start,user_id,revision,prepared_by,reviewed_by,evidence_reference
    ) values(p_organization_id,p_period_start,p_user_id,p_revision,target.prepared_by,p_actor_id,evidence);
    insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
      values(p_organization_id,p_actor_id,'payroll.release_approved','payroll_release_request',p_request_id::text);
  elsif (target.reviewed_by,target.evidence_reference) is distinct from (p_actor_id,evidence) then
    raise exception 'already released' using errcode='23505';
  end if;
  return jsonb_build_object('organizationId',p_organization_id,'actorId',p_actor_id,'periodStart',p_period_start,
    'userId',p_user_id,'revision',p_revision,'requestId',p_request_id,'status','released');
end $$;

revoke all on function public.payroll_release_request(uuid,uuid,date,uuid,integer),
  public.payroll_release_approve(uuid,uuid,date,uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.payroll_release_request(uuid,uuid,date,uuid,integer),
  public.payroll_release_approve(uuid,uuid,date,uuid,integer,uuid) to authenticated;
