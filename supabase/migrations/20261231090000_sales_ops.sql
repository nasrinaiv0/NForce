-- Pending. A territory is an additional limit on existing CRM access. It
-- grants no permissions. Captured credits stay outside payroll and banking.
create table app.sales_plans (
 organization_id uuid not null references public.organizations,
 territory uuid not null,
 version int not null check(version>0),
 name text not null check(length(btrim(name)) between 2 and 80),
 rep uuid,
 starts date not null,
 ends date not null check(ends>=starts and ends-starts<366),
 quota_minor bigint not null check(quota_minor between 1 and 9007199254740991),
 rate_bps int not null check(rate_bps between 0 and 10000),
 actor uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,territory,version),
 foreign key(organization_id,rep) references public.memberships(organization_id,user_id),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
create view app.sales_current as
 select distinct on(organization_id,territory) * from app.sales_plans
 order by organization_id,territory,version desc;
revoke all on app.sales_current from public,anon,authenticated,service_role;
create table app.sales_scope (
 organization_id uuid not null,
 member uuid not null,
 version int not null check(version>0),
 restricted boolean not null,
 actor uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,member,version),
 foreign key(organization_id,member) references public.memberships(organization_id,user_id),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
create table app.sales_regions (
 organization_id uuid not null,
 account_id uuid not null,
 version int not null check(version>0),
 territory uuid,
 plan_version int,
 actor uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(organization_id,account_id,version),
 check((territory is null)=(plan_version is null)),
 foreign key(organization_id,territory,plan_version) references app.sales_plans(organization_id,territory,version),
 foreign key(organization_id,account_id) references public.crm_accounts(organization_id,id),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
create view app.sales_mapping as
 select distinct on(organization_id,account_id) * from app.sales_regions
 order by organization_id,account_id,version desc;
revoke all on app.sales_mapping from public,anon,authenticated,service_role;
alter table public.crm_deals add unique (organization_id,id);
create table app.sales_credits (
 organization_id uuid not null,
 deal uuid primary key,
 account_id uuid not null,
 territory uuid not null,
 plan_version int not null,
 rep uuid not null,
 base_minor bigint not null check(base_minor between 0 and 9007199254740991),
 credit_minor bigint not null check(credit_minor between 0 and base_minor),
 earned date not null,
 actor uuid not null,
 captured_at timestamptz not null default clock_timestamp(),
 unique(organization_id,deal),
 foreign key(organization_id,deal) references public.crm_deals(organization_id,id),
 foreign key(organization_id,territory,plan_version) references app.sales_plans(organization_id,territory,version),
 foreign key(organization_id,account_id) references public.crm_accounts(organization_id,id),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id),
 foreign key(organization_id,rep) references public.memberships(organization_id,user_id)
);
create table app.sales_reversals (
 organization_id uuid not null,
 deal uuid primary key,
 reason text not null check(length(btrim(reason)) between 8 and 500),
 actor uuid not null,
 reversed_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,deal) references app.sales_credits(organization_id,deal),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
create table app.sales_receipts (
 organization_id uuid not null,
 actor uuid not null,
 receipt text not null check(length(btrim(receipt)) between 8 and 128),
 fingerprint bytea not null,
 result uuid not null,
 primary key(organization_id,actor,receipt),
 foreign key(organization_id,actor) references public.memberships(organization_id,user_id)
);
do $$
declare t text;
begin
 foreach t in array array['sales_plans','sales_scope','sales_regions','sales_credits','sales_reversals','sales_receipts'] loop
   execute format('alter table app.%I enable row level security',t);
   execute format('revoke all on app.%I from public,anon,authenticated,service_role',t);
   execute format('create trigger sales_preserve before update or delete on app.%I for each row execute function app.forbid_mutation()',t);
   execute format('create trigger sales_barrier before insert on app.%I for each row execute function app.accounting_write_barrier()',t);
 end loop;
end $$;
create function app.sales_admin(tenant uuid) returns boolean language sql stable set search_path='' as $$
 select app.has_role(tenant,auth.uid(),array['owner']) and app.has_permission(tenant,'crm.view')
  and app.has_permission(tenant,'crm.manage') and app.profile_allowed(tenant,'crm.edit')
