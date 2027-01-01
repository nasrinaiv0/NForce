-- Two genuine semi-monthly postings. Every record and reference is fictional.
\set ON_ERROR_STOP on
begin;
\ir p0_3_fixture.sql
\ir p1_2_cutoff_fixture.sql
create function pg_temp.tenant() returns uuid language sql as $$ select pg_temp.org9(707) $$;
create function pg_temp.actor(n int) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true)
$$;
select pg_temp.seed9(707,'semi-monthly','2026-02-01','daily',700,false,'none',true);
select pg_temp.actor(4);
select app.ph_post_cutoff_2026(pg_temp.tenant(),pg_temp.u(2),'2026-02-01') is not null;
select pg_temp.actor(1);
select app.ph_post_benefit(pg_temp.tenant(),pg_temp.u(2),'fixture-final-13th','2026-02-28','13th_month',1166.67,null,null,'fixture independently reviewed final thirteenth');
select pg_temp.actor(4);
select app.ph_post_cutoff_2026(pg_temp.tenant(),pg_temp.u(2),'2026-02-16') is not null;
insert into public.membership_roles(membership_id,role_id)
 select m.id,r.id from public.memberships m join public.roles r on r.organization_id is null and r.key='payroll'
 where m.organization_id=pg_temp.tenant() and m.user_id=pg_temp.u(3);

create function pg_temp.queue() returns jsonb language sql as $$
 select public.payroll_correction_queue(pg_temp.tenant(),auth.uid())
$$;
create function pg_temp.review(d date default '2026-02-01') returns jsonb language sql as $$
 select public.payroll_correction_review(pg_temp.tenant(),auth.uid(),pg_temp.u(2),d)
$$;

set local role authenticated;
select pg_temp.denied($$select pg_temp.queue()$$,'42501','accounting review window required');
reset role;
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.tenant(),'private fictional accounting',pg_temp.u(1),now()+interval '1 day');
set local role authenticated;
select pg_temp.expect(pg_temp.queue()->'employees'='[]','no employee visibility without a private correction window');
select pg_temp.denied($$select pg_temp.review()$$,'42501','direct lookup needs authorized source');
reset role;
insert into app.payroll_correction_access(organization_id,user_id,period_start,revision,verified_by,evidence,reported_paid,reported_filed,expires_at)
 select organization_id,user_id,period_start,revision,pg_temp.u(1),'private payment workpaper',period_start='2026-02-01',true,now()+interval '1 day'
 from app.ph_monetary_snapshot where organization_id=pg_temp.tenant();
set local role authenticated;
select pg_temp.denied($$select * from app.payroll_correction_access$$,'42501','private authorization');
select pg_temp.denied($$select * from app.payroll_correction_event$$,'42501','private history');
select pg_temp.denied($$select public.payroll_correction_queue(pg_temp.tenant(),pg_temp.u(3))$$,'42501','session assertion');
select pg_temp.denied($$select public.payroll_correction_review(pg_temp.org(),auth.uid(),pg_temp.u(2),null)$$,'42501','tenant binding');
select pg_temp.denied($$select pg_temp.review('2026-01-01')$$,'42501','off-scope date');
select pg_temp.actor(1);
select pg_temp.denied($$select pg_temp.queue()$$,'42501','owner alone cannot review');
select pg_temp.actor(2);
select pg_temp.denied($$select pg_temp.queue()$$,'42501','staff cannot read');
select pg_temp.actor(4);
select pg_temp.expect(pg_temp.queue() @> '{"employees":[{"periods":2}],"more":false}'
 and not (pg_temp.queue()::text ~ 'evidence|payment|[Cc]ents|reference'),'directory is scoped and financial details stay private');
select pg_temp.expect(pg_temp.review(null) @> '{"period":"2026-02-01","periods":["2026-02-01","2026-02-16"],"cases":[],
 "sources":[{"period":"2026-02-01","code":"REG","revision":1,"paid":true,"filed":true,"later":true,"day":"2026-02-02"}]}'
 and not (pg_temp.review()::text ~ 'attestation|evidence|employment|private|hourlyRate|wage|withholding|gross|net|siteReference'),
 'earlier paid regular earnings from canonical evidence, no raw payloads or private references');
