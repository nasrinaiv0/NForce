-- PENDING. Verified domains are operator assignments. No tenant, anonymous caller
-- or service API can vouch for a domain, supply a redirect or create a provider.
create function app.identity_access_domain_ok(d text) returns boolean
language sql immutable strict set search_path='' as $$
  select length(d) between 4 and 253 and d collate "C" ~
    '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$'
$$;
revoke all on function app.identity_access_domain_ok(text) from public,anon,authenticated,service_role;

create table app.identity_access_domains (
  domain text primary key check (app.identity_access_domain_ok(domain)),
  org uuid not null unique references public.organizations(id) on delete cascade,
  public_name text not null check (length(public_name) between 2 and 64
    and public_name=btrim(public_name) and public_name collate "C" ~ '^[A-Za-z0-9][A-Za-z0-9 &.,''()-]+$'),
  verified_at timestamptz not null,
  valid_until timestamptz not null check (isfinite(valid_until) and valid_until>verified_at and isfinite(verified_at)),
  provider_id uuid,
  by_domain boolean not null default false,
  idp_origin text,
  web_origin text,
  check ((provider_id is null and not by_domain and idp_origin is null and web_origin is null)
    or (provider_id is not null and idp_origin is not null and web_origin is not null
      and left(idp_origin,8)='https://' and app.identity_access_domain_ok(substr(idp_origin,9))
      and left(web_origin,8)='https://' and app.identity_access_domain_ok(substr(web_origin,9))))
);
create table app.identity_access_policies (
  org uuid primary key references public.organizations(id) on delete cascade,
  version integer not null default 0,
  mfa text not null default 'optional' check (mfa in ('optional','admins','all')),
  hours integer not null default 0 check (hours in (0,8,24,168)),
  branding boolean not null default false,
  sso text not null default 'off' check (sso in ('off','optional','required'))
);
alter table app.identity_access_domains enable row level security;
alter table app.identity_access_policies enable row level security;
revoke all on app.identity_access_domains,app.identity_access_policies from public,anon,authenticated,service_role;

-- A previously approved policy cannot silently publish a different assignment.
-- Expiry is fail-closed. Rotate a required provider only after a controlled policy change.
create function app.identity_access_assignment_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  tenant uuid:=case when tg_op='DELETE' then old.org else new.org end;
  rebind boolean:=tg_op<>'UPDATE';
  rev integer;
begin
  if tg_op='UPDATE' then
    if new.org<>old.org then raise exception 'replace assignment' using errcode='22023'; end if;
    rebind:=(to_jsonb(new)-'verified_at'-'valid_until')<>(to_jsonb(old)-'verified_at'-'valid_until');
  end if;
  if not exists(select from public.organizations where id=tenant) then return null; end if;
  insert into app.identity_access_policies(org,version) values(tenant,1)
    on conflict(org) do update set version=identity_access_policies.version+1
    returning version into rev;
  if rebind then
    if exists(select from app.identity_access_policies where org=tenant and sso='required') then
      raise exception 'provider still required' using errcode='23514';
    end if;
    update app.identity_access_policies set sso='off',branding=false where org=tenant;
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,null,'identity.assignment','organization',tenant::text,jsonb_build_object('version',rev,'operation',tg_op));
  return null;
end $$;
revoke all on function app.identity_access_assignment_change() from public,anon,authenticated,service_role;
create trigger identity_access_assignment_change after insert or update or delete on app.identity_access_domains
  for each row execute function app.identity_access_assignment_change();

-- No contact info, arbitrary profile text, logo URL, tenant id or membership hints.
create function public.identity_access_login(p_domain text) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('domain',d.domain,
    'brand',case when p.branding then jsonb_build_object('name',d.public_name,'color',coalesce(c.profile->>'color','navy')) end,
    'sso',case when p.sso<>'off' then jsonb_build_object(
      'providerId',case when not d.by_domain then d.provider_id end,
      'idpOrigin',d.idp_origin,'webOrigin',d.web_origin,'required',p.sso='required') end)
  from app.identity_access_domains d join app.identity_access_policies p using(org)
  left join app.workspace_config c using(org)
  where octet_length(p_domain)<=253 and d.domain=lower(p_domain collate "C")
    and d.verified_at<=statement_timestamp() and d.valid_until>statement_timestamp()
    and (p.branding or (p.sso<>'off' and d.provider_id is not null))