$$;
-- Used for eligibility only. Never uses active membership or grants belonging
-- to the actor to authorize another employee.
create function app.sales_reader(tenant uuid,person uuid) returns boolean language sql stable set search_path='' as $$
 select exists(select from public.memberships m
   left join lateral app.member_profile(tenant,m.id) pr on true
   where m.user_id=person and m.organization_id=tenant and m.status='active' and not ('crm.view'=any(coalesce(pr.blocked,'{}')))
    and (pr.sales in ('view','edit') or exists(select from app.workspace_limits l
           where l.org=tenant and l.scope='employee' and l.target=person::text and l.sales in ('view','edit'))
       or exists(select from public.membership_roles mr join public.role_grants g on g.role_id=mr.role_id
          where mr.membership_id=m.id and g.permission='crm.view' and g.scope='organization')
       or exists(select from public.delegations d where d.membership_id=m.id and d.permission='crm.view'
           and d.scope='organization' and now()>=d.starts_at and now()<d.expires_at)))
$$;
create function app.sales_restricted(tenant uuid,person uuid) returns boolean language sql stable set search_path='' as $$
 select coalesce((select restricted from app.sales_scope where organization_id=tenant and member=person order by version desc limit 1),false)
$$;
create function app.sales_allowed(tenant uuid,account uuid) returns boolean
 language sql stable security definer set search_path='' as $$
 select app.has_permission(tenant,'crm.view') and (
   app.has_role(tenant,auth.uid(),array['owner']) or not app.sales_restricted(tenant,auth.uid()) or
   exists(select from app.sales_mapping r join app.sales_current p using (organization_id,territory)
          where r.organization_id=tenant and r.account_id=account and p.rep=auth.uid()))
$$;
alter policy crm_accounts_read on public.crm_accounts using(app.sales_allowed(organization_id,id));
alter policy crm_deals_read on public.crm_deals using(app.sales_allowed(organization_id,account_id));
create function app.sales_check_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if app.is_member(new.organization_id) and (not app.has_permission(new.organization_id,'crm.manage')
   or not app.sales_allowed(new.organization_id,new.account_id)
   or (tg_op='UPDATE' and not app.sales_allowed(old.organization_id,old.account_id))) then
   raise exception 'Account unavailable' using errcode='42501'; end if;
 return new;
end $$;
create trigger sales_barrier before insert or update or delete on public.crm_deals
 for each row execute function app.accounting_write_barrier();
create trigger sales_guard before insert or update on public.crm_deals
 for each row execute function app.sales_check_change();
create function app.credit_sales_win() returns trigger language plpgsql security definer set search_path='' as $$
declare
 plan app.sales_plans;
 day date;
begin
 if new.stage<>'won' or (tg_op='UPDATE' and old.stage='won') or new.currency<>'PHP' or auth.uid() is null then return new; end if;
 select p.* into plan from app.sales_mapping r join app.sales_current p using(organization_id,territory)
  where r.organization_id=new.organization_id and r.account_id=new.account_id;
 if plan.rep is null or not app.sales_reader(new.organization_id,plan.rep) then return new; end if;
 select (statement_timestamp() at time zone time_zone)::date into day from public.organizations where id=new.organization_id;
 if day between plan.starts and plan.ends then
  insert into app.sales_credits(organization_id,deal,account_id,territory,plan_version,rep,base_minor,credit_minor,earned,actor)
   values(new.organization_id,new.id,new.account_id,plan.territory,plan.version,plan.rep,new.amount_minor,
    round(new.amount_minor::numeric*plan.rate_bps/10000)::bigint,day,auth.uid());
 end if;
 return new;
end $$;
create trigger sales_win after insert or update of stage on public.crm_deals
 for each row execute function app.credit_sales_win();

-- A transfer or suspension cannot silently restore the former rep's access
-- to the full CRM. Leave the restriction in place, vacate the assignment.
create function app.vacate_sales_plan() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into app.sales_plans(organization_id,territory,version,name,rep,starts,ends,quota_minor,rate_bps,actor)
  select organization_id,territory,version+1,name,null,starts,ends,quota_minor,rate_bps,coalesce(auth.uid(),new.user_id)
  from app.sales_current where organization_id=new.organization_id and rep=new.user_id;
 return null;
end $$;
create trigger vacate_sales after update of status on public.memberships
 for each row when (old.status='active' and new.status<>'active') execute function app.vacate_sales_plan();

