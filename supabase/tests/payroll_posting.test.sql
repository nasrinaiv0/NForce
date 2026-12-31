
\set ON_ERROR_STOP on
begin;
\ir p0_8_fixture.sql
select app.accounting_lock(pg_temp.org(),'2026-01-12');
select pg_temp.expect((app.ph_contribution_candidate('philhealth',100000,'2026-11-01')->>'total')::numeric=5000,'2026 PH ceiling');
select pg_temp.expect((app.ph_contribution_candidate('philhealth',5000,'2026-01-01')->>'employee')::numeric=250,'2026 PH floor');
select app.ph_open_benefit_year(pg_temp.org(),pg_temp.u(2),'2026-01-05','{}',0,'monthly','fictional reviewed opening');
select app.ph_post_benefit(pg_temp.org(),pg_temp.u(2),'p08-rice-001','2026-01-12','rice',200,null,null,'fictional receipt');
create temp table cert as select app.ph_import_2316(pg_temp.org(),pg_temp.u(2),2026,'issuer-P08-001',repeat('a',64),'2026-01-01','2026-01-11','{"19":11000,"20":1000,"21":10000,"22":0,"23":10000,"24":0,"25A":1000,"25B":0,"26":1000,"27":0,"28":1000,"34":1000,"38":1000,"52":10000}','fictional prior source') as id;
select app.ph_store_2316_envelope(pg_temp.org(),(select id from cert),repeat('a',64),decode(repeat('ab',64),'hex'),'fictional-key','fictional-envelope');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select app.ph_review_2316(pg_temp.org(),(select id from cert),true,'fictional independent form review');
select app.ph_review_2316_envelope(pg_temp.org(),(select id from cert),'fictional independent custody review');
select set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
create temp table ev(kind text,id uuid);
insert into ev select 'opening',app.ph_prepare_payroll_evidence(pg_temp.org(),pg_temp.u(2),'opening','2026-01-01',jsonb_build_object('method','cumulative','previousPeriods',1,'certificates',jsonb_build_array((select id::text from cert)),'currentStart','2026-01-12','firstPeriod','2026-01-12'),'fictional opening coverage');
insert into ev select 'month',app.ph_prepare_payroll_evidence(pg_temp.org(),pg_temp.u(2),'month','2026-01-01','{"sss":5000,"philhealth":10000,"pagibig":5000,"allocationPeriod":"2026-01-12"}','fictional monthly allocation');
insert into ev select 'week',app.ph_prepare_payroll_evidence(pg_temp.org(),pg_temp.u(2),'week','2026-01-12','{"coverage":"ordinary-rank-and-file-taxable-complete","nonwork":[],"supplemental":[{"code":"commission","amount":100,"reference":"fictional commission"}]}','fictional complete pay week');
select pg_temp.denied($$select app.ph_approve_payroll_evidence(pg_temp.org(),(select id from ev where kind='opening'),'self approval denied')$$,'42501','maker cannot check own evidence');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select app.ph_approve_payroll_evidence(pg_temp.org(),id,'fictional independent check') from ev order by kind;

-- Test the UI boundary with a genuine canonical earning, decision, posting and dispute.
insert into public.membership_roles(membership_id,role_id)
 select m.id,r.id from public.memberships m join public.roles r on r.organization_id is null and r.key='payroll'
 where m.organization_id=pg_temp.org() and m.user_id=pg_temp.u(3);
create function pg_temp.as_actor(n int) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.u(n)::text,true)
$$;
create function pg_temp.queue() returns jsonb language sql as $$
 select public.payroll_posting_queue(pg_temp.org(),auth.uid(),'2026-01-12')
$$;
create function pg_temp.reconcile() returns jsonb language sql as $$
 select public.payroll_reconciliation(pg_temp.org(),auth.uid(),'2026-01-12')
$$;
create temp table post_ctx(id uuid,idx int);
insert into post_ctx select id,null from ev where kind='week';
grant select on post_ctx to authenticated;
create function pg_temp.job(op text,k text,cents bigint default null) returns jsonb language sql as $$
 select public.confirm_payroll_posting(pg_temp.org(),auth.uid(),id,op,case when op='post' then null else idx end,
 cents,'fictional proof number',k) from post_ctx
$$;
select pg_temp.denied($$select pg_temp.reconcile()$$,'42501','no finance summary without operator review grant');
select pg_temp.denied($$select pg_temp.queue()$$,'42501','no posting without grant');
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.org(),'synthetic review',pg_temp.u(1),now()+interval '1 day');
select pg_temp.expect(pg_temp.queue() = '[]','a read-only review does not enable posting');
select pg_temp.denied($$select pg_temp.job('post','posting-001')$$,'42501','no posting from a read-only week');
insert into app.payroll_posting_access(organization_id,attestation_id,purpose,verified_by,evidence,expires_at)
 select pg_temp.org(),id,'post',pg_temp.u(1),'test approval',now()+interval '1 day' from post_ctx;
