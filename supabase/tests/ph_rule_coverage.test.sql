-- Fictional references exercise the review gates, never certify rules or issue pay.
\set ON_ERROR_STOP on
begin;
\ir p0_3_fixture.sql
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
create function pg_temp.report(site text default 'NCR-shop-A', d date default '2026-12-01',e date default '2026-12-31')
returns jsonb language sql as $$
 select public.payroll_period_readiness(pg_temp.org(),pg_temp.u(4),site,d,e)
$$;
set local role authenticated;
select pg_temp.denied($$select pg_temp.report()$$,'42501','operator window required');
reset role;
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
 values(pg_temp.org(),'independent fictional review',pg_temp.u(1),now()+interval '1 day');
insert into public.holidays values(pg_temp.org(),'2026-12-25','regular','Holiday'),(pg_temp.org(),'2027-01-01','special','Fixture');
set local role authenticated;
select pg_temp.expect(pg_temp.report() @> '{"held":true,"legacyWindow":false,"rules":[{"family":"sss","state":"missing","days":31,"first":"2026-12-01"}],"holidays":[{"date":"2026-12-25","kind":"regular"}]}'
 and jsonb_array_length(pg_temp.report()->'holidays')=1 and jsonb_array_length(pg_temp.report()->'rules')=8,'summary only, empty evidence and selected month');
select pg_temp.expect((pg_temp.report('test','2026-11-01','2026-11-24')->>'legacyWindow')::boolean,
 'existing review range remains visible');
select pg_temp.denied($$select pg_temp.report('')$$,'22023','no inferred site');
select pg_temp.denied($$select pg_temp.report('shop','2027-01-02','2027-01-01')$$,'22023','inverted range');
select pg_temp.denied($$select pg_temp.report('shop','2027-01-01','2028-01-01')$$,'22023','no guessed future sources');
select pg_temp.denied($$select * from app.ph_rule_evidence$$,'42501','no browser access to source custody');
select pg_temp.denied($$select app.ph_table_tax_v2023(20000,'monthly')$$,'42501','undated math is private');
select pg_temp.denied($$select public.payroll_period_readiness(pg_temp.org(),pg_temp.u(2),'shop','2026-11-01','2026-11-30')$$,'42501','identity mismatch');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.denied($$select public.payroll_period_readiness(pg_temp.org(),pg_temp.u(2),'shop','2026-11-01','2026-11-30')$$,'42501','employees excluded');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
reset role;

create function pg_temp.rule(f text, d date default '2026-01-01', e date default '2026-12-31',
 until_date date default current_date+30, reviewer int default 3, link text default 'https://bir.gov.ph/fictional-example')
returns uuid language sql as $$
 insert into app.ph_rule_evidence(organization_id,site_reference,family,method,effective_on,through,published_on,valid_until,
   source_url,source_sha256,prepared_by,cpa_id,counsel_id,cpa_reference,counsel_reference,scope_reference)
 values(pg_temp.org(),'NCR-shop-A',f,app.ph_rule_method(f),d,e,'2025-01-01',until_date,
   link,repeat('b',64),pg_temp.u(1),pg_temp.u(2),pg_temp.u(reviewer),'fictional CPA 01','fictional Counsel 01','fixture region, sector and size')
 returning id
$$;
select pg_temp.denied($$select pg_temp.rule('sss',reviewer=>2)$$,'23514','independent reviewers required');
select pg_temp.denied($$select pg_temp.rule('sss',link=>'https://bir.gov.ph.invalid/sss')$$,'23514','source domain boundary');
select pg_temp.denied($$select pg_temp.rule('sss',link=>'https://bir.gov.ph@invalid.gov.ph/doc')$$,'23514','reject user info');
select pg_temp.rule(f) from unnest(array['withholding','annual','sss','philhealth','pagibig','calendar','benefits']) f;
select pg_temp.rule('wage','2026-01-01','2026-12-14');
select pg_temp.rule('wage','2026-12-16','2026-12-31');
select pg_temp.expect(pg_temp.report() @> '{"rules":[{"family":"wage","state":"missing","days":1,"first":"2026-12-15"}]}',
 'gap between effective ranges counts only the uncovered day');
create function pg_temp.try_period() returns jsonb language sql as $$
 select app.ph_period_rehearsal(pg_temp.org(),'NCR-shop-A','2026-12-01',2,2,'semi-monthly',30000,35000,10000.20,1500)
$$;
select pg_temp.denied($$select pg_temp.try_period()$$,'P0001','incomplete month held');
select pg_temp.rule('wage','2026-12-15','2026-12-15',current_date-1);
select pg_temp.expect(pg_temp.report() @> '{"rules":[{"family":"wage","state":"expired","days":1}]}','stale evidence');
select pg_temp.rule('wage','2026-12-15','2026-12-15');
select pg_temp.expect(pg_temp.report() @> '{"rules":[{"family":"wage","state":"conflict","days":1}]}','overlap including stale row held pending withdrawal');
insert into app.ph_rule_withdrawal(organization_id,evidence_id,recorded_by,reason)
 select organization_id,id,pg_temp.u(4),'superseded fictional order' from app.ph_rule_evidence where valid_until<current_date;
