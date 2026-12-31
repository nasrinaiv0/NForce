\set ON_ERROR_STOP on
begin;
\ir p0_8_fixture.sql
\ir p1_2_cutoff_fixture.sql

-- Exercise a real closed monthly cutoff spanning portions of five locked weeks.
select pg_temp.seed9(71,'monthly','2026-02-01','monthly',30000,false,'none');
select pg_temp.seed9(72,'daily','2026-02-02','daily',600,false,'none');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
do $$begin
  perform app.ph_post_cutoff_2026(pg_temp.org9(71),pg_temp.u(2),'2026-02-01');
  perform app.ph_post_cutoff_2026(pg_temp.org9(72),pg_temp.u(2),'2026-02-02');
end$$;
select pg_temp.expect(to_regprocedure('public.payroll_audits(uuid,uuid,date,date,uuid)') is not null,
  'an authenticated viewer can load the payroll audit queue');
set local role authenticated;
select pg_temp.denied($$select public.payroll_audits(pg_temp.org9(71),pg_temp.u(4))$$,
  '42501','even payroll needs a live accounting review window');
reset role;
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
  select pg_temp.org9(i),'fictional scoped audit review',pg_temp.u(1),now()+interval '1 day'
  from generate_series(71,72) i;
set local role authenticated;
select pg_temp.expect(public.payroll_audits(pg_temp.org9(71),pg_temp.u(4))->'rows'->0 @>
  '{"scope":"payroll","periodStart":"2026-02-01","periodEnd":"2026-02-28","revision":1,
    "workedSeconds":"576000","overtimeSeconds":"0","finding":null,"completedAt":null,
    "privateNote":null,"canFinish":true,"canRequestRelease":false,"canApproveRelease":false,
    "releaseStatus":"unreleased","requestId":null,"amounts":{"grossCents":"3000000",
    "employeeContributionCents":"245000","netCents":"2654245","withholdingCents":"100755",
    "taxableCents":"2755000","exemptCents":"0"}}'::jsonb,
  'payroll sees an unfinished review and exact locked time and posted totals');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(public.payroll_audits(pg_temp.org9(71),pg_temp.u(2))->'rows'='[]',
  'a posting by itself is never a completed audit');
reset role;

-- Payroll reviewer 5, direct Supervisor 6, indirect Manager 7, unrelated
-- Manager 8 and a non-member 9. Manager 7 is in another department.
insert into auth.users(id) select pg_temp.u(i) from generate_series(5,9) i;
insert into public.memberships(organization_id,user_id,status)
  select pg_temp.org9(71),pg_temp.u(i),'active' from generate_series(5,8) i;
insert into public.membership_roles(membership_id,role_id)
  select m.id,r.id from public.memberships m
  join public.roles r on r.organization_id is null and r.key=case m.user_id
    when pg_temp.u(5) then 'payroll' when pg_temp.u(6) then 'supervisor' else 'manager' end
  where m.organization_id=pg_temp.org9(71) and m.user_id in (pg_temp.u(5),pg_temp.u(6),pg_temp.u(7),pg_temp.u(8));
create function pg_temp.member_id(i int) returns uuid language sql as $$
  select id from public.memberships where organization_id=pg_temp.org9(71) and user_id=pg_temp.u(i)
$$;
insert into public.departments(organization_id,name) values(pg_temp.org9(71),'North'),(pg_temp.org9(71),'South');
update public.memberships set department_id=d.id
  from public.departments d where memberships.organization_id=pg_temp.org9(71) and d.organization_id=memberships.organization_id
  and d.name=case when user_id=pg_temp.u(7) then 'North' else 'South' end;
