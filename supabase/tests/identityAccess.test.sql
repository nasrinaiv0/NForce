-- Synthetic Supabase Auth projections, scoped to this transaction on the disposable test DB.
\set ON_ERROR_STOP on
begin;
create function pg_temp.expect(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAILED: %',label; end if;
  raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text,state text,label text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate=state then raise notice 'ok - %',label; return; end if;
    raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm;
  end;
  raise exception 'FAILED: % (succeeded)',label;
end $$;
select pg_temp.expect(to_regprocedure('public.identity_access_login(text)') is not null,
  'verified workspace discovery is installed');
-- Only the local shim lacks the Auth projection tables. Refuse to run against real Auth.
create table auth.sessions (
  id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(),
  updated_at timestamptz default now(), not_after timestamptz, user_agent text, aal text, factor_id uuid
);
create table auth.mfa_factors (id uuid primary key,user_id uuid not null,factor_type text,status text);
alter table auth.users add column if not exists email_confirmed_at timestamptz;
create function pg_temp.u(n integer) returns uuid language sql as $$
  select ('ac040000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
create temp table context(k text primary key,v uuid not null);
grant select,insert on context to authenticated;
create function pg_temp.c(key text) returns uuid language sql as $$select v from context where k=key$$;
create function pg_temp.login(n integer,level text default 'aal1',sso boolean default false) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'sub',pg_temp.u(n),'session_id',pg_temp.u(100+n),'aal',level,'email','user'||n||'@atlas.example.test',
    'app_metadata',jsonb_build_object('provider',case when sso then 'sso:'||pg_temp.u(500)::text else 'email' end),
    'amr',jsonb_build_array(jsonb_build_object('method',case when sso then 'sso/saml' else 'password' end)))::text,true);
  execute 'set local role authenticated';
end $$;
insert into auth.users(id,email,email_confirmed_at)
  select pg_temp.u(n),'user'||n||'@atlas.example.test',now() from generate_series(1,5) n;
insert into auth.sessions(id,user_id,aal,user_agent)
  select pg_temp.u(100+n),pg_temp.u(n),'aal1','Android Chrome/123 hidden-device-id' from generate_series(1,5) n;
insert into auth.sessions(id,user_id,aal,user_agent,not_after) values
  (pg_temp.u(110),pg_temp.u(1),'aal1','iPhone Safari/123 private',now()+interval '7 days'),
  (pg_temp.u(111),pg_temp.u(1),'aal1','Macintosh Firefox/123 expired',now()-interval '1 day');

select pg_temp.login(1);
insert into context values ('org',public.create_organization('Fictional workspace')),('other',public.create_organization('Other workspace'));
insert into context values
  ('staff',(public.add_member_by_email(pg_temp.c('org'),'user2@atlas.example.test','staff',pg_temp.u(1),null,'Technician')).id),
  ('it',(public.add_member_by_email(pg_temp.c('org'),'user3@atlas.example.test','org_admin',pg_temp.u(1),null,'IT')).id),
  ('manager',(public.add_member_by_email(pg_temp.c('org'),'user4@atlas.example.test','manager',pg_temp.u(1),null,'Lead')).id);
select pg_temp.expect(public.identity_access_status(pg_temp.c('org'),pg_temp.u(1)) @>
  '{"access":"ready","level":"aal1","enrolled":false,"requiresMfa":false,"sso":false,"role":"owner"}',
  'default workspace remains open without mandatory MFA');
select pg_temp.expect((public.identity_access_overview(pg_temp.c('org'),pg_temp.u(1))->'admin'->>'version')::int=0,
  'policy starts at revision zero');
select pg_temp.expect((select jsonb_array_length(d->'sessions')=2 and d->'sessions'->0 @>
  '{"current":true,"platform":"android","browser":"chrome"}'
  and d::text !~ '(hidden-device-id|private|Firefox|000000000101|@atlas)'
  from (select public.identity_access_overview(pg_temp.c('org'),pg_temp.u(1)) d) q),
  'account sessions omit other users, expired sessions, raw agents, session ids and email');
create function pg_temp.policy(mfa text,sso text,hrs int,brand boolean) returns jsonb language sql as $$
  select jsonb_build_object('mfa',mfa,'sso',sso,'hours',hrs,'branding',brand)
$$;
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.policy('all','off',24,false))$$,
  '42501','changing security requires verified MFA');
select pg_temp.denied($$select public.identity_access_status(pg_temp.c('org'),pg_temp.u(2))$$,'42501','actor mismatch');
select pg_temp.denied($$select * from app.identity_access_domains$$,'42501','no direct read of verified domains');
select pg_temp.denied($$insert into app.identity_access_domains (org,domain) values (pg_temp.c('org'),'claim.test')$$,
  '42501','no self verification');
select pg_temp.denied($$update app.identity_access_policies set mfa='optional'$$,'42501','no direct policy writes');