create temp table fixture as
 select jsonb_build_object('reason','retroactive','filing','multiple','items',jsonb_build_array(
    (pg_temp.review()->'sources'->1)||'{"deltaCents":12345}'::jsonb,
    (pg_temp.review()->'sources'->2)||'{"deltaCents":-200}'::jsonb,
    (pg_temp.review('2026-02-16')->'sources'->0)||'{"deltaCents":100}'::jsonb)) offer;
create function pg_temp.change_case(op text,ver int,k int,details jsonb default '{}',ref text default 'WORK-2026-A1') returns jsonb
 language sql as $$
 select public.record_payroll_correction(pg_temp.tenant(),auth.uid(),pg_temp.u(2),op,
    case when op<>'open' then (pg_temp.review()#>>'{cases,0,id}')::uuid end,ver,ref,details,pg_temp.org9(k))
$$;
select pg_temp.denied($$select pg_temp.change_case('open',0,1,offer||'{"net":1}') from fixture$$,'22023','no caller-supplied pay results');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,jsonb_set(offer,'{items,0,deltaCents}','0.1')) from fixture$$,'22023','no fractional centavos');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,jsonb_set(offer,'{items,0,deltaCents}','100000000001')) from fixture$$,'22023','bounded changes');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,jsonb_set(offer,'{items,0,revision}','2')) from fixture$$,'42501','stale or forged revision');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,jsonb_set(offer,'{items,0,paid}','false')) from fixture$$,'42501','reported payment cannot be downgraded');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,jsonb_set(offer,'{items,1}',offer#>'{items,0}')) from fixture$$,'23505','duplicate line rejected atomically');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,offer,'user@example.invalid') from fixture$$,'22023','only short opaque references');
select pg_temp.expect(pg_temp.review()->'cases'='[]','invalid proposals leave no partial case');
select pg_temp.expect(pg_temp.change_case('open',0,1,offer) @> '{"version":1,"operation":"open","held":true}','open multi-period case') from fixture;
select pg_temp.expect(pg_temp.change_case('open',0,1,offer)->>'caseId'=pg_temp.review()#>>'{cases,0,id}','same receipt replays') from fixture;
select pg_temp.denied($$select pg_temp.change_case('open',0,1,offer,'OTHER-0001') from fixture$$,'23505','changed retry rejected');
select pg_temp.denied($$select pg_temp.change_case('open',0,2,jsonb_set(offer,'{items}',jsonb_build_array(offer#>'{items,2}'))) from fixture$$,'23505','overlap with a different receipt');
select pg_temp.expect(pg_temp.review('2026-02-16')#>>'{cases,0,id}'=pg_temp.review()#>>'{cases,0,id}'
 and pg_temp.review() @> '{"cases":[{"items":[{"deltaCents":-200}],"events":[{"operation":"open"}],"action":null}]}'
 and not pg_temp.review()->'sources' @> '[{"itemIndex":1}]','one case visible under both periods and claimed items unavailable');
select pg_temp.denied($$select pg_temp.change_case('approve',1,2)$$,'42501','maker cannot approve');
select pg_temp.denied($$select pg_temp.change_case('handoff',1,2)$$,'42501','no premature handoff');
reset role;
savepoint lost_scope;
delete from app.payroll_correction_access where period_start='2026-02-16';
set local role authenticated;
select pg_temp.expect(pg_temp.review()->'cases'='[]','losing access to one period hides the whole case');
select pg_temp.denied($$select pg_temp.change_case('open',0,1,offer) from fixture$$,'42501','no receipt replay through revoked scope');
rollback to lost_scope;
savepoint maker_revoked;
delete from public.membership_roles where membership_id=(select id from public.memberships where organization_id=pg_temp.tenant() and user_id=pg_temp.u(4));
set local role authenticated;
select pg_temp.actor(3);
select pg_temp.denied($$select pg_temp.change_case('approve',1,2)$$,'42501','disqualified maker holds review');
rollback to maker_revoked;
savepoint self_target;
insert into public.membership_roles(membership_id,role_id)
 select m.id,r.id from public.memberships m join public.roles r on r.organization_id is null and r.key='payroll'
 where m.organization_id=pg_temp.tenant() and m.user_id=pg_temp.u(2);
set local role authenticated;
select pg_temp.actor(2);
select pg_temp.expect(pg_temp.queue()->'employees'='[]','payroll staff cannot see their own corrections');
select pg_temp.denied($$select pg_temp.review()$$,'42501','own correction private');
rollback to self_target;
set local role authenticated;
select pg_temp.actor(3);
savepoint declined;
select pg_temp.expect(pg_temp.change_case('decline',1,2) @> '{"held":true,"operation":"decline"}','independent decline');
select pg_temp.denied($$select pg_temp.change_case('approve',2,3)$$,'42501','cannot change a decision');
rollback to declined;
select pg_temp.expect(pg_temp.change_case('approve',1,2) @> '{"held":true,"operation":"approve"}','independent plan approval stays held');
select pg_temp.denied($$select pg_temp.change_case('handoff',2,3)$$,'42501','reviewer cannot supply own evidence');
select pg_temp.actor(4);
select pg_temp.denied($$select pg_temp.change_case('handoff',1,3)$$,'42501','expected version required');
select pg_temp.denied($$select pg_temp.change_case('handoff',2,3,'{"deltas":[12345,-200,100]}')$$,'22023','payment and filing workpapers required');
select pg_temp.denied($$select pg_temp.change_case('handoff',2,3,'{"deltas":[12345],"paymentRef":"PAY-TEST-2","filingRef":"BIR-TEST-2"}')$$,'22023','every item needs evidence');
select pg_temp.change_case('handoff',2,3,'{"deltas":[12344,-199,100],"paymentRef":"PAY-TEST-2","filingRef":"BIR-TEST-2"}');
select pg_temp.actor(3);
select pg_temp.denied($$select pg_temp.change_case('reconcile',3,4)$$,'42501','equal total cannot conceal per-item differences');
select pg_temp.change_case('return',3,4);
select pg_temp.actor(4);
select pg_temp.change_case('handoff',4,5,'{"deltas":[12345,-200,100],"paymentRef":"PAY-TEST-3","filingRef":"BIR-TEST-3"}');
select pg_temp.denied($$select pg_temp.change_case('reconcile',5,6)$$,'42501','no self-reconciliation');
select pg_temp.actor(3);
select pg_temp.expect(pg_temp.change_case('reconcile',5,6) @> '{"held":true,"operation":"reconcile","version":6}','match remains a held case');
select pg_temp.expect(pg_temp.change_case('reconcile',5,6)->>'version'='6','decision is retry-safe');
select pg_temp.expect(jsonb_array_length(pg_temp.review()#>'{cases,0,events}')=6 and pg_temp.review()#>'{cases,0,action}'='null'
 and pg_temp.review()#>>'{cases,0,events,2,handoff,filingRef}'='BIR-TEST-2','ordered history keeps superseded evidence');
select pg_temp.denied($$select pg_temp.change_case('reconcile',6,7)$$,'42501','cannot match twice');
select pg_temp.actor(4);
select pg_temp.expect(pg_temp.change_case('open',0,8,jsonb_build_object('reason','filing','filing','bir',
 'items',jsonb_build_array((pg_temp.review()#>'{sources,0}')||'{"deltaCents":0}'::jsonb))) @> '{"held":true}','filing-only case without invented pay or tax');
reset role;
select pg_temp.expect((select count(*)=2 from app.payroll_correction_case) and (select count(*)=4 from app.payroll_correction_item)
 and (select count(*)=7 from app.payroll_correction_event),'exactly one history per accepted action');
select pg_temp.denied($$delete from app.payroll_correction_case$$,'42501','case is immutable');
select pg_temp.denied($$update app.payroll_correction_item set delta_cents=1$$,'42501','original request is immutable');
select pg_temp.denied($$delete from app.payroll_correction_event$$,'42501','events append only');
select pg_temp.expect((select count(*)=2 from app.ph_monetary_snapshot where organization_id=pg_temp.tenant())
 and (select count(*)=2 from app.ph_payroll_journal where organization_id=pg_temp.tenant())
 and (select bool_and(status='locked') from public.timesheets where organization_id=pg_temp.tenant())
 and not exists(select from app.ph_employee_payroll_release where organization_id=pg_temp.tenant())
 and not exists(select from app.ph_canonical_reversal where organization_id=pg_temp.tenant())
 and not exists(select from app.ph_month_report where organization_id=pg_temp.tenant())
 and not exists(select from app.ph_remittance_receipt where organization_id=pg_temp.tenant())
 and not exists(select from public.audit_events where data::text like '%PAY-TEST-%'),
 'no ledger, time, payment, release, filing or public private-reference writes');
rollback;