update public.memberships set reports_to=pg_temp.member_id(6) where id=pg_temp.member_id(2);
update public.memberships set reports_to=pg_temp.member_id(7) where id=pg_temp.member_id(6);
update public.memberships set reports_to=pg_temp.member_id(1) where id=pg_temp.member_id(7);
update public.profiles set display_name='A. Cruz' where id=pg_temp.u(2);
create function pg_temp.audit_rows(i int) returns jsonb language sql as $$
  select public.payroll_audits(pg_temp.org9(71),pg_temp.u(i))->'rows'
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.u(6)::text,true);
select pg_temp.expect(pg_temp.audit_rows(6)='[]','a supervisor cannot see the review queue');
select pg_temp.denied($$select pg_temp.audit_rows(4)$$,'42501','the requested actor must match auth.uid');
select set_config('request.jwt.claim.sub',pg_temp.u(5)::text,true);
select pg_temp.denied($$select public.payroll_audits(pg_temp.org9(72),pg_temp.u(5))$$,'42501','no cross-tenant queue');
select pg_temp.expect(public.payroll_audits(pg_temp.org9(71),pg_temp.u(5),'2026-02-02')->'rows'='[]','period filter is exact');
select pg_temp.expect(public.payroll_audits(pg_temp.org9(71),pg_temp.u(5),null,'2026-02-01',pg_temp.u(2))->'rows'='[]',
  'the last employee is excluded from the next page');
select pg_temp.denied($$select public.payroll_audits(pg_temp.org9(71),pg_temp.u(5),null,'2026-02-01')$$,
  '22023','partial cursor rejected');
select set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
select pg_temp.expect(pg_temp.audit_rows(1)='[]','owner grants alone do not authorize a payroll queue');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
reset role;

create function pg_temp.finish(f text default 'verified',note text default ' Private financial check 2654245 ',v int default 1)
returns jsonb language sql as $$
  select public.payroll_audit_finish(pg_temp.org9(71),auth.uid(),'2026-02-01',pg_temp.u(2),v,f,note)
$$;
create function pg_temp.request_release(v int default 1) returns jsonb language sql as $$
  select public.payroll_release_request(pg_temp.org9(71),auth.uid(),'2026-02-01',pg_temp.u(2),v)
$$;
create function pg_temp.approve_release(req uuid,v int default 1) returns jsonb language sql as $$
  select public.payroll_release_approve(pg_temp.org9(71),auth.uid(),'2026-02-01',pg_temp.u(2),v,req)
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.u(7)::text,true);
select pg_temp.denied($$select pg_temp.finish()$$,'42501','in-chain managers cannot publish findings');
select pg_temp.denied($$select pg_temp.request_release()$$,'42501','managers cannot prepare a release');
select set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
select pg_temp.denied($$select pg_temp.finish()$$,'42501','an owner needs an actual payroll role');
select set_config('request.jwt.claim.sub',pg_temp.u(5)::text,true);
select pg_temp.denied($$select public.payroll_audit_finish(pg_temp.org9(72),pg_temp.u(5),'2026-02-02',pg_temp.u(2),1,'verified','private note')$$,
  '42501','a payroll role is scoped to its own organization');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select pg_temp.denied($$select pg_temp.finish('Net of 2654245')$$,'22023','no arbitrary text in findings');
select pg_temp.denied($$select pg_temp.finish(null)$$,'22023','no completion without a finding');
select pg_temp.denied($$select pg_temp.finish('verified',repeat(E'\t ',15))$$,'22023','whitespace is not evidence');
select pg_temp.denied($$select pg_temp.finish('verified',repeat(chr(160),10))$$,'22023','nonbreaking spaces are not evidence');
select pg_temp.denied($$select pg_temp.finish('verified',repeat('a',501))$$,'22023','bounded private notes');
select pg_temp.denied($$select pg_temp.finish('verified','private note',2)$$,'22023','no review of a nonexistent revision');
select pg_temp.denied($$select public.payroll_audit_finish(pg_temp.org9(71),pg_temp.u(5),'2026-02-01',pg_temp.u(2),1,'verified','private note')$$,
  '42501','a stale actor cannot submit as the new viewer');

