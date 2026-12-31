-- Pending. Operator-authorized acceptance weeks only. Both temporary grants
-- are private and empty. No bank, filing, pay posting or direct table grants.
create table app.week_review_access(
 organization_id uuid not null,
 period_start date not null,
 enabled_by uuid not null references auth.users(id),
 enabled_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 evidence text not null check(length(btrim(evidence)) between 8 and 250),
 primary key(organization_id,period_start),
 foreign key(organization_id,period_start) references app.accounting_period_manifest,
 check(expires_at>enabled_at and expires_at<=enabled_at+interval '7 days')
);
create table app.week_actions(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 period_start date not null,
 actor uuid not null,
 receipt text not null check(length(btrim(receipt)) between 8 and 128),
 operation text not null check(operation in ('review','submit','return','prepare','lock')),
 target uuid,
 work_date date,
 snapshot text not null,
 evidence text,
 result uuid,
 created_at timestamptz not null default clock_timestamp(),
 unique(organization_id,actor,receipt),
 foreign key(organization_id,period_start) references app.accounting_period_manifest,
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id),
 foreign key(organization_id,target) references public.memberships(organization_id,user_id)
);
create index week_preparations on app.week_actions(organization_id,period_start,created_at desc) where operation='prepare';
alter table app.week_review_access enable row level security;
alter table app.week_actions enable row level security;
revoke all on app.week_review_access,app.week_actions from public,anon,authenticated,service_role;
create trigger serialize_week_gate before insert or update or delete on app.week_review_access
 for each row execute function app.accounting_write_barrier();
create trigger retain_week_actions before update or delete on app.week_actions
 for each row execute function app.keep_time_evidence();
create trigger serialize_week_actions before insert on app.week_actions
 for each row execute function app.accounting_write_barrier();

-- The operational record has a signed range per issue. A zero-minute net
-- movement can still affect night and holiday work, so classify both sides.
create function app.week_differences(tenant uuid,employee uuid,d date,zone text)
returns table(added tstzmultirange, removed tstzmultirange)
language plpgsql stable set search_path='' as $$
declare
 original tstzmultirange:=app.raw_hour_slots(tenant,employee,d,zone,statement_timestamp());
 final_work tstzmultirange:=app.corrected_slots(tenant,employee,d,zone,statement_timestamp(),true);
begin
 if exists(select from app.hour_sessions(tenant,employee,d,zone,statement_timestamp()) where still_open)
    or final_work && app.corrected_slots(tenant,employee,d-1,zone,statement_timestamp(),false)
    or final_work && app.corrected_slots(tenant,employee,d+1,zone,statement_timestamp(),false)
 then raise exception 'Review changed attendance before reconciling' using errcode='22023'; end if;
 added:=final_work-original;
 removed:=original-final_work;
 return next;
end $$;

alter function app.workforce_adjusted_lines(app.ph_workday_evidence,jsonb,integer,tstzmultirange)
 rename to segment_legacy_workday;
create function app.workforce_adjusted_lines(p_day app.ph_workday_evidence,p_original jsonb,
 p_delta integer,p_change tstzmultirange)
returns jsonb language plpgsql stable set search_path='' as $$
declare
 original tstzmultirange;
 additions tstzmultirange;
 removals tstzmultirange;
 corrected jsonb;