select pg_temp.login(2);
select pg_temp.expect(public.identity_access_overview(pg_temp.c('org'),pg_temp.u(2))->'admin'='null'::jsonb,
  'staff sees own security only');
select pg_temp.denied($$select public.identity_access_status(pg_temp.c('other'),pg_temp.u(2))$$,'42501','cross tenant denied');
select pg_temp.login(4);
select pg_temp.expect(public.identity_access_overview(pg_temp.c('org'),pg_temp.u(4))->'admin'='null'::jsonb,
  'manager cannot read tenant security or other sessions');
select pg_temp.login(3);
select pg_temp.expect(public.identity_access_overview(pg_temp.c('org'),pg_temp.u(3))->'admin'->>'canEdit'='false',
  'org admin may inspect policy');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(3),0,pg_temp.policy('all','off',24,false))$$,
  '42501','org admin cannot enforce policy');
reset role;
insert into auth.mfa_factors values(pg_temp.u(201),pg_temp.u(1),'totp','verified');
update auth.sessions set aal='aal2',factor_id=pg_temp.u(201) where id=pg_temp.u(101);
select pg_temp.login(1);
select pg_temp.expect(public.identity_access_status(pg_temp.c('org'),pg_temp.u(1))->>'access'='verify'
  and not app.is_member(pg_temp.c('org')),'optional enrollment still protects future sessions and stale AAL1 tokens');
select pg_temp.login(1,'aal2');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.policy('all','off',24,true))$$,
  '22023','branding needs trusted assignment');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.policy('all','optional',24,false))$$,
  '22023','SSO requires independently configured provider');
reset role;
insert into app.identity_access_domains(org,domain,public_name,verified_at,valid_until,provider_id,idp_origin,web_origin)
values (pg_temp.c('org'),'atlas.example.test','Atlas Dispatch',now()-interval '1 day',now()+interval '30 days',
  pg_temp.u(500),'https://login.example.test','https://app.example.test');
select pg_temp.denied($$insert into app.identity_access_domains(org,domain,public_name,verified_at,valid_until)
  values (pg_temp.c('other'),'atlas.example.test','Other',now(),now()+interval '1 day')$$,'23505','single assignment per domain');
select pg_temp.denied($$update app.identity_access_domains set idp_origin='https://bad.test@trusted.test'$$,
  '23514','redirect origins cannot contain user info');
select pg_temp.denied($$update app.identity_access_domains set domain='*.example.test'$$,
  '23514','no wildcard assignments');
set local role anon;
select pg_temp.expect(public.identity_access_login('atlas.example.test') is null,'branding and SSO are opt-in');
select pg_temp.denied($$select public.identity_access_overview(null,null)$$,'42501','no anonymous account information');
select pg_temp.denied($$select public.identity_access_save(null,null,0,'{}')$$,'42501','no anonymous mutations');
reset role;
select pg_temp.login(1,'aal2');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),0,pg_temp.policy('all','off',24,true))$$,
  '40001','assignment changes invalidate open edits');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('all','required',24,true))$$,
  '42501','owner must prove this provider before requiring it');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('all','off',24,true)||'{"verified":true}'::jsonb)$$,
  '22023','no extra keys');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('admins','off',-1,false))$$,
  '22023','invalid session duration');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('everyone','off',8,false))$$,
  '22023','invalid MFA scope');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('admins','off',8,null))$$,
  '22023','null boolean refused');
select pg_temp.expect((public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('admins','optional',24,true))
  ->'admin'->>'version')::int=2,'save tenant policy');
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),1,pg_temp.policy('all','off',24,true))$$,
  '40001','stale revisions refused');
reset role;
set local role anon;
select pg_temp.expect(public.identity_access_login('ATLAS.example.test')=jsonb_build_object(
  'domain','atlas.example.test','brand',jsonb_build_object('name','Atlas Dispatch','color','navy'),
  'sso',jsonb_build_object('idpOrigin','https://login.example.test','webOrigin','https://app.example.test',
    'providerId',pg_temp.u(500),'required',false)),
  'anonymous projection contains only approved public name, palette and routing');
select pg_temp.expect(public.identity_access_login('missing.example.test') is null and
  public.identity_access_login('person@atlas.example.test') is null and public.identity_access_login('x.atlas.example.test') is null
  and public.identity_access_login('atlas.example.test.evil.test') is null
  and public.identity_access_login('atlas.example.test/path') is null,'exact domain only');
reset role;
select pg_temp.login(3);
select pg_temp.expect(public.identity_access_status(pg_temp.c('org'),pg_temp.u(3))->>'access'='verify',
  'administrator must enroll');