select pg_temp.expect(public.payroll_audit_finish(pg_temp.org9(72),pg_temp.u(4),'2026-02-02',pg_temp.u(2),1,
  'overtime_discrepancy','Fictional daily variance')->>'status'='completed','discrepancy is a completed review');
select pg_temp.denied($$select public.payroll_release_request(pg_temp.org9(72),pg_temp.u(4),'2026-02-02',pg_temp.u(2),1)$$,
  '22023','a discrepancy blocks publication');
select pg_temp.denied($$select pg_temp.request_release()$$,'22023','cannot request release of an unfinished audit');
select pg_temp.expect(pg_temp.finish()=jsonb_build_object('organizationId',pg_temp.org9(71),'actorId',pg_temp.u(4),
  'periodStart','2026-02-01','userId',pg_temp.u(2),'revision',1,'status','completed'),
  'completion returns a receipt limited to the selected record');
select pg_temp.expect(pg_temp.finish()->>'status'='completed','same completion retry succeeds');
select pg_temp.denied($$select pg_temp.finish('leave_discrepancy')$$,'23505','completed finding is immutable');
select pg_temp.denied($$select pg_temp.finish('verified','different private note')$$,'23505','private evidence is immutable');
select pg_temp.expect(pg_temp.audit_rows(4)->0 @> '{"privateNote":"Private financial check 2654245",
  "finding":"verified","canFinish":false,"canRequestRelease":true,"canApproveRelease":false}',
  'only payroll sees private evidence and a contextual release action');
select set_config('request.jwt.claim.sub',pg_temp.u(5)::text,true);
select pg_temp.denied($$select pg_temp.finish()$$,'23505','another reviewer cannot claim the same audit');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(public.payroll_audits(pg_temp.org9(72),pg_temp.u(2))->'rows'->0->>'finding'='overtime_discrepancy',
  'employee sees controlled findings in the correct organization');

-- Exact equality, not a list of forbidden field names. New financial fields
-- anywhere in the envelope or row must fail this check.
create temp table safe_result as select jsonb_build_object(
  'periodStart','2026-02-01','periodEnd','2026-02-28','revision',1,'name','A. Cruz',
  'userId',pg_temp.u(2),'workedSeconds','576000','overtimeSeconds','0',
  'finding','verified','completedAt',pg_temp.audit_rows(2)->0->'completedAt') as base;
select pg_temp.expect((select base->>'completedAt' is not null and
  pg_temp.audit_rows(2)=jsonb_build_array(base||'{"scope":"self"}'::jsonb) from safe_result),
  'employee sees completed time and finding without unreleased amounts or note');
select set_config('request.jwt.claim.sub',pg_temp.u(3)::text,true);
select pg_temp.expect(pg_temp.audit_rows(3)='[]','a peer cannot read the result');
select set_config('request.jwt.claim.sub',pg_temp.u(8)::text,true);
select pg_temp.expect(pg_temp.audit_rows(8)='[]','shared department does not confer report access');
select set_config('request.jwt.claim.sub',pg_temp.u(6)::text,true);
select pg_temp.expect((select pg_temp.audit_rows(6)=jsonb_build_array(base||'{"scope":"team"}'::jsonb) from safe_result),
  'direct supervisor sees time and findings only');
select set_config('request.jwt.claim.sub',pg_temp.u(7)::text,true);
select pg_temp.expect((select public.payroll_audits(pg_temp.org9(71),pg_temp.u(7))=
  jsonb_build_object('organizationId',pg_temp.org9(71),'actorId',pg_temp.u(7),'scope','team','periodStart',null,
    'rows',jsonb_build_array(base||'{"scope":"team"}'::jsonb),'next',null) from safe_result),
  'indirect cross-department manager sees only the allowlisted result');
