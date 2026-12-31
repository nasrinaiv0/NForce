-- Pending. Read-only checks against existing canonical records. No payout
-- instruction, bank destination, filing payload or general-ledger export.
create function app.reconciled_agencies(tenant uuid,month_day date)
returns jsonb language plpgsql stable set search_path='' as $$
declare
 report app.ph_month_report;
 src jsonb;
 a text;
 liability numeric;
 checked numeric;
 pending int;
 rows jsonb:='[]';
 unavailable jsonb:='{"state":"hold","agencies":[]}';
begin
 if month_day<date '2026-01-01' or month_day>=date '2026-11-01' or extract(day from month_day)<>1 then return unavailable; end if;
 select r.* into report from app.ph_month_report r join app.ph_month_report_review d using(organization_id,month_start)
  where r.organization_id=tenant and r.month_start=month_day and r.prepared_by<>d.checked_by;
 if not found then return '{"state":"unreviewed","agencies":[]}'::jsonb; end if;
 select jsonb_agg(jsonb_build_object('period',period_start,'employee',user_id,'revision',revision) order by period_start,user_id)
  into src from app.ph_effective_monetary where organization_id=tenant and pay_date>=month_day and pay_date<month_day+interval '1 month';
 if src is distinct from report.source_periods or report.totals is distinct from app.ph_month_report_totals(tenant,month_day) then
  return unavailable; end if;
 foreach a in array array['bir','pagibig','philhealth','sss'] loop
   liability:=(report.totals->>a)::numeric;
   select coalesce(sum(r.amount) filter(where j.checked_by<>r.recorded_by and j.debit_total=r.amount and j.credit_total=r.amount),0),
          count(*) filter(where j.checked_by is null)
    into checked,pending
    from app.ph_remittance_receipt r left join app.ph_remittance_journal j using(organization_id,agency,receipt_reference)
    where r.organization_id=tenant and r.month_start=month_day and r.agency=a;
   if liability is null or not app.ph_stat_money(liability) or not app.ph_stat_money(checked) or checked>liability
    or exists(select from app.ph_remittance_receipt r join app.ph_remittance_journal j using(organization_id,agency,receipt_reference)
      where r.organization_id=tenant and r.month_start=month_day and r.agency=a
       and (j.checked_by=r.recorded_by or j.debit_total<>r.amount or j.credit_total<>r.amount)) then return unavailable; end if;
   rows:=rows||jsonb_build_array(jsonb_build_object('agency',a,'liability',round(liability*100)::text,
     'reviewed',round(checked*100)::text,'outstanding',round((liability-checked)*100)::text,'pending',pending));
 end loop;
 return jsonb_build_object('state','reviewed','agencies',rows);
exception when sqlstate 'P0001' or sqlstate '22023' then return unavailable;
end $$;

create function public.payroll_reconciliation(p_organization_id uuid,p_actor uuid,p_week_start date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; result jsonb;
begin
 if p_actor is null or p_actor is distinct from auth.uid() or app.payroll_audit_scope(tenant,p_actor) is distinct from 'payroll'
   then raise exception 'Payroll review unavailable' using errcode='42501'; end if;
 perform app.check_posting_access(tenant);
 if p_week_start is null or extract(isodow from p_week_start)<>1 or p_week_start not between '1900-01-01' and '2199-12-31' then
   raise exception 'Pick a week' using errcode='22023'; end if;
 -- Review cohorts by actual cutoff, including cutoffs starting midweek.
 -- Absence of a posting never establishes an empty or settled obligation.
 with snapshots as materialized (
   select m.organization_id,m.user_id,m.period_start,m.pay_date,m.revision,m.net,
    coalesce(j.debit_total,0) debit,coalesce(j.credit_total,0) credit,
    (j.debit_total=m.gross+m.employer_contributions and j.debit_total=j.credit_total
     and z.debit=j.debit_total and z.credit=j.credit_total and z.net=m.net) is true balanced,
    (a.released_at is not null and a.finding='verified' and a.prepared_by<>a.reviewed_by
      and a.completed_at<=a.released_at and not app.ph_unresolved_reversal(tenant,m.user_id)) is true reviewed,
    exists(select from app.ph_employee_payroll_dispute q
      left join app.ph_dispute_proposal p using(organization_id,period_start,user_id,revision,item_index)
      left join app.ph_dispute_decision d using(organization_id,period_start,user_id,revision,item_index)
      where (q.organization_id,q.period_start,q.user_id,q.revision)=(tenant,m.period_start,m.user_id,m.revision)
        and (d.decision is null or (p.outcome='correction_required' and d.decision='approved'))) disputed
   from app.ph_effective_monetary m
   left join app.payroll_audit_records a using(organization_id,period_start,user_id,revision)
   left join app.ph_payroll_journal j using(organization_id,period_start,user_id,revision)
   left join lateral (
     select sum((line->>'debit')::numeric) debit,sum((line->>'credit')::numeric) credit,
       sum((line->>'credit')::numeric) filter(where line->>'account'='net_payable') net
     from jsonb_array_elements(j.lines) line
   ) z on true
   where m.organization_id=tenant and m.period_start between p_week_start and p_week_start+6
    and m.period_start>=date '2026-01-01' and m.pay_date<=date '2026-11-24'
 ), batch as (
   select period_start,pay_date,count(*) entries,
    count(*) filter(where not reviewed or not balanced or disputed) holds,
    count(*) filter(where disputed) disputes,
    count(*) filter(where not balanced) differences,
    count(*) filter(where revision>1) replacements,
    sum(debit) debit,sum(credit) credit,sum(net) net
   from snapshots group by period_start,pay_date
 ), months as materialized (
    select month_day,app.reconciled_agencies(tenant,month_day) status from
     (select distinct date_trunc('month',pay_date)::date month_day from batch) r
 )
 select jsonb_build_object('userId',p_actor,'organizationId',tenant,'period',p_week_start,'external',false,
  'entries',coalesce((select jsonb_agg(jsonb_build_object('start',period_start,'payDate',pay_date,'records',entries,
       'holds',holds,'disputes',disputes,'differences',differences,'replacements',replacements,'net',round(net*100)::text,
       'debit',round(debit*100)::text,'credit',round(credit*100)::text) order by period_start,pay_date) from batch),'[]'),
  'reports',coalesce((select jsonb_agg(jsonb_build_object('month',month_day)||status order by month_day) from months),'[]'))
 into result;
 return result;
end $$;
revoke all on function app.reconciled_agencies(uuid,date),public.payroll_reconciliation(uuid,uuid,date)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_reconciliation(uuid,uuid,date) to authenticated;
