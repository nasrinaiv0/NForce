-- Strictly held research and rehearsal. No new authority to post, release,
-- transmit or accrue money. Existing dated callers retain their date guards.
-- Share the same decimal rules between those callers and private rehearsal.
create function app.ph_table_tax_v2023(p_taxable numeric,p_frequency text)
returns numeric language plpgsql immutable set search_path = '' as $$
declare
  thresholds numeric[];
  bases numeric[];
  rates numeric[] := array[0.15,0.20,0.25,0.30,0.35];
  i integer;
begin
  if p_taxable is null or p_taxable::text in ('NaN','Infinity','-Infinity')
     or p_taxable < 0 or p_taxable > 1000000000
     or p_taxable <> round(p_taxable,2) or p_frequency is null then
    raise exception 'unsupported taxable amount or rule date' using errcode='22023';
  end if;
  case p_frequency
  when 'daily' then
    if p_taxable >= 21918 then
      raise exception 'daily top bracket requires verified BIR clarification' using errcode='22023';
    end if;
    thresholds := array[685,1096,2192,5479,21918];
    bases := array[0,61.65,280.85,1102.60,0];
  when 'weekly' then
    thresholds := array[4808,7692,15385,38462,153846];
    bases := array[0,432.60,1971.20,7740.45,42355.65];
  when 'semi-monthly' then
    thresholds := array[10417,16667,33333,83333,333333];
    bases := array[0,937.50,4270.70,16770.70,91770.70];
  when 'monthly' then
    thresholds := array[20833,33333,66667,166667,666667];
    bases := array[0,1875,8541.80,33541.80,183541.80];
  when 'annual' then
    thresholds := array[250000,400000,800000,2000000,8000000];
    bases := array[0,22500,102500,402500,2202500];
  else
    raise exception 'unsupported tax calculation frequency' using errcode='22023';
  end case;
  for i in reverse 5..1 loop
    if p_taxable >= thresholds[i] then
      return round(bases[i]+(p_taxable-thresholds[i])*rates[i],2);
    end if;
  end loop;
  return 0.00;
end $$;

create or replace function app.ph_tax_candidate(p_taxable numeric,p_frequency text,p_rule_date date)
returns numeric language plpgsql immutable set search_path = '' as $$
begin
  if p_taxable is null or p_taxable::text in ('NaN','Infinity','-Infinity')
     or p_taxable < 0 or p_taxable > 1000000000
     or p_taxable <> round(p_taxable,2) or p_frequency is null
     or p_rule_date is null or p_rule_date < date '2023-01-01'
     or p_rule_date > date '2026-11-24' then
    raise exception 'unsupported taxable amount or rule date' using errcode='22023';
  end if;
  return app.ph_table_tax_v2023(p_taxable,p_frequency);
end $$;

create function app.ph_agency_v1(p_agency text,p_basis numeric)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare msc numeric; reg numeric; mpf numeric; ec numeric; ee numeric; er numeric; premium numeric; basis numeric;
begin
  if p_agency is null or p_basis is null or p_basis::text in ('NaN','Infinity','-Infinity')
     or p_basis<=0 or p_basis>1000000000 or p_basis<>round(p_basis,2) then
    raise exception 'unsupported contribution basis or month' using errcode='22023';
  end if;
  case p_agency
  when 'sss' then
    -- Equivalent to the published 61 compensation brackets, not a percentage of gross salary.
    msc:=greatest(5000,least(35000,floor((p_basis+250)/500)*500));
    reg:=least(msc,20000); mpf:=msc-reg;
    ec:=case when msc>=15000 then 30 else 10 end;
    ee:=msc*0.05; er:=msc*0.10+ec;
    return jsonb_build_object('msc',msc,'employee',ee,'employer',er,'total',ee+er,
      'employeeRegular',reg*0.05,'employeeMpf',mpf*0.05,
      'employerRegular',reg*0.10,'employerMpf',mpf*0.10,'employerEc',ec);
  when 'philhealth' then
    basis:=greatest(10000,least(100000,p_basis));
    premium:=round(basis*0.05,2);
    ee:=trunc(premium/2,2); er:=premium-ee;
    return jsonb_build_object('basis',basis,'employee',ee,'employer',er,'total',premium);
  when 'pagibig' then
    basis:=least(10000,p_basis);
    ee:=round(basis*case when p_basis<=1500 then 0.01 else 0.02 end,2);
    er:=round(basis*0.02,2);
    return jsonb_build_object('basis',basis,'employee',ee,'employer',er,'total',ee+er);
  else
    raise exception 'unsupported contribution agency' using errcode='22023';
  end case;