create temp table scoped_hours as select public.working_hours(pg_temp.org9(71),pg_temp.u(2),'2026-02-01','2026-02-28',1) h;
select pg_temp.expect((select h->>'mode'='view' and jsonb_array_length(h->'days')=28 and
  (select bool_and((day->>'locked')::boolean) from jsonb_array_elements(h->'days') day) and
  (select sum((seg->'final'->>'seconds')::numeric) from jsonb_array_elements(h->'days') day
     cross join jsonb_array_elements(day->'work') seg)=576000 and
  h::text!~*'(gross|cents|withholding|privateNote|amount|factor|multiplier|taxable|payLines|salary|reference)'
  from scoped_hours),'every daily hour reconciles to the frozen month and includes no pay information');
select pg_temp.denied($$select public.working_hours(pg_temp.org9(71),pg_temp.u(2),'2026-02-01','2026-02-28',2)$$,'42501','revision must match');
select pg_temp.denied($$select public.working_hours(pg_temp.org9(71),pg_temp.u(2),'2026-02-01','2026-02-27',1)$$,'42501','period must match');
reset role;

savepoint hierarchy;
update public.memberships set status='suspended' where id=pg_temp.member_id(6);
select pg_temp.expect(pg_temp.audit_rows(7)='[]','suspended intermediary breaks the reporting chain');
rollback to hierarchy;
update public.memberships set reports_to=pg_temp.member_id(8) where id=pg_temp.member_id(2);
select pg_temp.expect(pg_temp.audit_rows(7)='[]','former manager loses access after transfer');
select pg_temp.denied($$select public.working_hours(pg_temp.org9(71),pg_temp.u(2),'2026-02-01','2026-02-28',1)$$,'42501','former manager loses daily hours');
select set_config('request.jwt.claim.sub',pg_temp.u(8)::text,true);
select pg_temp.expect(pg_temp.audit_rows(8)->0->>'scope'='team','new manager gains the scoped result');
rollback to hierarchy;
update public.memberships set status='ended' where id=pg_temp.member_id(2);
select pg_temp.expect(pg_temp.audit_rows(7)='[]','offboarded employees leave the report view');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.denied($$select pg_temp.audit_rows(2)$$,'42501','offboarded employee access denied');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select pg_temp.denied($$select pg_temp.request_release()$$,'22023','offboarded subjects cannot be newly released');
rollback to hierarchy;
insert into public.roles(organization_id,key,name) values(pg_temp.org9(71),'payroll','Local label');
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.member_id(1),id from public.roles where organization_id=pg_temp.org9(71) and key='payroll';
select set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
select pg_temp.expect(pg_temp.audit_rows(1)='[]','a tenant role with a payroll key and owner permissions is not payroll');
rollback to hierarchy;

-- Never grant payroll staff an elevated view or an action on their own record.
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.member_id(2),id from public.roles where organization_id is null and key='payroll';
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect((select pg_temp.audit_rows(2)=jsonb_build_array(base||'{"scope":"self"}'::jsonb) from safe_result),
  'payroll staff own view is still personal');
select pg_temp.denied($$select pg_temp.finish()$$,'42501','payroll cannot review self');
select pg_temp.denied($$select pg_temp.request_release()$$,'42501','payroll cannot prepare own release');
select pg_temp.denied($$select pg_temp.approve_release(gen_random_uuid())$$,'42501','payroll cannot approve own release');
reset role;
rollback to hierarchy;

set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select pg_temp.denied($$select pg_temp.approve_release(gen_random_uuid())$$,'22023','cannot skip release preparation');
create temp table request_one as select pg_temp.request_release() as receipt;
select pg_temp.expect((select receipt=pg_temp.request_release() and receipt->>'status'='pending' from request_one),
  'request retry returns the same request');
select pg_temp.expect((select pg_temp.audit_rows(4)->0 @> jsonb_build_object('releaseStatus','pending',
  'canRequestRelease',false,'canApproveRelease',false,'requestId',receipt->>'requestId') from request_one),
  'the maker cannot approve in the queue');
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one))$$,
  '42501','the maker cannot approve by RPC');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect((select pg_temp.audit_rows(2)=jsonb_build_array(base||'{"scope":"self"}'::jsonb) from safe_result),
  'a request does not expose amounts or publish a document');
