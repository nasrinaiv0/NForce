-- Pending acceptance-only payroll accruals. No money is sent here. Each
-- operator grant points at one independently approved, immutable source.
create table app.payroll_posting_access(
 organization_id uuid not null references public.organizations,
 attestation_id uuid not null references app.ph_payroll_attestation,
 purpose text not null check(purpose in ('post','undispatched')),
 verified_by uuid not null references auth.users,
 verified_at timestamptz not null default clock_timestamp(),
 evidence text not null check(length(btrim(evidence)) between 8 and 250),
 expires_at timestamptz not null,
 primary key(organization_id,attestation_id,purpose),
 check(expires_at>verified_at and expires_at<=verified_at+interval '7 days')
);
create table app.payroll_posting_log(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 attestation_id uuid not null references app.ph_payroll_attestation,
 actor uuid not null,
 operation text not null check(operation in ('post','propose','replace','decline')),
 item_index integer,
 cents bigint,
 receipt text not null check(length(btrim(receipt)) between 8 and 128),
 evidence text not null check(length(btrim(evidence)) between 8 and 250),
 grant_reference text not null,
 reversal_id uuid references app.ph_payroll_attestation,
 replacement_id uuid references app.ph_payroll_attestation,
 recorded_at timestamptz not null default clock_timestamp(),
 unique(organization_id,actor,receipt),
 unique(organization_id,attestation_id,operation),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
create unique index payroll_one_review on app.payroll_posting_log(organization_id,attestation_id)
 where operation in ('replace','decline');
alter table app.payroll_posting_access enable row level security;
alter table app.payroll_posting_log enable row level security;
revoke all on app.payroll_posting_access,app.payroll_posting_log from public,anon,authenticated,service_role;
create trigger payroll_grant_barrier before insert or update or delete on app.payroll_posting_access
 for each row execute function app.accounting_write_barrier();
create trigger payroll_log_barrier before insert on app.payroll_posting_log
 for each row execute function app.accounting_write_barrier();
create trigger retain_payroll_log before update or delete on app.payroll_posting_log
 for each row execute function app.keep_time_evidence();

create function app.check_posting_access(tenant uuid)
returns void language plpgsql set search_path='' as $$
begin
 perform app.ph_dispute_review_gate(tenant);
 if not app.workforce_payroll(tenant) or not app.payroll_release_actor(tenant,auth.uid()) then
   raise exception 'Payroll review unavailable' using errcode='42501'; end if;
end $$;

-- Scope one correction to an approved item on the effective released payslip.
-- Only weekly supplemental items have a reversible one-to-one mapping between
-- the visible payslip row and the original attested input.
create function app.posting_item(tenant uuid,source_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 a app.ph_payroll_attestation;
 checker_id uuid;
 original app.ph_monetary_snapshot;
 prepared app.payroll_posting_log;
 proof app.payroll_posting_access;
 item_number int;
 accepted_at timestamptz;
 item jsonb;
 slot int;
 status text;
 action text;
 correction_count int;
 outstanding int;
 orig_cents bigint;
 label text;
begin
 select * into a from app.ph_payroll_attestation where organization_id=tenant and id=source_id and kind in ('week','period')
   and scope_date between '2026-01-01' and '2026-11-24' and user_id<>auth.uid();
 if not found then return null; end if;
 select checker into checker_id from app.ph_payroll_attestation_decision where attestation_id=a.id;
 if not found or checker_id in (a.maker,a.user_id) then return null; end if;
 select * into proof from app.payroll_posting_access where organization_id=tenant and attestation_id=a.id
   and verified_at<=clock_timestamp() and expires_at>clock_timestamp()
   order by (purpose='undispatched') desc limit 1;
 if not found then return null; end if;
 select * into original from app.ph_effective_monetary where organization_id=tenant and user_id=a.user_id and period_start=a.scope_date;
 if not found then
   if proof.purpose='post' and not exists(select from app.ph_monetary_snapshot where organization_id=tenant and user_id=a.user_id and period_start=a.scope_date)
     then status:='ready';
     if checker_id=auth.uid() then action:='post'; end if;
   else status:='hold'; end if;
 elsif original.revision=2 then status:='replaced';
 elsif original.evidence->>'attestation' is distinct from a.id::text then return null;
 elsif proof.purpose='post' then status:='posted';
 else
   status:='hold';
   select count(*) filter(where p.outcome='correction_required' and d.decision='approved'),
     count(*) filter(where d.decision is null),
     min(q.item_index) filter(where p.outcome='correction_required' and d.decision='approved'),
     max(d.decided_at) filter(where p.outcome='correction_required' and d.decision='approved')
    into correction_count,outstanding,item_number,accepted_at
    from app.ph_employee_payroll_dispute q left join app.ph_dispute_proposal p using(organization_id,period_start,user_id,revision,item_index)
     left join app.ph_dispute_decision d using(organization_id,period_start,user_id,revision,item_index)
    where q.organization_id=tenant and q.user_id=a.user_id and q.period_start=a.scope_date and q.revision=1;
   if correction_count=1 and outstanding=0 and a.kind='week' and proof.verified_at>=accepted_at
      and proof.verified_by<>a.user_id
      and not exists(select from app.ph_monetary_snapshot where organization_id=tenant and user_id=a.user_id and period_start>a.scope_date)
      and not exists(select from app.ph_month_report where organization_id=tenant and month_start=date_trunc('month',original.pay_date)::date)
      and not exists(select from app.ph_annual_settlement where organization_id=tenant and user_id=a.user_id and tax_year=2026)
   then
     item:=coalesce(original.evidence->'earnings',original.evidence->'lines')->item_number;
     select count(*)::int-1 into slot from jsonb_array_elements(coalesce(original.evidence->'earnings',original.evidence->'lines'))
       with ordinality t(x,n) where n<=item_number+1 and x->>'code' in ('commission','other_taxable','taxable_allowance');
     if slot>=0 and item->>'code' in ('commission','other_taxable','taxable_allowance')
       and item=a.payload->'supplemental'->slot and jsonb_typeof(item->'amount')='number'
     then
       label:=item->>'code';
       orig_cents:=((item->>'amount')::numeric*100)::bigint;
       select * into prepared from app.payroll_posting_log where organization_id=tenant and attestation_id=a.id and operation='propose';
       if not found then
         if not exists(select from app.ph_payroll_attestation where organization_id=tenant and user_id=a.user_id
               and scope_date=a.scope_date and kind in ('weekly_replay','reversal')) then
           status:='correction';
           if auth.uid()<>proof.verified_by then action:='propose'; end if;
         end if;
       elsif prepared.item_index=item_number and prepared.grant_reference=proof.evidence and app.payroll_release_actor(tenant,prepared.actor)
        and not exists(select from app.payroll_posting_log where organization_id=tenant and attestation_id=a.id and operation='decline')
       then
         status:='pending';
         if auth.uid() not in (prepared.actor,proof.verified_by) then action:='replace'; end if;
       end if;
     end if;
   end if;
 end if;
 return jsonb_build_object('id',a.id,'userId',a.user_id,'period',a.scope_date,'kind',a.kind,
   'name',coalesce((select display_name from public.profiles where id=a.user_id),'Member'),
   'state',status,'action',action,'code',label,'originalCents',orig_cents,'replacementCents',prepared.cents,
   'itemIndex',item_number,'reference',case when status='pending' then prepared.evidence else null end,
   'slot',slot,'grant_reference',proof.evidence);
end $$;

create function public.payroll_posting_queue(p_organization_id uuid,p_actor uuid,p_week_start date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare items jsonb:='[]'; item jsonb; source_id uuid;
begin
 if p_actor is distinct from auth.uid() then raise exception 'Session changed' using errcode='42501'; end if;
 perform app.check_posting_access(p_organization_id);
 if p_week_start is null or not isfinite(p_week_start) or extract(isodow from p_week_start)<>1
    then raise exception 'Invalid week' using errcode='22023'; end if;
 for source_id in select a.id from app.ph_payroll_attestation a where a.organization_id=p_organization_id
   and a.kind in ('week','period') and a.scope_date between p_week_start and p_week_start+6
   and exists(select from app.payroll_posting_access w where w.organization_id=p_organization_id and w.attestation_id=a.id)
   order by a.scope_date,a.user_id,a.id
 loop
   item:=app.posting_item(p_organization_id,source_id);
   if item is not null then items:=items||jsonb_build_array(item-array['slot','grant_reference']); end if;
 end loop;
 return items;
end $$;

create function public.confirm_payroll_posting(p_organization_id uuid,p_actor uuid,p_attestation_id uuid,p_operation text,
 p_item_index int,p_cents bigint,p_reference text,p_receipt text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 tenant uuid:=p_organization_id;
 source_id uuid:=p_attestation_id;
 a app.ph_payroll_attestation;
 old_log app.payroll_posting_log;
 proposal app.payroll_posting_log;
 item jsonb;
 payload jsonb;
 ref text:=btrim(p_reference);
 reversal uuid;
 replacement uuid;
 expected_revision int:=case p_operation when 'replace' then 2 else 1 end;
begin
 if p_actor is distinct from auth.uid() then raise exception 'Session changed' using errcode='42501'; end if;
 perform app.check_posting_access(tenant);
 if p_operation is null or p_operation not in ('post','propose','replace','decline') or source_id is null
   or coalesce(length(ref),0) not between 8 and 250
   or coalesce(length(btrim(p_receipt)),0) not between 8 and 128 or length(p_receipt)>128
   or (p_operation='post')<>(p_item_index is null) or (p_operation='propose')<>(p_cents is not null)
   or p_cents not between 0 and 100000000000 then
   raise exception 'Invalid posting input' using errcode='22023'; end if;
 item:=app.posting_item(tenant,source_id);
 if item is null then raise exception 'Posting unavailable' using errcode='42501'; end if;
 select * into old_log from app.payroll_posting_log where organization_id=tenant and actor=auth.uid() and receipt=p_receipt;
 if found then
   if (old_log.operation,old_log.attestation_id,old_log.item_index,old_log.cents,old_log.evidence)
     is distinct from (p_operation,source_id,p_item_index,p_cents,ref) then
      raise exception 'Posting receipt conflict' using errcode='23505'; end if;
   return jsonb_build_object('id',old_log.id,'revision',expected_revision,'operation',p_operation);
 end if;
 if item->>'action' is distinct from (case when p_operation='decline' then 'replace' else p_operation end)
    or (item->>'itemIndex')::integer is distinct from p_item_index then
   raise exception 'Posting unavailable' using errcode='42501'; end if;
 select * into strict a from app.ph_payroll_attestation where organization_id=tenant and id=source_id;
 case p_operation
 when 'post' then
   if a.kind='week' then perform app.ph_post_monetary_week_2026(tenant,a.scope_date,a.user_id);
   else perform app.ph_post_cutoff_2026(tenant,a.user_id,a.scope_date); end if;
 when 'propose' then
   if p_cents=(item->>'originalCents')::bigint then raise exception 'No change' using errcode='22023'; end if;
   -- The controlled undispatched window came after the specific accepted
   -- dispute. Never take dispatch status, gross, net, codes or rates from UI.
   payload:=jsonb_build_object('undispatched',true,'reason',ref);
   reversal:=app.ph_prepare_payroll_evidence(tenant,a.user_id,'reversal',a.scope_date,payload,item->>'grant_reference');
   payload:=jsonb_set(a.payload,array['supplemental',item->>'slot','amount'],to_jsonb(p_cents::numeric/100),false)
     ||payload||jsonb_build_object('originalAttestation',a.id);
   replacement:=app.ph_prepare_payroll_evidence(tenant,a.user_id,'weekly_replay',a.scope_date,payload,ref);
 when 'replace' then
   select * into strict proposal from app.payroll_posting_log where organization_id=tenant and attestation_id=a.id and operation='propose';
   reversal:=proposal.reversal_id;
   replacement:=proposal.replacement_id;
   perform app.ph_approve_payroll_evidence(tenant,reversal,ref);
   perform app.ph_approve_payroll_evidence(tenant,replacement,ref);
   -- Failure at any point rolls back the decisions and both journals.
   perform app.ph_post_canonical_reversal(tenant,a.user_id,a.scope_date);
   perform app.ph_replay_week_2026(tenant,a.user_id,a.scope_date);
 when 'decline' then null;
 end case;
 if p_operation in ('post','replace') and not exists(
   select from app.ph_effective_monetary m join app.ph_payroll_journal j using(organization_id,user_id,period_start,revision)
    where m.organization_id=tenant and m.user_id=a.user_id and m.period_start=a.scope_date
     and m.revision=expected_revision and m.evidence->>'attestation'=coalesce(replacement,a.id)::text
     and m.pay_date<=date '2026-11-24' and j.debit_total=j.credit_total and j.debit_total=m.gross+m.employer_contributions)
   then raise exception 'Independent journal verification failed' using errcode='P0001'; end if;
 insert into app.payroll_posting_log(organization_id,attestation_id,actor,operation,item_index,cents,receipt,evidence,grant_reference,reversal_id,replacement_id)
 values(tenant,source_id,auth.uid(),p_operation,p_item_index,p_cents,p_receipt,ref,item->>'grant_reference',reversal,replacement)
 returning * into old_log;
 insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
 values(tenant,auth.uid(),'payroll_entry.'||p_operation,'payroll_posting',old_log.id::text,
  jsonb_build_object('periodStart',a.scope_date,'revision',expected_revision));
 return jsonb_build_object('id',old_log.id,'revision',expected_revision,'operation',p_operation);
end $$;
revoke all on function app.check_posting_access(uuid),app.posting_item(uuid,uuid),
 public.payroll_posting_queue(uuid,uuid,date),public.confirm_payroll_posting(uuid,uuid,uuid,text,int,bigint,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_posting_queue(uuid,uuid,date),public.confirm_payroll_posting(uuid,uuid,uuid,text,int,bigint,text,text)
 to authenticated;
