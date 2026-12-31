-- Pending. Operational display only. Never alter membership defaults, time, leave, or accounting.
-- Each decision is a separate immutable event. The effective day with the highest published
-- revision wins. Pending proposals have no rows in the approved calendar.
create table app.roster_planner_event (
  organization_id uuid not null,
  id uuid not null default gen_random_uuid(),
  revision int not null check (revision>0),
  actor uuid not null,
  author_name text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  payload jsonb not null check (jsonb_typeof(payload)='object'),
  outcome text not null check (outcome in ('published','pending','approved','coverage','conflict','revised')),
  proposal_id uuid,
  previous_state jsonb,
  primary key (organization_id,id),
  unique (organization_id,revision),
  unique (organization_id,proposal_id),
  foreign key (organization_id,proposal_id) references app.roster_planner_event(organization_id,id),
  foreign key (organization_id,actor) references public.memberships(organization_id,user_id),
  check ((outcome in ('pending','published'))=(proposal_id is null))
);
create table app.roster_planner_day (
  organization_id uuid not null,
  user_id uuid not null,
  work_date date not null check (isfinite(work_date)),
  revision int not null,
  source text not null check(source in ('pattern','assign','move','swap')),
  duty jsonb not null check (jsonb_typeof(duty)='object' or duty in ('null','"default"')),
  primary key (organization_id,user_id,work_date,revision),
  foreign key (organization_id,revision) references app.roster_planner_event(organization_id,revision),
  foreign key (organization_id,user_id) references public.memberships(organization_id,user_id)
);
alter table app.roster_planner_event enable row level security;
alter table app.roster_planner_day enable row level security;
revoke all on app.roster_planner_event,app.roster_planner_day from public,anon,authenticated,service_role;
create trigger roster_event_immutable before update or delete on app.roster_planner_event
  for each row execute function app.forbid_mutation();
create trigger roster_day_immutable before update or delete on app.roster_planner_day
  for each row execute function app.forbid_mutation();

-- Until clock policies are installed, every scheduled meal is unpaid.
create function app.roster_paid_lunch(tenant uuid,d date) returns boolean
language sql stable set search_path='' as $$ select false $$;
revoke all on function app.roster_paid_lunch(uuid,date) from public,anon,authenticated,service_role;

