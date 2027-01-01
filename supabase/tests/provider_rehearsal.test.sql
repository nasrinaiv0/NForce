\set ON_ERROR_STOP on
begin;
\ir provider_rehearsal_fixture.sql
set local role authenticated;
select pg_temp.expect(pg_temp.board() @> '{"external":false,"environment":"sandbox","channels":[{"state":"unconfigured","channel":"bank","records":0}]}',
 'no implied test environment');
select pg_temp.denied($$select pg_temp.prepare('bank')$$,'42501','no preparation without operator gate');
select pg_temp.denied($$select * from app.payroll_test_access$$,'42501','no browser access to test routing');
select pg_temp.denied($$select app.claim_payroll_test(pg_temp.tenant(),pg_temp.route('bank'))$$,'42501','no direct claim from clients');
select pg_temp.actor(2);
select pg_temp.denied($$select pg_temp.board()$$,'42501','no employee review');
select pg_temp.denied($$select public.payroll_test_status(pg_temp.tenant(),pg_temp.u(4),'2026-02-01')$$,'42501','no actor switching');
select pg_temp.actor(4);
select pg_temp.denied($$select public.payroll_test_status(pg_temp.tenant(),auth.uid(),'2026-12-01')$$,'22023','no unreviewed dates');
reset role;
select pg_temp.grants();
select pg_temp.expect(pg_temp.channel('bank')->>'state'='held','unreleased and unverified month held');
select pg_temp.release();
select pg_temp.expect(pg_temp.channel('bank')->>'state'='held','unreviewed monthly source held');
select pg_temp.month_report();
set local role authenticated;
select pg_temp.expect(pg_temp.channel('bank') @> '{"state":"ready","records":1,"canPrepare":true}'
 and pg_temp.channel('ledger') @> '{"records":1}' and pg_temp.channel('filing') @> '{"records":4}',
 'only reviewed posted units and monthly totals');
select pg_temp.denied($$select pg_temp.prepare('bank','prepare',repeat('1',64))$$,'40001','stale sources');
create temp table prior_version as select pg_temp.channel('bank')->>'version' v;
select pg_temp.expect(pg_temp.prepare('bank') @> '{"state":"prepared","canApprove":false}','prepared once and no self review');
select pg_temp.denied($$select pg_temp.prepare('bank','approve')$$,'42501','no self review');
select pg_temp.denied($$select pg_temp.prepare('bank','prepare',(select v from prior_version))$$,'40001','stale prepare cannot enqueue again');
select pg_temp.prepare('ledger') is not null;
select pg_temp.prepare('filing') is not null;
reset role;
select pg_temp.denied($$select app.claim_payroll_test(pg_temp.tenant(),pg_temp.route('ledger'))$$,'42501','independent review before any sample access');
select pg_temp.actor(3);
set local role authenticated;
select pg_temp.expect(pg_temp.channel('bank') @> '{"state":"prepared","canApprove":true}','independent review available');
select pg_temp.prepare(c,'approve') is not null from unnest(array['bank','ledger','filing']) c;
select pg_temp.expect(pg_temp.channel('filing') @> '{"state":"queued","records":4,"matched":0,"canApprove":false}',
  'approved test packets queued, never sent to real providers');
reset role;

select pg_temp.expect(pg_temp.board()::text not like '%aaaaaaaa-1000%' and pg_temp.board()::text not like '%'||pg_temp.u(2)::text||'%',
 'review board contains no destinations or employee IDs');
create function pg_temp.claim(c text) returns jsonb language sql as $$
 select app.claim_payroll_test(pg_temp.tenant(),pg_temp.route(c))
