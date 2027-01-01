-- Pending. No provider, tenant policy, device, or user consent is preconfigured.
-- These tables contain no provider keys, arbitrary URLs, free-form message bodies
-- or invitation claim tokens. Provider bindings require an operator verification.
create table app.delivery_provider (
 org uuid not null references public.organizations on delete cascade,
 channel text not null check(channel in ('email','push')),
 route text not null check(route ~ '^[a-z][a-z0-9_-]{2,62}$'),
 verified_at timestamptz not null default clock_timestamp(),
 valid_until timestamptz not null check(isfinite(valid_until) and valid_until>verified_at),
 primary key(org,channel)
);
create table app.delivery_endpoint (
 org uuid not null,user_id uuid not null,
 route text not null check(route ~ '^[a-z][a-z0-9_-]{2,62}$'),
 handle uuid not null, -- opaque handle for a provider-verified device group
 verified_at timestamptz not null default clock_timestamp(),
 valid_until timestamptz not null check(isfinite(valid_until) and valid_until>verified_at),
 primary key(org,user_id),unique(route,handle),
 foreign key(org,user_id) references public.memberships(organization_id,user_id) on delete cascade
);
create table app.delivery_policy (
 org uuid primary key references public.organizations on delete cascade,
 version int not null check(version>0),email boolean not null,push boolean not null,invitations boolean not null
);
create table app.delivery_consent (
 org uuid not null,user_id uuid not null,version int not null check(version>0),email boolean not null,push boolean not null,
 updated_at timestamptz not null default clock_timestamp(),
 primary key(org,user_id),foreign key(org,user_id) references public.memberships(organization_id,user_id) on delete cascade
);
create table app.delivery_outbox (
 org uuid not null references public.organizations on delete cascade,
 id uuid not null default gen_random_uuid(),
 template text not null check(template in ('invitation','approval')),
 source_id uuid not null,user_id uuid,channel text not null check(channel in ('email','push')),
 route text not null,policy_version int not null,consent_version int,
 created_at timestamptz not null default clock_timestamp(),
 available_at timestamptz not null default clock_timestamp(),
 state text not null default 'waiting' check(state in ('waiting','leased','accepted','failed','cancelled')),
 attempts int not null default 0 check(attempts between 0 and 5),
 lease uuid,lease_until timestamptz,prepared_at timestamptz,receipt text,
 primary key(org,id),unique(org,template,source_id,channel),
 check((template='invitation' and channel='email' and user_id is null and consent_version is null)
   or (template='approval' and user_id is not null and consent_version is not null)),
 check((state='leased')=(lease is not null) and (state='leased')=(lease_until is not null)),
 check((state='accepted')=(receipt is not null) and (receipt is null or receipt ~ '^[a-zA-Z0-9_-]{8,100}$'))
);
create index delivery_due on app.delivery_outbox(org,state,available_at) where state in ('waiting','leased');
create unique index delivery_receipts on app.delivery_outbox(org,route,receipt) where receipt is not null;

do $$declare t text;
begin
 foreach t in array array['delivery_provider','delivery_endpoint','delivery_policy','delivery_consent','delivery_outbox'] loop
   execute format('alter table app.%I enable row level security',t);
   execute format('revoke all on app.%I from public,anon,authenticated,service_role',t);
 end loop;
end $$;

create function app.delivery_route(tenant uuid,kind text) returns text language sql stable set search_path='' as $$
 select route from app.delivery_provider where org=tenant and channel=kind and verified_at<=statement_timestamp()
   and valid_until>statement_timestamp()
$$;