create or replace function public.crm_deal_activity(p_organization_id uuid,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select from public.crm_deals where organization_id=p_organization_id and id=p_id
       and app.sales_allowed(p_organization_id,account_id)) then raise exception 'forbidden' using errcode='42501'; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('at',occurred_at,'stage',data->>'stage',
    'action',split_part(action,'.',2)) order by occurred_at desc,id desc),'[]'::jsonb)
    from public.audit_events where organization_id=p_organization_id and entity='crm_deal' and entity_id=p_id::text
      and action in ('crm.deal_created','crm.deal_moved','crm.deal_updated'));
end $$;

-- Check authority before returning stage/version errors about a deal.
alter function public.move_deal(uuid,public.deal_stage,text) set schema app;
alter function public.save_crm_deal(uuid,uuid,integer,text,text,bigint,date,public.deal_stage,text) set schema app;
create function public.move_deal(p_deal_id uuid,p_stage public.deal_stage,p_reason text default null)
returns public.crm_deals language plpgsql security definer set search_path='' as $$
declare tenant uuid;
begin
 select organization_id into tenant from public.crm_deals where id=p_deal_id;
 if not app.is_member(tenant) or tenant is null then raise exception 'forbidden' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(tenant);
 if not exists(select from public.crm_deals d where id=p_deal_id and app.sales_allowed(tenant,d.account_id))
  then raise exception 'forbidden' using errcode='42501'; end if;
 return app.move_deal(p_deal_id,p_stage,p_reason);
end $$;
create function public.save_crm_deal(p_organization_id uuid,p_id uuid,p_version integer,p_name text,
  p_account text,p_amount_minor bigint,p_close_date date,p_stage public.deal_stage,p_reason text)
returns uuid language plpgsql security definer set search_path='' as $$
begin
 if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(p_organization_id);
 if not app.has_permission(p_organization_id,'crm.view') or
  (p_id is not null and not exists(select from public.crm_deals d where id=p_id and organization_id=p_organization_id
    and app.sales_allowed(p_organization_id,d.account_id))) or
  (app.sales_restricted(p_organization_id,auth.uid()) and not app.has_role(p_organization_id,auth.uid(),array['owner'])
   and not exists(select from public.crm_accounts c where organization_id=p_organization_id
    and lower(btrim(c.name))=lower(btrim(p_account)) and app.sales_allowed(p_organization_id,c.id))) then
  raise exception 'Account unavailable' using errcode='42501'; end if;
 return app.save_crm_deal(p_organization_id,p_id,p_version,p_name,p_account,p_amount_minor,p_close_date,p_stage,p_reason);
end $$;

create function public.sales_workspace(p_organization_id uuid,p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; manage boolean;
begin
 if auth.uid() is null or p_actor is distinct from auth.uid() or not app.has_permission(tenant,'crm.view') then
  raise exception 'forbidden' using errcode='42501'; end if;
 manage:=app.sales_admin(tenant);
 return jsonb_build_object('organizationId',tenant,'userId',p_actor,'manage',manage,
  'limited',not app.has_role(tenant,p_actor,array['owner']) and app.sales_restricted(tenant,p_actor),
  'members',coalesce((
    select jsonb_agg(jsonb_build_object('id',m.user_id,'name',p.display_name,'enabled',app.sales_reader(tenant,m.user_id),
      'limited',coalesce(s.restricted,false),'version',coalesce(s.version,0)) order by p.display_name,m.user_id)
    from public.memberships m join public.profiles p on p.id=m.user_id
    left join lateral (select version,restricted from app.sales_scope where organization_id=tenant and member=m.user_id
       order by version desc limit 1) s on true
    where manage and m.status='active' and m.organization_id=tenant and not app.has_role(tenant,m.user_id,array['owner'])),'[]'),
  'plans',coalesce((
    select jsonb_agg(jsonb_build_object('id',territory,'version',version,'name',name,'userId',rep,
      'from',starts,'to',ends,'quotaMinor',quota_minor,'rateBps',rate_bps) order by name,territory)
    from app.sales_current where organization_id=tenant and (manage or rep=p_actor)),'[]'),
  'accounts',coalesce((
    select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'version',coalesce(r.version,0),'planId',r.territory)
      order by a.name,a.id)
    from public.crm_accounts a left join app.sales_mapping r on r.organization_id=tenant and r.account_id=a.id
    where a.organization_id=tenant and (manage or exists(select from app.sales_current p where p.organization_id=tenant
       and p.territory=r.territory and p.rep=p_actor))),'[]'),
  'credits',coalesce((
    select jsonb_agg(jsonb_build_object('id',c.deal,'dealName',case when app.sales_allowed(tenant,c.account_id) then d.name end,
     'planId',c.territory,'planName',p.name,'planVersion',c.plan_version,
     'userId',c.rep,'rep',pr.display_name,'baseMinor',c.base_minor,'creditMinor',c.credit_minor,
     'rateBps',p.rate_bps,'date',c.earned,'reversed',x.deal is not null,
     'reason',case when manage then x.reason end) order by c.captured_at desc,c.deal)
    from app.sales_credits c join app.sales_plans p on p.organization_id=tenant and p.territory=c.territory and p.version=c.plan_version
     join public.crm_deals d on d.organization_id=tenant and d.id=c.deal
     join public.profiles pr on pr.id=c.rep
     left join app.sales_reversals x on x.organization_id=tenant and x.deal=c.deal
    where c.organization_id=tenant and (manage or c.rep=p_actor)),'[]'));
