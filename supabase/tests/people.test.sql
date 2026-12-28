-- Isolated people, privacy and roster contract. Only the local shim lacks this column.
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

select pg_temp.expect(public.save_employee(pg_temp.c('org'),null,' Person4@EXAMPLE.test ',
 jsonb_build_object('title',' Technician ','role','staff','managerId',pg_temp.u(2),'newDepartment',' Field ','newTeam',' North ',
 'record',jsonb_build_object('employeeId','E004','workEmail','field@example.test','hireDate','2026-03-01','payGrade','G1')))
 =pg_temp.u(4),'one save creates employee, units and private fields');
insert into context select 'member',membership_id from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4);
insert into context select 'field',department_id from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4);
insert into context select 'north',team_id from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4);
select pg_temp.expect((select department_name='Field' and team_name='North' and reports_to_user=pg_temp.u(2)
 and role_key='staff' and job_title='Technician' from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)),
 'normalized assignment survives directory reload');
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(4))->>'payGrade'='G1','owner can read actual HR fields');
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(2)) is null,'missing record is unavailable');
select pg_temp.expect((select not(to_jsonb(d) ?| array['payGrade','workEmail','employeeId','record']) from public.org_directory(pg_temp.c('org')) d where user_id=pg_temp.u(4)),
 'directory excludes HR fields');
select pg_temp.expect((select count(*)=3 from public.leave_balances where organization_id=pg_temp.c('org') and user_id=pg_temp.u(4)),'existing onboarding entitlement initialization preserved');

select public.save_employee(pg_temp.c('other'),pg_temp.c('foreignMember'),null,'{"newTeam":"Foreign"}');
insert into context select 'foreignTeam',team_id from public.org_directory(pg_temp.c('other')) where user_id=pg_temp.u(5);
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,jsonb_build_object('teamId',pg_temp.c('foreignTeam')))$$,'22023','cross-tenant team denied');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,jsonb_build_object('departmentId',pg_temp.c('foreignDept'),'teamId',null))$$,'22023','cross-tenant department denied');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,jsonb_build_object('managerId',pg_temp.u(5)))$$,'22023','cross-tenant manager denied');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('foreignMember'),null,'{"title":"Test"}')$$,'P0002','cross-tenant employee denied even to common owner');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,jsonb_build_object('departmentId',pg_temp.c('dept'),'teamId',pg_temp.c('north')))$$,'22023','team must belong to the selected department');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('manager'),null,jsonb_build_object('managerId',pg_temp.u(4),'newDepartment','Cancelled','teamId',null))$$,'23514','reject reporting cycles including attempted unit creation');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('owner'),null,'{"title":"Changed"}')$$,'42501','self-management denied');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,'{"newDepartment":" field ","teamId":null}')$$,'23505','duplicate unit names rejected');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,'{"record":{"governmentId":"123456789"}}')$$,'22023','full identity numbers and unknown HR keys refused');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,'{"record":{"hireDate":"2026-02-30"}}')$$,'22023','invalid HR date refused');

reset role;
select pg_temp.as_user(3);
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(4))->>'employeeId'='E004','HR reads personnel record');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('owner'),null,'{"record":{"mobile":"123"}}')$$,'42501','HR cannot manage owner');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,jsonb_build_object('title','Unapproved','newDepartment','Cancelled','newTeam','Not saved','managerId',pg_temp.u(1),'role','payroll','record',jsonb_build_object('payGrade','G2')))$$,'42501','HR escalation denied after other fields staged');
select pg_temp.expect((select department_name='Field' and team_name='North' and reports_to_user=pg_temp.u(2) and job_title='Technician' and role_key='staff'
 from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)) and
 public.employee_private_record(pg_temp.c('org'),pg_temp.u(4))->>'payGrade'='G1' and
 not exists(select from jsonb_array_elements(public.employee_units(pg_temp.c('org'))->'departments') d where d->>'name'='Cancelled'),
 'failed role grant rolls back the entire edit including newly created units');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('manager'),null,'{"role":"staff"}')$$,'42501','must cover current role before demotion');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'10:00','19:00','{2,3}')$$,'42501','HR has no schedule grant');

reset role;
select pg_temp.as_user(2);
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(4)) is null,'manager never receives confidential HR fields');
select pg_temp.denied($$select public.employee_units(pg_temp.c('org'))$$,'42501','unit editor not available to manager');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,'{"newTeam":"Wrong"}')$$,'42501','schedule grant does not grant people management');
select public.set_member_schedule(pg_temp.c('member'),'21:30','06:30','{7,1}');
select public.set_member_schedule(pg_temp.c('member'),'21:30','06:30','{1,7}');
select pg_temp.expect((select shift_start='21:30' and shift_end='06:30' and rest_days='{1,7}' from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)),
 'manager publishes an overnight roster with sorted rest days for a cross-department report');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'10:00','19:00','{1,1}')$$,'22023','duplicate rest day refused');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'10:00','19:00','{0}')$$,'22023','out-of-range rest day refused');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'10:00','19:00','{1,2,3,4,5,6,7}')$$,'22023','at least one workday required');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'24:00','19:00','{}')$$,'22023','24:00 is not a valid local scheduling time');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'10:00','10:00','{}')$$,'22023','zero length shift refused');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('manager'),'10:00','19:00','{}')$$,'42501','self schedule change refused');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('hr'),'10:00','19:00','{}')$$,'42501','unrelated department refused');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('foreignMember'),'10:00','19:00','{}')$$,'42501','cross-tenant schedule refused');