-- Only a verified address or an operator-bound, unexpired push handle may be used.
-- Rechecked before each transmission. A tenant cannot supply a destination.
create function app.delivery_contact(tenant uuid,person uuid,kind text) returns text
language sql stable set search_path='' as $$
 select case kind when 'email' then
   (select lower(u.email) from auth.users u where u.id=person and to_jsonb(u)->>'email_confirmed_at' is not null
    and length(u.email)<=254 and u.email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$')
 when 'push' then (select handle::text from app.delivery_endpoint where org=tenant and user_id=person
    and route=app.delivery_route(tenant,kind) and verified_at<=statement_timestamp() and valid_until>statement_timestamp()) end
 from public.memberships where organization_id=tenant and user_id=person and status='active'
$$;

create function public.notification_delivery(p_organization_id uuid,p_actor uuid)
returns jsonb language plpgsql security definer stable set search_path='' as $$
declare tenant uuid:=p_organization_id; v app.delivery_policy; c app.delivery_consent;
 e boolean; p boolean; admin jsonb;
begin
 if p_actor is null or auth.uid() is distinct from p_actor or not app.is_member(tenant)
   then raise exception 'Delivery unavailable' using errcode='42501'; end if;
 select * into v from app.delivery_policy where org=tenant;
 select * into c from app.delivery_consent where org=tenant and user_id=p_actor;
 e:=app.delivery_route(tenant,'email') is not null;
 p:=app.delivery_route(tenant,'push') is not null;
 if app.has_permission(tenant,'admin.settings') then
   select jsonb_build_object('version',coalesce(v.version,0),'email',coalesce(v.email,false),
     'push',coalesce(v.push,false),'invitations',coalesce(v.invitations,false),
     'emailReady',e,'pushReady',p,
     'pending',count(*) filter(where state in ('waiting','leased')),
     'failed',count(*) filter(where state='failed'),
     'accepted',count(*) filter(where state='accepted')) into admin
    from app.delivery_outbox where org=tenant and created_at>=now()-interval '7 days';
 end if;
 return jsonb_build_object('organizationId',tenant,'actor',p_actor,'version',coalesce(c.version,0),
   'email',coalesce(c.email,false),'push',coalesce(c.push,false),
   'canEmail',e and coalesce(v.email,false) and app.delivery_contact(tenant,p_actor,'email') is not null,
   'canPush',p and coalesce(v.push,false) and app.delivery_contact(tenant,p_actor,'push') is not null,
   'admin',admin);
end $$;

create function public.save_notification_delivery(p_organization_id uuid,p_actor uuid,p_scope text,p_version int,
 p_email boolean,p_push boolean,p_invitations boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; s jsonb;
begin
 if p_actor is null or auth.uid() is distinct from p_actor or not app.is_member(tenant)
   then raise exception 'Delivery unavailable' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(tenant);
 s:=public.notification_delivery(tenant,p_actor);
 if p_scope is null or p_scope not in ('organization','personal') or p_email is null or p_push is null or p_invitations is null
   then raise exception 'Invalid settings' using errcode='22023'; end if;
 if p_scope='organization' then
   s:=s->'admin';
   if s='null' then raise exception 'Delivery unavailable' using errcode='42501'; end if;
   if p_version is distinct from (s->>'version')::int then raise exception 'Reload' using errcode='40001'; end if;
   if ((p_email and not (s->>'email')::boolean or p_invitations and not (s->>'invitations')::boolean)
        and not (s->>'emailReady')::boolean) or (p_push and not (s->>'push')::boolean and not (s->>'pushReady')::boolean)
     then raise exception 'Provider unavailable' using errcode='22023'; end if;
   insert into app.delivery_policy values(tenant,p_version+1,p_email,p_push,p_invitations)
    on conflict(org) do update set version=excluded.version,email=excluded.email,push=excluded.push,invitations=excluded.invitations;
 else
   if p_version is distinct from (s->>'version')::int then raise exception 'Reload' using errcode='40001'; end if;
   if p_invitations or (p_email and not (s->>'email')::boolean and not (s->>'canEmail')::boolean)
     or (p_push and not (s->>'push')::boolean and not (s->>'canPush')::boolean)
     then raise exception 'No confirmed destination' using errcode='22023'; end if;
   insert into app.delivery_consent(org,user_id,version,email,push) values(tenant,p_actor,p_version+1,p_email,p_push)
    on conflict(org,user_id) do update set version=excluded.version,email=excluded.email,push=excluded.push,updated_at=clock_timestamp();
 end if;
 insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
   values(tenant,p_actor,'notification.settings','organizations',tenant,jsonb_build_object('scope',p_scope,'version',p_version+1));
 return public.notification_delivery(tenant,p_actor);
end $$;

create function app.disable_delivery() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from app.delivery_consent where org=old.organization_id and user_id=old.user_id;
 delete from app.delivery_endpoint where org=old.organization_id and user_id=old.user_id;
 update app.delivery_outbox set state='cancelled',lease=null,lease_until=null
   where org=old.organization_id and user_id=old.user_id and state in ('leased','waiting');
 return null;
end $$;
create trigger disable_delivery_access after update of status on public.memberships
 for each row when (new.status<>'active') execute function app.disable_delivery();
create trigger remove_delivery_access before delete on public.memberships for each row execute function app.disable_delivery();

create function app.queue_delivery() returns trigger language plpgsql security definer set search_path='' as $$
declare tenant uuid:=new.organization_id;
begin
 if tg_table_name='employee_invitations' then
   insert into app.delivery_outbox(org,template,source_id,channel,route,policy_version)
   select tenant,'invitation',new.id,'email',app.delivery_route(tenant,'email'),p.version
    from app.delivery_policy p where p.org=tenant and p.invitations and app.delivery_route(tenant,'email') is not null
   on conflict do nothing;
 else
   insert into app.delivery_outbox(org,template,source_id,user_id,channel,route,policy_version,consent_version)
   select tenant,'approval',new.id,new.user_id,k,app.delivery_route(tenant,k),p.version,c.version
    from app.delivery_policy p join app.delivery_consent c using(org)
    cross join unnest(array['email','push']) k where p.org=tenant and c.user_id=new.user_id
    and case when k='email' then p.email and c.email else p.push and c.push end
    and app.delivery_route(tenant,k) is not null and app.delivery_contact(tenant,new.user_id,k) is not null
   on conflict do nothing;
 end if;
 return null;
end $$;
create trigger queue_approval_delivery after insert on public.notifications
 for each row when (new.kind='approval_needed') execute function app.queue_delivery();
create trigger queue_invite_delivery after insert on app.employee_invitations for each row execute function app.queue_delivery();

create or replace function public.pending_employee_invitations(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not app.has_permission(p_organization_id,'people.manage') then raise exception 'forbidden' using errcode='42501'; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'email',i.email,'role',r.key,
    'title',i.job_title,'expiresAt',i.expires_at,'delivery',case when o.state='accepted' then 'accepted'
    when o.state in ('waiting','leased') then 'queued' when o.state='failed' then 'failed' else 'in_app' end)
    order by i.created_at,i.id),'[]') from app.employee_invitations i join public.roles r on r.id=i.role_id
   left join app.delivery_outbox o on o.org=i.organization_id and o.template='invitation' and o.source_id=i.id
   where i.organization_id=p_organization_id and i.accepted_at is null and i.revoked_at is null and i.expires_at>now());