end $$;

create function public.change_sales(p_organization_id uuid,p_actor uuid,p_command jsonb,p_receipt text)
returns uuid language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; a text:=p_command->>'action';
 fields text[];
 prior app.sales_receipts;
 fp bytea:=sha256(convert_to(p_command::text,'UTF8'));
 rid uuid;
 plan_id uuid;
 person uuid;
 version_now int;
 plan_version int;
 starts date;
 ends date;
 quota numeric;
 rate numeric;
 body text;
begin
 if auth.uid() is null or p_actor is distinct from auth.uid() or not app.sales_admin(tenant)
   then raise exception 'forbidden' using errcode='42501'; end if;
 if a is null or p_receipt is null or length(btrim(p_receipt)) not between 8 and 128
   or jsonb_typeof(p_command)<>'object' or octet_length(p_command::text)>6000 then
   raise exception 'Invalid operation' using errcode='22023'; end if;
 perform app.accounting_tenant_lock(tenant);
 if not app.sales_admin(tenant) then raise exception 'forbidden' using errcode='42501'; end if;
 select * into prior from app.sales_receipts where organization_id=tenant and actor=p_actor and receipt=p_receipt;
 if found then
   if prior.fingerprint<>fp then raise exception 'Receipt conflict' using errcode='22023'; end if;
   return prior.result;
 end if;
 fields:=case a when 'plan' then array['id','version','name','userId','from','to','quotaMinor','rateBps']
  when 'account' then array['id','version','planId','planVersion']
  when 'scope' then array['id','version','limited']
  when 'reverse' then array['id','reason'] end;
 if fields is null or p_command-'action'-fields<>'{}' or not p_command ?& fields then
   raise exception 'Unexpected fields' using errcode='22023'; end if;
 rid:=(p_command->>'id')::uuid;
 if a='plan' then
   person:=(p_command->>'userId')::uuid;
   if person is not null and (not exists(select from public.memberships where organization_id=tenant and user_id=person and status='active')
        or app.has_role(tenant,person,array['owner'])) then raise exception 'forbidden' using errcode='42501'; end if;
   if rid is not null then
     select version into version_now from app.sales_current where organization_id=tenant and territory=rid;
     if not found then raise exception 'forbidden' using errcode='42501'; end if;
   else rid:=gen_random_uuid(); version_now:=0; end if;
   if p_command->'version' is distinct from to_jsonb(version_now) then raise exception 'Stale plan' using errcode='40001'; end if;
   body:=btrim(p_command->>'name');
   starts:=(p_command->>'from')::date; ends:=(p_command->>'to')::date;
   quota:=(p_command->>'quotaMinor')::numeric; rate:=(p_command->>'rateBps')::numeric;
   if jsonb_typeof(p_command->'name')<>'string' or length(body) not between 2 and 80 or starts is null or ends is null
    or (p_command->>'from') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (p_command->>'to') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or starts<date '1900-01-01' or ends<starts or ends-starts>=366
    or jsonb_typeof(p_command->'quotaMinor')<>'number' or quota not between 1 and 9007199254740991 or quota<>round(quota)
    or jsonb_typeof(p_command->'rateBps')<>'number' or rate not between 0 and 10000 or rate<>round(rate)
    or exists(select from app.sales_current p where p.organization_id=tenant and lower(p.name)=lower(body) and p.territory<>rid) then
    raise exception 'Invalid or duplicate sales plan' using errcode='22023'; end if;
   insert into app.sales_plans(organization_id,territory,version,name,rep,starts,ends,quota_minor,rate_bps,actor)
    values(tenant,rid,version_now+1,body,person,starts,ends,quota,rate,p_actor);
   if person is not null and not app.sales_restricted(tenant,person) then
     insert into app.sales_scope(organization_id,member,version,restricted,actor)
       select tenant,person,coalesce(max(version),0)+1,true,p_actor from app.sales_scope where organization_id=tenant and member=person;
   end if;
 elsif a='account' then
   if not exists(select from public.crm_accounts where organization_id=tenant and id=rid)
    then raise exception 'forbidden' using errcode='42501'; end if;
   plan_id:=(p_command->>'planId')::uuid;
   if plan_id is not null then
     select version into plan_version from app.sales_current where organization_id=tenant and territory=plan_id;
     if not found then raise exception 'forbidden' using errcode='42501'; end if;
   end if;
   select coalesce(max(version),0) into version_now from app.sales_regions where organization_id=tenant and account_id=rid;
   if p_command->'version' is distinct from to_jsonb(version_now) or
    p_command->'planVersion' is distinct from coalesce(to_jsonb(plan_version),'null'::jsonb) then raise exception 'Stale assignment' using errcode='40001'; end if;
   insert into app.sales_regions(organization_id,account_id,version,territory,plan_version,actor)
    values(tenant,rid,version_now+1,plan_id,plan_version,p_actor);
 elsif a='scope' then
   if not exists(select from public.memberships where organization_id=tenant and user_id=rid and status='active')
     or app.has_role(tenant,rid,array['owner']) then raise exception 'forbidden' using errcode='42501'; end if;
   if jsonb_typeof(p_command->'limited')<>'boolean' or (not (p_command->>'limited')::boolean
      and exists(select from app.sales_current where organization_id=tenant and rep=rid))
    then raise exception 'Unassign the representative first' using errcode='22023'; end if;
   select coalesce(max(version),0) into version_now from app.sales_scope where organization_id=tenant and member=rid;
   if p_command->'version' is distinct from to_jsonb(version_now) then raise exception 'Stale scope' using errcode='40001'; end if;
   insert into app.sales_scope(organization_id,member,version,restricted,actor)
    values(tenant,rid,version_now+1,(p_command->>'limited')::boolean,p_actor);
 else
   if not exists(select from app.sales_credits where organization_id=tenant and deal=rid)
     then raise exception 'forbidden' using errcode='42501'; end if;
   body:=btrim(p_command->>'reason');
   if jsonb_typeof(p_command->'reason')<>'string' or length(body) not between 8 and 500 then
    raise exception 'Provide a reason' using errcode='22023'; end if;
   insert into app.sales_reversals(organization_id,deal,reason,actor) values(tenant,rid,body,p_actor);
 end if;
 insert into app.sales_receipts values(tenant,p_actor,p_receipt,fp,rid);
 insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
 values(tenant,p_actor,'sales.'||a,'sales',rid::text,jsonb_build_object('version',version_now+1));
 return rid;
end $$;

revoke all on function app.sales_admin(uuid),app.sales_reader(uuid,uuid),app.sales_restricted(uuid,uuid),
 app.sales_allowed(uuid,uuid),app.sales_check_change(),app.credit_sales_win(),app.vacate_sales_plan(),
 app.move_deal(uuid,public.deal_stage,text),app.save_crm_deal(uuid,uuid,integer,text,text,bigint,date,public.deal_stage,text),
 public.move_deal(uuid,public.deal_stage,text),public.save_crm_deal(uuid,uuid,integer,text,text,bigint,date,public.deal_stage,text),
 public.crm_deal_activity(uuid,uuid),public.sales_workspace(uuid,uuid),public.change_sales(uuid,uuid,jsonb,text)
 from public,anon,authenticated,service_role;
grant execute on function app.sales_allowed(uuid,uuid),
 public.move_deal(uuid,public.deal_stage,text),public.save_crm_deal(uuid,uuid,integer,text,text,bigint,date,public.deal_stage,text),
 public.crm_deal_activity(uuid,uuid),public.sales_workspace(uuid,uuid),public.change_sales(uuid,uuid,jsonb,text)
 to authenticated;
