-- Shared January evidence for posting and the restore rehearsal. The employee
-- is user 2. User 1 prepares the private records and user 4 checks them.
select set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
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