-- The only planned-shift helper. Private and invoker-only. A date-keyed patch lets a
-- transaction check both sides of a move against the same prospective calendar.
create function app.roster_planned_shifts(p_org uuid,p_user uuid,p_from date,p_to date,p_patch jsonb default '{}')
returns table(work_date date,kind text,duty jsonb,begins timestamptz,finishes timestamptz,source text,revision int,base_minutes int,base_rest boolean)
language sql stable set search_path='' set timezone='UTC' as $$
  with person as (
    select m.shift_start,m.shift_end,m.rest_days,o.time_zone,
      coalesce(nullif(btrim(left(regexp_replace(m.job_title,'[[:cntrl:]]','','g'),80)),''),'—') label,
      coalesce(nullif(btrim(left(regexp_replace(m.location,'[[:cntrl:]]','','g'),80)),''),'—') site
    from public.memberships m join public.organizations o on o.id=m.organization_id
    where m.organization_id=p_org and m.user_id=p_user and m.status='active'
  ), calendar as (
    select d,p.*,app.roster_paid_lunch(p_org,d) paid_lunch,coalesce(p_patch->d::text,a.duty,'"default"'::jsonb) as entry,
      a.source as origin,coalesce(a.revision,0) rev,
      exists(select from public.holidays h where h.organization_id=p_org and h.date=d and h.kind='regular') holiday,
      (select coalesce(q.payload->>'halfDay','full') from public.approval_requests q
        where q.organization_id=p_org and q.requester_id=p_user and q.status='approved'
          and q.kind in ('leave','day_off') and d::text between q.payload->>'start' and q.payload->>'end'
        order by (q.payload?'halfDay'),q.created_at desc,q.id limit 1) part
    from person p cross join generate_series(0,p_to-p_from) g
    cross join lateral (select p_from+g as d) dt
    left join lateral (select r.duty,r.revision,r.source from app.roster_planner_day r
      where r.organization_id=p_org and r.user_id=p_user and r.work_date=d
      order by r.revision desc limit 1) a on true
  ), duty_base as (
    select *,entry='null' or (entry='"default"' and extract(isodow from d)::int=any(rest_days)) rest,
      case when jsonb_typeof(entry)='object' then (entry->>'start')::time else shift_start end st,
      case when jsonb_typeof(entry)='object' then (entry->>'end')::time else shift_end end et
    from calendar
  ), resolved as (
    select *,case when holiday then 'holiday'
        when part='full' or (part is not null and rest) then 'leave'
        when part is not null then 'partial'
        when rest then 'off' else 'shift' end k
    from duty_base
  ), slots as (
    select *, (d+st) at time zone time_zone s, (d+(et<=st)::int+et) at time zone time_zone e from resolved
  ), instants as (
    select *,case when k in ('shift','partial') then case when part='am' then s+meal+first_half else s end end a,
      case when k in ('shift','partial') then case when part='pm' then s+first_half else e end end b
    from slots
    cross join lateral (select case when paid_lunch then interval '0'
      when jsonb_typeof(entry)='object' then make_interval(mins=>(entry->>'breakMinutes')::int)
      when e-s>interval '1 hour' then interval '1 hour' else interval '0' end meal) pause
    cross join lateral (select make_interval(mins=>floor(extract(epoch from e-s-meal)/120)::int) first_half) halves
  )
  select d,k,case when k='shift' and jsonb_typeof(entry)='object' then entry
    when a is not null then jsonb_build_object('start',to_char(a at time zone time_zone,'HH24:MI'),
      'end',to_char(b at time zone time_zone,'HH24:MI'),'breakMinutes',case when k='partial' or b-a<=interval '1 hour' then 0 else 60 end,
      'role',coalesce(entry->>'role',label),'location',coalesce(entry->>'location',site)) end,a,b,
    case when holiday or entry='"default"' then 'default' else coalesce(origin,'assign') end,rev,
    case when rest or holiday then 0 else greatest(0,floor(extract(epoch from e-s-meal)/60)::int) end,rest
  from instants order by d
$$;
revoke all on function app.roster_planned_shifts(uuid,uuid,date,date,jsonb) from public,anon,authenticated,service_role;

-- The caller supplies their expected viewer and fixed role so a stale session cannot
-- operate on a different account. Reporting-line membership and grants are checked here.
create function public.roster_planner(p_organization_id uuid,p_viewer uuid,p_role text,p_from date,p_days int)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  org uuid:=p_organization_id;
  me uuid:=auth.uid();
  my_role text;
  zone text;
  today date;
  blocked boolean;
  people jsonb;
  needs jsonb;
  history jsonb;
  can_swap boolean;
  rev int;