set local role authenticated;
select pg_temp.denied($$select * from app.payroll_posting_access$$,'42501','posting windows private');
select pg_temp.denied($$select public.payroll_posting_queue(pg_temp.org(),pg_temp.u(3),'2026-01-12')$$,'42501','session change blocks the queue');
select pg_temp.as_actor(2);
select pg_temp.denied($$select pg_temp.reconcile()$$,'42501','no finance summary for staff');
select pg_temp.denied($$select public.payroll_reconciliation(pg_temp.org(),pg_temp.u(4),'2026-01-12')$$,'42501','asserted actors cannot switch viewers');
select pg_temp.denied($$select pg_temp.queue()$$,'42501','employee has no payroll queue');
select pg_temp.as_actor(1);
select pg_temp.denied($$select pg_temp.queue()$$,'42501','owner alone cannot handle payroll');
select pg_temp.as_actor(3);
select pg_temp.denied($$select pg_temp.job('post','wrong-actor')$$,'42501','only the evidence checker can post');
select pg_temp.as_actor(4);
select pg_temp.expect(pg_temp.queue() @> '[{"state":"ready","action":"post"}]','approved weekly item ready to post');
select pg_temp.denied($$select pg_temp.job('post','fake-totals',1200)$$,'22023','never accept posted gross or net');
select pg_temp.job('post','posting-001');
select pg_temp.expect(pg_temp.job('post','posting-001') @> '{"revision":1}','idempotent server posting');
select pg_temp.expect(pg_temp.queue() @> '[{"state":"posted","action":null}]','posted source cannot be reused');
select pg_temp.expect(pg_temp.reconcile() @> '{"external":false,"entries":[{"net":"61125","holds":1,"disputes":0,"differences":0}]}','missing release stays on hold');
select public.payroll_audit_finish(pg_temp.org(),pg_temp.u(4),'2026-01-12',pg_temp.u(2),1,'verified','original test audit');
create temp table release_one as select public.payroll_release_request(pg_temp.org(),pg_temp.u(4),'2026-01-12',pg_temp.u(2),1) r;
select pg_temp.as_actor(3);
select public.payroll_release_approve(pg_temp.org(),pg_temp.u(3),'2026-01-12',pg_temp.u(2),1,(select (r->>'requestId')::uuid from release_one));
select pg_temp.expect(pg_temp.reconcile() @> '{"entries":[{"net":"61125","holds":0,"records":1}]}','independent release removes review hold');
select pg_temp.as_actor(2);
reset role;
update post_ctx set idx=(select ord-1 from jsonb_array_elements(public.payroll_self_detail(pg_temp.org(),'2026-01-12')->'items')
 with ordinality t(item,ord) where item->>'code'='commission');
set local role authenticated;
select public.payroll_self_dispute(pg_temp.org(),'2026-01-12',1,idx,'Commission was an incorrect amount') from post_ctx;
select pg_temp.as_actor(3);
select pg_temp.expect(pg_temp.reconcile() @> '{"entries":[{"holds":1,"disputes":1}]}','open dispute held before approval');
select public.payroll_dispute_propose(pg_temp.org(),'2026-01-12',pg_temp.u(2),1,idx,'correction_required','Verified commission correction') from post_ctx;
select pg_temp.as_actor(4);
select public.payroll_dispute_decide(pg_temp.org(),'2026-01-12',pg_temp.u(2),1,idx,'approved','Confirmed reviewed commission') from post_ctx;
select pg_temp.denied($$select pg_temp.job('propose','correction-01',20000)$$,'42501','requires separate proof funds were never dispatched');
reset role;
insert into app.payroll_posting_access(organization_id,attestation_id,purpose,verified_by,evidence,expires_at)
 select pg_temp.org(),id,'undispatched',pg_temp.u(1),'fictional verified undispatched proof',now()+interval '1 day' from post_ctx;
set local role authenticated;
select pg_temp.expect(pg_temp.queue() @> '[{"state":"correction","action":"propose","originalCents":10000,"code":"commission"}]','only disputed supplement eligible');
select pg_temp.denied($$select pg_temp.job('propose','correction-01',10000)$$,'22023','reject unchanged amount');
select pg_temp.job('propose','correction-01',20000);
select pg_temp.denied($$select pg_temp.job('propose','correction-01',30000)$$,'23505','cannot substitute another amount on retry');
select pg_temp.denied($$select pg_temp.job('replace','replace-self')$$,'42501','separate payroll checker required');
select pg_temp.as_actor(3);
select pg_temp.expect(pg_temp.queue() @> '[{"state":"pending","action":"replace","originalCents":10000,"replacementCents":20000}]','verify proposed replacement');
savepoint downstream_failure;
reset role;
create function pg_temp.fail_replacement() returns trigger language plpgsql as $$
begin raise exception 'synthetic downstream failure' using errcode='P0001'; end $$;
create trigger replacement_fault before insert on app.ph_monetary_snapshot
 for each row when (new.revision=2) execute function pg_temp.fail_replacement();