$$;
create function pg_temp.reply(j jsonb,outcome text,receipt text default null) returns jsonb language sql as $$
 select app.finish_payroll_test(pg_temp.tenant(),pg_temp.route(j#>>'{packet,channel}'),(j->>'claim')::uuid,
  jsonb_build_object('state',outcome,'receipt',receipt,'packet',j->'packet'))
$$;
create temp table claimed as select pg_temp.claim('bank') j;
select pg_temp.expect((select j @> '{"mode":"submit","packet":{"environment":"sandbox","channel":"bank","currency":"PHP","month":"2026-02-01"}}'
 and j::text not like '%'||pg_temp.u(2)::text||'%' and j::text not like '%'||pg_temp.tenant()::text||'%'
 and (j#>>'{packet,amount}')::numeric=(select net*100 from app.ph_effective_monetary where organization_id=pg_temp.tenant()) from claimed),
 'bank packet uses test aliases and exact net in cents');
select pg_temp.expect(pg_temp.claim('bank') is null,'active claim cannot be sent twice');
select pg_temp.denied($$select pg_temp.reply(jsonb_set(j,'{packet,amount}','"1"'),'matched','TEST-BANK-01') from claimed$$,'22023','provider amount mismatch');
select pg_temp.denied($$select pg_temp.reply(j,'matched') from claimed$$,'22023','receipt required');
select pg_temp.denied($$select app.finish_payroll_test(pg_temp.tenant(),pg_temp.route('ledger'),(j->>'claim')::uuid,'{}') from claimed$$,'42501','other binding cannot finish a claim');
select pg_temp.expect((select pg_temp.reply(j,'unknown') @> '{"state":"unknown"}' from claimed),'unknown result recorded');
select pg_temp.expect(pg_temp.channel('bank') @> '{"recovery":1,"state":"recovery"}','lost response needs lookup');
create temp table recovered as select pg_temp.claim('bank') j;
select pg_temp.expect((select r.j->>'mode'='lookup' and r.j->'packet'=c.j->'packet' from recovered r,claimed c),
 'lost reply becomes status lookup using the same idempotency key');
select pg_temp.expect((select pg_temp.reply(j,'matched','DEMO-BANK-01') @> '{"state":"matched"}' from recovered),'matched receipt');
select pg_temp.expect((select pg_temp.reply(j,'matched','DEMO-BANK-01') @> '{"state":"matched"}' from recovered),'idempotent callback');
select pg_temp.denied($$select pg_temp.reply(j,'matched','DEMO-BANK-02') from recovered$$,'40001','conflicting callback');
select pg_temp.expect(pg_temp.claim('bank') is null and pg_temp.channel('bank') @> '{"matched":1,"state":"matched"}','never resubmit a match');
select pg_temp.actor(2);
select pg_temp.expect(public.payroll_self_detail(pg_temp.tenant(),'2026-02-01') @> '{"paymentConfirmed":false}','rehearsal never pays or marks a payslip paid');
select pg_temp.actor(3);
create temp table filings(n int primary key,j jsonb);
insert into filings values(1,pg_temp.claim('filing'));
select pg_temp.reply(j,'matched','TEST-FILING-001') from filings;
insert into filings values(2,pg_temp.claim('filing'));
select pg_temp.denied($$select pg_temp.reply(j,'matched','TEST-FILING-001') from filings where n=2$$,'23505','one receipt cannot settle two tests');
select pg_temp.reply(j,'not_accepted') from filings where n=2;
select pg_temp.expect(pg_temp.channel('filing') @> '{"matched":1,"records":4,"retry":1,"state":"retry"}','partial match retained');
select pg_temp.reply(pg_temp.claim('filing'),'matched','TEST-FILING-003');
select pg_temp.reply(pg_temp.claim('filing'),'declined','TEST-FILING-004');
create temp table retry as select pg_temp.claim('filing') j;
select pg_temp.expect((select r.j->>'mode'='submit' and r.j->'packet'=c.j->'packet' from retry r,(select j from filings where n=2)c),
 'definitely not accepted may retry only same packet');
select pg_temp.reply(j,'matched','TEST-FILING-002') from retry;
select pg_temp.expect(pg_temp.channel('filing') @> '{"state":"blocked","matched":3,"blocked":1}' and pg_temp.claim('filing') is null,
 'final rejection stays blocked without losing other results');
savepoint blocked;
update public.memberships set status='ended' where organization_id=pg_temp.tenant() and user_id=pg_temp.u(4);
select pg_temp.denied($$select pg_temp.claim('ledger')$$,'42501','revoked preparer invalidates an otherwise approved test');
rollback to blocked;
create temp table ledger as select pg_temp.claim('ledger') j;
select pg_temp.expect((select sum((x->>'debit')::numeric)=sum((x->>'credit')::numeric)
 and sum((x->>'credit')::numeric)=max((j#>>'{packet,amount}')::numeric)
 from ledger cross join lateral jsonb_array_elements(j#>'{packet,detail,lines}') x),'balanced ledger packet ties to total');
select pg_temp.denied($$select pg_temp.reply(jsonb_set(j,'{packet,detail,lines,0,account}','"changed"'),'matched','TEST-LEDGER-001') from ledger$$,'22023','journal must match every account');
select pg_temp.reply(j,'matched','TEST-LEDGER-001') from ledger;
select pg_temp.expect((select count(*)=0 from app.ph_remittance_receipt)
 and (select count(*)=1 from app.ph_payroll_journal where organization_id=pg_temp.tenant()),'no new journals or agency receipts');
select pg_temp.denied($$delete from app.payroll_test_result$$,'42501','immutable tests');
insert into app.payroll_test_withdrawal(organization_id,route,recorded_by,reason)
 values(pg_temp.tenant(),pg_temp.route('ledger'),pg_temp.u(1),'provider test disabled');
select pg_temp.denied($$select pg_temp.claim('ledger')$$,'42501','withdrawal blocks claims');
select pg_temp.expect(pg_temp.channel('ledger')->>'state'='held','withdrawal visible');
rollback;