begin
  if me is null or me is distinct from p_viewer then raise exception 'forbidden' using errcode='42501'; end if;
  select r.key,o.time_zone into my_role,zone
    from app.active_membership(org) m join public.organizations o on o.id=org
    join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id and r.organization_id is null order by r.key limit 1;
  if my_role is null or my_role is distinct from p_role or not app.has_permission(org,'schedule.view',me)
    then raise exception 'forbidden' using errcode='42501'; end if;
  if p_from is null or p_from not between date '1900-01-01' and date '9998-12-31' or p_days is null or p_days not between 1 and 62
    then raise exception 'invalid' using errcode='22023'; end if;
  today:=(statement_timestamp() at time zone zone)::date;
  blocked:='schedule.manage'=any(app.workspace_denials(org)) or
    coalesce((public.organization_identity(org)->'limits')?'schedule.manage',false);
  select coalesce(max(revision),0) into rev from app.roster_planner_event where organization_id=org;

  with scope as materialized (
    select m.user_id,m.id,m.job_title,m.department_id,r.key role_key,
      case when me=m.user_id then 'self'
        when blocked or r.key='owner' then 'view'
        when my_role='manager' and me=any(c.managers) and app.has_permission(org,'schedule.manage',m.user_id) then 'publish'
        when my_role='supervisor' and me=any(c.supervisors) and cardinality(c.managers)>0 then 'propose'
        else 'view' end as access
    from public.memberships m
    cross join lateral app.workforce_chain(org,m.user_id) c
    cross join lateral (select t.key from public.membership_roles mr join public.roles t on t.id=mr.role_id
      where mr.membership_id=m.id and t.organization_id is null order by t.key limit 1) r
    where m.organization_id=org and m.status='active'
      and (m.user_id=me or (my_role in ('manager','supervisor') and me=any(c.path)
        and app.has_permission(org,'schedule.view',m.user_id)))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',m.user_id,'name',coalesce(pr.display_name,'Member'),'title',coalesce(m.job_title,''),
      'role',m.role_key,'mode',m.access,'departmentId',m.department_id,'department',dep.name,
      'teamId',team.id,'team',team.name,
      'days',(select jsonb_agg(jsonb_build_object('date',d.work_date,'kind',d.kind,'shift',d.duty,'paidLunch',app.roster_paid_lunch(org,d.work_date),
        'start',d.begins,'end',d.finishes,'source',d.source,'revision',d.revision) order by d.work_date)
        from app.roster_planned_shifts(org,m.user_id,p_from-6,p_from+p_days+5) d)
    ) order by (m.user_id=me) desc,pr.display_name,m.user_id),'[]') into people
  from scope m left join public.profiles pr on pr.id=m.user_id
    left join public.departments dep on dep.organization_id=org and dep.id=m.department_id
    left join lateral (select t.id,t.name from public.team_members tm join public.teams t on t.id=tm.team_id and t.organization_id=org
      where tm.membership_id=m.id and tm.organization_id=org order by t.id limit 1) team on true;
  select app.has_permission(org,'schedule.swap.request',me) and cardinality(c.managers)>0
    and exists(select from jsonb_array_elements(people) p where p->>'id'=me::text and p->>'teamId' is not null)
    into can_swap from app.workforce_chain(org,me) c;

  -- Only a manager's own targets and current reports contribute to their forecast.
  select coalesce(jsonb_agg(x.payload order by x.payload->>'date'),'[]') into needs from (
    select distinct on (e.payload->>'teamId',e.payload->>'date') e.payload
    from app.roster_planner_event e where e.organization_id=org and e.actor=me and e.payload->>'kind'='need'
      and e.payload->>'date' between (p_from-6)::text and (p_from+p_days+5)::text
      and exists(select from jsonb_array_elements(people) p where p->>'mode'='publish' and p->>'teamId'=e.payload->>'teamId')
    order by e.payload->>'teamId',e.payload->>'date',e.revision desc
  ) x;

  with visible as (
    select e.*,d.outcome resolution,d.recorded_at decided,d.author_name decider,
      e.outcome='pending' and d.id is null waiting,
      e.actor<>me and u.p->>'mode'='publish' and (e.payload->>'kind'<>'move' or dest.p->>'mode'='publish') review
    from app.roster_planner_event e
    left join app.roster_planner_event d on d.organization_id=org and d.proposal_id=e.id
    left join jsonb_array_elements(people) u(p) on u.p->>'id'=e.payload->>'userId' and u.p->>'mode'<>'self'
    left join jsonb_array_elements(people) dest(p) on dest.p->>'id'=e.payload->>'toId' and dest.p->>'mode'<>'self'
    where e.organization_id=org and e.proposal_id is null and (
      (e.payload->>'kind'='swap' and e.actor=me)
      or (e.payload->>'kind'='need' and e.actor=me and exists(select from jsonb_array_elements(people) candidates(value)
        where candidates.value->>'mode'='publish' and candidates.value->>'teamId'=e.payload->>'teamId'))
      or ((my_role='manager' or (my_role='supervisor' and e.actor=me)) and u.p is not null
        and (e.payload->>'kind'<>'move' or dest.p is not null)))
  ), recent as (
    select *,row_number() over(partition by waiting order by coalesce(decided,recorded_at) desc,revision desc) n from visible
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'version',revision,'change',payload,'author',author_name,'at',recorded_at,
    'decider',decider,'decidedAt',decided,'outcome',coalesce(resolution,outcome),'canDecide',coalesce(waiting and review,false))
    order by waiting desc,n),'[]') into history from recent where waiting or n<=100;
  return jsonb_build_object('organization',org,'viewer',me,'role',my_role,'zone',zone,'today',today,
    'version',rev,'basis',md5(jsonb_build_array(today,zone,people,can_swap)::text),
    'from',p_from,'days',p_days,'people',people,'needs',needs,'history',history,'canSwap',can_swap);