reset role;
select pg_temp.expect((select count(*)=1 from public.audit_events where organization_id=pg_temp.c('org') and entity_id=pg_temp.c('member')::text and action='schedule.updated'),
 'retry of same pattern does not duplicate the publication');
select pg_temp.expect((select count(*)=1 from app.accounting_lifecycle_event where organization_id=pg_temp.c('org') and user_id=pg_temp.u(4) and shift_start='21:30'),
 'existing lifecycle capture still receives the change once');
select pg_temp.as_user(8);
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('owner'),'10:00','19:00','{}')$$,'42501','operations cannot change a protected owner');
select public.set_member_schedule(pg_temp.c('hr'),'08:00','17:00','{}');
reset role;
select pg_temp.as_user(4);
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(4))->>'workEmail'='field@example.test','self reads saved record');
select pg_temp.expect((select rest_days='{1,7}' and shift_start='21:30' from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)),'employee sees published schedule');
select pg_temp.denied($$select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,'{"record":{"payGrade":"G3"}}')$$,'42501','employee cannot modify own private fields');
reset role;
select pg_temp.as_user(1);
select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,jsonb_build_object(
 'title','Dispatch lead','managerId',pg_temp.u(1),'role','supervisor','departmentId',pg_temp.c('dept'),'newTeam','West',
 'record',jsonb_build_object('mobile','123','payGrade','G2')));
select pg_temp.expect((select role_key='supervisor' and reports_to_user=pg_temp.u(1) and department_id=pg_temp.c('dept') and team_name='West' and job_title='Dispatch lead'
 from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)),'one save transfers all five assignment fields');
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(4)) @> '{"employeeId":"E004","mobile":"123","payGrade":"G2"}',
 'partial update preserves unrelated HR fields');
select pg_temp.expect((public.employee_units(pg_temp.c('org'))->'teams') @> jsonb_build_array(jsonb_build_object('id',pg_temp.c('north'),'departmentId',pg_temp.c('field'),'name','North')),
 'unoccupied teams still available to the editor');
select public.save_employee(pg_temp.c('org'),pg_temp.c('member'),null,'{"teamId":null}');
select pg_temp.expect((select team_id is null and role_key='supervisor' and job_title='Dispatch lead' from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(4)),
 'explicit team removal preserves other fields');
reset role;
select pg_temp.as_user(2);
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'10:00','19:00','{}')$$,'42501','scope rechecked after transfer');
select pg_temp.denied($$select public.create_employee_invitation(pg_temp.c('org'),'person6@example.test',jsonb_build_object('managerId',pg_temp.u(2),'role','staff','title','Clerk'))$$,'42501','manager cannot invite');
reset role;

-- An invitation is a separate, expiring offer. The administrative ID is never a claim token.
select pg_temp.as_user(3);
select pg_temp.denied($$select public.create_employee_invitation(pg_temp.c('org'),'person6@example.test',jsonb_build_object('managerId',pg_temp.u(2),'role','owner','title','Clerk'))$$,'42501','HR cannot invite an owner');
select pg_temp.denied($$select public.create_employee_invitation(pg_temp.c('org'),'person6@example.test',jsonb_build_object('managerId',pg_temp.u(5),'role','staff','title','Clerk'))$$,'22023','invitation manager must be local');
insert into context select 'offer',public.create_employee_invitation(pg_temp.c('org'),' PERSON6@example.test ',
 jsonb_build_object('managerId',pg_temp.u(2),'role','staff','title','Clerk','departmentId',pg_temp.c('field'),'teamId',pg_temp.c('north')));
select pg_temp.denied($$select public.create_employee_invitation(pg_temp.c('org'),'person6@example.test',jsonb_build_object('managerId',pg_temp.u(2),'role','staff','title','Clerk'))$$,'23505','only one pending invitation per tenant and recipient');
select pg_temp.expect((public.pending_employee_invitations(pg_temp.c('org'))->0->>'id')::uuid=pg_temp.c('offer')
 and not (public.pending_employee_invitations(pg_temp.c('org'))->0 ? 'token')
 and public.my_employee_invitations()='[]','issuer gets only revocation metadata');
select pg_temp.expect(not exists(select from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(6)),'no membership while invitation is pending');
reset role;
insert into context select 'token',token from app.employee_invitations where id=pg_temp.c('offer');
select pg_temp.expect(pg_temp.c('offer')<>pg_temp.c('token'),'distinct private token');
select pg_temp.expect(not has_table_privilege('authenticated','app.employee_invitations','select')
 and not has_table_privilege('authenticated','app.employee_private_records','select')
 and not has_function_privilege('anon','public.my_employee_invitations()','execute')
 and not has_function_privilege('authenticated','app.write_employee_record(public.memberships,jsonb)','execute'),
 'private tables and helpers are unavailable directly');
