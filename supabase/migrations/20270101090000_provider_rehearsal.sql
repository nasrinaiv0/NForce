-- Synthetic integration rehearsal only. Starts disabled. No endpoints, tokens,
-- beneficiary details, API keys or authority to post, disburse or file here.
-- Test bindings are issued only in an isolated, fictional installation. One
-- immutable binding per organization, reviewed pay month and test channel.
create table app.payroll_test_access (
 organization_id uuid not null references public.organizations,
 month_start date not null check(month_start between date '2026-01-01' and date '2026-10-01' and extract(day from month_start)=1),
 channel text not null check(channel in ('bank','filing','ledger')),
 route uuid not null unique,
 allowed_by uuid not null references auth.users,
 evidence text not null check(length(btrim(evidence))>=8 and length(evidence)<=250),
 granted_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 primary key(organization_id,route),
 unique(organization_id,month_start,channel),
 check(isfinite(granted_at) and expires_at>granted_at and expires_at<=granted_at+interval '7 days')
);
create table app.payroll_test_withdrawal (
 organization_id uuid not null,route uuid not null,
 recorded_by uuid not null references auth.users,recorded_at timestamptz not null default clock_timestamp(),
 reason text not null check(length(btrim(reason))>=8 and length(reason)<=250),
 primary key(organization_id,route),foreign key(organization_id,route) references app.payroll_test_access
);
create table app.payroll_test_batch (
 organization_id uuid not null,route uuid not null,
 version text not null check(version ~ '^[0-9a-f]{64}$'),
 prepared_by uuid not null,prepared_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,route),foreign key(organization_id,route) references app.payroll_test_access,
 foreign key(organization_id,prepared_by) references public.memberships(organization_id,user_id)
);
create table app.payroll_test_review (
 organization_id uuid not null,route uuid not null,
 checked_by uuid not null,checked_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,route),foreign key(organization_id,route) references app.payroll_test_batch,
 foreign key(organization_id,checked_by) references public.memberships(organization_id,user_id)
);
create table app.payroll_test_unit (
 organization_id uuid not null,route uuid not null,
 id uuid not null default gen_random_uuid() unique, position integer not null check(position between 1 and 10000),
 packet jsonb not null check(packet->>'environment'='sandbox' and packet->>'id'=id::text),
 primary key(organization_id,route,id),unique(organization_id,route,position),
 foreign key(organization_id,route) references app.payroll_test_batch
);
create table app.payroll_test_attempt (
 organization_id uuid not null,route uuid not null,unit_id uuid not null,
 claim uuid not null default gen_random_uuid() unique,
 ordinal int not null check(ordinal between 1 and 5),
 mode text not null check(mode in ('submit','lookup')),
 started_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,route,unit_id,ordinal),
 unique(organization_id,route,unit_id,claim),
 foreign key(organization_id,route,unit_id) references app.payroll_test_unit
);
create table app.payroll_test_result (
 organization_id uuid not null,route uuid not null,unit_id uuid not null,claim uuid not null,
 outcome text not null check(outcome in ('matched','declined','unknown','not_accepted')),
 receipt text check(receipt ~ '^[A-Za-z][A-Za-z0-9_-]{7,79}$'),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,route,unit_id,claim),
 foreign key(organization_id,route,unit_id,claim) references app.payroll_test_attempt(organization_id,route,unit_id,claim),
 check((outcome in ('matched','declined'))=(receipt is not null)),
 unique(organization_id,receipt)
);
create unique index payroll_test_terminal on app.payroll_test_result(organization_id,route,unit_id)
 where outcome in ('matched','declined');
do $$ declare n text;
begin
 foreach n in array array['payroll_test_access','payroll_test_withdrawal','payroll_test_batch','payroll_test_review',
    'payroll_test_unit','payroll_test_attempt','payroll_test_result'] loop
   execute format('alter table app.%I enable row level security',n);
   execute format('revoke all on app.%I from public,anon,authenticated,service_role',n);
   execute format('create trigger test_barrier before insert on app.%I for each row execute function app.accounting_write_barrier()',n);
   execute format('create trigger keep_test before update or delete on app.%I for each row execute function app.forbid_mutation()',n);
 end loop;
