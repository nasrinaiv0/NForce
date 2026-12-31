-- Pending. Private HR records, authorized projections and explicit commands.
-- No storage buckets, public links, role grants, jobs, member changes or payroll writes.
create table app.people_ops_candidates (
  org uuid not null references public.organizations(id), id uuid not null default gen_random_uuid(),
  name text not null, position text not null, contact text not null,
  stage text not null default 'applied' check(stage in ('applied','screening','interview','offer','rejected','hired')),
  employee uuid, updated date not null, version integer not null default 1,
  primary key(org,id), unique(org,employee),
  foreign key(org,employee) references public.memberships(organization_id,user_id),
  check ((stage='hired')=(employee is not null))
);
create unique index people_ops_active_contact on app.people_ops_candidates(org,lower(contact))
  where stage not in ('rejected','hired');

create table app.people_ops_checklists (
  org uuid not null, id uuid not null default gen_random_uuid(), employee uuid not null,
  direction text not null check(direction in ('onboarding','offboarding')),
  due date not null, done text[] not null default '{}', closed date, version integer not null default 1,
  primary key(org,id), foreign key(org,employee) references public.memberships(organization_id,user_id)
);
create unique index people_ops_one_active_list on app.people_ops_checklists(org,employee) where closed is null;

create table app.people_ops_documents (
  org uuid not null, id uuid not null default gen_random_uuid(), employee uuid not null,
  title text not null, category text not null check(category in ('policy','certificate','letter')),
  body text not null, shared boolean not null, issued date not null, retain_until date not null,
  acknowledged timestamptz, archived boolean not null default false, version integer not null default 1,
  primary key(org,id), foreign key(org,employee) references public.memberships(organization_id,user_id),
  check (retain_until>issued and (acknowledged is null or shared))
);
create index people_ops_documents_recipient on app.people_ops_documents(org,employee);

create table app.people_ops_cases (
  org uuid not null, id uuid not null default gen_random_uuid(), employee uuid not null,
  category text not null check(category in ('conduct','attendance','performance','safety')),
  occurred date not null, state text not null default 'open' check(state in ('open','investigating','closed')),
  updated date not null, version integer not null default 1,
  primary key(org,id), foreign key(org,employee) references public.memberships(organization_id,user_id)
);
create table app.people_ops_case_notes (
  org uuid not null, incident uuid not null, revision integer not null,
  author uuid not null, at timestamptz not null default clock_timestamp(),
  state text not null check(state in ('open','investigating','closed')), body text not null,
  primary key(org,incident,revision), foreign key(org,incident) references app.people_ops_cases,
  foreign key(org,author) references public.memberships(organization_id,user_id)
);
create table app.people_ops_plans (
  org uuid not null references public.organizations(id), id uuid not null default gen_random_uuid(),
  name text not null, description text not null, eligibility text not null check(eligibility in ('all','regular','probationary','project')),
  wait_days integer not null check(wait_days between 0 and 730), open boolean not null default true,
  version integer not null default 1, primary key(org,id)
);
create unique index people_ops_plan_names on app.people_ops_plans(org,lower(name));