end $$;

create or replace function app.ph_contribution_candidate(p_agency text,p_basis numeric,p_month date)
returns jsonb language plpgsql immutable set search_path = '' as $$
begin
  if p_agency is null or p_basis is null or p_basis::text in ('NaN','Infinity','-Infinity')
     or p_basis<=0 or p_basis>1000000000 or p_basis<>round(p_basis,2)
     or p_month is null or p_month < date '2024-02-01' or p_month > date '2026-11-01'
     or extract(day from p_month)<>1 then
    raise exception 'unsupported contribution basis or month' using errcode='22023';
  end if;
  if p_agency='sss' and p_month < date '2025-01-01' then
    raise exception 'unsupported SSS schedule' using errcode='22023';
  elsif p_agency='philhealth' and p_month < date '2025-01-01' then
    raise exception 'PhilHealth schedule requires independent year confirmation' using errcode='22023';
  end if;
  return app.ph_agency_v1(p_agency,p_basis);
end $$;

create function app.ph_split_v1(p_agency text,j jsonb,p_slots int,p_slot int)
returns jsonb language plpgsql immutable set search_path='' as $$
declare ee numeric; er numeric; k text; v numeric; result jsonb:='{}';
begin
 if p_slots is null or p_slots not between 1 and 31 or p_slot is null or p_slot not between 1 and p_slots
 then raise exception 'invalid contribution installment schedule' using errcode='22023'; end if;
 -- Allocate each subcomponent independently (SSS split regular, MPF, EC).
 if p_agency='sss' then
 foreach k in array array['employeeRegular','employeeMpf','employerRegular','employerMpf','employerEc'] loop
  v:=(j->>k)::numeric;
  result:=result||jsonb_build_object(k,round(v*p_slot/p_slots,2)-round(v*(p_slot-1)/p_slots,2));
 end loop;
 ee:=(result->>'employeeRegular')::numeric+(result->>'employeeMpf')::numeric;
 er:=(result->>'employerRegular')::numeric+(result->>'employerMpf')::numeric+(result->>'employerEc')::numeric;
 else
 ee:=round((j->>'employee')::numeric*p_slot/p_slots,2)-round((j->>'employee')::numeric*(p_slot-1)/p_slots,2);
 er:=round((j->>'employer')::numeric*p_slot/p_slots,2)-round((j->>'employer')::numeric*(p_slot-1)/p_slots,2);
 end if;
 return result||jsonb_build_object('employee',ee,'employer',er,'total',ee+er,'monthly',j,'slot',p_slot,'slots',p_slots);
end $$;

create or replace function app.ph_cutoff_contribution(p_agency text,p_basis numeric,p_month date,p_slots int,p_slot int)
returns jsonb language plpgsql immutable set search_path='' as $$
begin
 if p_slots is null or p_slots not between 1 and 31 or p_slot is null or p_slot not between 1 and p_slots
 then raise exception 'invalid contribution installment schedule' using errcode='22023'; end if;
 return app.ph_split_v1(p_agency,app.ph_contribution_candidate(p_agency,p_basis,p_month),p_slots,p_slot);
end $$;

create function app.ph_annual_amount_v1(p_final_pay_date date,p_reason text,p_current_taxable numeric,
 p_previous_taxable numeric,p_current_withheld numeric,p_previous_withheld numeric,p_available numeric,due numeric)