end $$;
revoke all on function public.roster_planner(uuid,uuid,text,date,int) from public,anon,authenticated,service_role;
grant execute on function public.roster_planner(uuid,uuid,text,date,int) to authenticated;

-- Serialize read/validate/append together with existing membership and leave changes.
-- A lost response cannot apply the same edit twice. Refresh to observe the new revision.
create function public.save_roster_plan(p_organization_id uuid,p_viewer uuid,p_role text,p_from date,p_days int,
  p_version int,p_basis text,p_change jsonb)
returns int language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  org uuid:=p_organization_id;
  me uuid:=auth.uid();
  board jsonb;
  zone text;
  today date;
  c jsonb:=p_change;
  op text;
  allowed text[];
  proposal app.roster_planner_event;
  state text;
  approving boolean;
  prior jsonb;
  target jsonb;
  other jsonb;
  uid uuid;
  peer uuid;
  first_day date;
  last_day date;
  d date;
  alt date;
  weeks jsonb;
  inputs jsonb;
  slot jsonb;
  patches jsonb:='{}';
  patch jsonb;
  offered jsonb;
  received jsonb;
  assignment record;
  part record;
  work record;
  anchor timestamp;
  actual timestamptz;
  probe timestamptz;
  delta interval;
  receipt uuid;
  hm constant text:='^([01][0-9]|2[0-3]):[0-5][0-9]$';