begin
 if not exists(select from app.workforce_time_state a join app.workforce_ranges w on w.issue_id=a.id
     where a.organization_id=p_day.organization_id and a.user_id=p_day.user_id
       and a.work_date=p_day.work_date and a.status='approved') then
   -- Private legacy evidence path only. No public action accepts intervals.
   return app.segment_legacy_workday(p_day,p_original,p_delta,p_change);
 end if;
 select coalesce(range_agg(tstzrange((l->>'start')::timestamptz,(l->>'end')::timestamptz,'[)')),'{}')
 into original from jsonb_array_elements(p_original) l where (l->>'workday')::date=p_day.work_date;
 select added,removed into strict additions,removals from
   app.week_differences(p_day.organization_id,p_day.user_id,p_day.work_date,'Asia/Manila');
 if original is distinct from app.raw_hour_slots(p_day.organization_id,p_day.user_id,p_day.work_date,'Asia/Manila',statement_timestamp())
    or p_change is distinct from additions+removals
    or p_delta*60 is distinct from
      ((select coalesce(sum(extract(epoch from upper(r)-lower(r))),0) from unnest(additions) r)
      -(select coalesce(sum(extract(epoch from upper(r)-lower(r))),0) from unnest(removals) r))
 then raise exception 'Intervals differ from approved corrections' using errcode='22023'; end if;
 select coalesce(jsonb_agg(x||jsonb_build_object('workday',p_day.work_date)),'[]') into corrected
 from jsonb_array_elements(app.hour_slots_json((original-removals)+additions)) x;
 return app.segment_legacy_workday(p_day,corrected,0,'{}');
end $$;

create function app.check_week_access(tenant uuid,week_start date,scope text)
returns void language plpgsql set search_path='' as $$
begin
 if auth.uid() is null or tenant is null or week_start is null or not isfinite(week_start)
   or scope is null or scope not in ('payroll','self')
   then raise exception 'Review unavailable' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(tenant);
 if not app.is_member(tenant) or not exists(
   select from app.week_review_access a
    join app.accounting_review_access b using(organization_id)
    join app.accounting_period_manifest p using(organization_id,period_start)
    where a.organization_id=tenant and a.period_start=week_start and p.sealed
      and clock_timestamp()>=greatest(a.enabled_at,b.enabled_at)
      and clock_timestamp()<least(a.expires_at,b.expires_at)
      and week_start+7 <= (clock_timestamp() at time zone p.time_zone)::date)
   or (scope='payroll' and not (app.workforce_payroll(tenant) and app.has_permission(tenant,'payroll.prepare')))
   or (scope='self' and (not app.has_permission(tenant,'timesheet.submit',auth.uid()) or not exists(
      select from app.accounting_roster_day where organization_id=tenant and period_start=week_start and user_id=auth.uid())))
   then raise exception 'Review unavailable' using errcode='42501'; end if;
end $$;

create function app.week_person(tenant uuid,period date,employee uuid,is_locked boolean)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
 sheet public.timesheets;
 raw jsonb;
 result jsonb;
 item record;
 events uuid[];
 state text;
 change_state text;
 delta int:=0;
 minutes int;
 ot int;
 pending_ot numeric;
 changes jsonb:='[]';
 added tstzmultirange;
 removed tstzmultirange;
 review_id uuid;
 verification jsonb:='[]';
 zone text;