create table app.people_ops_enrollments (
  org uuid not null, id uuid not null default gen_random_uuid(), plan uuid not null, employee uuid not null,
  state text not null check(state in ('requested','withdrawn','enrolled','declined','ended')),
  note text not null default '', updated date not null, version integer not null default 1,
  primary key(org,id), unique(org,employee,plan), foreign key(org,plan) references app.people_ops_plans,
  foreign key(org,employee) references public.memberships(organization_id,user_id)
);
create table app.people_ops_schedules (
  org uuid not null, id uuid not null default gen_random_uuid(), employee uuid not null, leave_type text not null,
  amount numeric(5,2) not null check(amount between 0.5 and 5 and mod(amount,0.5)=0),
  cap numeric(5,2) not null check(cap between amount and 366 and mod(cap,0.5)=0),
  next_date date not null check(extract(day from next_date)=1), active boolean not null default true,
  version integer not null default 1, primary key(org,id), unique(org,employee,leave_type),
  foreign key(org,employee) references public.memberships(organization_id,user_id),
  foreign key(org,leave_type) references public.leave_types(organization_id,key)
);
-- A single immutable monthly receipt, including zero when already at the ceiling.
create table app.people_ops_credits (
  org uuid not null, rule uuid not null, period date not null check(extract(day from period)=1),
  days numeric(5,2) not null check(days between 0 and 5), posted date not null,
  prior_version integer not null, prior_balance numeric not null,
  txn bigint unique references public.leave_transactions(id),
  primary key(org,rule,period), foreign key(org,rule) references app.people_ops_schedules,
  check ((days=0)=(txn is null))
);
-- Even event names can be sensitive. Use a private append-only log, separate from admin.audit.
create table app.people_ops_audit (
  org uuid not null, actor uuid not null, action text not null, record_id uuid not null, version integer not null,
  at timestamptz not null default clock_timestamp(),
  foreign key(org,actor) references public.memberships(organization_id,user_id)
);
create index people_ops_evidence on app.people_ops_audit(org,actor,record_id,version,action);
do $$
declare tbl text;
begin
  foreach tbl in array array['candidates','checklists','documents','cases','case_notes','plans','enrollments','schedules','credits','audit'] loop
    execute format('alter table app.%I enable row level security','people_ops_'||tbl);
    execute format('revoke all on app.%I from public,anon,authenticated,service_role','people_ops_'||tbl);
    if tbl in ('audit','case_notes','credits') then
      execute format('create trigger people_ops_append_only before update or delete on app.%I
        for each row execute function app.forbid_mutation()','people_ops_'||tbl);
    end if;
  end loop;
end $$;

-- Expected viewer and access bind late requests to the originating session.
-- Effective access always comes from current active membership, platform roles and workspace restrictions.
create function app.people_ops_guard(o uuid,u uuid,a text) returns date
language plpgsql stable set search_path='' as $$
declare v_role text; v_access text:='self'; v_day date;
begin
  if auth.uid() is null or auth.uid() is distinct from u or not app.is_member(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select case when count(*)=1 then min(r.key) filter(where r.organization_id is null) end into v_role
    from app.active_membership(o) m join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id;
  if v_role in ('hr','owner') and app.has_permission(o,'people.manage') and
      app.has_permission(o,'people.view.sensitive') and app.has_permission(o,'people.view') then
    v_access:=v_role;
  end if;
  if v_access is distinct from a then raise exception 'forbidden' using errcode='42501'; end if;
  select (statement_timestamp() at time zone time_zone)::date into strict v_day from public.organizations where id=o;
  return v_day;
end $$;

create function app.people_ops_target(o uuid,u uuid,p_exit boolean default false,p_history boolean default false)
returns void language plpgsql set search_path='' as $$
declare m public.memberships;
begin
  select * into m from public.memberships where organization_id=o and user_id=u for update;
  if not found or (m.status<>'active' and not p_history) or
      (p_exit and not app.has_permission(o,'people.offboard')) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  perform app.assert_can_manage(m,array['people.manage']);
end $$;

create function app.people_ops_tasks(p_direction text) returns table(step text,owner text,ordinal integer)
language sql immutable set search_path='' as $$
  select t.step,t.owner,t.ordinal from (values
    ('onboarding','profile','employee',1),('onboarding','orientation','employee',2),
    ('onboarding','provision','hr',3),('onboarding','intro','hr',4),
    ('offboarding','equipment','employee',1),('offboarding','handover','employee',2),
    ('offboarding','assets','hr',3),('offboarding','access','hr',4)
  ) as t(direction,step,owner,ordinal) where t.direction=p_direction
$$;

-- Use recorded hire date where known, otherwise the tenant-local membership start.
create function app.people_ops_employees(o uuid) returns table(
  employee uuid,name text,title text,active boolean,protected boolean,start_date date,employment text)
language sql stable set search_path='' as $$
  select m.user_id,coalesce(p.display_name,'Member'),m.job_title,m.status='active',
    exists(select from public.membership_roles mr join public.roles r on r.id=mr.role_id
      where mr.membership_id=m.id and r.key='owner'),
    coalesce((e.fields->>'hireDate')::date,(m.created_at at time zone org.time_zone)::date),
    coalesce(e.fields->>'employmentType','unknown')
  from public.memberships m
  join public.organizations org on org.id=m.organization_id
  left join public.profiles p on p.id=m.user_id
  left join app.employee_private_records e on e.membership_id=m.id and e.organization_id=m.organization_id
  where m.organization_id=o and m.status<>'invited'
$$;

create function app.people_ops_balance(o uuid,u uuid,k text) returns numeric
language sql stable set search_path='' as $$
  select coalesce(sum(days),0) from public.leave_transactions
    where organization_id=o and user_id=u and leave_type=k
$$;

create function app.people_ops_check_version(actual integer,expected integer) returns void
language plpgsql immutable set search_path='' as $$
begin
  if actual is null then raise exception 'forbidden' using errcode='42501'; end if;
  if actual is distinct from expected then raise exception 'stale' using errcode='40001'; end if;
end $$;


-- Reject unknown keys, absent fields, nulls, coerced values and invalid dates before any write.
create function app.people_ops_validate(j jsonb,spec jsonb) returns void
language plpgsql immutable set search_path='' as $$
declare f record; v text; t text; valid boolean;
begin
  if jsonb_typeof(j) is distinct from 'object' or spec is null or octet_length(j::text)>105000
      or exists(select from jsonb_object_keys(j) as k where not spec ? k) then
    raise exception 'invalid' using errcode='22023';
  end if;
  for f in select * from jsonb_each_text(spec) loop
    v:=j->>f.key; t:=jsonb_typeof(j->f.key);
    valid:=case f.value
      when 'uuid' then t='string' and v ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      when 'version' then t='number' and v ~ '^[1-9][0-9]{0,8}$'
      when 'counter' then t='number' and v ~ '^(0|[1-9][0-9]{0,8})$'
      when 'balance' then t='number' and v ~ '^-?[0-9]{1,7}([.][0-9]{1,2})?$'
      when 'days' then t='number' and v ~ '^[0-9]{1,3}([.](0|5)0?)?$'
      when 'boolean' then t='boolean'
      when 'code' then t='string' and v ~ '^[a-zA-Z_]{1,80}$'
      when 'date' then t='string' and v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and
        v between '1900-01-01' and '9998-12-31' and pg_input_is_valid(v,'date')
      when 'body' then t='string' and length(btrim(v,E' \n\r\t')) between 8 and 24000
        and translate(v,E'\n\r\t','') !~ '[[:cntrl:]]'
      else t='string' and v !~ '[[:cntrl:]]' and length(btrim(v)) between
        case f.value when 'note' then 4 when 'optional' then 0 else 2 end and
        case f.value when 'title' then 120 when 'contact' then 160 when 'summary' then 600
          when 'note' then 800 when 'optional' then 800 else -1 end
      end;
    if valid is not true then raise exception 'invalid' using errcode='22023'; end if;
  end loop;
end $$;

create function public.people_ops_workspace(p_organization_id uuid,p_viewer uuid,p_access text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  o uuid:=p_organization_id; u uuid:=p_viewer; a text:=p_access;
  today date:=app.people_ops_guard(o,u,a); manager boolean:=a<>'self';
begin
  return jsonb_build_object(
    'organization',o,'viewer',u,'access',a,'today',today,
    'canExit',manager and app.has_permission(o,'people.offboard'),
    'people',coalesce((select jsonb_agg(jsonb_build_object('id',p.employee,'name',p.name,'title',p.title,
      'active',p.active,'protected',p.protected,'start',case when p.active then p.start_date end,
      'employment',case when p.active then p.employment else 'unknown' end) order by p.name,p.employee)
      from app.people_ops_employees(o) p where manager or p.employee=u),'[]'),
    'candidates',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'position',r.position,
      'contact',r.contact,'stage',r.stage,'employee',r.employee,'updated',r.updated,'version',r.version)
      order by r.updated desc,r.name,r.id) from app.people_ops_candidates r where r.org=o and manager),'[]'),
    'checklists',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'employee',r.employee,'direction',r.direction,
      'due',r.due,'closed',r.closed,'version',r.version,
      'tasks',(select jsonb_agg(jsonb_build_object('key',t.step,'owner',t.owner,'done',t.step=any(r.done)) order by t.ordinal)
        from app.people_ops_tasks(r.direction) t where t.owner='employee' or r.employee<>u))
      order by r.closed is not null,r.due,r.id) from app.people_ops_checklists r where r.org=o and (manager or r.employee=u)),'[]'),
    'documents',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'employee',d.employee,'title',d.title,
      'category',d.category,'shared',d.shared,'issued',d.issued,'retainUntil',d.retain_until,'acknowledged',d.acknowledged,
      'archived',d.archived,'version',d.version) order by d.archived,d.issued desc,d.id)
      from app.people_ops_documents d where d.org=o and ((manager and d.employee<>u) or
        (d.employee=u and d.shared and not d.archived and d.retain_until>today))),'[]'),
    'cases',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'employee',i.employee,'category',i.category,
      'occurred',i.occurred,'state',i.state,'updated',i.updated,'version',i.version) order by i.updated desc,i.id)
      from app.people_ops_cases i where i.org=o and a='hr' and i.employee<>u),'[]'),
    'plans',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'description',p.description,
      'eligibility',p.eligibility,'wait',p.wait_days,'open',p.open,'version',p.version) order by p.open desc,p.name,p.id)
      from app.people_ops_plans p where p.org=o and (manager or p.open or exists(select from app.people_ops_enrollments r
        where r.org=o and r.plan=p.id and r.employee=u))),'[]'),
    'enrollments',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'employee',e.employee,'plan',e.plan,
      'state',e.state,'note',e.note,'updated',e.updated,'version',e.version) order by e.state='requested' desc,e.updated desc,e.id)
      from app.people_ops_enrollments e where e.org=o and (manager or e.employee=u)),'[]'),
    'leaveTypes',coalesce((select jsonb_agg(jsonb_build_object('id',t.key,'name',t.name,'half',t.allow_half_days) order by t.name)
      from public.leave_types t where t.organization_id=o),'[]'),
    'schedules',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'employee',s.employee,'leaveType',s.leave_type,
      'amount',s.amount,'cap',s.cap,'next',s.next_date,'active',s.active,'version',s.version,
      'balance',app.people_ops_balance(o,s.employee,s.leave_type)) order by s.active desc,s.next_date,s.id)
      from app.people_ops_schedules s where s.org=o and (manager or s.employee=u)),'[]'),
    'credits',coalesce((select jsonb_agg(jsonb_build_object('rule',c.rule,'period',c.period,'posted',c.posted,'days',c.days)
      order by c.period desc,c.rule) from app.people_ops_credits c join app.people_ops_schedules s on s.org=c.org and s.id=c.rule
      where c.org=o and (manager or s.employee=u)),'[]')
  );