begin
  if me is null or me is distinct from p_viewer or not app.is_member(org) then
    raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(org);
  board:=public.roster_planner(org,me,p_role,p_from,p_days);
  if p_version is distinct from (board->>'version')::int or p_basis is distinct from board->>'basis'
    then raise exception 'stale' using errcode='40001'; end if;
  zone:=board->>'zone';
  today:=(board->>'today')::date;
  if jsonb_typeof(c) is distinct from 'object' or pg_column_size(c)>32768 then
    raise exception 'invalid' using errcode='22023'; end if;
  if c->>'kind'='decide' then
    if p_role<>'manager' or not exists(select from jsonb_array_elements(board->'history') h
      where h->>'id'=c->>'id' and (h->>'canDecide')::boolean) then
      raise exception 'forbidden' using errcode='42501'; end if;
    state:=c->>'outcome';
    allowed:=array['kind','id','outcome','partner'];
    if c-allowed<>'{}' or not c?&allowed or state is null or state not in ('approved','coverage','conflict','revised') or
      jsonb_typeof(c->'partner') not in ('string','null') then raise exception 'invalid' using errcode='22023'; end if;
    select * into strict proposal from app.roster_planner_event e
      where e.organization_id=org and e.id=(c->>'id')::uuid and e.outcome='pending' and e.actor<>me;
    c:=proposal.payload;
    if (p_change->>'partner' is not null) is distinct from (state='approved' and c->>'kind'='swap') then
      raise exception 'partner' using errcode='22023'; end if;
  end if;
  op:=c->>'kind';
  allowed:=case op
    when 'assign' then array['kind','userId','date','shift']
    when 'move' then array['kind','userId','date','toId','toDate']
    when 'pattern' then array['kind','userId','date','until','weeks']
    when 'swap' then array['kind','userId','date','wanted']
    when 'need' then array['kind','teamId','date','start','end','minimum','volume','rate'] end;
  if allowed is null or not c?&allowed or c-allowed<>'{}' or
    c->>'date' is null or (c->>'date')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then raise exception 'invalid' using errcode='22023'; end if;
  d:=(c->>'date')::date;
  alt:=case op when 'pattern' then (c->>'until')::date when 'swap' then (c->>'wanted')::date
    when 'move' then (c->>'toDate')::date else d end;
  if alt is null or (op='pattern' and (alt::text<>c->>'until' or alt-d not between 0 and 83))
    or (op='move' and alt::text<>c->>'toDate') or (op='swap' and alt::text<>c->>'wanted')
    or (op in ('move','swap') and date_trunc('week',d::timestamp)<>date_trunc('week',alt::timestamp))
    or (proposal.id is null and d not between p_from and p_from+p_days-1)
    then raise exception 'invalid' using errcode='22023'; end if;
  first_day:=least(d,alt);
  last_day:=greatest(d,alt);
  if op='need' then
    if p_role<>'manager' or not exists(select from jsonb_array_elements(board->'people') p
      where p->>'mode'='publish' and p->>'teamId'=c->>'teamId')
      then raise exception 'forbidden' using errcode='42501'; end if;
    if jsonb_typeof(c->'minimum')<>'number' or (c->>'minimum')!~'^[0-9]{1,3}$' or
       jsonb_typeof(c->'volume')<>'number' or (c->>'volume')!~'^[0-9]{1,6}$' or
       jsonb_typeof(c->'rate')<>'number' or (c->>'rate')!~'^[1-9][0-9]{0,3}$' or
       jsonb_typeof(c->'start')<>'string' or jsonb_typeof(c->'end')<>'string' or
       (c->>'start')!~hm or (c->>'end')!~hm or c->>'start'=c->>'end'
      then raise exception 'invalid' using errcode='22023'; end if;
  else
    select p into target from jsonb_array_elements(board->'people') p where p->>'id'=c->>'userId';
    if target is null then raise exception 'forbidden' using errcode='42501'; end if;
    uid:=(target->>'id')::uuid;
    if op='swap' and proposal.id is null then
      if uid<>me or not (board->>'canSwap')::boolean then raise exception 'forbidden' using errcode='42501'; end if;
    elsif target->>'mode' not in ('publish','propose') or uid=me then
      raise exception 'forbidden' using errcode='42501';
    end if;
    if op='move' or (op='swap' and state='approved') then
      select p into other from jsonb_array_elements(board->'people') p
        where p->>'id'=case when op='move' then c->>'toId' else p_change->>'partner' end;
      if other is null or other->>'mode' is distinct from target->>'mode' or other->>'id'=me::text then
        raise exception 'forbidden' using errcode='42501'; end if;
      peer:=(other->>'id')::uuid;
      if op='swap' and (uid=peer or target->>'teamId' is null or target->>'teamId' is distinct from other->>'teamId'
        or target->>'departmentId' is distinct from other->>'departmentId' or target->>'role'<>other->>'role')
        then raise exception 'partner' using errcode='22023'; end if;
      if op='move' and uid=peer and d=alt then raise exception 'invalid' using errcode='22023'; end if;
    end if;
  end if;
  state:=coalesce(state,case when op='swap' or p_role='supervisor' then 'pending' else 'published' end);
  approving:=state in ('approved','pending','published');
  if approving and (first_day<=today or last_day>today+366) then raise exception 'future' using errcode='22023'; end if;
  if state='pending' and exists(
    select from app.roster_planner_event e where e.organization_id=org and e.outcome='pending'
      and e.payload->>'userId'=uid::text and e.payload->>'date'=d::text
      and not exists(select from app.roster_planner_event x where x.organization_id=org and x.proposal_id=e.id))
    then raise exception 'duplicate' using errcode='23505'; end if;

  -- Remember the actual pre-image, department, team and reporting path of each subject.
  -- Changes outside this proposal do not invalidate it. A manager may return a stale one.
  if state in ('pending','approved') then
    select jsonb_agg(jsonb_build_array(m.user_id,m.department_id,m.shift_start,m.shift_end,m.rest_days,
        cpath.path,cpath.managers,cpath.supervisors,zone,
        (select jsonb_agg(tm.team_id order by tm.team_id) from public.team_members tm
           where tm.organization_id=org and tm.membership_id=m.id),
        (select jsonb_agg(r.role_id order by r.role_id) from public.membership_roles r where r.membership_id=m.id),
        (select jsonb_agg(to_jsonb(s)||jsonb_build_object('paidLunch',app.roster_paid_lunch(org,s.work_date)) order by s.work_date) from app.roster_planned_shifts(org,m.user_id,first_day,last_day) s)
      ) order by m.user_id) into prior
    from public.memberships m cross join lateral app.workforce_chain(org,m.user_id) cpath
    where m.organization_id=org and (m.user_id=uid or (op='move' and m.user_id=peer));
    if state='approved' then
      if prior is distinct from proposal.previous_state then raise exception 'stale' using errcode='40001'; end if;
      if op<>'swap' and (not exists(select from app.workforce_chain(org,uid) w where proposal.actor=any(w.supervisors))
        or (op='move' and not exists(select from app.workforce_chain(org,peer) w where proposal.actor=any(w.supervisors))))
        then raise exception 'forbidden' using errcode='42501'; end if;
    end if;
  end if;

  if approving and op in ('assign','pattern') then
    if op='pattern' then
      weeks:=c->'weeks';
      if jsonb_typeof(weeks)<>'array' or jsonb_array_length(weeks) not between 1 and 4 then
        raise exception 'invalid' using errcode='22023'; end if;
      inputs:='[]';
      for slot in select value from jsonb_array_elements(weeks) loop
        if jsonb_typeof(slot)<>'array' or jsonb_array_length(slot)<>7 then raise exception 'invalid' using errcode='22023'; end if;
        inputs:=inputs||slot;
      end loop;
      select jsonb_object_agg((d+i)::text, weeks->
        (((i+extract(isodow from d)::int-1)/7)%jsonb_array_length(weeks))->(extract(isodow from d+i)::int-1))
        into patch from generate_series(0,alt-d) i;
    else
      inputs:=jsonb_build_array(c->'shift');
      patch:=jsonb_build_object(d,c->'shift');
    end if;
    -- Check every supplied slot, even in a partial first/last cycle.
    allowed:=array['start','end','breakMinutes','role','location'];
    for slot in select value from jsonb_array_elements(inputs) loop
      if slot='null' or (op='assign' and slot='"default"') then continue; end if;
      if jsonb_typeof(slot)<>'object' or not slot?&allowed or slot-allowed<>'{}' or
        jsonb_typeof(slot->'start')<>'string' or jsonb_typeof(slot->'end')<>'string' or
        (slot->>'start')!~hm or (slot->>'end')!~hm or slot->>'start'=slot->>'end' or
        jsonb_typeof(slot->'breakMinutes')<>'number' or (slot->>'breakMinutes')!~'^[0-9]{1,3}$' or
        (slot->>'breakMinutes')::int>180 or jsonb_typeof(slot->'role')<>'string' or jsonb_typeof(slot->'location')<>'string'
        then raise exception 'invalid' using errcode='22023'; end if;
      if exists(select from unnest(array[slot->>'role',slot->>'location']) label
        where length(label) not between 1 and 80 or label~'(^[[:space:]]|[[:space:]]$|[[:cntrl:]])'
          or label~U&'[\200B-\200F\202A-\202E\2060-\206F\FEFF]')
        then raise exception 'invalid' using errcode='22023'; end if;
    end loop;
    patches:=jsonb_build_object(uid,patch);
  elsif approving and op in ('swap','move') then
    select s.duty into offered from app.roster_planned_shifts(org,uid,d,d) s where s.kind='shift';
    if offered is null then raise exception 'absence' using errcode='22023'; end if;
    if op='swap' and alt<>d and not exists(select from app.roster_planned_shifts(org,uid,alt,alt) s where s.kind='off')
      then raise exception 'partner' using errcode='22023'; end if;
    if peer is not null then
      select s.duty into received from app.roster_planned_shifts(org,peer,alt,alt) s where s.kind in ('off','shift');
      if not found then raise exception 'absence' using errcode='22023'; end if;
      if op='swap' then
        if received is null or (d=alt and received->>'start'=offered->>'start' and received->>'end'=offered->>'end')
          or (d<>alt and not exists(select from app.roster_planned_shifts(org,peer,d,d) s where s.kind='off'))
          then raise exception 'partner' using errcode='22023'; end if;
        if d=alt then
          patches:=jsonb_build_object(uid,jsonb_build_object(d,received),peer,jsonb_build_object(d,offered));
        else
          patches:=jsonb_build_object(uid,jsonb_build_object(d,null,alt,received),peer,jsonb_build_object(d,offered,alt,null));
        end if;
      else
        if received=offered then raise exception 'invalid' using errcode='22023'; end if;
        patches:=case when uid=peer then jsonb_build_object(uid,jsonb_build_object(d,received,alt,offered))
          else jsonb_build_object(uid,jsonb_build_object(d,received),peer,jsonb_build_object(alt,offered)) end;
      end if;
    end if;
  end if;

  -- Validate both wall-clock boundaries. PostgreSQL and JS must never guess at
  -- ambiguous or nonexistent local times. Elapsed time may still cross a DST change.
  if approving then
    for assignment in
      select x.key::date as dt,x.value as duty from jsonb_each(patches) m
        cross join lateral jsonb_each(m.value) x where jsonb_typeof(x.value)='object'
      union all select d,c where op='need'
    loop
      slot:=assignment.duty;
      foreach anchor in array array[assignment.dt+(slot->>'start')::time,
          assignment.dt+((slot->>'end')<(slot->>'start'))::int+(slot->>'end')::time] loop
        actual:=anchor at time zone zone;
        if actual at time zone zone<>anchor then raise exception 'timezone' using errcode='22023'; end if;
        foreach delta in array array[interval '-24 hours',interval '24 hours'] loop
          probe:=((anchor+delta) at time zone zone)-delta;
          if probe<>actual and probe at time zone zone=anchor then raise exception 'timezone' using errcode='22023'; end if;
        end loop;
      end loop;
    end loop;
  end if;

  for part in select key::uuid as subject,value as changes from jsonb_each(patches) loop
    patch:=part.changes;
    for work in
      select s.*,lead(s.kind) over w as tomorrow,
        max(s.finishes) over preceding_shifts as last_end,
        max(s.work_date) filter(where s.finishes is not null) over preceding_shifts as prior_day,
        count(s.begins) over week as consecutive,
        bool_or(patch?s.work_date::text) over week as affected
      from app.roster_planned_shifts(org,part.subject,first_day-6,last_day+6,patch) s
      window w as (order by s.work_date),
        preceding_shifts as (w rows between unbounded preceding and 1 preceding),
        week as (w rows between 6 preceding and current row)
      order by s.work_date
    loop
      if patch?work.work_date::text then
        if (work.kind in ('partial','holiday','leave') and patch->work.work_date::text<>'null') or
           (work.tomorrow in ('partial','holiday','leave') and
             ((work.finishes-interval '1 microsecond') at time zone zone)::date<>work.work_date)
          then raise exception 'absence' using errcode='22023'; end if;
        if work.finishes-work.begins>interval '16 hours' or
           work.finishes-work.begins<=make_interval(mins=>(work.duty->>'breakMinutes')::int)
          then raise exception 'invalid' using errcode='22023'; end if;
      end if;
      if work.begins is not null and (patch?work.work_date::text or patch?work.prior_day::text) then
        if work.begins<work.last_end then raise exception 'overlap' using errcode='22023'; end if;
        if work.begins-work.last_end<interval '11 hours' then raise exception 'rest' using errcode='22023'; end if;
      end if;
      if work.consecutive=7 and work.affected then raise exception 'rest' using errcode='22023'; end if;
    end loop;
  end loop;

  insert into app.roster_planner_event(organization_id,revision,actor,author_name,payload,outcome,proposal_id,previous_state)
    values(org,p_version+1,me,coalesce((select display_name from public.profiles where id=me),'Member'),
      p_change,state,proposal.id,case when state='pending' then prior end)
    returning id into receipt;
  if state in ('published','approved') then
    insert into app.roster_planner_day(organization_id,user_id,work_date,revision,source,duty)
      select org,m.key::uuid,x.key::date,p_version+1,op,x.value
        from jsonb_each(patches) m cross join lateral jsonb_each(m.value) x;
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(org,me,'roster.'||state,'roster_plan',receipt::text,
      jsonb_build_object('kind',op,'version',p_version+1));
  return p_version+1;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
  raise exception 'invalid' using errcode='22023';
end $$;
revoke all on function public.save_roster_plan(uuid,uuid,text,date,int,int,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_roster_plan(uuid,uuid,text,date,int,int,text,jsonb) to authenticated;