begin
 select * into sheet from public.timesheets where organization_id=tenant and period_start=period and user_id=employee;
 if is_locked then
   select reconciliation into result from app.accounting_locked_snapshot
    where organization_id=tenant and user_id=employee and period_start=period;
   state:=case when result is not null and sheet.status='locked' then 'locked' else 'evidence' end;
 else
   begin
     raw:=app.workforce_punch_reconciliation(tenant,period,employee);
   exception when sqlstate 'P0001' or sqlstate '22023' or no_data_found then
     state:='evidence';
   end;
   if raw is not null then
     zone:=raw->>'timezone';
     events:=array(select (e->>'id')::uuid from jsonb_array_elements(raw->'events') e);
     for item in
       select a.work_date,
        array_agg(a.id order by a.id) filter(where a.status='approved') ids,
        array_agg(a.id order by a.id) filter(where a.status='pending') waiting,
        bool_or(a.status='pending') pending,
        coalesce(bool_or(auth.uid() in (a.issued_by,a.decided_by)),false) conflict,
        coalesce(sum(a.delta_minutes) filter(where a.status='approved'),0)::int amount
       from app.workforce_time_state a
       where a.organization_id=tenant and a.user_id=employee and a.work_date between period and period+6
         and a.status in ('approved','pending')
       group by a.work_date order by a.work_date
     loop
       added:='{}'; removed:='{}'; review_id:=null;
       delta:=delta+item.amount;
       if item.pending then
         change_state:='pending';
       else
         select id into review_id from app.workforce_time_review v where v.organization_id=tenant
          and v.user_id=employee and v.work_date=item.work_date and v.period_start=period
          and v.issue_ids=item.ids and v.event_ids=events and v.delta_minutes=item.amount
          and (raw?'payLines')=(v.pay_lines is not null);
         change_state:=case when review_id is null then 'review' else 'reviewed' end;
         begin
           select x.added,x.removed into strict added,removed from app.week_differences(tenant,employee,item.work_date,zone) x;
         exception when sqlstate '22023' then
           -- An old delta cannot establish when night/holiday work happened.
           if review_id is null then change_state:='evidence'; end if;
         end;
       end if;
       if state is null or change_state='pending' or (change_state='evidence' and state='review') then
         if change_state<>'reviewed' then state:=change_state; end if;
       end if;
       verification:=verification||jsonb_build_array(jsonb_build_object('ids',item.ids,'waiting',item.waiting,'review',review_id,
        'added',app.hour_slots_json(added),'removed',app.hour_slots_json(removed)));
       changes:=changes||jsonb_build_array(jsonb_build_object('date',item.work_date,'delta',item.amount,
         'state',change_state,'added',app.hour_slots_json(added),'removed',app.hour_slots_json(removed),
         'canReview',change_state='review' and not item.conflict and employee<>auth.uid()
          and app.workforce_payroll(tenant) and app.has_permission(tenant,'timesheet.adjust')));
     end loop;
     if state is null then
       begin
         result:=app.accounting_reconcile(tenant,period,employee);
         state:=coalesce(sheet.status::text,'draft');
         if state in ('submitted','approved') and not exists(
           select from app.accounting_submission s where s.organization_id=tenant and s.period_start=period
           and s.user_id=employee and s.sheet_id=sheet.id and s.reconciliation=result
           and sheet.worked_minutes=(result->>'worked')::int and sheet.overtime_minutes=(result->>'overtime')::int)
          then state:='stale'; end if;
       exception when sqlstate 'P0001' or sqlstate '22023' or no_data_found then
         state:='evidence';
       end;
     end if;
   end if;
 end if;
 minutes:=coalesce((result->>'worked')::int,(raw->>'worked')::int+delta);
 ot:=(result->>'overtime')::int;
 pending_ot:=greatest((result->>'unapprovedOvertime')::numeric*60,(result->>'exactOvertimeReviewSeconds')::numeric);
 if not is_locked and coalesce(pending_ot,0)>0 and state in ('draft','returned','approved','submitted') then state:='overtime'; end if;
 return jsonb_build_object('userId',employee,'name',coalesce((select display_name from public.profiles where id=employee),'Member'),
   'state',state,'minutes',minutes,'overtime',ot,'unapprovedSeconds',ceil(pending_ot),'changes',changes,
   'canSubmit',state in ('draft','returned') and employee=auth.uid() and app.has_permission(tenant,'timesheet.submit',auth.uid()),
   'canReturn',state='stale' and employee<>auth.uid() and app.workforce_payroll(tenant) and app.has_permission(tenant,'timesheet.adjust'),
   'source',jsonb_build_array(employee,raw,result,verification,sheet.id,sheet.version,sheet.status));
end $$;