returns jsonb language plpgsql stable set search_path='' as $$
declare delta numeric; collectible numeric; refund numeric; refund_date date;
begin
 delta:=due-p_current_withheld-p_previous_withheld;
 collectible:=least(greatest(0,delta),p_available);
 refund:=greatest(0,-delta);
 if refund>0 then refund_date:=case when p_reason='termination' then p_final_pay_date else make_date(extract(year from p_final_pay_date)::integer+1,1,25) end; end if;
 return jsonb_build_object('taxable',p_current_taxable+p_previous_taxable,'taxDue',due,
 'alreadyWithheld',p_current_withheld+p_previous_withheld,'adjustment',delta,'employeeWithholding',collectible,
 'employerAdvance',greatest(0,delta)-collectible,'refund',refund,'refundDue',refund_date);
end $$;

create or replace function app.ph_annual_adjustment(p_rule_date date,p_final_pay_date date,p_reason text,p_current_taxable numeric,
 p_previous_taxable numeric,p_current_withheld numeric,p_previous_withheld numeric,p_available numeric,p_evidence text)
returns jsonb language plpgsql stable set search_path='' as $$
declare v numeric; due numeric;
begin
 if p_rule_date is null or p_final_pay_date is null or not isfinite(p_final_pay_date) or p_reason is null
 or p_reason not in ('termination','year_end') or extract(year from p_rule_date)<>extract(year from p_final_pay_date)
 or (p_reason='year_end' and extract(month from p_final_pay_date)<>12)
 or p_evidence is null or length(btrim(p_evidence)) not between 1 and 300 then
  raise exception 'invalid annual adjustment context' using errcode='22023'; end if;
 foreach v in array array[p_current_taxable,p_previous_taxable,p_current_withheld,p_previous_withheld,p_available] loop
  if v is null or v::text in ('NaN','Infinity','-Infinity') or v<0 or v>1000000000 or v<>round(v,2)
  then raise exception 'invalid annual amount' using errcode='22023'; end if;
 end loop;
 due:=app.ph_tax_candidate(p_current_taxable+p_previous_taxable,'annual',p_rule_date);
 return app.ph_annual_amount_v1(p_final_pay_date,p_reason,p_current_taxable,p_previous_taxable,
   p_current_withheld,p_previous_withheld,p_available,due);
end $$;
revoke all on function app.ph_table_tax_v2023(numeric,text),app.ph_agency_v1(text,numeric),
 app.ph_split_v1(text,jsonb,int,int),app.ph_annual_amount_v1(date,text,numeric,numeric,numeric,numeric,numeric,numeric)
 from public,anon,authenticated,service_role;

-- No data is installed here. A custodian must verify the signed review
-- documents, their scope (including sector, locality and establishment size)
-- and the digest of the actual source bytes before recording the references.
-- One site reference denotes exactly one such applicability group. Splits,
-- conflicting orders and supersession require new evidence.
create function app.ph_rule_method(f text) returns text language sql immutable set search_path='' as $$
 select case f
   when 'withholding' then 'annex-e-2023-v1'
   when 'annual' then 'train-2023-v1'
   when 'sss' then 'regular-2025-v1'
   when 'philhealth' then 'premium-5-v1'
   when 'pagibig' then 'circular-460-v1'
   when 'wage' then 'site-order-v1'
   when 'calendar' then 'national-local-v1'
   when 'benefits' then 'reviewed-benefits-v1'
 end
