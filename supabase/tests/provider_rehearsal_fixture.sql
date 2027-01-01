-- Closed fictional monthly accrual and separate independent payroll reviewers.
\ir p0_3_fixture.sql
\ir p1_2_cutoff_fixture.sql
create function pg_temp.tenant() returns uuid language sql as $$select pg_temp.org9(812)$$;
create function pg_temp.actor(n int) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true)
$$;
select pg_temp.seed9(812,'monthly','2026-02-01','monthly',30000,false,'none');
select pg_temp.actor(4);
select app.ph_post_cutoff_2026(pg_temp.tenant(),pg_temp.u(2),'2026-02-01') is not null;
insert into public.membership_roles(membership_id,role_id)
 select m.id,r.id from public.memberships m join public.roles r on r.organization_id is null and r.key='payroll'
 where m.organization_id=pg_temp.tenant() and m.user_id=pg_temp.u(3);
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.tenant(),'private fictional accounting',pg_temp.u(1),now()+interval '1 day');
create function pg_temp.board() returns jsonb language sql as $$
 select public.payroll_test_status(pg_temp.tenant(),auth.uid(),'2026-02-01')
$$;
create function pg_temp.channel(c text) returns jsonb language sql as $$
 select j from jsonb_array_elements(pg_temp.board()->'channels') j where j->>'channel'=c
$$;
create function pg_temp.prepare(c text,op text default 'prepare',v text default null) returns jsonb language sql as $$
 select public.payroll_test_review(pg_temp.tenant(),auth.uid(),'2026-02-01',c,op,coalesce(v,pg_temp.channel(c)->>'version'))
$$;
create function pg_temp.route(c text) returns uuid language sql as $$
 select case c when 'bank' then 'aaaaaaaa-1000-4000-b000-000000000001'::uuid
  when 'ledger' then 'aaaaaaaa-1000-4000-b000-000000000002'::uuid
  when 'filing' then 'aaaaaaaa-1000-4000-b000-000000000003'::uuid end
$$;
create function pg_temp.grants() returns void language sql as $$
 insert into app.payroll_test_access(organization_id,month_start,channel,route,allowed_by,evidence,expires_at)
 select pg_temp.tenant(),'2026-02-01',c,pg_temp.route(c),pg_temp.u(1),'fictional sandbox only',now()+interval '1 day'
 from unnest(array['bank','filing','ledger']) c
$$;
create function pg_temp.release() returns void language plpgsql as $$
declare req jsonb;
begin
 perform pg_temp.actor(4);
 perform public.payroll_audit_finish(pg_temp.tenant(),auth.uid(),'2026-02-01',pg_temp.u(2),1,'verified','fictional audit ready');
 req:=public.payroll_release_request(pg_temp.tenant(),auth.uid(),'2026-02-01',pg_temp.u(2),1);
 perform pg_temp.actor(3);
 perform public.payroll_release_approve(pg_temp.tenant(),auth.uid(),'2026-02-01',pg_temp.u(2),1,(req->>'requestId')::uuid);
 perform pg_temp.actor(4);
end $$;
create function pg_temp.month_report() returns void language plpgsql as $$
begin
 perform pg_temp.actor(1);
 perform app.ph_prepare_month_report(pg_temp.tenant(),'2026-02-01','fictional complete month');
 perform pg_temp.actor(4);
 perform app.ph_review_month_report(pg_temp.tenant(),'2026-02-01','fictional independent review');
end $$;