end $$;

-- Bodies and disciplinary timelines never go through the list projection.
create function public.people_ops_detail(p_organization_id uuid,p_viewer uuid,p_access text,p_request jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  o uuid:=p_organization_id; u uuid:=p_viewer; a text:=p_access;
  today date:=app.people_ops_guard(o,u,a); k text:=p_request->>'kind'; rid uuid; rev int; result jsonb;
begin
  perform app.people_ops_validate(p_request,'{"kind":"code","id":"uuid","version":"version"}');
  rid:=(p_request->>'id')::uuid;
  if k='document' then
    select d.version,jsonb_build_object('body',d.body) into rev,result from app.people_ops_documents d
      where d.org=o and d.id=rid and ((a<>'self' and d.employee<>u) or
        (d.employee=u and d.shared and not d.archived and d.retain_until>today)) for share;
  elsif k='case' and a='hr' then
    select i.version into rev from app.people_ops_cases i where i.org=o and i.id=rid and i.employee<>u for share;
    if found then
      select jsonb_build_object('notes',jsonb_agg(jsonb_build_object('state',n.state,'body',n.body,'at',n.at,
        'author',coalesce(p.display_name,'HR')) order by n.revision)) into result
        from app.people_ops_case_notes n left join public.profiles p on p.id=n.author where n.org=o and n.incident=rid;
    end if;
  else raise exception 'forbidden' using errcode='42501'; end if;
  perform app.people_ops_check_version(rev,(p_request->>'version')::integer);
  insert into app.people_ops_audit(org,actor,action,record_id,version) values(o,u,k||'Read',rid,rev);
  return p_request||result;
end $$;


create function app.people_ops_workflow(o uuid,u uuid,a text,today date,j jsonb)
returns void language plpgsql set search_path='' as $$
declare
  k text:=j->>'kind'; rid uuid:=(j->>'id')::uuid; rev integer:=(j->>'version')::int;
  target uuid:=(j->>'employee')::uuid; due_date date:=(j->>'due')::date; flow text:=j->>'direction';
  applicant app.people_ops_candidates; list app.people_ops_checklists; task_owner text; task_key text:=j->>'task';
begin
  if k='apply' then
    insert into app.people_ops_candidates(org,name,position,contact,updated)
      values(o,btrim(j->>'name'),btrim(j->>'position'),btrim(j->>'contact'),today) returning * into applicant;
  elsif k in ('advance','hire') then
    select * into applicant from app.people_ops_candidates where org=o and id=rid for update;
    perform app.people_ops_check_version(applicant.version,rev);
    if k='advance' then
      if applicant.stage in ('hired','rejected') or (j->>'stage'<>'rejected' and j->>'stage' is distinct from
         case applicant.stage when 'applied' then 'screening' when 'screening' then 'interview' when 'interview' then 'offer' end)
      then raise exception 'invalid' using errcode='22023'; end if;
      update app.people_ops_candidates set stage=j->>'stage',updated=today,version=version+1
        where org=o and id=rid returning * into applicant;
    else
      if applicant.stage<>'offer' then raise exception 'invalid' using errcode='22023'; end if;
      flow:='onboarding';
    end if;
  end if;
  if k in ('hire','start') then
    if flow not in ('onboarding','offboarding') or due_date not between today and today+730
      then raise exception 'invalid' using errcode='22023'; end if;
    perform app.people_ops_target(o,target,flow='offboarding');
    insert into app.people_ops_checklists(org,employee,direction,due)
      values(o,target,flow,due_date) returning * into list;
    if k='hire' then
      update app.people_ops_candidates set stage='hired',employee=target,updated=today,version=version+1
        where org=o and id=rid returning * into applicant;
    end if;
  elsif k in ('task','clear') then
    select * into list from app.people_ops_checklists
      where org=o and id=rid and (a<>'self' or employee=u) for update;
    perform app.people_ops_check_version(list.version,rev);
    if list.closed is not null then raise exception 'invalid' using errcode='22023'; end if;
    if k='task' then
      select t.owner into task_owner from app.people_ops_tasks(list.direction) t where t.step=task_key;
      if task_owner='hr' and a<>'self' then
        perform app.people_ops_target(o,list.employee,list.direction='offboarding');
      elsif task_owner is distinct from 'employee' or list.employee<>u then
        raise exception 'forbidden' using errcode='42501';
      end if;
      if (j->>'done')::boolean=(task_key=any(list.done)) then raise exception 'invalid' using errcode='22023'; end if;
      update app.people_ops_checklists set version=version+1,
        done=case when (j->>'done')::boolean then array_append(done,task_key) else array_remove(done,task_key) end
        where org=o and id=rid returning * into list;
    else
      perform app.people_ops_target(o,list.employee,list.direction='offboarding');
      if exists(select from app.people_ops_tasks(list.direction) t where not (t.step=any(list.done)))
        then raise exception 'incomplete' using errcode='22023'; end if;
      update app.people_ops_checklists set closed=today,version=version+1
        where org=o and id=rid returning * into list;
    end if;
  end if;
  if applicant.id is not null then
    insert into app.people_ops_audit(org,actor,action,record_id,version) values(o,u,k,applicant.id,applicant.version);
  end if;
  if list.id is not null then
    insert into app.people_ops_audit(org,actor,action,record_id,version) values(o,u,
      case when k='hire' then 'start' when k='task' then concat('task.',task_key,'.',j->>'done') else k end,
      list.id,list.version);
  end if;
end $$;

create function app.people_ops_records(o uuid,u uuid,today date,j jsonb)
returns void language plpgsql set search_path='' as $$
declare
  k text:=j->>'kind'; rid uuid:=(j->>'id')::uuid; rev integer:=(j->>'version')::int;
  target uuid:=(j->>'employee')::uuid; cat text:=j->>'category'; d app.people_ops_documents; i app.people_ops_cases;
begin
  if k='issue' then
    perform app.people_ops_target(o,target);
    if cat not in ('policy','certificate','letter') then raise exception 'invalid' using errcode='22023'; end if;
    insert into app.people_ops_documents(org,employee,title,category,body,shared,issued,retain_until)
      values(o,target,btrim(j->>'title'),cat,btrim(j->>'body',E' \n\r\t'),(j->>'shared')::boolean,today,
        today+case cat when 'policy' then 365 when 'certificate' then 730 else 1095 end)
      returning * into d;
  elsif k in ('acknowledge','archive') then
    select * into d from app.people_ops_documents where org=o and id=rid and
      ((k='archive' and employee<>u) or (employee=u and k='acknowledge' and shared and not archived
        and retain_until>today and acknowledged is null)) for update;
    perform app.people_ops_check_version(d.version,rev);
    if k='acknowledge' then
      if not exists(select from app.people_ops_audit where org=o and actor=u and action='documentRead'
          and record_id=rid and version=rev) then raise exception 'unread' using errcode='22023'; end if;
      update app.people_ops_documents set acknowledged=clock_timestamp(),version=version+1
        where org=o and id=rid returning * into d;
    else
      perform app.people_ops_target(o,d.employee,false,true);
      if d.archived then raise exception 'invalid' using errcode='22023'; end if;
      update app.people_ops_documents set archived=true,version=version+1 where org=o and id=rid returning * into d;
    end if;
  elsif k='openCase' then
    perform app.people_ops_target(o,target);
    if cat not in ('conduct','attendance','performance','safety') or (j->>'occurred')::date>today
      then raise exception 'invalid' using errcode='22023'; end if;
    insert into app.people_ops_cases(org,employee,category,occurred,updated)
      values(o,target,cat,(j->>'occurred')::date,today) returning * into i;
  elsif k='recordCase' then
    select * into i from app.people_ops_cases where org=o and id=rid and employee<>u for update;
    perform app.people_ops_check_version(i.version,rev);
    perform app.people_ops_target(o,i.employee,false,true);
    if i.state='closed' or j->>'state' not in ('investigating','closed') or (i.state='open' and j->>'state'<>'investigating')
      then raise exception 'invalid' using errcode='22023'; end if;
    update app.people_ops_cases set state=j->>'state',updated=today,version=version+1
      where org=o and id=rid returning * into i;
  end if;
  if i.id is not null then
    insert into app.people_ops_case_notes(org,incident,revision,author,state,body)
      values(o,i.id,i.version,u,i.state,btrim(j->>'note'));
  end if;
  insert into app.people_ops_audit(org,actor,action,record_id,version)
    values(o,u,k,coalesce(d.id,i.id),coalesce(d.version,i.version));
end $$;


create function app.people_ops_benefits(o uuid,u uuid,today date,j jsonb)
returns void language plpgsql set search_path='' as $$
declare
  k text:=j->>'kind'; rid uuid:=(j->>'id')::uuid; rev integer:=(j->>'version')::int; choice text:=j->>'state';
  p app.people_ops_plans; e app.people_ops_enrollments; target uuid:=u;
begin
  if k='plan' then
    if (j->>'wait')::int>730 or j->>'eligibility' not in ('all','regular','probationary','project') then
      raise exception 'invalid' using errcode='22023';
    end if;
    insert into app.people_ops_plans(org,name,description,eligibility,wait_days)
      values(o,btrim(j->>'name'),btrim(j->>'description'),j->>'eligibility',(j->>'wait')::int) returning * into p;
  elsif k='availability' then
    select * into p from app.people_ops_plans where org=o and id=rid for update;
    perform app.people_ops_check_version(p.version,rev);
    if p.open=(j->>'open')::boolean then raise exception 'invalid' using errcode='22023'; end if;
    update app.people_ops_plans set open=(j->>'open')::boolean,version=version+1 where org=o and id=rid returning * into p;
  else
    if k='elect' then
      -- Never accept an employee identifier from the party making an election.
      select * into e from app.people_ops_enrollments where org=o and plan=rid and employee=u for update;
      select * into p from app.people_ops_plans where org=o and id=rid and (open or e.id is not null) for update;
      perform app.people_ops_check_version(p.version,rev);
      perform app.people_ops_check_version(coalesce(e.version,0),(j->>'enrollmentVersion')::int);
      if choice not in ('requested','withdrawn') or
          (choice='withdrawn') is distinct from coalesce(e.state in ('requested','enrolled'),false)
        then raise exception 'invalid' using errcode='22023'; end if;
    else
      select * into e from app.people_ops_enrollments where org=o and id=rid for update;
      perform app.people_ops_check_version(e.version,rev);
      target:=e.employee;
      perform app.people_ops_target(o,target);
      select * into p from app.people_ops_plans where org=o and id=e.plan for update;
      perform app.people_ops_check_version(p.version,(j->>'planVersion')::int);
      if choice not in ('enrolled','declined','ended') or
          e.state<>(case when choice='ended' then 'enrolled' else 'requested' end) or
          (choice<>'enrolled' and length(btrim(j->>'note'))<4)
        then raise exception 'invalid' using errcode='22023'; end if;
    end if;
    if choice in ('requested','enrolled') and not (p.open and exists(
      select from app.people_ops_employees(o) m where m.employee=target and m.active
        and m.start_date+p.wait_days<=today and (p.eligibility='all' or p.eligibility=m.employment)))
    then raise exception 'ineligible' using errcode='22023'; end if;
    if e.id is null then
      insert into app.people_ops_enrollments(org,plan,employee,state,updated)
        values(o,p.id,u,'requested',today) returning * into e;
    else
      update app.people_ops_enrollments set state=choice,note=coalesce(btrim(j->>'note'),''),updated=today,version=version+1
        where org=o and id=e.id returning * into e;
    end if;
  end if;
  insert into app.people_ops_audit(org,actor,action,record_id,version)
    values(o,u,coalesce(choice,k),coalesce(e.id,p.id),coalesce(e.version,p.version));
end $$;

create function app.people_ops_leave(o uuid,u uuid,today date,j jsonb)
returns void language plpgsql set search_path='' as $$
declare
  k text:=j->>'kind'; rid uuid:=(j->>'id')::uuid; rev integer:=(j->>'version')::int;
  target uuid:=(j->>'employee')::uuid; typ text:=j->>'leaveType'; s app.people_ops_schedules;
  period_date date:=(j->>'period')::date; first_day date:=date_trunc('month',today::timestamp)::date;
  half boolean; available numeric; award numeric; step numeric; tx bigint; receipt app.people_ops_credits;
begin
  if k='schedule' then
    perform app.people_ops_target(o,target);
    select allow_half_days into half from public.leave_types where organization_id=o and key=typ for share;
    if not found or (j->>'next')::date not in (first_day,(first_day+interval '1 month')::date) or
      (j->>'amount')::numeric not between 0.5 and 5 or (j->>'cap')::numeric not between (j->>'amount')::numeric and 366 or
      (not half and (mod((j->>'amount')::numeric,1)<>0 or mod((j->>'cap')::numeric,1)<>0)) or
      not exists(select from app.people_ops_employees(o) m where m.employee=target and m.start_date<=today)
    then raise exception 'invalid' using errcode='22023'; end if;
    insert into app.people_ops_schedules(org,employee,leave_type,amount,cap,next_date)
      values(o,target,typ,(j->>'amount')::numeric,(j->>'cap')::numeric,(j->>'next')::date) returning * into s;
  else
    select * into s from app.people_ops_schedules where org=o and id=rid for update;
    if not found then raise exception 'forbidden' using errcode='42501'; end if;
    perform app.people_ops_target(o,s.employee);
    if k='pause' then
      perform app.people_ops_check_version(s.version,rev);
      if s.active=(j->>'active')::boolean then raise exception 'invalid' using errcode='22023'; end if;
      update app.people_ops_schedules set active=not active,version=version+1,
        next_date=case when active then next_date else greatest(first_day,next_date) end
        where org=o and id=rid returning * into s;
    else
      -- An exact retry returns current state without another debit/credit or advancing the cursor.
      select * into receipt from app.people_ops_credits where org=o and rule=rid and period=period_date;
      if found then
        if receipt.prior_version<>rev or receipt.prior_balance<>(j->>'balance')::numeric
          then raise exception 'stale' using errcode='40001'; end if;
        return;
      end if;
      perform app.people_ops_check_version(s.version,rev);
      select allow_half_days into half from public.leave_types where organization_id=o and key=s.leave_type for share;
      if not found or not s.active or s.next_date<>period_date or period_date>today or
        (not half and (mod(s.amount,1)<>0 or mod(s.cap,1)<>0)) or
        not exists(select from app.people_ops_employees(o) m where m.employee=s.employee and m.start_date<=today)
      then raise exception 'invalid' using errcode='22023'; end if;
      available:=app.people_ops_balance(o,s.employee,s.leave_type);
      if available<>(j->>'balance')::numeric then raise exception 'stale' using errcode='40001'; end if;
      step:=case when half then 0.5 else 1 end;
      award:=greatest(0,least(s.amount,floor((s.cap-available)/step)*step));
      if award>0 then
        insert into public.leave_transactions(organization_id,user_id,leave_type,kind,days,note)
          values(o,s.employee,s.leave_type,'accrual',award,'Monthly accrual '||to_char(period_date,'YYYY-MM'))
          returning id into tx;
      end if;
      insert into app.people_ops_credits(org,rule,period,days,posted,txn,prior_version,prior_balance)
        values(o,rid,period_date,award,today,tx,rev,available);
      update app.people_ops_schedules set version=version+1,next_date=(next_date+interval '1 month')::date
        where org=o and id=rid returning * into s;
    end if;
  end if;
  insert into app.people_ops_audit(org,actor,action,record_id,version) values(o,u,k,s.id,s.version);
end $$;


create function public.people_ops_save(p_organization_id uuid,p_viewer uuid,p_access text,p_change jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  o uuid:=p_organization_id; u uuid:=p_viewer; a text:=p_access; today date;
  k text:=p_change->>'kind'; spec jsonb; ref jsonb:='{"id":"uuid","version":"version"}';
begin
  perform app.people_ops_guard(o,u,a);
  -- Serialize with existing membership, approval and leave policy writes. Recheck after waiting.
  perform app.accounting_tenant_lock(o);
  perform 1 from public.organizations where id=o for share;
  today:=app.people_ops_guard(o,u,a);
  if (a='self' and k not in ('elect','acknowledge','task')) or
     (a<>'hr' and k in ('openCase','recordCase')) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  spec:=case k
    when 'apply' then '{"name":"title","position":"title","contact":"contact"}'::jsonb
    when 'advance' then ref||'{"stage":"code"}'::jsonb
    when 'hire' then ref||'{"employee":"uuid","due":"date"}'::jsonb
    when 'start' then '{"employee":"uuid","direction":"code","due":"date"}'::jsonb
    when 'task' then ref||'{"task":"code","done":"boolean"}'::jsonb
    when 'clear' then ref
    when 'issue' then '{"employee":"uuid","category":"code","title":"title","body":"body","shared":"boolean"}'::jsonb
    when 'acknowledge' then ref
    when 'archive' then ref
    when 'openCase' then '{"employee":"uuid","category":"code","occurred":"date","note":"note"}'::jsonb
    when 'recordCase' then ref||'{"state":"code","note":"note"}'::jsonb
    when 'plan' then '{"name":"title","description":"summary","eligibility":"code","wait":"counter"}'::jsonb
    when 'availability' then ref||'{"open":"boolean"}'::jsonb
    when 'elect' then ref||'{"state":"code","enrollmentVersion":"counter"}'::jsonb
    when 'review' then ref||'{"state":"code","note":"optional","planVersion":"version"}'::jsonb
    when 'schedule' then '{"employee":"uuid","leaveType":"code","amount":"days","cap":"days","next":"date"}'::jsonb
    when 'pause' then ref||'{"active":"boolean"}'::jsonb
    when 'accrue' then ref||'{"balance":"balance","period":"date"}'::jsonb
  end;
  perform app.people_ops_validate(p_change,spec||'{"kind":"code"}'::jsonb);
  if k in ('apply','advance','hire','start','task','clear') then
    perform app.people_ops_workflow(o,u,a,today,p_change);
  elsif k in ('issue','acknowledge','archive','openCase','recordCase') then
    perform app.people_ops_records(o,u,today,p_change);
  elsif k in ('plan','availability','elect','review') then
    perform app.people_ops_benefits(o,u,today,p_change);
  elsif k in ('schedule','pause','accrue') then
    if not app.has_permission(o,'timeoff.view') then raise exception 'forbidden' using errcode='42501'; end if;
    perform app.people_ops_leave(o,u,today,p_change);
  else raise exception 'invalid' using errcode='22023'; end if;
  return public.people_ops_workspace(o,u,a);
end $$;

revoke all on function app.people_ops_guard(uuid,uuid,text),app.people_ops_target(uuid,uuid,boolean,boolean),
  app.people_ops_tasks(text),app.people_ops_employees(uuid),app.people_ops_balance(uuid,uuid,text),
  app.people_ops_check_version(integer,integer),app.people_ops_validate(jsonb,jsonb),
  app.people_ops_workflow(uuid,uuid,text,date,jsonb),app.people_ops_records(uuid,uuid,date,jsonb),
  app.people_ops_benefits(uuid,uuid,date,jsonb),app.people_ops_leave(uuid,uuid,date,jsonb),
  public.people_ops_workspace(uuid,uuid,text),public.people_ops_detail(uuid,uuid,text,jsonb),
  public.people_ops_save(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.people_ops_workspace(uuid,uuid,text),public.people_ops_detail(uuid,uuid,text,jsonb),
  public.people_ops_save(uuid,uuid,text,jsonb) to authenticated;