select pg_temp.expect(public.payroll_self_history(pg_temp.org9(71),2026)->>'periodCount'='0','no premature history');
select set_config('request.jwt.claim.sub',pg_temp.u(5)::text,true);
select pg_temp.expect(pg_temp.audit_rows(5)->0->>'canApproveRelease'='true','second payroll reviewer may approve');
select pg_temp.denied($$select pg_temp.request_release()$$,'23505','cannot replace another active request');
select pg_temp.denied($$select pg_temp.approve_release(gen_random_uuid())$$,'22023','unknown request ID denied');
select pg_temp.denied($$select public.payroll_release_approve(pg_temp.org9(72),pg_temp.u(5),'2026-02-02',pg_temp.u(2),1,
  (select (receipt->>'requestId')::uuid from request_one))$$,'42501','no cross-tenant approval');
reset role;

savepoint permissions;
delete from public.membership_roles where membership_id=pg_temp.member_id(4);
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one))$$,
  '42501','preparer must still hold the payroll role');
select pg_temp.expect(pg_temp.audit_rows(5)->0 @> '{"canRequestRelease":true,"canApproveRelease":false,"requestId":null}',
  'a revoked preparer does not strand publication');
select pg_temp.expect((select pg_temp.request_release()->>'requestId'<>receipt->>'requestId' from request_one),
  'a replacement request gets its own ID');
insert into public.membership_roles(membership_id,role_id)
  select pg_temp.member_id(4),id from public.roles where organization_id is null and key='payroll';
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one))$$,
  '22023','a superseded request remains stale after reactivation');
rollback to permissions;
delete from public.role_grants where role_id=(select id from public.roles where key='payroll' and organization_id is null)
  and permission='timesheet.lock';
select pg_temp.expect(pg_temp.audit_rows(5)->0 @> '{"scope":"payroll","canApproveRelease":false,"canRequestRelease":false}',
  'payroll with prepare still sees review details but cannot release without lock permission');
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one))$$,
  '42501','checker needs the release permissions');
rollback to permissions;
delete from public.role_grants where role_id=(select id from public.roles where key='payroll' and organization_id is null)
  and permission='payroll.prepare';
select pg_temp.expect(pg_temp.audit_rows(5)='[]','payroll role alone does not confer monetary access');
select pg_temp.denied($$select pg_temp.finish()$$,'42501','review requires payroll.prepare');
rollback to permissions;
update app.accounting_review_access set enabled_at=now()-interval '2 days',expires_at=now()-interval '1 day'
  where organization_id=pg_temp.org9(71);
select pg_temp.denied($$select pg_temp.audit_rows(5)$$,'42501','review window expiry revokes reads');
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one))$$,
  '42501','review window expiry revokes approvals');
rollback to permissions;

set local role authenticated;
create temp table approval_one as
  select pg_temp.approve_release((receipt->>'requestId')::uuid) as answer from request_one;
select pg_temp.expect((select answer=pg_temp.approve_release((receipt->>'requestId')::uuid) and
  answer=receipt||jsonb_build_object('actorId',pg_temp.u(5),'status','released') from approval_one,request_one),
  'an identical approval retry returns the original release receipt');
select pg_temp.expect(pg_temp.audit_rows(5)->0 @> '{"releaseStatus":"released","requestId":null,
  "canRequestRelease":false,"canApproveRelease":false,"canFinish":false}','no further actions on released revision');
