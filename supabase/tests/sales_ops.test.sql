-- Organization controls use only synthetic tenant data.
\set ON_ERROR_STOP on
begin;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
create function pg_temp.u(n int) returns uuid language sql as $$
 select ('a1400000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at)
select pg_temp.u(n),'person'||n||'@example.test',case when n<>6 then now() end from generate_series(1,10)n;
create temp table context (k text primary key, v uuid not null);
grant select,insert on context to authenticated;
create function pg_temp.c(k text) returns uuid language sql as $$ select v from context where context.k=c.k $$;
create function pg_temp.as_user(n int) returns void language plpgsql as $$
begin
 perform set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true);
 execute 'set local role authenticated';
end $$;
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

select pg_temp.as_user(1);
insert into context values ('org',public.create_organization('Local fleet')),('other',public.create_organization('Separate tenant'));
insert into context select 'owner',membership_id from public.my_workspaces() where organization_id=pg_temp.c('org');
insert into context select 'foreignDept',department_id from public.org_directory(pg_temp.c('other'));
insert into context select 'dept',department_id from public.org_directory(pg_temp.c('org'));
insert into context values
 ('manager',(public.add_member_by_email(pg_temp.c('org'),'person2@example.test','manager',pg_temp.u(1),null,'Manager')).id),
 ('hr',(public.add_member_by_email(pg_temp.c('org'),'person3@example.test','hr',pg_temp.u(1),null,'HR')).id),
 ('foreignMember',(public.add_member_by_email(pg_temp.c('other'),'person5@example.test','manager',pg_temp.u(1),null,'Manager')).id),
 ('operations',(public.add_member_by_email(pg_temp.c('org'),'person8@example.test','operations',pg_temp.u(1),null,'Planner')).id);
select public.add_member_by_email(pg_temp.c('org'),'person9@example.test','org_admin',pg_temp.u(1),null,'IT');

select public.add_member_by_email(pg_temp.c('org'),'person7@example.test','supervisor',pg_temp.u(2),null,'Support Lead');
select public.add_member_by_email(pg_temp.c('org'),'person4@example.test','staff',pg_temp.u(7),null,'Support');
select public.add_member_by_email(pg_temp.c('org'),'person10@example.test','staff',pg_temp.u(1),null,'Office');

create function pg_temp.sales() returns jsonb language sql as $$
 select public.sales_workspace(pg_temp.c('org'),auth.uid())
$$;
create function pg_temp.change(cmd jsonb,r text) returns uuid language sql as $$
 select public.change_sales(pg_temp.c('org'),auth.uid(),cmd,r)
$$;
create function pg_temp.plan(pid uuid,ver int,n int) returns jsonb language sql as $$
 select jsonb_build_object('action','plan','id',pid,'version',ver,'userId',case when n>0 then pg_temp.u(n) end,
  'name','Central','from',current_date-7,'to',current_date+10,'quotaMinor',13000000,'rateBps',250)
$$;
create function pg_temp.assign_account(v int,pv int) returns jsonb language sql as $$
 select jsonb_build_object('action','account','id',pg_temp.c('a'),'version',v,'planId',pg_temp.c('plan'),'planVersion',pv)
$$;
insert into context values
 ('first',public.save_crm_deal(pg_temp.c('org'),null,null,'A contract','Central customer',10020,current_date,'lead',null)),
 ('second',public.save_crm_deal(pg_temp.c('org'),null,null,'B contract','Other customer',20000,current_date,'lead',null));
insert into context select 'a',account_id from public.crm_deals where id=pg_temp.c('first');
insert into context values ('plan',pg_temp.change(pg_temp.plan(null,0,4),'plan-001'));
select pg_temp.expect(pg_temp.change(pg_temp.plan(null,0,4),'plan-001')=pg_temp.c('plan'),'idempotent plan creation');
select pg_temp.denied($$select pg_temp.change(pg_temp.plan(null,0,5),'plan-002')$$,'42501','reject foreign representative');
select pg_temp.denied($$select pg_temp.change(pg_temp.plan(pg_temp.c('plan'),0,10),'stale-plan')$$,'40001','reject stale plan');
select pg_temp.denied($$select pg_temp.change(pg_temp.plan(pg_temp.c('plan'),1,4)||'{"rateBps":20000}'::jsonb,'plan-004')$$,'22023','rate limited to 100 percent');
select pg_temp.change(pg_temp.assign_account(0,1),'account-1');
select pg_temp.denied($$select pg_temp.change(pg_temp.assign_account(0,1),'account-2')$$,'40001','stale account');
select pg_temp.denied($$select pg_temp.change(pg_temp.assign_account(1,0),'account-3')$$,'40001','stale document owner');
select pg_temp.as_user(4);
select pg_temp.expect((select count(*)=0 from public.crm_accounts),'assignment does not grant access');
select pg_temp.denied($$select pg_temp.sales()$$,'42501','CRM grant independently required');
select pg_temp.as_user(1);
select public.save_organization_settings(pg_temp.c('org'),0,jsonb_build_object('kind','access',
 'rule',jsonb_build_object('scope','employee','id',pg_temp.u(4),'blocked','[]'::jsonb,'sales','edit')));