end $$;

-- The same eligibility check is repeated for both reviewers at approval and
-- claim time. A grant holder or payee cannot prepare or review the exercise.
create function app.payroll_test_reviewer(g app.payroll_test_access,person uuid)
returns boolean language sql stable set search_path='' as $$
 select person is not null and person<>g.allowed_by and app.payroll_release_actor(g.organization_id,person)
  and exists(select from public.memberships m where m.organization_id=g.organization_id and m.user_id=person
    and not ('payroll.export'=any(app.profile_denials(g.organization_id,m.id))))
  and not exists(select from app.ph_effective_monetary m where m.organization_id=g.organization_id
    and m.user_id=person and m.pay_date>=g.month_start and m.pay_date<g.month_start+interval '1 month')
$$;

-- Use only the canonical, complete, reviewed pay month. Unreviewed liabilities,
-- other compensation events, corrections, existing remittances or disputed
-- pay cannot be inferred from net totals. Any one exception holds the month.
create function app.payroll_test_source(g app.payroll_test_access)
returns jsonb language plpgsql stable set search_path='' as $$
declare tenant uuid:=g.organization_id; d date:=g.month_start; e date:=(d+interval '1 month')::date;
 agencies jsonb; origins jsonb; entries jsonb; journal jsonb; total numeric;
begin
 if g.route is null or g.granted_at>clock_timestamp() or g.expires_at<=clock_timestamp()
   or exists(select from app.payroll_test_withdrawal w where w.organization_id=tenant and w.route=g.route)
   or not exists(select from app.accounting_review_access a where a.organization_id=tenant
      and a.enabled_at<=clock_timestamp() and a.expires_at>clock_timestamp())
   or exists(select from app.ph_remittance_receipt r where r.organization_id=tenant and r.month_start=d)
   or exists(select from app.ph_annual_settlement x join app.ph_effective_monetary m on
       (x.organization_id,x.user_id,x.final_period,x.final_revision)=(m.organization_id,m.user_id,m.period_start,m.revision)
       where x.organization_id=tenant and m.pay_date>=d and m.pay_date<e)
   or exists(select from app.ph_statutory_journal x where x.organization_id=tenant and
       (x.event_on>=d and x.event_on<e or x.covered_from<e and x.covered_to>=d))
 then return null; end if;
 agencies:=app.reconciled_agencies(tenant,d);
 if agencies->>'state' is distinct from 'reviewed' or jsonb_array_length(agencies->'agencies') is distinct from 4 then return null;end if;
 select r.source_periods into origins from app.ph_month_report r where r.organization_id=tenant and r.month_start=d;
 if jsonb_array_length(origins) not between 1 and 10000 or exists(
  select from app.ph_effective_monetary m
   left join app.ph_payroll_journal j using(organization_id,period_start,user_id,revision)
   left join app.payroll_audit_records a using(organization_id,period_start,user_id,revision)
   left join lateral (
     select count(distinct line->>'account') accounts,count(*) n,
       bool_and(app.ph_stat_money((line->>'debit')::numeric) and app.ph_stat_money((line->>'credit')::numeric)
        and line->>'account' in ('wage_expense','employer_contribution_expense','net_payable','withholding_payable',
             'sss_payable','philhealth_payable','pagibig_payable')) valid,
       sum((line->>'debit')::numeric) debit,sum((line->>'credit')::numeric) credit,
       sum((line->>'credit')::numeric) filter(where line->>'account'='net_payable') net
     from jsonb_array_elements(j.lines) line
   ) z on true
  where m.organization_id=tenant and m.pay_date>=d and m.pay_date<e and (
    (a.released_at is not null and a.finding='verified' and a.prepared_by<>a.reviewed_by
     and a.completed_at<=a.released_at and not app.ph_unresolved_reversal(tenant,m.user_id)
     and m.net>0 and z.n=7 and z.accounts=7 and z.valid and z.net=m.net and z.debit=z.credit
     and z.debit=j.debit_total and z.credit=j.credit_total and j.debit_total=m.gross+m.employer_contributions) is not true
    or exists(select from app.ph_employee_payroll_dispute q
       left join app.ph_dispute_proposal p using(organization_id,period_start,user_id,revision,item_index)
       left join app.ph_dispute_decision x using(organization_id,period_start,user_id,revision,item_index)
       where (q.organization_id,q.period_start,q.user_id,q.revision)=(tenant,m.period_start,m.user_id,m.revision)
        and (x.decision is null or (x.decision='approved' and p.outcome='correction_required')))
    or exists(select from app.payroll_correction_item c where
       (c.organization_id,c.period_start,c.user_id,c.revision)=(tenant,m.period_start,m.user_id,m.revision))
  )
 ) then return null;end if;
 case g.channel
 when 'bank' then
   select jsonb_agg(jsonb_build_object('amount',round(m.net*100)::text,'detail','{}'::jsonb) order by m.period_start,m.user_id)
    into entries from app.ph_effective_monetary m where m.organization_id=tenant and m.pay_date>=d and m.pay_date<e;
 when 'filing' then
   select jsonb_agg(jsonb_build_object('amount',a->>'liability','detail',jsonb_build_object('agency',a->>'agency')) order by a->>'agency')
   into entries from jsonb_array_elements(agencies->'agencies') a;
 when 'ledger' then
   select jsonb_agg(jsonb_build_object('account',account,'debit',round(dr*100)::text,'credit',round(cr*100)::text) order by account),
     sum(dr) into journal,total from (
     select line->>'account' account,sum((line->>'debit')::numeric) dr,sum((line->>'credit')::numeric) cr
     from app.ph_effective_monetary m join app.ph_payroll_journal j using(organization_id,period_start,user_id,revision)
     cross join lateral jsonb_array_elements(j.lines) line
     where m.organization_id=tenant and m.pay_date>=d and m.pay_date<e group by line->>'account'
   ) accounts;
   entries:=jsonb_build_array(jsonb_build_object('amount',round(total*100)::text,'detail',jsonb_build_object('lines',journal)));
 else return null;
 end case;
 return jsonb_build_object('entries',entries,'version',encode(sha256(convert_to(
   jsonb_build_array(tenant,d,g.channel,g.route,origins,entries)::text,'UTF8')),'hex'));