select pg_temp.denied($$select pg_temp.request_release()$$,'23505','cannot prepare a second release');
select set_config('request.jwt.claim.sub',pg_temp.u(7)::text,true);
select pg_temp.expect((select pg_temp.audit_rows(7)=jsonb_build_array(base||'{"scope":"team"}'::jsonb) from safe_result),
  'manager still receives no financial or publication fields after release');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect((select row_value - 'releasedAt'=base||'{"scope":"self","amounts":{
  "grossCents":"3000000","employeeContributionCents":"245000","withholdingCents":"100755","netCents":"2654245"}}'::jsonb
  and row_value->>'releasedAt' is not null from safe_result,(select pg_temp.audit_rows(2)->0 row_value) s),
  'released employee projection has only the four exact personal amounts and release timestamp');
select pg_temp.expect(public.payroll_self_snapshot(pg_temp.org9(71),'2026-02-01')->>'netCents'='2654245'
  and public.payroll_self_history(pg_temp.org9(71),2026)->>'periodCount'='1',
  'existing personal snapshot and history agree with the audit');
reset role;
select pg_temp.expect((select count(*)=1 and bool_and(r.prepared_by=pg_temp.u(4) and r.reviewed_by=pg_temp.u(5)
  and r.evidence_reference='payroll-audit/'||(receipt->>'requestId')) from app.ph_employee_payroll_release r,request_one
  where r.organization_id=pg_temp.org9(71)),'one durable two-person release linked to its request');
select pg_temp.expect((select count(*)=3 and bool_and(data='{}'::jsonb and entity_id is not null
  and entity_id<>pg_temp.u(2)::text) from public.audit_events where organization_id=pg_temp.org9(71)
  and action in ('payroll.audit_completed','payroll.release_requested','payroll.release_approved')),
  'retries do not duplicate events or copy private information into the public audit log');

-- A reversal invalidates the previously released audit. The replacement is a
-- new payroll review even when the employee, period and all hours are identical.
select pg_temp.attest(pg_temp.org9(71),'reversal','2026-02-01',
  '{"undispatched":true,"reason":"fictional correction"}');
select app.ph_post_canonical_reversal(pg_temp.org9(71),pg_temp.u(2),'2026-02-01');
set local role authenticated;
select pg_temp.expect(pg_temp.audit_rows(4)='[]','reversed record is no longer reviewable');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(pg_temp.audit_rows(2)='[]','reversal immediately removes the personal result');
select set_config('request.jwt.claim.sub',pg_temp.u(7)::text,true);
select pg_temp.expect(pg_temp.audit_rows(7)='[]','reversal immediately removes the team result');
reset role;
select pg_temp.attest(pg_temp.org9(71),'replay','2026-02-01',
  (select payload||jsonb_build_object('taxableExtras',1000,'reason','fictional corrected supplement',
    'undispatched',true,'originalAttestation',id)
    from app.ph_payroll_attestation where organization_id=pg_temp.org9(71) and kind='period'));
do $$begin perform app.ph_replay_cutoff_2026(pg_temp.org9(71),pg_temp.u(2),'2026-02-01'); end$$;
set local role authenticated;
select pg_temp.expect(pg_temp.audit_rows(4)->0 @> '{"revision":2,"finding":null,"privateNote":null,
  "releaseStatus":"unreleased","canFinish":true,"amounts":{"netCents":"2739245"}}',
  'payroll sees the new effective revision without an inherited finding');
select pg_temp.denied($$select pg_temp.finish()$$,'22023','stale completion retry denied');
select pg_temp.denied($$select pg_temp.request_release()$$,'22023','stale release request denied');
select set_config('request.jwt.claim.sub',pg_temp.u(5)::text,true);
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one))$$,
  '22023','stale approval retry denied');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(pg_temp.audit_rows(2)='[]','old review does not publish the replacement');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select pg_temp.finish('verified','private replacement check',2);
create temp table request_two as select pg_temp.request_release(2) receipt;
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(pg_temp.audit_rows(2)->0->>'revision'='2' and not (pg_temp.audit_rows(2)->0 ? 'amounts'),
  'new review is visible without inheriting amounts from the previous release');