select pg_temp.expect(pg_temp.report() @> '{"held":true,"rules":[{"family":"wage","state":"reviewed","days":0,"first":null}]}'
 and pg_temp.report()::text not like '%fictional%' and pg_temp.report()::text not like '%gov.ph%','reviewed coverage still held and private');
select pg_temp.expect(pg_temp.report('NCR-shop-B') @> '{"rules":[{"family":"wage","state":"missing","days":31}]}','no other site fallback');
select pg_temp.expect(pg_temp.try_period() @> '{"held":true,"withholding":3604.10,"sss":{"monthly":{"employee":1750,"employer":3530}},
 "philhealth":{"monthly":{"employee":250,"employer":250.01}},"pagibig":{"monthly":{"employee":15,"employer":30}}}',
 'independent bases, employee/employer and odd cent');
select pg_temp.denied($$select app.ph_period_rehearsal(pg_temp.org(),'NCR-shop-A','2026-12-01',2,1,'monthly',100,100,100,100)$$,'22023','inconsistent slot count');
select pg_temp.denied($$select app.ph_period_rehearsal(pg_temp.org(),'NCR-shop-A','2026-12-01',31,1,'daily',21918,100,100,100)$$,'22023','unverified daily top still held');
select pg_temp.denied($$select app.ph_period_rehearsal(pg_temp.org(),'NCR-shop-A','2027-01-01',1,1,'monthly',999,999,999,999)$$,'P0001','new year requires fresh evidence');
select pg_temp.denied($$select app.ph_tax_candidate(99,'monthly','2026-12-01')$$,'22023','no posting extension');
select pg_temp.denied($$select app.ph_contribution_candidate('sss',100,'2026-12-01')$$,'22023','no contribution posting extension');
select pg_temp.denied($$update app.ph_rule_evidence set source_sha256=repeat('c',64)$$,'42501','append only');
select pg_temp.denied($$delete from app.ph_rule_withdrawal$$,'42501','no erasure');

create function pg_temp.months() returns jsonb language sql as $$
 select jsonb_agg(jsonb_build_object('month',make_date(2026,i,1),'reference','fixture-month-'||i,'taxable',25000,'withheld',1000) order by i)
 from generate_series(1,12) i
$$;
create function pg_temp.yearly(m jsonb default pg_temp.months(), previous jsonb default '[]', available numeric default 0)
 returns jsonb language sql as $$
 select app.ph_annual_rehearsal(pg_temp.org(),'NCR-shop-A','2026-12-31',m,previous,available)
$$;
select pg_temp.expect(pg_temp.yearly() @> '{"held":true,"taxable":300000,"taxDue":7500,"alreadyWithheld":12000,"refund":4500,"refundDue":"2027-01-25","employeeWithholding":0,"employerAdvance":0}',
 'full year refund never disbursed');
select pg_temp.expect(pg_temp.yearly(previous=>'[{"employer":"prior-A","reference":"cert-001","taxable":60000,"withheld":500},{"employer":"prior-B","reference":"cert-002","taxable":40000,"withheld":1000}]',available=>1000)
 @> '{"held":true,"taxable":400000,"taxDue":22500,"alreadyWithheld":13500,"employeeWithholding":1000,"employerAdvance":8000,"refund":0}',
 'multiple employers and withholding shortage');
select pg_temp.denied($$select pg_temp.yearly(pg_temp.months()-1)$$,'22023','11 months insufficient');
select pg_temp.denied($$select pg_temp.yearly(jsonb_set(pg_temp.months(),'{1,reference}','"fixture-month-1"'))$$,'22023','duplicate evidence');
select pg_temp.denied($$select pg_temp.yearly(jsonb_set(pg_temp.months(),'{2,month}','"2026-02-01"'))$$,'22023','chronology');
select pg_temp.denied($$select pg_temp.yearly(jsonb_set(pg_temp.months(),'{3,taxable}','0.001'))$$,'22023','no sub-cent');
select pg_temp.denied($$select pg_temp.yearly(jsonb_set(pg_temp.months(),'{3,withheld}','null'))$$,'22023','no missing value');
select pg_temp.denied($$select pg_temp.yearly(previous=>'[{"employer":"prior-A","reference":"cert-001","taxable":1000,"withheld":0},{"employer":"prior-A","reference":"cert-002","taxable":1000,"withheld":0}]')$$,'22023','no double-stacking an amended certificate');
select pg_temp.denied($$select pg_temp.yearly(previous=>'[{"employer":"prior-A","reference":"fixture-month-1","taxable":1,"withheld":0}]')$$,'22023','no cross-source duplicate');
insert into app.ph_rule_withdrawal(organization_id,evidence_id,recorded_by,reason)
 select organization_id,id,pg_temp.u(4),'fictional withdrawal' from app.ph_rule_evidence where family='annual';
select pg_temp.denied($$select pg_temp.yearly()$$,'P0001','withdrawal blocks annual');
select pg_temp.expect(pg_temp.report() @> '{"rules":[{"family":"annual","state":"withdrawn","days":31}]}','withdrawn source is visible');
rollback;
