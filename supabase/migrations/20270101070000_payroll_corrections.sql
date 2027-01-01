-- Pending, isolated acceptance only. These records document a proposed gross
-- difference and the review of workpapers. They never authorize a release,
-- rewrite a posting or dispute, confirm a payment, or generate a filing.
-- A private operator must scope each posted revision separately. Starts empty.
create table app.payroll_correction_access (
  organization_id uuid not null, user_id uuid not null, period_start date not null, revision int not null,
  verified_by uuid not null references auth.users check (verified_by <> user_id),
  verified_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  evidence text not null check (length(btrim(evidence)) >= 8 and length(evidence) <= 250),
  reported_paid boolean not null, reported_filed boolean not null,
  primary key (organization_id,period_start,user_id,revision),
  foreign key (organization_id,period_start,user_id,revision) references app.ph_monetary_snapshot,
  check (expires_at > verified_at and expires_at <= verified_at + interval '7 days')
);

create table app.payroll_correction_case (
  organization_id uuid not null, user_id uuid not null,
  id uuid not null default gen_random_uuid(),
  reason text not null check (reason in ('regular','retroactive','filing')),
  filing text not null check (filing in ('review','bir','sss','philhealth','pagibig','2316','multiple')),
  maker uuid not null check (maker <> user_id),
  primary key (organization_id,user_id,id),
  foreign key (organization_id,user_id) references public.memberships(organization_id,user_id),
  foreign key (organization_id,maker) references public.memberships(organization_id,user_id),
  check (reason <> 'filing' or filing <> 'review')
);
create table app.payroll_correction_item (
  organization_id uuid not null, user_id uuid not null, case_id uuid not null,
  position int not null check (position between 1 and 20),
  period_start date not null, revision int not null, item_index int not null check (item_index between 0 and 9999),
  delta_cents bigint not null check (delta_cents between -100000000000 and 100000000000),
  source jsonb not null, -- immutable, allow-listed payslip line and impact flags
  verified_by uuid not null, verified_at timestamptz not null, evidence text not null,
  primary key (organization_id,user_id,period_start,revision,item_index),
  unique (organization_id,user_id,case_id,position),
  foreign key (organization_id,user_id,case_id) references app.payroll_correction_case,
  foreign key (organization_id,period_start,user_id,revision) references app.ph_monetary_snapshot
);
-- Version is both a compare-and-append guard and the authoritative order. Sensitive
-- evidence lives here only, never in the general activity feed.
create table app.payroll_correction_event (
  organization_id uuid not null, user_id uuid not null, case_id uuid not null,
  version int not null check (version between 1 and 42),
  operation text not null check (operation in ('open','approve','decline','handoff','return','reconcile')),
  actor uuid not null check (actor <> user_id),
  reference text not null check (reference ~ '^[A-Za-z][A-Za-z0-9_-]{7,63}$'),
  recorded_at timestamptz not null default clock_timestamp(),
  receipt uuid not null, handoff jsonb,
  primary key (organization_id,user_id,case_id,version),
  unique (organization_id,actor,receipt),
  foreign key (organization_id,user_id,case_id) references app.payroll_correction_case,
  foreign key (organization_id,actor) references public.memberships(organization_id,user_id),
  check ((operation='open') = (version=1)),
  check ((operation='handoff') = (handoff is not null))
);
do $$
declare t text;
begin
  foreach t in array array['payroll_correction_access','payroll_correction_case','payroll_correction_item','payroll_correction_event'] loop
    execute format('alter table app.%I enable row level security',t);
    execute format('revoke all on app.%I from public,anon,authenticated,service_role',t);
    execute format('create trigger correction_barrier before insert or update or delete on app.%I
      for each row execute function app.accounting_write_barrier()',t);
    if t <> 'payroll_correction_access' then
      execute format('create trigger retain_correction before update or delete on app.%I
        for each row execute function app.forbid_mutation()',t);
    end if;
  end loop;
end $$;

-- Takes the existing tenant transaction lock before checking current membership,
-- fixed payroll role, organization grants and the accounting review window.
create function app.correction_gate(tenant uuid, viewer uuid) returns void
language plpgsql set search_path='' as $$
begin
  if app.payroll_audit_scope(tenant,viewer) is distinct from 'payroll' then
    raise exception 'Correction unavailable' using errcode='42501';
  end if;
  perform app.check_posting_access(tenant);
end $$;

-- Keep earlier and reported-paid records available under explicit access.
-- A release is not a payment receipt and a month report is not a filing.
create view app.correction_windows with (security_invoker=true) as
select g.organization_id,g.user_id,g.period_start,g.revision,g.verified_by,g.verified_at,g.evidence,
  m.pay_date,coalesce(m.evidence->'earnings',m.evidence->'lines') lines,
  g.reported_paid,g.reported_filed,
  exists (select from app.ph_monetary_snapshot x where x.organization_id=g.organization_id
    and x.user_id=g.user_id and x.period_start>g.period_start) later,
  exists (select from app.ph_month_report x where x.organization_id=g.organization_id
    and x.month_start=date_trunc('month',m.pay_date)::date) month_report,
  exists (select from app.ph_annual_settlement x where x.organization_id=g.organization_id
    and x.user_id=g.user_id and x.tax_year=extract(year from m.pay_date)) settled,
  exists (select from app.ph_employee_payroll_release x where
    (x.organization_id,x.period_start,x.user_id,x.revision)=(g.organization_id,g.period_start,g.user_id,g.revision)) released
from app.payroll_correction_access g
join app.ph_effective_monetary m using (organization_id,period_start,user_id,revision)
join app.ph_payroll_journal j using (organization_id,period_start,user_id,revision)
join app.ph_payroll_attestation a on a.organization_id=m.organization_id and a.user_id=m.user_id
  and a.scope_date=m.period_start and a.id::text=m.evidence->>'attestation'
  and a.kind=case when m.frequency='weekly' then case m.revision when 1 then 'week' else 'weekly_replay' end
    else case m.revision when 1 then 'period' else 'replay' end end
join app.ph_payroll_attestation_decision d on d.attestation_id=a.id and d.checker not in (a.maker,m.user_id)
where g.verified_at<=clock_timestamp() and g.expires_at>clock_timestamp()
  and auth.uid() not in (g.user_id,g.verified_by)
  and m.period_start>=date '2026-01-01' and m.pay_date<=date '2026-11-24'
  and j.debit_total=j.credit_total and j.debit_total=m.gross+m.employer_contributions
  and not app.ph_unresolved_reversal(m.organization_id,m.user_id);

-- Use the exact zero-based payslip item ordinal. Some regular lines only have a
-- period total. Never derive an amount from rates, prorate it, or expose raw JSON.
create view app.correction_lines with (security_invoker=true) as
select w.organization_id,w.user_id,w.period_start,w.revision,(l.n-1)::int item_index,
  w.verified_by,w.verified_at,w.evidence,
  jsonb_build_object('period',w.period_start,'revision',w.revision,'itemIndex',l.n-1,
    'code',case when k.code ~ '^(REG|RD|SH|SH_RD|RH|RH_RD|DH|DH_RD)(_OT)?(_ND)?$'
      or k.code in ('guaranteed_salary','paid_leave','paid_regular_holiday','monthly_covered','unpaid_nonwork',
        'maternity_covered','commission','taxable_allowance','other_taxable','benefit')
      then k.code else 'other_recorded' end,
    'day',coalesce(l.line->>'workday',l.line->>'date')::date,'payDate',w.pay_date,
    'paid',w.reported_paid,'filed',w.reported_filed,'later',w.later,'monthReport',w.month_report,
    'settled',w.settled,'released',w.released,
    'dispute',exists (select from app.ph_dispute_proposal p join app.ph_dispute_decision d
        using (organization_id,period_start,user_id,revision,item_index)
      where (p.organization_id,p.user_id,p.period_start,p.revision,p.item_index)
        =(w.organization_id,w.user_id,w.period_start,w.revision,l.n-1)
        and p.outcome='correction_required' and d.decision='approved')) source
from app.correction_windows w
cross join lateral jsonb_array_elements(w.lines) with ordinality l(line,n)
cross join lateral (select coalesce(l.line->>'code',l.line->>'kind',
  case when l.line?'benefitEvent' then 'benefit' end) code) k
where l.n<=10000;
revoke all on app.correction_windows,app.correction_lines from public,anon,authenticated,service_role;

-- Fail closed for the entire case if any constituent period leaves scope.
-- Changing the review context or losing a participant's authority holds it.
create function app.correction_case_review(tenant uuid,employee uuid,target uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  c app.payroll_correction_case;
  items jsonb;
  expected jsonb;
  history jsonb;
  last_event jsonb;
  eligible boolean;
  next_action text;
begin
  select * into c from app.payroll_correction_case where organization_id=tenant and user_id=employee and id=target;
  if not found then return null; end if;
  select jsonb_agg(i.source||jsonb_build_object('deltaCents',i.delta_cents) order by i.position),
    jsonb_agg(i.delta_cents order by i.position),bool_and(l.source=i.source)
  into items,expected,eligible
  from app.payroll_correction_item i
  left join app.correction_lines l using(organization_id,user_id,period_start,revision,item_index)
  where i.organization_id=tenant and i.user_id=employee and i.case_id=target
  having count(*)>0 and count(l.source)=count(*);
  if items is null then return null; end if;

  select jsonb_agg(jsonb_build_object('version',e.version,'operation',e.operation,'actor',e.actor,
      'reference',e.reference,'at',e.recorded_at,'handoff',e.handoff) order by e.version),
    eligible and bool_and(app.payroll_release_actor(tenant,e.actor))
  into history,eligible
  from app.payroll_correction_event e
  where e.organization_id=tenant and e.user_id=employee and e.case_id=target;
  last_event:=history->-1;
  if eligible and jsonb_array_length(history)<42 then
    if auth.uid()=c.maker and last_event->>'operation' in ('approve','return') then
      next_action:='handoff';
    elsif auth.uid()<>c.maker and last_event->>'operation'='open' then
      next_action:='approve'; -- alternatively decline
    elsif auth.uid()<>c.maker and last_event->>'operation'='handoff' then
      next_action:=case when last_event#>'{handoff,deltas}'=expected then 'reconcile' else 'return' end;
    end if;
  end if;
  return jsonb_build_object('id',c.id,'reason',c.reason,'filing',c.filing,'items',items,
    'events',history,'current',eligible,'action',next_action,'held',true);
end $$;

create function public.payroll_correction_queue(p_organization_id uuid,p_actor uuid,p_after uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform app.correction_gate(p_organization_id,p_actor);
  with people as materialized (
    select user_id,count(*) periods from app.correction_windows
    where organization_id=p_organization_id and (p_after is null or user_id>p_after)
    group by user_id order by user_id limit 26
  )
  select jsonb_build_object('organizationId',p_organization_id,'actor',p_actor,'after',p_after,
    'more',(select count(*)>25 from people),
    'employees',coalesce(jsonb_agg(jsonb_build_object('employeeId',w.user_id,'periods',w.periods,
      'name',left(coalesce(nullif(btrim(p.display_name),''),'—'),100)) order by w.user_id),'[]'))
  into result
  from (select * from people order by user_id limit 25) w left join public.profiles p on p.id=w.user_id;
  return result;
end $$;

-- Only one employee and one page of one period. A case spanning several
-- periods appears on each page it touches, always with the complete history.
create function public.payroll_correction_review(p_organization_id uuid,p_actor uuid,p_employee_id uuid,
  p_period_start date default null,p_from_index int default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  periods date[];
  chosen date;
  result jsonb;
begin
  perform app.correction_gate(p_organization_id,p_actor);
  select array_agg(period_start order by period_start) into periods from app.correction_windows
    where organization_id=p_organization_id and user_id=p_employee_id;
  chosen:=coalesce(p_period_start,periods[1]);
  if (chosen=any(periods)) is not true or p_from_index is null or p_from_index not between 0 and 9999 then
    raise exception 'Correction unavailable' using errcode='42501';
  end if;
  with page as materialized (
    select l.item_index,l.source,i.case_id
    from app.correction_lines l left join app.payroll_correction_item i
      using(organization_id,user_id,period_start,revision,item_index)
    where l.organization_id=p_organization_id and l.user_id=p_employee_id and l.period_start=chosen
      and l.item_index>=p_from_index order by l.item_index limit 51
  ), visible as materialized (
    select * from page order by item_index limit 50
  ), cases as materialized (
    select app.correction_case_review(p_organization_id,p_employee_id,k.case_id) detail
    from (select distinct case_id from visible where case_id is not null) k
  )
  select jsonb_build_object('organizationId',p_organization_id,'actor',p_actor,'employeeId',p_employee_id,
    'periods',periods,'period',chosen,'fromIndex',p_from_index,
    'nextIndex',(select item_index from page order by item_index offset 50),
    'sources',coalesce((select jsonb_agg(source order by item_index) from visible where case_id is null),'[]'),
    'cases',coalesce((select jsonb_agg(detail order by detail->>'id') from cases where detail is not null),'[]'))
  into result;
  return result;
end $$;

-- JSON numbers must be exact whole centavos. Never cast unvalidated input to
-- monetary types, accept arbitrary free text, or infer tax from a difference.
create function app.correction_cents(value jsonb) returns boolean
language sql immutable set search_path='' as $$
  select case when jsonb_typeof(value)='number' and value::text ~ '^-?[0-9]{1,12}$'
    then value::text::bigint between -100000000000 and 100000000000 else false end
$$;

create function app.open_correction(tenant uuid,employee uuid,details jsonb)
returns uuid language plpgsql set search_path='' as $$
declare
  target uuid;
  proposed jsonb;
  pos int:=0;
  line app.correction_lines;
begin
  if details-array['reason','filing','items'] <> '{}' or
     coalesce(details->>'reason','') not in ('regular','retroactive','filing') or
     coalesce(details->>'filing','') not in ('review','bir','sss','philhealth','pagibig','2316','multiple') or
     jsonb_typeof(details->'filing') is distinct from 'string' or
     (details->>'reason'='filing' and details->>'filing'='review') or
     jsonb_typeof(details->'items') is distinct from 'array' then
    raise exception 'Invalid plan' using errcode='22023';
  end if;
  if jsonb_array_length(details->'items') not between 1 and 20 then
    raise exception 'Invalid item count' using errcode='22023';
  end if;
  -- Validate an actual scoped source before inserting any employee foreign key.
  for proposed in select value from jsonb_array_elements(details->'items') loop
    pos:=pos+1;
    if not app.correction_cents(proposed->'deltaCents') or
       (details->>'reason'='filing') <> (proposed->'deltaCents'='0'::jsonb) then
      raise exception 'Invalid difference' using errcode='22023';
    end if;
    select * into line from app.correction_lines l
    where l.organization_id=tenant and l.user_id=employee and l.period_start::text=proposed->>'period'
      and l.item_index::text=proposed->>'itemIndex' and l.source=proposed-'deltaCents';
    if not found then raise exception 'Correction unavailable' using errcode='42501'; end if;
    if pos=1 then
      insert into app.payroll_correction_case(organization_id,user_id,reason,filing,maker)
        values(tenant,employee,details->>'reason',details->>'filing',auth.uid()) returning id into target;
    end if;
    insert into app.payroll_correction_item(organization_id,user_id,case_id,position,period_start,revision,
      item_index,delta_cents,source,verified_by,verified_at,evidence)
    values(tenant,employee,target,pos,line.period_start,line.revision,line.item_index,
      (proposed->>'deltaCents')::bigint,line.source,line.verified_by,line.verified_at,line.evidence)
      on conflict do nothing;
    if not found then raise exception 'Item already claimed' using errcode='23505'; end if;
  end loop;
  return target;
end $$;

create function public.record_payroll_correction(p_organization_id uuid,p_actor uuid,p_employee_id uuid,
  p_operation text,p_case_id uuid,p_version int,p_reference text,p_details jsonb,p_receipt uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  prior app.payroll_correction_event;
  target uuid:=p_case_id;
  detail jsonb;
  expected jsonb;
  ref_pattern constant text:='^[A-Za-z][A-Za-z0-9_-]{7,63}$';
begin
  perform app.correction_gate(p_organization_id,p_actor);
  if p_employee_id is null or p_employee_id=p_actor then
    raise exception 'Correction unavailable' using errcode='42501';
  end if;
  if p_receipt is null or p_operation is null or p_operation not in ('open','approve','decline','handoff','return','reconcile')
    or p_version is null or p_version not between 0 and 41
    or (p_operation='open') <> (p_version=0) or (p_operation='open') <> (p_case_id is null)
    or p_reference is null or p_reference !~ ref_pattern
    or jsonb_typeof(p_details) is distinct from 'object' or octet_length(p_details::text)>12000 then
    raise exception 'Invalid correction' using errcode='22023';
  end if;

  -- Revalidate scope even for exact retries, without repeating a transition.
  select * into prior from app.payroll_correction_event where organization_id=p_organization_id
    and actor=p_actor and receipt=p_receipt;
  if found then
    target:=prior.case_id;
    detail:=app.correction_case_review(p_organization_id,p_employee_id,target);
    if detail is null then raise exception 'Correction unavailable' using errcode='42501'; end if;
    expected:=case when prior.operation='open'
      then jsonb_build_object('reason',detail->'reason','filing',detail->'filing','items',detail->'items')
      else coalesce(prior.handoff,'{}'::jsonb) end;
    if prior.operation<>p_operation or prior.reference<>p_reference or prior.version<>p_version+1
      or (p_case_id is not null and target<>p_case_id) or expected<>p_details then
      raise exception 'Correction receipt conflict' using errcode='23505';
    end if;
  else
    if p_operation='open' then
      target:=app.open_correction(p_organization_id,p_employee_id,p_details);
    else
      detail:=app.correction_case_review(p_organization_id,p_employee_id,target);
      if detail is null or jsonb_array_length(detail->'events')<>p_version
        or (detail->>'action'=p_operation or (detail->>'action'='approve' and p_operation='decline')
            or (detail->>'action'='reconcile' and p_operation='return')) is not true then
        raise exception 'Correction unavailable' using errcode='42501';
      end if;
      if p_operation='handoff' then
        if p_details-array['deltas','paymentRef','filingRef']<>'{}'
          or jsonb_typeof(p_details->'deltas') is distinct from 'array'
          or coalesce(p_details->>'paymentRef','') !~ ref_pattern or coalesce(p_details->>'filingRef','') !~ ref_pattern
          or p_details->>'paymentRef'=p_details->>'filingRef' then
          raise exception 'Invalid workpaper references' using errcode='22023';
        end if;
        if jsonb_array_length(p_details->'deltas')<>jsonb_array_length(detail->'items')
          or exists(select from jsonb_array_elements(p_details->'deltas') d where not app.correction_cents(d)) then
          raise exception 'Invalid workpaper differences' using errcode='22023';
        end if;
      elsif p_details<>'{}' then raise exception 'Unexpected details' using errcode='22023';
      end if;
    end if;
    insert into app.payroll_correction_event(organization_id,user_id,case_id,version,operation,actor,reference,receipt,handoff)
    values(p_organization_id,p_employee_id,target,p_version+1,p_operation,p_actor,p_reference,p_receipt,
      case when p_operation='handoff' then p_details end);
  end if;
  return jsonb_build_object('organizationId',p_organization_id,'actor',p_actor,'employeeId',p_employee_id,
    'caseId',target,'operation',p_operation,'version',p_version+1,'held',true);
end $$;

revoke all on function app.correction_gate(uuid,uuid),app.correction_case_review(uuid,uuid,uuid),
  app.correction_cents(jsonb),app.open_correction(uuid,uuid,jsonb),
  public.payroll_correction_queue(uuid,uuid,uuid),public.payroll_correction_review(uuid,uuid,uuid,date,int),
  public.record_payroll_correction(uuid,uuid,uuid,text,uuid,int,text,jsonb,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.payroll_correction_queue(uuid,uuid,uuid),
  public.payroll_correction_review(uuid,uuid,uuid,date,int),
  public.record_payroll_correction(uuid,uuid,uuid,text,uuid,int,text,jsonb,uuid)
  to authenticated;