select pg_temp.login(2);
select pg_temp.expect(app.is_member(pg_temp.c('org')),'admins policy leaves staff eligible');
select pg_temp.login(1,'aal2');
select public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),2,pg_temp.policy('all','optional',8,true)) is not null;
reset role;
insert into public.notifications(id,organization_id,user_id,kind) values(pg_temp.u(600),pg_temp.c('org'),pg_temp.u(2),'test');
select pg_temp.login(2,'aal2');
select pg_temp.expect(public.identity_access_status(pg_temp.c('org'),pg_temp.u(2))->>'access'='verify'
  and not app.has_permission(pg_temp.c('org'),'work.create',pg_temp.u(2)),
  'signed level alone cannot replace a verified factor on an active session');
select pg_temp.denied($$select public.identity_access_overview(pg_temp.c('org'),pg_temp.u(2))$$,'42501','sessions hidden until verified');
select pg_temp.denied($$select public.create_work_item(pg_temp.c('org'),'Must fail')$$,'42501','existing business RPC blocked');
select pg_temp.expect((select count(*)=0 from public.org_directory(pg_temp.c('org'))) and
  (select count(*)=0 from public.memberships where organization_id=pg_temp.c('org')) and
  public.mark_notifications_read(array[pg_temp.u(600)])=0,'directory, direct reads and inbox writes blocked');
select pg_temp.expect((select count(*)=1 from public.my_workspaces()),'workspace discovery survives challenge');
reset role;
insert into auth.mfa_factors values(pg_temp.u(202),pg_temp.u(2),'totp','verified');
update auth.sessions set aal='aal2',factor_id=pg_temp.u(202) where id=pg_temp.u(102);
select pg_temp.login(2,'aal2');
select pg_temp.expect(app.is_member(pg_temp.c('org')) and public.mark_notifications_read(array[pg_temp.u(600)])=1,
  'session upgrade restores access');
select public.create_work_item(pg_temp.c('org'),'Allowed') is not null;
select pg_temp.denied($$select public.identity_access_save(pg_temp.c('org'),pg_temp.u(2),3,pg_temp.policy('all','off',24,true))$$,
  '42501','verified staff cannot write policy');
reset role;
update auth.sessions set created_at=now()-interval '9 hours' where id=pg_temp.u(102);
select pg_temp.login(2,'aal2');
select pg_temp.expect(public.identity_access_status(pg_temp.c('org'),pg_temp.u(2))->>'access'='expired'
  and not app.is_member(pg_temp.c('org')),'session age measured from Auth creation, never token refresh');
reset role;
update auth.sessions set created_at=now() where id=pg_temp.u(102);
select pg_temp.login(1,'aal2',true);
select pg_temp.expect(public.identity_access_save(pg_temp.c('org'),pg_temp.u(1),3,pg_temp.policy('all','required',24,true))
  ->'status'->>'sso'='true','verified provider session may enforce SSO');
select pg_temp.login(2,'aal2');
select pg_temp.expect(public.identity_access_status(pg_temp.c('org'),pg_temp.u(2))->>'access'='sso'
 and not app.is_member(pg_temp.c('org')),'password cannot enter SSO-only workspace');
select pg_temp.login(2,'aal2',true);
select pg_temp.expect(app.is_member(pg_temp.c('org')),'correct provider session');
select set_config('request.jwt.claims',jsonb_set(current_setting('request.jwt.claims')::jsonb,
  '{app_metadata,provider}',to_jsonb('sso:'||pg_temp.u(501)::text))::text,true) is not null;
select pg_temp.expect(not app.is_member(pg_temp.c('org')),'different SSO provider refused');
select pg_temp.login(1,'aal2');
select pg_temp.expect(app.is_member(pg_temp.c('other')) and not app.is_member(pg_temp.c('org')),'tenant policies isolated');
reset role;
update app.identity_access_domains set valid_until=now()-interval '1 minute' where org=pg_temp.c('org');
set local role anon;
select pg_temp.expect(public.identity_access_login('atlas.example.test') is null,'expired assignment is private');
reset role;
select pg_temp.login(1,'aal2',true);
select pg_temp.expect(not app.is_member(pg_temp.c('org')),'SSO enforcement fails closed after assignment expires');
reset role;
delete from auth.sessions where id=pg_temp.u(101);
select pg_temp.login(1,'aal2',true);
select pg_temp.expect(not app.is_member(pg_temp.c('other')),'revoked Auth session blocked even with an unexpired JWT');
reset role;
update public.memberships set status='suspended' where id=pg_temp.c('staff');
select pg_temp.login(2,'aal2',true);
select pg_temp.denied($$select public.identity_access_status(pg_temp.c('org'),pg_temp.u(2))$$,'42501','suspended member denied');
reset role;
select pg_temp.expect((select count(*)=3 and not bool_or(data::text ~ '(example.test|000000000101|000000000500|@|Android)')
  from public.audit_events where organization_id=pg_temp.c('org') and action='identity.policy'),
  'only successful policy changes audited, without contacts, devices or provider identifiers');
rollback;