select set_config('request.jwt.claim.sub',pg_temp.u(5)::text,true);
select pg_temp.denied($$select pg_temp.approve_release((select (receipt->>'requestId')::uuid from request_one),2)$$,
  '22023','old request ID cannot approve replacement');
select pg_temp.approve_release((receipt->>'requestId')::uuid,2) from request_two;
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(jsonb_array_length(pg_temp.audit_rows(2))=1 and
  pg_temp.audit_rows(2)->0->'amounts'->>'netCents'='2739245' and
  public.payroll_self_history(pg_temp.org9(71),2026)->>'netCents'='2739245',
  'only the separately reviewed and released replacement is visible');
reset role;
select pg_temp.expect((select count(*)=2 from app.ph_payroll_audit where organization_id=pg_temp.org9(71)),
  'both immutable reviews are retained for audit');
select pg_temp.denied($$update app.ph_payroll_audit set finding='time_discrepancy'$$,'42501','audit storage is immutable');
select pg_temp.denied($$delete from app.ph_payroll_release_request$$,'42501','request storage is immutable');
select pg_temp.denied($$delete from app.ph_employee_payroll_release$$,'42501','existing release immutability is retained');

-- Real attendance with a break, a night shift and approved overtime.
select set_config('request.jwt.claim.sub',pg_temp.u(1)::text,true);
select app.accounting_lock(pg_temp.org(),'2026-01-12');
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
  values(pg_temp.org(),'fictional weekly audit',pg_temp.u(1),now()+interval '1 day');
select app.ph_open_benefit_year(pg_temp.org(),pg_temp.u(2),'2026-01-05','{}',0,'monthly','fictional reviewed opening');
select pg_temp.attest(pg_temp.org(),'opening','2026-01-01',
  '{"method":"weekly","previousPeriods":0,"certificates":[],"currentStart":"2026-01-12","firstPeriod":"2026-01-12"}');
select pg_temp.attest(pg_temp.org(),'month','2026-01-01',
  '{"sss":5000,"philhealth":10000,"pagibig":5000,"allocationPeriod":"2026-01-12"}');
select pg_temp.attest(pg_temp.org(),'week','2026-01-12',
  '{"coverage":"ordinary-rank-and-file-taxable-complete","nonwork":[],"supplemental":[]}');
select pg_temp.expect(public.payroll_audits(pg_temp.org(),pg_temp.u(4))->'rows'='[]',
  'a lock without an actual monetary posting cannot be audited as payroll');
select app.ph_post_monetary_week_2026(pg_temp.org(),'2026-01-12',pg_temp.u(2));
select pg_temp.expect(public.payroll_audits(pg_temp.org(),pg_temp.u(4))->'rows'->0 @>
  '{"workedSeconds":"32400","overtimeSeconds":"3600","amounts":{"grossCents":"91125","netCents":"31125"}}',
  'the original locked weekly lines reconcile to nine worked hours including one overtime hour');
-- A pre-existing, independent personal release is respected without inventing a review.
insert into app.ph_employee_payroll_release(organization_id,period_start,user_id,revision,prepared_by,reviewed_by,evidence_reference)
  values(pg_temp.org(),'2026-01-12',pg_temp.u(2),1,pg_temp.u(1),pg_temp.u(4),'old release evidence');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(public.payroll_audits(pg_temp.org(),pg_temp.u(2))->'rows'='[]',
  'a legacy release alone is not a completed payroll audit');
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
select public.payroll_audit_finish(pg_temp.org(),pg_temp.u(4),'2026-01-12',pg_temp.u(2),1,'verified','independent weekly review');
select pg_temp.denied($$select public.payroll_release_request(pg_temp.org(),pg_temp.u(4),'2026-01-12',pg_temp.u(2),1)$$,
  '23505','cannot overwrite a previous release');