end $$;

-- A background worker has no end-user identity. Check current active reporting
-- lines and role grants explicitly. Never manufacture a session for a recipient.
create function app.delivery_workload(tenant uuid,person uuid)
returns table(subject_id uuid,category text,ready boolean,escalated boolean)
language sql stable set search_path='' as $$
 select r.id,'request'::text,
    r.created_at<=now()-make_interval(hours=>case when s.status='waiting' then r.escalate_hours else r.remind_hours end),
    s.status='waiting'
 from public.approval_steps s join public.approval_requests r on r.id=s.request_id and r.organization_id=s.organization_id
 join public.memberships m on m.organization_id=r.organization_id and m.user_id=s.approver_id and m.status='active'
 join public.memberships worker on worker.organization_id=r.organization_id and worker.user_id=r.requester_id and worker.status='active'
 cross join lateral app.route_approvers(tenant,r.requester_id) current_route
 where s.organization_id=tenant and s.approver_id=person and r.requester_id<>person and r.status='pending'
   and (s.status='pending' or (s.status='waiting' and s.level='manager'
          and r.created_at<=now()-make_interval(hours=>r.escalate_hours)))
   and case when s.level='manager' then person=current_route.manager_id else person=current_route.supervisor_id end
   and exists(select from public.membership_roles mr join public.role_grants g on g.role_id=mr.role_id
       where mr.membership_id=m.id and g.permission=app.request_decide_permission(r.kind)
        and (g.scope='organization' or (g.scope>='team' and person=any(app.manager_chain(tenant,r.requester_id)))))
 union all
 select a.id,'adjustment'::text,a.issued_at<=now()-interval '24 hours',false
 from app.workforce_time_state a cross join lateral app.workforce_chain(tenant,a.user_id) c
 where a.organization_id=tenant and a.status='pending' and not a.direct and person not in (a.user_id,a.issued_by)
   and person=any(c.managers) and a.reporting_path=c.path and a.issued_by=any(c.supervisors)
   and not app.workforce_locked(tenant,a.user_id,date_trunc('week',a.work_date::timestamp)::date)