$$;
create table app.ph_rule_evidence (
 organization_id uuid not null references public.organizations,
 id uuid not null default gen_random_uuid(),
 site_reference text not null check(site_reference ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
 family text not null,
 method text not null check(app.ph_rule_method(family) is not null and method=app.ph_rule_method(family)),
 scope_reference text not null check(length(btrim(scope_reference))>=8 and length(scope_reference)<=250),
 effective_on date not null check(effective_on between date '2026-01-01' and date '2027-12-31'),
 through date not null check(through>=effective_on and extract(year from through)=extract(year from effective_on)),
 recorded_at timestamptz not null default clock_timestamp() check(isfinite(recorded_at) and recorded_at<=clock_timestamp()),
 published_on date not null check(isfinite(published_on) and published_on<=(recorded_at at time zone 'Asia/Manila')::date),
 valid_until date not null check(valid_until between published_on and (recorded_at at time zone 'Asia/Manila')::date+366),
 source_url text not null check(length(source_url)<=500 and source_url ~ '^https://([a-z0-9][a-z0-9-]*[.])+gov[.]ph/[^[:space:]]*$'),
 source_sha256 text not null check(source_sha256 ~ '^[0-9a-f]{64}$'),
 prepared_by uuid not null references auth.users,
 cpa_id uuid not null references auth.users,
 counsel_id uuid not null references auth.users,
 cpa_reference text not null check(length(btrim(cpa_reference))>=8 and length(cpa_reference)<=250),
 counsel_reference text not null check(length(btrim(counsel_reference))>=8 and length(counsel_reference)<=250),
 check(prepared_by<>cpa_id and prepared_by<>counsel_id and cpa_id<>counsel_id and btrim(cpa_reference)<>btrim(counsel_reference)),
 primary key(organization_id,id)
);
create index ph_rule_by_site on app.ph_rule_evidence(organization_id,site_reference,family,effective_on,through);
create table app.ph_rule_withdrawal(
 organization_id uuid not null,
 evidence_id uuid not null,
 recorded_at timestamptz not null default clock_timestamp() check(isfinite(recorded_at) and recorded_at<=clock_timestamp()),
 recorded_by uuid not null references auth.users,
 reason text not null check(length(btrim(reason))>=8 and length(reason)<=250),
 primary key(organization_id,evidence_id),
 foreign key(organization_id,evidence_id) references app.ph_rule_evidence
);
alter table app.ph_rule_evidence enable row level security;
alter table app.ph_rule_withdrawal enable row level security;
revoke all on app.ph_rule_evidence,app.ph_rule_withdrawal from public,anon,authenticated,service_role;
create trigger ph_rule_barrier before insert on app.ph_rule_evidence for each row execute function app.accounting_write_barrier();
create trigger ph_withdrawal_barrier before insert on app.ph_rule_withdrawal for each row execute function app.accounting_write_barrier();
create trigger retain_ph_rule before update or delete on app.ph_rule_evidence for each row execute function app.forbid_mutation();
create trigger retain_ph_withdrawal before update or delete on app.ph_rule_withdrawal for each row execute function app.forbid_mutation();

-- Count uncovered dates, never guess between competing sources. An expired
-- order must be explicitly withdrawn before its replacement is usable.
create function app.ph_rule_coverage(tenant uuid,site text,d date,e date)
returns jsonb language plpgsql stable set search_path='' as $$
declare result jsonb;
begin
 if tenant is null or site is null or site !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
   or d is null or e is null or d<date '2026-01-01' or e>date '2027-12-31' or e<d or e-d>365 then
   raise exception 'invalid site or dates' using errcode='22023'; end if;
 with evidence as materialized(
   select s.family,s.effective_on,s.through,s.valid_until,w.evidence_id is not null as withdrawn
   from app.ph_rule_evidence s left join app.ph_rule_withdrawal w
    on w.organization_id=s.organization_id and w.evidence_id=s.id
   where s.organization_id=tenant and s.site_reference=site and s.effective_on<=e and s.through>=d
 ), daily as (
   select f,d+i day_on,
    case when count(x.family)=0 then 'missing'
      when count(*) filter(where not x.withdrawn)>1 then 'conflict'
      when bool_and(x.withdrawn) then 'withdrawn'
      when min(x.valid_until) filter(where not x.withdrawn)<(statement_timestamp() at time zone 'Asia/Manila')::date then 'expired'
      else 'reviewed' end state
   from unnest(array['withholding','annual','sss','philhealth','pagibig','wage','calendar','benefits']) f
   cross join generate_series(0,e-d) i
   left join evidence x on x.family=f and d+i between x.effective_on and x.through group by f,i
 ), grouped as (
   select f,count(*) filter(where state<>'reviewed') days,min(day_on) filter(where state<>'reviewed') first_day,
    case when bool_or(state='conflict') then 'conflict' when bool_or(state='missing') then 'missing'
     when bool_or(state='withdrawn') then 'withdrawn' when bool_or(state='expired') then 'expired' else 'reviewed' end status
   from daily group by f
 )
 select jsonb_agg(jsonb_build_object('family',f,'state',status,'days',days,'first',first_day) order by f)
 into result from grouped;
 return result;
end $$;

create function app.ph_require_rule_coverage(tenant uuid,site text,d date,e date)
returns void language plpgsql set search_path='' as $$
declare evidence jsonb;
begin
 perform app.accounting_tenant_lock(tenant);
 evidence:=app.ph_rule_coverage(tenant,site,d,e);
 if jsonb_array_length(evidence) is distinct from 8 or exists(
   select 1 from jsonb_array_elements(evidence) r where r->>'state' is distinct from 'reviewed'
 ) then raise exception 'complete independent coverage required' using errcode='P0001'; end if;
end $$;

-- No personal details, reviewer identities, amounts or evidence references are
-- projected. Legacy range is informational and never a posting entitlement.
create function public.payroll_period_readiness(p_organization_id uuid,p_actor uuid,p_site text,p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare rules jsonb;
begin
 if app.payroll_audit_scope(p_organization_id,p_actor) is distinct from 'payroll' then
   raise exception 'review unavailable' using errcode='42501'; end if;
 perform app.check_posting_access(p_organization_id);
 rules:=app.ph_rule_coverage(p_organization_id,p_site,p_from,p_to);
 return jsonb_build_object('organizationId',p_organization_id,'actor',p_actor,'site',p_site,'from',p_from,'to',p_to,
   'rules',rules,'held',true,'legacyWindow',p_from>=date '2026-01-01' and p_to<=date '2026-11-24',
   'holidays',coalesce((select jsonb_agg(jsonb_build_object('date',h.date,'kind',h.kind) order by h.date)
   from public.holidays h where h.organization_id=p_organization_id and h.date between p_from and p_to),'[]'::jsonb));
end $$;
revoke all on function app.ph_rule_method(text),app.ph_rule_coverage(uuid,text,date,date),
 app.ph_require_rule_coverage(uuid,text,date,date),public.payroll_period_readiness(uuid,uuid,text,date,date)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_period_readiness(uuid,uuid,text,date,date) to authenticated;

-- Inputs are independently classified PHP, with distinct agency bases.
-- These private functions write no ledger rows or settlement records.
create function app.ph_period_rehearsal(tenant uuid,site text,m date,slots int,slot int,frequency text,
 taxable numeric,sss_basis numeric,philhealth_basis numeric,pagibig_basis numeric)
returns jsonb language plpgsql set search_path='' as $$
declare e date;
begin
 if m is null or m not between date '2026-01-01' and date '2027-12-01' or extract(day from m)<>1
    or frequency is null or frequency not in ('monthly','semi-monthly','weekly','daily')
    or slots is null or (frequency='monthly' and slots<>1) or (frequency='semi-monthly' and slots<>2)
    or (frequency='weekly' and slots not in (4,5)) then
    raise exception 'invalid month or frequency' using errcode='22023'; end if;
 e:=(m+interval '1 month - 1 day')::date;
 if slots>extract(day from e) then raise exception 'invalid schedule' using errcode='22023'; end if;
 perform app.ph_require_rule_coverage(tenant,site,m,e);
 return jsonb_build_object('held',true,'withholding',app.ph_table_tax_v2023(taxable,frequency),
   'sss',app.ph_split_v1('sss',app.ph_agency_v1('sss',sss_basis),slots,slot),
   'philhealth',app.ph_split_v1('philhealth',app.ph_agency_v1('philhealth',philhealth_basis),slots,slot),
   'pagibig',app.ph_split_v1('pagibig',app.ph_agency_v1('pagibig',pagibig_basis),slots,slot));
end $$;

-- One classified total for every month (explicit zeroes included). One
-- consolidated, reviewed certificate per prior employer. Amounts may never
-- be supplied as floats in strings or inferred from missing inputs.
create function app.ph_annual_rehearsal(tenant uuid,site text,paid_on date,months jsonb,prior jsonb,available numeric)
returns jsonb language plpgsql set search_path='' as $$
declare
 y int; i int:=0; line jsonb; current_taxable numeric:=0; current_withheld numeric:=0;
 prior_taxable numeric:=0; prior_withheld numeric:=0; due numeric; ref text; employer text;
 refs text[]:='{}'; employers text[]:='{}';
begin
 if paid_on is null or paid_on not between date '2026-12-01' and date '2027-12-31' or extract(month from paid_on)<>12
   or jsonb_typeof(months) is distinct from 'array' or jsonb_typeof(prior) is distinct from 'array'
   or not app.ph_stat_money(available) then
   raise exception 'invalid rehearsal' using errcode='22023'; end if;
 if jsonb_array_length(months)<>12 or jsonb_array_length(prior)>24 then
   raise exception 'complete year and up to 24 certificates required' using errcode='22023'; end if;
 y:=extract(year from paid_on)::int;
 perform app.ph_require_rule_coverage(tenant,site,make_date(y,1,1),make_date(y,12,31));
 for line in select value from jsonb_array_elements(months||prior) with ordinality order by ordinality loop
   i:=i+1;
   ref:=line->>'reference';
   if jsonb_typeof(line->'reference') is distinct from 'string' or ref!~'^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
     or lower(ref)=any(refs) or jsonb_typeof(line->'taxable') is distinct from 'number'
     or jsonb_typeof(line->'withheld') is distinct from 'number'
     or not app.ph_stat_money((line->>'taxable')::numeric) or not app.ph_stat_money((line->>'withheld')::numeric)
   then raise exception 'invalid or duplicate statement' using errcode='22023'; end if;
   refs:=array_append(refs,lower(ref));
   if i<=12 then
     if line-'reference'-'taxable'-'withheld'-'month'<>'{}'::jsonb
        or line->>'month' is distinct from to_char(make_date(y,i,1),'YYYY-MM-DD') then
       raise exception 'out of sequence month' using errcode='22023'; end if;
     current_taxable:=current_taxable+(line->>'taxable')::numeric;
     current_withheld:=current_withheld+(line->>'withheld')::numeric;
   else
     employer:=line->>'employer';
     if line-'reference'-'taxable'-'withheld'-'employer'<>'{}'::jsonb
        or jsonb_typeof(line->'employer') is distinct from 'string' or employer!~'^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
        or lower(employer)=any(employers) then raise exception 'invalid prior employer' using errcode='22023'; end if;
     employers:=array_append(employers,lower(employer));
     prior_taxable:=prior_taxable+(line->>'taxable')::numeric;
     prior_withheld:=prior_withheld+(line->>'withheld')::numeric;
   end if;
 end loop;
 if not app.ph_stat_money(current_withheld+prior_withheld) then
   raise exception 'withheld amount exceeds review limit' using errcode='22023'; end if;
 due:=app.ph_table_tax_v2023(current_taxable+prior_taxable,'annual');
 return jsonb_build_object('held',true)||app.ph_annual_amount_v1(paid_on,'year_end',current_taxable,
    prior_taxable,current_withheld,prior_withheld,available,due);
end $$;
revoke all on function app.ph_period_rehearsal(uuid,text,date,int,int,text,numeric,numeric,numeric,numeric),
 app.ph_annual_rehearsal(uuid,text,date,jsonb,jsonb,numeric) from public,anon,authenticated,service_role;