$$;
revoke all on function public.identity_access_login(text) from public,anon,authenticated,service_role;
grant execute on function public.identity_access_login(text) to anon,authenticated;

-- Only Auth-signed claims, a still-active Supabase Auth session and its verified
-- TOTP factor can establish assurance. Never trust user_metadata or client clocks.
-- PL/pgSQL resolves the managed auth tables when called, not at migration time.
create function app.identity_access_gate(tenant uuid,actor uuid,admin_role boolean) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  claims jsonb:=nullif(current_setting('request.jwt.claims',true),'')::jsonb;
  policy app.identity_access_policies;
  since timestamptz;
  deadline timestamptz;
  active_factor uuid;
  session_level text;
  enrolled boolean:=false;
  verified boolean:=false;
  sso_ok boolean:=false;
  needs_mfa boolean;
  result text;
begin
  select * into policy from app.identity_access_policies where org=tenant;
  if claims->>'sub'=actor::text and claims->>'aal' in ('aal1','aal2')
    and claims->>'session_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
    select s.created_at,s.not_after,s.factor_id,s.aal::text into since,deadline,active_factor,session_level
      from auth.sessions s where s.id=(claims->>'session_id')::uuid and s.user_id=actor;
    if policy.hours>0 then deadline:=least(deadline,since+make_interval(hours=>policy.hours)); end if;
    select count(*)>0,coalesce(bool_or(f.id=active_factor),false) into enrolled,verified
      from auth.mfa_factors f where f.user_id=actor and f.factor_type='totp' and f.status='verified';
    verified:=verified and claims->>'aal'='aal2' and session_level is not distinct from 'aal2';
    select exists(select from app.identity_access_domains d
      where d.org=tenant and d.verified_at<=statement_timestamp() and d.valid_until>statement_timestamp()
        and d.provider_id is not null and claims#>>'{app_metadata,provider}'='sso:'||d.provider_id::text
        and lower(split_part(claims->>'email','@',2))=d.domain and (claims->>'email') ~ '^[^@]+@[^@]+$'
        and claims->'amr' @> '[{"method":"sso/saml"}]'::jsonb) into sso_ok;
  end if;
  needs_mfa:=enrolled or coalesce(policy.mfa='all' or (policy.mfa='admins' and admin_role),false);
  result:=case
    when since is null or since>statement_timestamp() or deadline<=statement_timestamp() then 'expired'
    when policy.sso='required' and not sso_ok then 'sso'
    when needs_mfa and not verified then 'verify'
    else 'ready' end;
  return jsonb_build_object('access',result,'level',case when verified then 'aal2' else 'aal1' end,
    'enrolled',enrolled,'requiresMfa',needs_mfa,'sso',sso_ok,'expiresAt',deadline);
end $$;
revoke all on function app.identity_access_gate(uuid,uuid,boolean) from public,anon,authenticated,service_role;

-- Preserve the existing app.has_permission implementation and the membership ABI.
-- Existing non-Auth SQL harnesses supply auth.uid() alone and have no auth.sessions.
-- Even there a configured policy always needs real session evidence.
create function app.identity_access_allowed(m public.memberships) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
  if nullif(current_setting('request.jwt.claims',true),'') is null
    and to_regclass('auth.sessions') is null and not exists(select from app.identity_access_policies where org=m.organization_id)
    then return true; end if;
  return app.identity_access_gate(m.organization_id,m.user_id,exists(
    select from public.membership_roles mr join public.roles r on r.id=mr.role_id
    where mr.membership_id=m.id and r.organization_id is null and r.key in ('org_admin','owner')
  ))->>'access'='ready';
end $$;
revoke all on function app.identity_access_allowed(public.memberships) from public,anon,authenticated,service_role;
create or replace function app.active_membership(p_org uuid) returns setof public.memberships
language sql stable security definer set search_path='' rows 1 as $$
  select m.* from public.memberships m
  where m.organization_id=p_org and m.user_id=auth.uid() and m.status='active' and app.identity_access_allowed(m)