$$;

-- Bounded service call for an approved scheduler or an operator's one-shot run.
-- The daily inbox constraint also protects against a concurrent employee refresh.
create function public.process_due_reminders(p_organization_id uuid,p_after uuid default null,p_limit int default 50)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; today date; person uuid; n int:=0; added int:=0; due int; escalated int;
 cursor_id uuid; more boolean:=false;
begin
 if tenant is null or p_limit is null or p_limit not between 1 and 200 then raise exception 'Invalid page' using errcode='22023'; end if;
 perform app.accounting_tenant_lock(tenant);
 select (now() at time zone time_zone)::date into strict today from public.organizations where id=tenant;
 for person in select m.user_id from public.memberships m
    where m.organization_id=tenant and m.status='active' and (p_after is null or m.user_id>p_after)
      and (exists(select from public.approval_steps x where x.organization_id=tenant and x.approver_id=m.user_id and x.status in ('pending','waiting'))
         or app.has_role(tenant,m.user_id,array['manager']))
    order by m.user_id limit p_limit+1 loop
   if n=p_limit then more:=true;exit;end if;
   n:=n+1;cursor_id:=person;
   if exists(select from public.notifications where organization_id=tenant and user_id=person and reminder_date=today) then continue; end if;
   select count(*),count(*) filter(where w.escalated) into due,escalated
     from app.delivery_workload(tenant,person) w where w.ready;
   if due>0 then
     insert into public.notifications(organization_id,user_id,kind,params,href,reminder_date)
       values(tenant,person,'approval_needed',jsonb_build_object('count',due::text)||
        case when escalated>0 then jsonb_build_object('escalated',escalated::text) else '{}'::jsonb end,'/more/approvals',today)
       on conflict do nothing;
     if found then added:=added+1;end if;
   end if;
 end loop;
 return jsonb_build_object('organizationId',tenant,'created',added,'next',case when more then cursor_id end);
end $$;

create function public.claim_notification_delivery(p_organization_id uuid,p_limit int default 10)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; result jsonb;
begin
 if tenant is null or p_limit is null or p_limit not between 1 and 25 then raise exception 'Invalid lease size' using errcode='22023'; end if;
 update app.delivery_outbox set state='failed',lease=null,lease_until=null
    where org=tenant and state='leased' and lease_until<=clock_timestamp() and attempts>=5;
 with picked as (
   select org,id from app.delivery_outbox where org=tenant and attempts<5
     and ((state='waiting' and available_at<=clock_timestamp()) or (state='leased' and lease_until<=clock_timestamp()))
     order by available_at,id limit p_limit for update skip locked
 ), claimed as (
   update app.delivery_outbox d set state='leased',lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes',
     attempts=d.attempts+1,prepared_at=null from picked p where d.org=p.org and d.id=p.id
     returning d.org,d.id,d.lease
 ) select coalesce(jsonb_agg(jsonb_build_object('organizationId',org,'id',id,'lease',lease)),'[]') into result from claimed;
 return result;
end $$;