select set_config('request.jwt.claim.sub',pg_temp.u(2)::text,true);
select pg_temp.expect(public.payroll_audits(pg_temp.org(),pg_temp.u(2))->'rows'->0->'amounts'->>'netCents'='31125',
  'the audit honors the earlier independent release of this exact revision');
reset role;

-- 14–18 September is a single locked week. The first semi-monthly cutoff
-- includes Monday and Tuesday only, out of eleven working days in the period.
select pg_temp.seed9(73,'semi-monthly','2026-09-01','daily',700,false,'none',true);
select set_config('request.jwt.claim.sub',pg_temp.u(4)::text,true);
do $$begin perform app.ph_post_cutoff_2026(pg_temp.org9(73),pg_temp.u(2),'2026-09-01'); end$$;
insert into app.accounting_review_access(organization_id,evidence_reference,enabled_by,expires_at)
  values(pg_temp.org9(73),'fictional split-week review',pg_temp.u(1),now()+interval '1 day');
select pg_temp.expect(public.payroll_audits(pg_temp.org9(73),pg_temp.u(4))->'rows'->0 @>
  '{"periodStart":"2026-09-01","periodEnd":"2026-09-15","workedSeconds":"316800"}',
  'an overlapping lock is clipped to the actual cutoff');
select pg_temp.expect(not exists (select 1 from app.payroll_audit_time(pg_temp.org9(73),pg_temp.u(2),
  '2026-08-24','2026-09-15')),'a missing locked week cannot be treated as zero hours');
select pg_temp.expect(not exists (select 1 from app.payroll_audit_time(pg_temp.org9(73),pg_temp.u(3),
  '2026-09-01','2026-09-15')),'another employee in the same locked periods cannot borrow the subject’s evidence');

do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon','authenticated','service_role'] loop
    perform pg_temp.expect(not has_table_privilege(api_role,'app.ph_payroll_audit','SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege(api_role,'app.ph_payroll_release_request','SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege(api_role,'app.payroll_audit_records','SELECT')
      and not has_table_privilege(api_role,'app.ph_employee_payroll_release','INSERT')
      and not has_function_privilege(api_role,'app.payroll_audit_target(uuid,uuid,date,uuid,integer,boolean)','EXECUTE')
      and not has_function_privilege(api_role,'app.payroll_audit_scope(uuid,uuid)','EXECUTE')
      and not has_function_privilege(api_role,'app.payroll_audit_trim(text)','EXECUTE')
      and not has_function_privilege(api_role,'app.payroll_release_actor(uuid,uuid)','EXECUTE')
      and not has_function_privilege(api_role,'app.payroll_audit_time(uuid,uuid,date,date)','EXECUTE'),
      api_role||' cannot touch private evidence, receipts or helpers');
    perform pg_temp.expect(has_function_privilege(api_role,'public.payroll_audits(uuid,uuid,date,date,uuid)','EXECUTE')=(api_role='authenticated')
      and has_function_privilege(api_role,'public.payroll_audit_finish(uuid,uuid,date,uuid,integer,text,text)','EXECUTE')=(api_role='authenticated')
      and has_function_privilege(api_role,'public.payroll_release_request(uuid,uuid,date,uuid,integer)','EXECUTE')=(api_role='authenticated')
      and has_function_privilege(api_role,'public.payroll_release_approve(uuid,uuid,date,uuid,integer,uuid)','EXECUTE')=(api_role='authenticated'),
      'only authenticated sessions can use audit RPCs ('||api_role||')');
  end loop;
end $$;
select pg_temp.expect(not has_function_privilege('authenticated','public.lock_payroll_period(uuid,date)','EXECUTE')
  and not has_function_privilege('authenticated','app.ph_post_monetary_week_2026(uuid,date,uuid)','EXECUTE')
  and not has_function_privilege('authenticated','app.ph_post_cutoff_2026(uuid,uuid,date)','EXECUTE'),
  'posting and lock gates remain closed');
rollback;