set local role authenticated;
select pg_temp.denied($$select pg_temp.job('replace','replace-verified')$$,'P0001','failure in replacement write aborts the reversal');
reset role;
select pg_temp.expect(not exists(select from app.ph_canonical_reversal) and
 not exists(select from app.ph_payroll_attestation_decision d join app.ph_payroll_attestation a on a.id=d.attestation_id
 where a.kind in ('weekly_replay','reversal')),'no partial journals or review decisions');
rollback to downstream_failure;
savepoint rejection;
select pg_temp.job('decline','decline-offer');
select pg_temp.denied($$select pg_temp.job('replace','replace-declined')$$,'42501','declined proposals cannot post');
rollback to rejection;
select pg_temp.job('replace','replace-verified');
select pg_temp.expect(pg_temp.job('replace','replace-verified') @> '{"revision":2}','replacement idempotent');
select pg_temp.as_actor(2);
select pg_temp.denied($$select public.payroll_self_detail(pg_temp.org(),'2026-01-12')$$,'P0001','new revision needs fresh audit and release');
select pg_temp.as_actor(3);
select public.payroll_audit_finish(pg_temp.org(),pg_temp.u(3),'2026-01-12',pg_temp.u(2),2,'verified','replacement test audit');
create temp table release_two as select public.payroll_release_request(pg_temp.org(),pg_temp.u(3),'2026-01-12',pg_temp.u(2),2) r;
select pg_temp.as_actor(4);
select public.payroll_release_approve(pg_temp.org(),pg_temp.u(4),'2026-01-12',pg_temp.u(2),2,(select (r->>'requestId')::uuid from release_two));
select pg_temp.expect(pg_temp.reconcile() @> '{"entries":[{"net":"71125","holds":0,"records":1,"replacements":1}],"reports":[{"state":"unreviewed","agencies":[]}]}','one effective revision with report still outstanding');
select pg_temp.as_actor(2);
select pg_temp.expect(public.payroll_self_detail(pg_temp.org(),'2026-01-12') @> '{"summary":{"revision":2},"paymentConfirmed":false}','employee sees corrected revision only after release');
reset role;
select pg_temp.expect((select count(*)=2 and min(net)=611.25 and max(net)=711.25 from app.ph_monetary_snapshot where organization_id=pg_temp.org()),'retained original and corrected net');
select pg_temp.expect((select count(*)=1 and bool_and(debit_total=credit_total) from app.ph_canonical_reversal),'one balanced reversal');
select pg_temp.expect((select count(*)=2 and bool_and(debit_total=credit_total) from app.ph_payroll_journal),'two balanced immutable journals');
select pg_temp.denied($$delete from app.payroll_posting_log$$,'42501','immutable action receipts');

savepoint report_check;
select pg_temp.as_actor(1);
select app.ph_prepare_month_report(pg_temp.org(),'2026-01-01','synthetic month after replacement');
select pg_temp.as_actor(4);
select app.ph_review_month_report(pg_temp.org(),'2026-01-01','independent month validation');
set local role authenticated;
select pg_temp.expect(jsonb_array_length(pg_temp.reconcile()#>'{reports,0,agencies}')=4,'all four reviewed agency liabilities');
reset role;
rollback to report_check;

-- A non-Monday monthly cutoff appears with the week containing its start.
\ir p1_2_cutoff_fixture.sql
select pg_temp.seed9(71,'monthly','2026-02-01','monthly',30000,false,'none');
select pg_temp.as_actor(4);
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.org9(71),'monthly review',pg_temp.u(1),now()+interval '1 day');
insert into app.payroll_posting_access(organization_id,attestation_id,purpose,verified_by,evidence,expires_at)
 select organization_id,id,'post',pg_temp.u(1),'approved locked month',now()+interval '1 day'
 from app.ph_payroll_attestation where kind='period' and organization_id=pg_temp.org9(71);
set local role authenticated;
select pg_temp.expect(public.payroll_posting_queue(pg_temp.org9(71),auth.uid(),'2026-01-26') @>
 '[{"kind":"period","period":"2026-02-01","action":"post"}]','monthly evidence grouped by cutoff date');
select pg_temp.expect(public.confirm_payroll_posting(pg_temp.org9(71),auth.uid(),
 (public.payroll_posting_queue(pg_temp.org9(71),auth.uid(),'2026-01-26')->0->>'id')::uuid,
 'post',null,null,'fictional approved month','monthly-post-001') @> '{"revision":1}','canonical monthly posting');
reset role;
select pg_temp.expect((select count(*)=1 and bool_and(debit_total=credit_total) from app.ph_payroll_journal where organization_id=pg_temp.org9(71)),'one balanced monthly journal');
rollback;