create function public.week_review(p_organization_id uuid,p_actor uuid,p_period_start date,p_scope text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 tenant uuid:=p_organization_id;
 period date:=p_period_start;
 locked boolean;
 ready boolean;
 roster jsonb:='[]';
 evidence jsonb:='[]';
 member uuid;
 person jsonb;
 outside_count int:=0;
 fingerprint text;
 prepared app.week_actions;
 zone text;
begin
 if p_actor is distinct from auth.uid() then raise exception 'Session changed' using errcode='42501'; end if;
 perform app.check_week_access(tenant,period,p_scope);
 select time_zone into strict zone from app.accounting_period_manifest where organization_id=tenant and period_start=period;
 locked:=exists(select from public.payroll_periods where organization_id=tenant and period_start=period);
 ready:=p_scope='payroll' and not locked;
 for member in select distinct user_id from app.accounting_roster_day where organization_id=tenant and period_start=period
    and (p_scope='payroll' or user_id=auth.uid()) order by user_id loop
   person:=app.week_person(tenant,period,member,locked);
   ready:=ready and (person->>'state')='approved';
   evidence:=evidence||jsonb_build_array(encode(sha256(convert_to((person->'source')::text,'UTF8')),'hex'));
   roster:=roster||jsonb_build_array(person-'source');
 end loop;
 if p_scope='payroll' then
   select count(*) into outside_count from (
     select t.user_id from public.timesheets t where t.organization_id=tenant and t.period_start=period
     union select a.user_id from app.workforce_time_state a where a.organization_id=tenant
      and a.work_date between period and period+6 and a.status in ('pending','approved')
   ) s where not exists(select from app.accounting_roster_day r where r.organization_id=tenant
         and r.period_start=period and r.user_id=s.user_id);
 end if;
 ready:=ready and outside_count=0 and jsonb_array_length(roster)>0;
 -- The version covers even zero-net changes and the underlying event IDs.
 -- Personal versions use only that employee's rows. No raw evidence is sent.
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(tenant,period,p_scope,zone,locked,outside_count,evidence)::text,'UTF8')),'hex');
 if ready then
   select * into prepared from app.week_actions a where a.organization_id=tenant and a.period_start=period
    and a.operation='prepare' and a.snapshot=fingerprint and app.payroll_release_actor(tenant,a.actor) order by a.created_at desc,a.id limit 1;
 end if;
 return jsonb_build_object('organizationId',tenant,'period',period,'scope',p_scope,'zone',zone,
  'version',case when prepared.id is null then fingerprint else encode(sha256(convert_to(fingerprint||prepared.id::text,'UTF8')),'hex') end,'rows',roster,'locked',locked,'outsideCount',outside_count,
  'prepared',prepared.id is not null,
  'canPrepare',ready and prepared.id is null and app.payroll_release_actor(tenant,auth.uid()),
  'canLock',ready and prepared.id is not null and prepared.actor is distinct from auth.uid() and app.has_permission(tenant,'timesheet.lock'));
end $$;