$$;
-- Requester/approver paths formerly used uid alone. Keep the existing permission
-- semantics inside a mandatory active-membership check, including direct RLS.
create or replace function app.can_view_request(p_request uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select from public.approval_requests r
    where r.id=p_request and app.is_member(r.organization_id) and (
      r.requester_id=auth.uid()
      or exists(select from public.approval_steps s where s.request_id=r.id and s.approver_id=auth.uid())
      or app.has_permission(r.organization_id,app.request_view_permission(r.kind),r.requester_id)
    )
  )
$$;
create or replace function public.mark_notifications_read(p_ids uuid[]) returns integer
language sql security definer set search_path='' as $$
  with u as (
    update public.notifications set read_at=now()
    where id=any(p_ids) and user_id=auth.uid() and read_at is null and app.is_member(organization_id)
    returning 1
  ) select count(*)::integer from u
$$;

-- Intentionally usable before app.active_membership succeeds. Bootstrap only the
-- signed-in actor's challenge, not the directory, policy or session inventory.
create function public.identity_access_status(p_organization_id uuid,p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  roles text[];
begin
  if auth.uid() is null or auth.uid() is distinct from p_actor then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select array_agg(r.key order by r.key) into roles
    from public.memberships m join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id and r.organization_id is null
    where m.organization_id=p_organization_id and m.user_id=p_actor and m.status='active';
  if roles is null then raise exception 'forbidden' using errcode='42501'; end if;
  return jsonb_build_object('organizationId',p_organization_id,'userId',p_actor,'role',roles[1])
    || app.identity_access_gate(p_organization_id,p_actor,roles && array['owner','org_admin']);
end $$;

create function public.identity_access_overview(p_organization_id uuid,p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  tenant uuid:=p_organization_id;
  gate jsonb:=public.identity_access_status(tenant,p_actor);
  current_id uuid;
  devices jsonb;
  total bigint;
  control jsonb;
begin
  if gate->>'access' is distinct from 'ready' then raise exception 'forbidden' using errcode='42501'; end if;
  current_id:=(current_setting('request.jwt.claims')::jsonb->>'session_id')::uuid;
  -- Sessions belong to the account, never to other members of the tenant.
  -- Classify locally, omitting IPs, raw user agents and all session identifiers.
  with recent as (
    select s.id=current_id this_device,s.created_at,coalesce(s.updated_at,s.created_at) last_seen,
      left(s.user_agent,512) agent,count(*) over() n
    from auth.sessions s where s.user_id=p_actor and (s.not_after is null or s.not_after>statement_timestamp())
      and s.created_at is not null
    order by this_device desc,last_seen desc,s.id limit 50
  )
  select max(n),jsonb_agg(jsonb_build_object('current',this_device,'started',created_at,'updated',last_seen,
    'platform',case when agent ~* 'android' then 'android' when agent ~* 'iPhone|iPad|iOS' then 'ios'
      when agent ~* 'windows' then 'windows' when agent ~* 'macintosh|mac os' then 'mac'
      when agent ~* 'linux' then 'linux' else 'other' end,
    'browser',case when agent ~* 'Edg/' then 'edge' when agent ~* 'Firefox/|FxiOS/' then 'firefox'
      when agent ~* 'Chrome/|CriOS/' then 'chrome' when agent ~* 'Safari/' then 'safari' else 'other' end)
    order by this_device desc,last_seen desc) into total,devices from recent;
  if gate->>'role' in ('owner','org_admin') and app.has_permission(tenant,'admin.settings') then
    select jsonb_build_object(
      'canEdit',gate->>'role'='owner' and app.has_permission(tenant,'org.manage'),
      'version',coalesce(p.version,0),
      'policy',jsonb_build_object('mfa',coalesce(p.mfa,'optional'),'hours',coalesce(p.hours,0),
        'sso',coalesce(p.sso,'off'),'branding',coalesce(p.branding,false)),
      'domain',case when d.domain is not null then jsonb_build_object('domain',d.domain,
        'name',d.public_name,'color',coalesce(c.profile->>'color','navy'),'provider',d.provider_id is not null,
        'validUntil',d.valid_until) end,
      'history',coalesce((select jsonb_agg(log.data||jsonb_build_object('at',log.occurred_at) order by log.id desc)
        from (select e.id,e.data,e.occurred_at from public.audit_events e
          where e.organization_id=tenant and e.action='identity.policy' order by e.id desc limit 5) log),'[]'::jsonb)
    ) into control from public.organizations o
      left join app.identity_access_policies p on p.org=o.id
      left join app.identity_access_domains d on d.org=o.id and d.verified_at<=statement_timestamp() and d.valid_until>statement_timestamp()
      left join app.workspace_config c on c.org=o.id where o.id=tenant;
  end if;
  return jsonb_build_object('status',gate,'sessions',coalesce(devices,'[]'::jsonb),
    'sessionCount',coalesce(total,0),'admin',control);
end $$;

create function public.identity_access_save(p_organization_id uuid,p_actor uuid,p_version integer,p_policy jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  tenant uuid:=p_organization_id;
  gate jsonb;
  revision integer;
  assignment app.identity_access_domains;
  next_hours integer;
begin
  if p_actor is null or p_actor is distinct from auth.uid() then raise exception 'forbidden' using errcode='42501'; end if;
  -- Serialize with membership/role changes, then re-check current authority.
  perform 1 from public.memberships where organization_id=tenant and user_id=p_actor and status='active' for update;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  gate:=public.identity_access_status(tenant,p_actor);
  if gate->>'role'<>'owner' or gate->>'access'<>'ready' or gate->>'level'<>'aal2'
    or not app.has_permission(tenant,'org.manage') or not app.has_permission(tenant,'admin.settings')
    then raise exception 'forbidden' using errcode='42501'; end if;
  if jsonb_typeof(p_policy) is distinct from 'object' or octet_length(p_policy::text)>256
    or not p_policy ?& array['mfa','hours','branding','sso']
    or p_policy-array['mfa','hours','branding','sso']<>'{}'::jsonb
    or jsonb_typeof(p_policy->'mfa') is distinct from 'string' or p_policy->>'mfa' not in ('optional','admins','all')
    or jsonb_typeof(p_policy->'sso') is distinct from 'string' or p_policy->>'sso' not in ('off','optional','required')
    or jsonb_typeof(p_policy->'branding') is distinct from 'boolean'
    or jsonb_typeof(p_policy->'hours') is distinct from 'number' or p_policy->>'hours' not in ('0','8','24','168')
    then raise exception 'invalid policy' using errcode='22023'; end if;
  insert into app.identity_access_policies(org) values(tenant) on conflict do nothing;
  select version into revision from app.identity_access_policies where org=tenant for update;
  if revision is distinct from p_version then raise exception 'policy changed' using errcode='40001'; end if;
  select * into assignment from app.identity_access_domains where org=tenant
    and verified_at<=statement_timestamp() and valid_until>statement_timestamp();
  if ((p_policy->>'branding')::boolean and assignment.domain is null)
    or (p_policy->>'sso'<>'off' and assignment.provider_id is null)
    then raise exception 'assignment unavailable' using errcode='22023'; end if;
  if p_policy->>'sso'='required' and gate->>'sso' is distinct from 'true'
    then raise exception 'sign in with assigned provider' using errcode='42501'; end if;
  next_hours:=(p_policy->>'hours')::integer;
  update app.identity_access_policies set version=revision+1,mfa=p_policy->>'mfa',hours=next_hours,
    branding=(p_policy->>'branding')::boolean,sso=p_policy->>'sso' where org=tenant;
  -- Re-read under the proposed policy. Refuse settings that would lock this owner out.
  if public.identity_access_status(tenant,p_actor)->>'access' is distinct from 'ready' then
    raise exception 'new session needed' using errcode='42501';
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,p_actor,'identity.policy','organization',tenant::text,p_policy||jsonb_build_object('version',revision+1));
  return public.identity_access_overview(tenant,p_actor);
end $$;
revoke all on function public.identity_access_status(uuid,uuid),public.identity_access_overview(uuid,uuid),
  public.identity_access_save(uuid,uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.identity_access_status(uuid,uuid),public.identity_access_overview(uuid,uuid),
  public.identity_access_save(uuid,uuid,integer,jsonb) to authenticated;