create function public.prepare_notification_delivery(p_organization_id uuid,p_id uuid,p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; d app.delivery_outbox; destination text;
begin
 perform app.accounting_tenant_lock(tenant);
 select * into d from app.delivery_outbox where org=tenant and id=p_id and state='leased' and lease=p_lease
   and lease_until>clock_timestamp()+interval '15 seconds' for update;
 if not found then raise exception 'Lease changed' using errcode='40001'; end if;
 if d.route=app.delivery_route(tenant,d.channel) then
   if d.template='invitation' then
     select i.email into destination from app.employee_invitations i
       join app.delivery_policy p on p.org=i.organization_id and p.invitations and p.version=d.policy_version
       join public.memberships m on m.id=i.manager_id and m.organization_id=i.organization_id and m.status='active'
       where i.organization_id=tenant and i.id=d.source_id and i.expires_at>clock_timestamp()
        and i.accepted_at is null and i.revoked_at is null
        and app.can_issue_employee_invitation(tenant,i.issuer_id,i.role_id)
        and not exists(select from public.memberships member join auth.users u on u.id=member.user_id
            where member.organization_id=tenant and lower(u.email)=i.email);
   else
     select app.delivery_contact(tenant,d.user_id,d.channel) into destination from public.notifications n
       join app.delivery_policy p on p.org=n.organization_id and p.version=d.policy_version
       join app.delivery_consent c on c.org=p.org and c.user_id=n.user_id and c.version=d.consent_version
       where n.organization_id=tenant and n.id=d.source_id and n.user_id=d.user_id and n.read_at is null
        and n.kind='approval_needed' and n.created_at>=now()-interval '24 hours'
        and case when d.channel='email' then p.email and c.email else p.push and c.push end
        and exists(select from app.delivery_workload(tenant,d.user_id) w
          where case when n.reminder_date is not null then w.ready
            when n.params?'requestId' then w.category='request' and w.subject_id::text=n.params->>'requestId'
            else w.category='adjustment' end);
   end if;
 end if;
 if destination is null then
   update app.delivery_outbox set state='cancelled',lease=null,lease_until=null where org=tenant and id=p_id;
   return null;
 end if;
 update app.delivery_outbox set prepared_at=clock_timestamp() where org=tenant and id=p_id;
 return jsonb_build_object('organizationId',tenant,'id',d.id,'channel',d.channel,'route',d.route,
   'template',d.template,'recipient',destination);
end $$;

create function public.finish_notification_delivery(p_organization_id uuid,p_id uuid,p_lease uuid,p_outcome text,p_receipt text)
returns text language plpgsql security definer set search_path='' as $$
declare final_state text;
begin
 if p_outcome is null or p_outcome not in ('accepted','retry','failed') or
    (p_outcome='accepted')<>(p_receipt is not null) or p_receipt !~ '^[a-zA-Z0-9_-]{8,100}$'
    then raise exception 'Invalid provider result' using errcode='22023'; end if;
 update app.delivery_outbox set
   state=case when p_outcome='accepted' then 'accepted' when attempts>=5 or p_outcome='failed' then 'failed' else 'waiting' end,
   lease=null,lease_until=null,receipt=p_receipt,
   available_at=clock_timestamp()+make_interval(secs=>60*power(2,attempts-1))
   where org=p_organization_id and id=p_id and lease=p_lease and lease_until>clock_timestamp() and state='leased' and prepared_at is not null
   returning state into final_state;
 if not found then raise exception 'Lease changed' using errcode='40001'; end if;
 return final_state;
end $$;

revoke all on function app.delivery_route(uuid,text),app.delivery_contact(uuid,uuid,text),app.delivery_workload(uuid,uuid),
 app.queue_delivery(),app.disable_delivery(),public.notification_delivery(uuid,uuid),
 public.save_notification_delivery(uuid,uuid,text,int,boolean,boolean,boolean),
 public.process_due_reminders(uuid,uuid,int),public.claim_notification_delivery(uuid,int),
 public.prepare_notification_delivery(uuid,uuid,uuid),public.finish_notification_delivery(uuid,uuid,uuid,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.notification_delivery(uuid,uuid),public.save_notification_delivery(uuid,uuid,text,int,boolean,boolean,boolean)
 to authenticated;
grant execute on function public.process_due_reminders(uuid,uuid,int),public.claim_notification_delivery(uuid,int),
 public.prepare_notification_delivery(uuid,uuid,uuid),public.finish_notification_delivery(uuid,uuid,uuid,text,text) to service_role;