select pg_temp.as_user(6);
select pg_temp.expect(public.my_employee_invitations()='[]','unconfirmed email cannot see offers');
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('token'))$$,'42501','unverified email cannot accept even with a token');
reset role;
update auth.users set email_confirmed_at=now() where id=pg_temp.u(6);
select pg_temp.as_user(7);
select pg_temp.expect(public.my_employee_invitations()='[]','other account cannot enumerate offers');
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('token'))$$,'42501','wrong account cannot redeem token');
select pg_temp.denied($$select public.revoke_employee_invitation(pg_temp.c('org'),pg_temp.c('offer'))$$,'42501','unrelated user cannot revoke');
select pg_temp.denied($$select public.pending_employee_invitations(pg_temp.c('org'))$$,'42501','unrelated user cannot inspect pending recipients');
reset role;
select pg_temp.as_user(6);
select pg_temp.expect((public.my_employee_invitations()->0->>'token')::uuid=pg_temp.c('token')
 and public.my_employee_invitations()->0->>'organizationName'='Local fleet'
 and (public.my_employee_invitations()->0->>'expiresAt')::timestamptz>now(),'verified user can inspect their unexpired offer without membership');
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('offer'))$$,'42501','revocation ID cannot claim offer');
select pg_temp.expect(public.accept_employee_invitation(pg_temp.c('token'))=pg_temp.c('org'),'acceptance returns joined organization');
select pg_temp.expect((select reports_to_user=pg_temp.u(2) and department_id=pg_temp.c('field') and team_id=pg_temp.c('north') and role_key='staff' and job_title='Clerk'
 from public.org_directory(pg_temp.c('org')) where user_id=pg_temp.u(6)),'invitation acceptance applies all assignment fields');
select pg_temp.expect((select count(*)=3 from public.leave_balances where user_id=pg_temp.u(6)) and public.my_employee_invitations()='[]','onboarding initialized exactly once');
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('token'))$$,'42501','token cannot be replayed');
reset role;
select pg_temp.as_user(1);
insert into context select 'revocable',public.create_employee_invitation(pg_temp.c('org'),'new@example.test',
 jsonb_build_object('managerId',pg_temp.u(2),'role','staff','title','Agent','newDepartment','Cargo','newTeam','Evenings'));
reset role;
insert into auth.users(id,email,email_confirmed_at) values(pg_temp.u(11),'new@example.test',now());
select pg_temp.as_user(11);
insert into context select 'newToken',(public.my_employee_invitations()->0->>'token')::uuid;
reset role;
select pg_temp.as_user(1);
select pg_temp.denied($$select public.revoke_employee_invitation(pg_temp.c('other'),pg_temp.c('revocable'))$$,'P0002','cross-tenant cancellation denied');
select public.revoke_employee_invitation(pg_temp.c('org'),pg_temp.c('revocable'));
reset role;
select pg_temp.as_user(11);
select pg_temp.expect(public.my_employee_invitations()='[]','revoked offer hidden');
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('newToken'))$$,'42501','cancelled invitation cannot be accepted');
reset role;
select pg_temp.as_user(3);
insert into context select 'expiring',public.create_employee_invitation(pg_temp.c('org'),'new@example.test',
 jsonb_build_object('managerId',pg_temp.u(2),'role','staff','title','Agent'));
reset role;
update app.employee_invitations set created_at=now()-interval '10 days',expires_at=now()-interval '3 days' where id=pg_temp.c('expiring');
insert into context select 'expiredToken',token from app.employee_invitations where id=pg_temp.c('expiring');
select pg_temp.as_user(11);
select pg_temp.expect(public.my_employee_invitations()='[]','expired offer hidden');
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('expiredToken'))$$,'42501','expired invitation cannot be accepted');
reset role;
select pg_temp.as_user(3);
insert into context select 'stale',public.create_employee_invitation(pg_temp.c('org'),'new@example.test',
 jsonb_build_object('managerId',pg_temp.u(2),'role','hr','title','HR partner'));
reset role;
insert into context select 'staleToken',token from app.employee_invitations where id=pg_temp.c('stale');
select pg_temp.as_user(1);
select public.assign_role(pg_temp.c('hr'),'staff');
reset role;
select pg_temp.as_user(11);
select pg_temp.denied($$select public.accept_employee_invitation(pg_temp.c('staleToken'))$$,'42501','acceptance rechecks the current grant of the issuer');
reset role;
select pg_temp.expect(not exists(select from public.audit_events where data::text like '%example.test%' or data::text like '%E004%' or data::text like '%'||pg_temp.c('token')::text||'%'),
 'no recipient, HR field values or tokens in audit payloads');
select pg_temp.as_user(1);
select public.offboard_member(pg_temp.c('member'));
select pg_temp.expect(public.employee_private_record(pg_temp.c('org'),pg_temp.u(4)) is null,'inactive record unavailable');
select pg_temp.denied($$select public.set_member_schedule(pg_temp.c('member'),'09:00','18:00','{}')$$,'P0001','cannot republish schedules for departed members');
reset role;
rollback;