end $$;

-- An abandoned lease becomes a lookup. It must never silently become a
-- second submission. Only a definite negative acknowledgement allows that.
create view app.payroll_test_queue with (security_invoker=true) as
 select u.organization_id,u.route,u.id,u.position,u.packet,t.claim,coalesce(t.ordinal,0) attempts,
   case when r.outcome='matched' then 'matched'
        when r.outcome='declined' then 'blocked'
        when r.outcome is null and t.started_at>clock_timestamp()-interval '60 seconds' then 'working'
        when t.ordinal>=5 then 'blocked'
        when r.outcome='not_accepted' then 'retry'
        when t.claim is not null then 'recovery'
        else 'queued' end state
 from app.payroll_test_unit u left join lateral (
    select q.claim,q.ordinal,q.started_at from app.payroll_test_attempt q
     where q.organization_id=u.organization_id and q.route=u.route and q.unit_id=u.id order by q.ordinal desc limit 1
 ) t on true left join app.payroll_test_result r on r.organization_id=u.organization_id and r.route=u.route
     and r.unit_id=u.id and r.claim=t.claim;
revoke all on app.payroll_test_queue from public,anon,authenticated,service_role;

create function app.payroll_test_status(tenant uuid,d date,c text,actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare g app.payroll_test_access;b app.payroll_test_batch;r app.payroll_test_review;src jsonb;
 phase text;v text;n int:=0;matches int:=0;blocked int:=0;retry int:=0;recovery int:=0;working int:=0;total text;
begin
 select * into g from app.payroll_test_access where organization_id=tenant and month_start=d and channel=c;
 if not found then phase:='unconfigured';
 else
   src:=app.payroll_test_source(g);
   select * into b from app.payroll_test_batch where organization_id=tenant and route=g.route;
   select * into r from app.payroll_test_review where organization_id=tenant and route=g.route;
   select count(*),count(*) filter(where q.state='matched'),count(*) filter(where q.state='blocked'),
     count(*) filter(where q.state='retry'),count(*) filter(where q.state='recovery'),count(*) filter(where q.state='working')
     into n,matches,blocked,retry,recovery,working from app.payroll_test_queue q where q.organization_id=tenant and q.route=g.route;
   if src is null or (b.route is not null and (b.version is distinct from src->>'version'
      or n<>jsonb_array_length(src->'entries') or not app.payroll_test_reviewer(g,b.prepared_by)))
      or (r.route is not null and (r.checked_by=b.prepared_by or not app.payroll_test_reviewer(g,r.checked_by)))
   then phase:='held';
   else
     n:=jsonb_array_length(src->'entries');
     select sum((entry->>'amount')::numeric)::text into total from jsonb_array_elements(src->'entries') entry;
     phase:=case when b.route is null then 'ready' when r.route is null then 'prepared'
          when matches=n then 'matched' when blocked>0 then 'blocked' when recovery>0 then 'recovery'
          when retry>0 then 'retry' when working>0 then 'working' else 'queued' end;
     if phase='ready' then v:=src->>'version';
     elsif phase='prepared' then
       v:=encode(sha256(convert_to(b.version||':'||b.prepared_by::text,'UTF8')),'hex');
     end if;
   end if;
 end if;
 return jsonb_build_object('channel',c,'state',phase,'records',n,'total',total,'version',v,
   'matched',matches,'blocked',blocked,'retry',retry,'recovery',recovery,'working',working,
   'canPrepare',phase='ready' and app.payroll_test_reviewer(g,actor),
   'canApprove',phase='prepared' and actor<>b.prepared_by and app.payroll_test_reviewer(g,actor));
end $$;

create function app.payroll_test_gate(tenant uuid,actor uuid,d date)
returns void language plpgsql set search_path='' as $$
begin
 if app.payroll_audit_scope(tenant,actor) is distinct from 'payroll' then
   raise exception 'payroll only' using errcode='42501';end if;
 perform app.check_posting_access(tenant);
 if d is null or d not between date '2026-01-01' and date '2026-10-01' or extract(day from d)<>1 then
   raise exception 'choose a closed test month' using errcode='22023';end if;
end $$;

create function public.payroll_test_status(p_organization_id uuid,p_actor uuid,p_month date)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform app.payroll_test_gate(p_organization_id,p_actor,p_month);
 return jsonb_build_object('organizationId',p_organization_id,'actor',p_actor,'month',p_month,
  'environment','sandbox','external',false,'channels',(select jsonb_agg(app.payroll_test_status(p_organization_id,p_month,c,p_actor) order by c)
    from unnest(array['bank','filing','ledger']) c));
end $$;

create function public.payroll_test_review(p_organization_id uuid,p_actor uuid,p_month date,p_channel text,p_op text,p_version text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare g app.payroll_test_access;status jsonb;src jsonb;
begin
 perform app.payroll_test_gate(p_organization_id,p_actor,p_month);
 if p_channel is null or p_channel not in ('bank','filing','ledger') or p_op is null or p_op not in ('prepare','approve') then
   raise exception 'invalid operation' using errcode='22023';end if;
 select * into g from app.payroll_test_access where organization_id=p_organization_id and month_start=p_month and channel=p_channel;
 if not found or not app.payroll_test_reviewer(g,p_actor) then raise exception 'unauthorized' using errcode='42501';end if;
 status:=app.payroll_test_status(p_organization_id,p_month,p_channel,p_actor);
 if p_version is null or p_version is distinct from status->>'version' then raise exception 'refresh test' using errcode='40001';end if;
 if p_op='prepare' and status->>'canPrepare'='true' then
   src:=app.payroll_test_source(g);
   if src->>'version' is distinct from p_version then raise exception 'refresh test' using errcode='40001';end if;
   insert into app.payroll_test_batch(organization_id,route,version,prepared_by) values(p_organization_id,g.route,p_version,p_actor);
   with unit as materialized (select gen_random_uuid() id,idx,entry from jsonb_array_elements(src->'entries') with ordinality s(entry,idx))
   insert into app.payroll_test_unit(organization_id,route,id,position,packet)
     select p_organization_id,g.route,id,idx,jsonb_build_object('id',id,'environment','sandbox','channel',p_channel,
       'month',p_month,'currency','PHP','amount',entry->>'amount','detail',case when p_channel='bank'
       then jsonb_build_object('testAlias',gen_random_uuid()) else entry->'detail' end) from unit;
 elsif p_op='approve' and status->>'canApprove'='true' then
   insert into app.payroll_test_review(organization_id,route,checked_by) values(p_organization_id,g.route,p_actor);
 else
   raise exception 'independent approval required' using errcode='42501';
 end if;
 return app.payroll_test_status(p_organization_id,p_month,p_channel,p_actor);
end $$;

-- Private operator side. No PostgREST grants, destinations or network access.
create function app.claim_payroll_test(tenant uuid,binding uuid)
returns jsonb language plpgsql set search_path='' as $$
declare g app.payroll_test_access; a app.payroll_test_attempt; q app.payroll_test_queue; status jsonb;
begin
 perform app.accounting_tenant_lock(tenant);
 select * into g from app.payroll_test_access where organization_id=tenant and route=binding;
 if not found then raise exception 'test binding unavailable' using errcode='42501';end if;
 status:=app.payroll_test_status(tenant,g.month_start,g.channel,null);
 if status->>'state' not in ('queued','working','recovery','retry','blocked','matched') then
   raise exception 'test not approved' using errcode='42501';end if;
 select * into q from app.payroll_test_queue u where u.organization_id=tenant and u.route=binding
    and u.state in ('queued','retry','recovery') order by attempts,position limit 1;
 if not found then return null;end if;
 insert into app.payroll_test_attempt(organization_id,route,unit_id,ordinal,mode)
   values(tenant,binding,q.id,q.attempts+1,case when q.state='recovery' then 'lookup' else 'submit' end) returning * into a;
 return jsonb_build_object('claim',a.claim,'mode',a.mode,'packet',q.packet);
end $$;

-- Accept evidence even after a binding expires. No further claim can be
-- issued after withdrawal. Require the complete synthetic packet echoed back.
create function app.finish_payroll_test(tenant uuid,binding uuid,attempt uuid,reply jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare a app.payroll_test_attempt;prior app.payroll_test_result;p jsonb;s text:=reply->>'state';ref text:=reply->>'receipt';
begin
 perform app.accounting_tenant_lock(tenant);
 select * into a from app.payroll_test_attempt where organization_id=tenant and route=binding and claim=attempt;
 if not found then raise exception 'test claim unavailable' using errcode='42501';end if;
 select packet into p from app.payroll_test_unit where organization_id=tenant and route=binding and id=a.unit_id;
 if reply->'packet' is distinct from p or s is null or s not in ('matched','declined','unknown','not_accepted')
   or reply is distinct from jsonb_build_object('state',s,'receipt',ref,'packet',p)
   or (s in ('matched','declined'))<>(ref is not null) or (ref is not null and ref!~'^[A-Za-z][A-Za-z0-9_-]{7,79}$')
 then raise exception 'invalid test receipt' using errcode='22023';end if;
 select * into prior from app.payroll_test_result where organization_id=tenant and route=binding and claim=attempt;
 if found then
   if prior.outcome<>s or prior.receipt is distinct from ref then
     raise exception 'conflicting result' using errcode='40001';end if;
 elsif exists(select from app.payroll_test_attempt where organization_id=tenant and route=binding and unit_id=a.unit_id and ordinal>a.ordinal)
 then raise exception 'recovery already in progress' using errcode='40001';
 else
   insert into app.payroll_test_result(organization_id,route,unit_id,claim,outcome,receipt)
   values(tenant,binding,a.unit_id,attempt,s,ref);
 end if;
 return jsonb_build_object('state',s,'claim',attempt);
end $$;

revoke all on function app.payroll_test_reviewer(app.payroll_test_access,uuid),
 app.payroll_test_source(app.payroll_test_access),app.payroll_test_status(uuid,date,text,uuid),app.payroll_test_gate(uuid,uuid,date),
 public.payroll_test_status(uuid,uuid,date),public.payroll_test_review(uuid,uuid,date,text,text,text),
 app.claim_payroll_test(uuid,uuid),app.finish_payroll_test(uuid,uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.payroll_test_status(uuid,uuid,date),public.payroll_test_review(uuid,uuid,date,text,text,text) to authenticated;