select pg_temp.expect((select count(*)=2 from public.crm_deals),'owner retains existing access');
select pg_temp.as_user(4);
select pg_temp.expect((select count(*)=1 and bool_and(name='Central customer') from public.crm_accounts),'restricted accounts');
select pg_temp.expect((select count(*)=1 and bool_and(id=pg_temp.c('first')) from public.crm_deals),'restricted opportunities');
select pg_temp.expect(pg_temp.sales()->'members'='[]' and pg_temp.sales()->>'limited'='true','representative receives no directory');
select pg_temp.denied($$select pg_temp.change(pg_temp.plan(pg_temp.c('plan'),1,10),'tamper-01')$$,'42501','rep cannot edit own rate');
select pg_temp.denied($$select public.crm_deal_activity(pg_temp.c('org'),pg_temp.c('second'))$$,'42501','out of scope history');
select pg_temp.denied($$select public.move_deal(pg_temp.c('second'),'won')$$,'42501','cannot close another territory');
select pg_temp.denied($$select public.save_crm_deal(pg_temp.c('org'),pg_temp.c('first'),1,'A contract','Other customer',10020,current_date,'proposal',null)$$,'42501','cannot take new account');
select pg_temp.denied($$select public.save_crm_deal(pg_temp.c('org'),null,null,'A contract','Unknown account',750,current_date,'lead',null)$$,'42501','cannot create outside delegated accounts');
select pg_temp.denied($$select public.save_crm_deal(pg_temp.c('org'),pg_temp.c('second'),1,'A contract','Central customer',750,current_date,'lead',null)$$,'42501','cannot reassign hidden opportunities');
select public.move_deal(pg_temp.c('first'),'won');
select pg_temp.expect((pg_temp.sales()#>>'{credits,0,creditMinor}')::int=251,'2.5 percent rounded once, half cent rounds up');
select pg_temp.denied($$select public.move_deal(pg_temp.c('first'),'won')$$,'P0001','closed deal cannot be credited twice');
select pg_temp.as_user(1);
select pg_temp.change(pg_temp.plan(pg_temp.c('plan'),1,10)||'{"rateBps":500}'::jsonb,'plan-new');
select pg_temp.expect(pg_temp.sales()#>>'{credits,0,rateBps}'='250' and pg_temp.sales()#>>'{credits,0,planVersion}'='1','old rate and version frozen');
select pg_temp.as_user(4);
select pg_temp.expect((select count(*)=0 from public.crm_deals),'removed user has no fallback to global deals');
select pg_temp.expect(pg_temp.sales()->'accounts'='[]' and pg_temp.sales()#>>'{credits,0,dealName}' is null,'former rep sees own credit only');
select pg_temp.as_user(1);
select pg_temp.change(jsonb_build_object('action','reverse','id',pg_temp.c('first'),'reason','Contract canceled'),'reverse-1');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('action','reverse','id',pg_temp.c('first'),'reason','Contract canceled'),'reverse-2')$$,'23505','exactly one reversal');
select pg_temp.expect(pg_temp.sales()#>>'{credits,0,reason}'='Contract canceled','reversal evidence');
select pg_temp.as_user(4);
select pg_temp.expect(pg_temp.sales()#>>'{credits,0,reversed}'='true' and pg_temp.sales()#>>'{credits,0,reason}' is null,'private owner reason');
select pg_temp.as_user(1);
select pg_temp.change(jsonb_build_object('action','scope','id',pg_temp.u(4),'version',1,'limited',false),'release-1');
select pg_temp.denied($$select pg_temp.change(jsonb_build_object('action','scope','id',pg_temp.u(10),'version',1,'limited',false),'release-2')$$,'22023','no full access while assigned');
select pg_temp.as_user(4);
select pg_temp.expect((select count(*)=2 from public.crm_deals),'owner explicitly restored existing grant');
select pg_temp.denied($$select * from app.sales_credits$$,'42501','no direct financial reads');
reset role;
select pg_temp.denied($$update app.sales_credits set credit_minor=0$$,'42501','credit is immutable');
select pg_temp.expect((select count(*)=1 from app.sales_credits),'one win record only');
rollback;