create function public.apply_week_review(p_organization_id uuid,p_actor uuid,p_period_start date,p_operation text,p_employee uuid,
 p_day date,p_version text,p_evidence text,p_receipt text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 tenant uuid:=p_organization_id;
 period date:=p_period_start;
 actor uuid:=auth.uid();
 selected_scope text:=case when p_operation='submit' then 'self' else 'payroll' end;
 ref text:=nullif(btrim(p_evidence),'');
 board jsonb;
 person jsonb;
 old_action app.week_actions;
 record_id uuid;
 result_id uuid;
 change_set tstzmultirange;
begin
 if p_actor is distinct from auth.uid() then raise exception 'Session changed' using errcode='42501'; end if;
 perform app.check_week_access(tenant,period,selected_scope);
 if p_operation is null or p_operation not in ('submit','review','return','prepare','lock')
   or coalesce(length(btrim(p_receipt)),0) not between 8 and 128 or length(p_receipt)>128
   or p_version is null or length(p_version)<>64
   or (p_operation='submit' and ref is not null)
   or (p_operation<>'submit' and coalesce(length(ref),0) not between 8 and 250)
   or (p_operation='review')<>(p_day is not null)
   or (p_operation in ('submit','review','return'))<>(p_employee is not null)
   then raise exception 'Invalid review input' using errcode='22023'; end if;
 if (p_operation='submit' and p_employee is distinct from actor)
   or (p_operation in ('review','return') and (p_employee=actor or not app.has_permission(tenant,'timesheet.adjust')))
   or (p_operation in ('prepare','lock') and not app.payroll_release_actor(tenant,actor))
    then raise exception 'Independent review required' using errcode='42501'; end if;
 select * into old_action from app.week_actions a where a.organization_id=tenant and a.actor=auth.uid() and a.receipt=p_receipt;
 if found then
   if (old_action.period_start,old_action.operation,old_action.target,old_action.work_date,old_action.snapshot,old_action.evidence)
      is distinct from (period,p_operation,p_employee,p_day,p_version,ref) then
     raise exception 'Receipt conflict' using errcode='23505'; end if;
   return jsonb_build_object('id',old_action.id,'operation',p_operation);
 end if;
 board:=public.week_review(tenant,p_actor,period,selected_scope);
 if board->>'version' is distinct from p_version then
   raise exception 'review_changed: The week changed. Refresh and review it again.' using errcode='40001'; end if;
 if (board->>'locked')::boolean then raise exception 'Time is locked' using errcode='P0001'; end if;
 if p_employee is not null then
   select value into person from jsonb_array_elements(board->'rows') where value->>'userId'=p_employee::text;
   if not found then raise exception 'Review unavailable' using errcode='42501'; end if;
 end if;
 case p_operation
 when 'submit' then
   if person->>'canSubmit' is distinct from 'true' then raise exception 'Resolve the week before submission' using errcode='P0001'; end if;
   result_id:=app.accounting_submit(tenant,period);
 when 'review' then
   if not exists(select from jsonb_array_elements(person->'changes') d where d->>'date'=p_day::text and d->>'canReview'='true')
     then raise exception 'Independent review of approved ranges required' using errcode='42501'; end if;
   select added+removed into strict change_set from app.week_differences(tenant,p_employee,p_day,board->>'zone');
   if not (app.workforce_punch_reconciliation(tenant,period,p_employee)?'payLines') then change_set:='{}'; end if;
   result_id:=app.workforce_reconcile_day(tenant,p_employee,p_day,change_set,ref);
 when 'return' then
   if person->>'canReturn' is distinct from 'true' then raise exception 'Stale submission required' using errcode='42501'; end if;
   update public.approval_steps s set status='skipped' from public.approval_requests r where r.id=s.request_id
     and r.organization_id=tenant and r.requester_id=p_employee and r.kind='timesheet' and r.status='pending'
     and (r.payload->>'periodStart')::date=period and s.status in ('pending','waiting');
   update public.approval_requests set status='cancelled',decided_at=clock_timestamp() where organization_id=tenant and requester_id=p_employee
     and kind='timesheet' and status='pending' and (payload->>'periodStart')::date=period;
   update public.timesheets set status='returned',decided_at=clock_timestamp()
     where organization_id=tenant and user_id=p_employee and period_start=period and status in ('submitted','approved')
     returning id into strict result_id;
 when 'prepare' then
   if board->>'canPrepare' is distinct from 'true' then raise exception 'Week is not ready' using errcode='P0001'; end if;
 when 'lock' then
   if board->>'canLock' is distinct from 'true' then raise exception 'Separate payroll reviewer required' using errcode='42501'; end if;
   perform app.accounting_lock(tenant,period);
 end case;
 insert into app.week_actions(organization_id,period_start,actor,receipt,operation,target,work_date,snapshot,evidence,result)
 values(tenant,period,actor,p_receipt,p_operation,p_employee,p_day,p_version,ref,result_id) returning id into record_id;
 insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
 values(tenant,actor,'time_week.'||p_operation,'week_action',record_id::text,jsonb_build_object('period',period,'target',p_employee,'date',p_day));
 return jsonb_build_object('id',record_id,'operation',p_operation);
end $$;
revoke all on function app.week_differences(uuid,uuid,date,text),app.check_week_access(uuid,date,text),
 app.week_person(uuid,date,uuid,boolean),app.segment_legacy_workday(app.ph_workday_evidence,jsonb,integer,tstzmultirange),
 app.workforce_adjusted_lines(app.ph_workday_evidence,jsonb,integer,tstzmultirange),
 public.week_review(uuid,uuid,date,text),public.apply_week_review(uuid,uuid,date,text,uuid,date,text,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.week_review(uuid,uuid,date,text),public.apply_week_review(uuid,uuid,date,text,uuid,date,text,text,text)
 to authenticated;
