-- Operational time is separate from pay. Only active membership links count.
-- Keep the full path for authorization at issue and again at decision time.
create function app.workforce_chain(p_org uuid, p_user uuid)
returns table(path uuid[], managers uuid[], supervisors uuid[])
language sql stable set search_path = '' as $$
  with recursive line as (
    select m.id,m.user_id,m.reports_to,array[m.user_id] seen
    from public.memberships m
    where m.organization_id=p_org and m.user_id=p_user and m.status='active'
    union all
    select b.id,b.user_id,b.reports_to,l.seen||b.user_id
    from line l join public.memberships b on b.id=l.reports_to
    where b.organization_id=p_org and b.status='active' and not b.user_id=any(l.seen)
  ), people as (
    select l.user_id,cardinality(l.seen) position,
      bool_or(r.key='manager') is_manager,bool_or(r.key='supervisor') is_supervisor
    from line l left join public.membership_roles mr on mr.membership_id=l.id
    left join public.roles r on r.id=mr.role_id and r.organization_id is null
    group by l.user_id,cardinality(l.seen)
  )
  select array_agg(user_id order by position),
    coalesce(array_agg(user_id order by position) filter(where position>1 and is_manager),'{}'),
    coalesce(array_agg(user_id order by position) filter(where position>1 and is_supervisor),'{}')
  from people
$$;

create function app.workforce_payroll(p_org uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from app.active_membership(p_org) m
    join public.membership_roles mr on mr.membership_id=m.id
    join public.roles r on r.id=mr.role_id and r.organization_id is null and r.key='payroll'
    join public.role_grants g on g.role_id=r.id and g.permission='payroll.view' and g.scope='organization'
    join public.role_grants t on t.role_id=r.id and t.permission='timesheet.view' and t.scope='organization'
  )
$$;
revoke all on function app.workforce_payroll(uuid) from public,anon,authenticated,service_role;
-- Scope the role to the caller, not a job title, a custom role with the same
-- name, a delegation, or the broader team/department permission model.
create function app.workforce_scope(p_org uuid, p_user uuid default null)
returns table(user_id uuid, depth integer, mode text, path uuid[])
language sql stable set search_path = '' as $$
  with actor as materialized (
    select m.user_id,
      exists (select 1 from public.membership_roles mr join public.roles r on r.id=mr.role_id
        where mr.membership_id=m.id and r.organization_id is null and r.key in ('manager','supervisor')) leader,
      app.workforce_payroll(p_org) payroll
    from app.active_membership(p_org) m
  )
  select m.user_id,coalesce(array_position(c.path,a.user_id)-1,-1),
    case when a.user_id=any(c.managers) then 'direct'
         when a.user_id=any(c.supervisors) and cardinality(c.managers)>0 then 'submit'
         else 'view' end,c.path
  from actor a join public.memberships m on m.organization_id=p_org and m.status='active'
    and (a.user_id=m.user_id or a.leader or a.payroll)
  cross join lateral app.workforce_chain(p_org,m.user_id) c
  where (p_user is null or m.user_id=p_user)
    and (a.user_id=m.user_id or a.payroll or (a.leader and a.user_id=any(c.path)))
$$;

-- Intersect the existing raw timesheet permission with the same access
-- boundary. Organization grants alone do not confer payroll access.
create function app.workforce_sheet_visible(p_org uuid,p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from app.workforce_scope(p_org,p_user) s where s.user_id=p_user)
$$;
revoke all on function app.workforce_chain(uuid,uuid),app.workforce_scope(uuid,uuid),
  app.workforce_sheet_visible(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function app.workforce_sheet_visible(uuid,uuid) to authenticated;
create policy workforce_sheet_scope on public.timesheets as restrictive for select to authenticated
  using (app.workforce_sheet_visible(organization_id,user_id));

-- A direct Manager issue is already final. A Supervisor issue may acquire
-- exactly one decision. Never overwrite the reason or the original authority.
create table app.workforce_time_issue (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  user_id uuid not null,
  work_date date not null check (isfinite(work_date)),
  delta_minutes integer not null check (delta_minutes between -1440 and 1440 and delta_minutes<>0),
  reason text not null check (length(reason) between 3 and 500),
  issued_by uuid not null check (issued_by<>user_id),
  issued_name text not null,
  issued_at timestamptz not null default clock_timestamp(),
  direct boolean not null,
  reporting_path uuid[] not null,
  idempotency_key text not null check (length(idempotency_key) between 8 and 128),
  unique (organization_id,issued_by,idempotency_key),
  unique (organization_id,id),
  foreign key (organization_id,user_id) references public.memberships(organization_id,user_id),
  foreign key (organization_id,issued_by) references public.memberships(organization_id,user_id)
);
create index workforce_time_day on app.workforce_time_issue(organization_id,user_id,work_date);
create index workforce_time_week on app.workforce_time_issue(organization_id,work_date);
create table app.workforce_time_decision (
  issue_id uuid primary key,
  organization_id uuid not null,
  approved boolean not null,
  reason text check (length(reason) between 3 and 500),
  decided_by uuid,
  decided_name text,
  decided_at timestamptz not null default clock_timestamp(),
  check (approved or reason is not null),
  check (not approved or decided_by is not null),
  foreign key (organization_id,issue_id) references app.workforce_time_issue(organization_id,id),
  foreign key (organization_id,decided_by) references public.memberships(organization_id,user_id)
);
alter table app.workforce_time_issue enable row level security;
alter table app.workforce_time_decision enable row level security;
create trigger workforce_time_issue_immutable before update or delete on app.workforce_time_issue
  for each row execute function app.forbid_mutation();
create trigger workforce_time_decision_immutable before update or delete on app.workforce_time_decision
  for each row execute function app.forbid_mutation();
create trigger workforce_time_issue_barrier before insert on app.workforce_time_issue
  for each row execute function app.accounting_write_barrier();
create trigger workforce_time_decision_barrier before insert on app.workforce_time_decision
  for each row execute function app.accounting_write_barrier();

create view app.workforce_time_state with (security_invoker=true) as
  select i.*,
    case when i.direct or d.approved then 'approved'
         when d.issue_id is null then 'pending' else 'returned' end status,
    case when i.direct then i.issued_by else d.decided_by end decided_by,
    case when i.direct then i.issued_name else d.decided_name end decided_name,
    case when i.direct then i.issued_at else d.decided_at end decided_at,
    d.reason decision_reason
  from app.workforce_time_issue i left join app.workforce_time_decision d
    on d.issue_id=i.id and d.organization_id=i.organization_id;
revoke all on app.workforce_time_issue,app.workforce_time_decision,app.workforce_time_state
  from public,anon,authenticated,service_role;

create function app.workforce_locked(p_org uuid,p_user uuid,p_week date)
returns boolean language sql stable set search_path = '' as $$
  select exists(select 1 from public.payroll_periods where organization_id=p_org and period_start=p_week)
    or exists(select 1 from public.timesheets where organization_id=p_org and user_id=p_user
      and period_start=p_week and status='locked')
    or exists(select 1 from app.accounting_locked_snapshot where organization_id=p_org
      and user_id=p_user and period_start=p_week)
$$;
revoke all on function app.workforce_locked(uuid,uuid,date) from public,anon,authenticated,service_role;
-- Read a whole local week, irrespective of the client's attendance window.
-- Include the last overnight shift up to the next clock-in. Locked weeks use
-- only the original reconciliation's events, local zone and daily minutes.
create function app.workforce_days(p_org uuid,p_user uuid,p_week date)
returns table(work_date date, first_in timestamptz, last_out timestamptz,
  worked_minutes integer, break_minutes integer, adjustment_minutes integer, is_open boolean)
language sql stable set search_path = '' as $$
  with period as materialized (
    select s.reconciliation snapshot,coalesce(s.reconciliation->>'timezone',f.time_zone,o.time_zone) zone
    from public.organizations o
    left join app.accounting_locked_snapshot s
      on s.organization_id=o.id and s.user_id=p_user and s.period_start=p_week
    left join app.accounting_period_manifest f on f.organization_id=o.id and f.period_start=p_week and f.sealed
    where o.id=p_org
  ), events as (
    select e.type,e.occurred_at at_time,row_number() over(order by e.occurred_at,e.created_at,e.id) seq
    from period p join public.attendance_events e on p.snapshot is null
      and e.organization_id=p_org and e.user_id=p_user
      and e.occurred_at>=p_week::timestamp at time zone p.zone
      and e.occurred_at<coalesce((select min(n.occurred_at) from public.attendance_events n
        where n.organization_id=p_org and n.user_id=p_user and n.type='clock_in'
          and n.occurred_at>=(p_week+7)::timestamp at time zone p.zone),'infinity')
    union all
    select (x->>'type')::public.attendance_event_type,(x->>'at')::timestamptz,ord
    from period p cross join lateral jsonb_array_elements(p.snapshot->'events') with ordinality t(x,ord)
  ), spans as (
    select type,at_time,count(*) filter(where type='clock_in') over w session_no,
      lead(type) over w following_type,
      floor(extract(epoch from lead(at_time) over w-at_time)/60) minutes
    from events window w as (order by seq)
  ), sessions as (
    select min(at_time) filter(where type='clock_in') started,
      min(at_time) filter(where type='clock_out') ended,
      sum(minutes) filter(where type in ('clock_in','break_end')) worked,
      sum(minutes) filter(where type='break_start') paused,
      bool_and(case when type in ('clock_in','break_end') then following_type in ('clock_out','break_start')
        when type='break_start' then following_type in ('break_end','clock_out')
        else following_type is null or following_type='clock_in' end) valid
    from spans where session_no>0 group by session_no
  ), totals as (
    select (s.started at time zone p.zone)::date as work_date,min(started) first_in,
      max(ended) filter(where valid) last_out,
      sum(worked) filter(where valid and ended is not null)::integer worked,
      sum(paused) filter(where valid and ended is not null)::integer paused,
      bool_or(ended is null or valid is not true) is_open
    from sessions s cross join period p group by 1
  ), changes as (
    select a.work_date,sum(a.delta_minutes)::integer delta from app.workforce_time_state a
    where a.organization_id=p_org and a.user_id=p_user and a.work_date between p_week and p_week+6
      and a.status='approved'
    group by a.work_date
  )
  select p_week+i,t.first_in,t.last_out,
    case when p.snapshot is not null then coalesce((d->>'worked')::integer,
      (select floor(sum((l->>'seconds')::numeric)/60)::integer
       from jsonb_array_elements(p.snapshot->'payLines') l
       where coalesce(l->>'workday',l->>'date')::date=p_week+i),0)
         else coalesce(t.worked,0)+coalesce(c.delta,0) end,
    coalesce(t.paused,0),coalesce(c.delta,0),coalesce(t.is_open,false)
  from period p cross join generate_series(0,6) i
  left join totals t on t.work_date=p_week+i
  left join changes c on c.work_date=p_week+i
  left join lateral jsonb_array_elements(p.snapshot->'days') d on (d->>'date')::date=p_week+i
  order by i
$$;
revoke all on function app.workforce_days(uuid,uuid,date) from public,anon,authenticated,service_role;

create function public.workforce_week(p_organization_id uuid,p_period_start date)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if p_period_start is null or not isfinite(p_period_start) or extract(isodow from p_period_start)<>1 then
    raise exception 'Monday required' using errcode='22023';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'userId',s.user_id,'name',coalesce(p.display_name,'Member'),'team',team.name,'manager',boss.display_name,
      'depth',s.depth,'mode',case when s_locked then 'view' else s.mode end,
      'status',case when s_locked then 'locked' else coalesce(t.status,'draft') end,
      'days',(select jsonb_agg(jsonb_build_object(
        -- Clients add the signed delta once. Private validation uses the effective total.
        'date',d.work_date,'firstIn',d.first_in,'lastOut',d.last_out,
        'workedMinutes',d.worked_minutes-d.adjustment_minutes,
        'breakMinutes',d.break_minutes,'adjustmentMinutes',d.adjustment_minutes,'open',d.is_open
      ) order by d.work_date) from app.workforce_days(p_organization_id,s.user_id,p_period_start) d)
    ) order by (s.depth=0) desc,p.display_name,s.user_id),'[]'::jsonb)
    from app.workforce_scope(p_organization_id) s
    join public.memberships m on m.organization_id=p_organization_id and m.user_id=s.user_id
    left join public.profiles p on p.id=s.user_id
    left join public.profiles boss on boss.id=s.path[2]
    left join lateral (
      select t.name from public.team_members tm join public.teams t on t.id=tm.team_id
      where tm.membership_id=m.id and tm.organization_id=m.organization_id order by t.id limit 1
    ) team on true
    left join public.timesheets t on t.organization_id=m.organization_id
      and t.user_id=s.user_id and t.period_start=p_period_start
    cross join lateral (select app.workforce_locked(m.organization_id,s.user_id,p_period_start) s_locked) guard
  );
end $$;
revoke all on function public.workforce_week(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.workforce_week(uuid,date) to authenticated;

create function public.workforce_adjustments(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  return (
    with visible as (
      select a.*,s.mode,s.path,p.display_name,
        row_number() over (partition by (a.status='pending') order by a.decided_at desc,a.id) recency
      from app.workforce_scope(p_organization_id) s
      join app.workforce_time_state a on a.organization_id=p_organization_id and a.user_id=s.user_id
      left join public.profiles p on p.id=s.user_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',v.id,'userId',v.user_id,'name',coalesce(v.display_name,'Member'),'workDate',v.work_date,
      'deltaMinutes',v.delta_minutes,'reason',v.reason,'status',v.status,
      'issuedBy',v.issued_name,'issuedAt',v.issued_at,'decidedBy',v.decided_name,'decidedAt',v.decided_at,
      'decisionReason',v.decision_reason,'direct',v.direct,
      'canDecide',v.status='pending' and v.mode='direct' and v.issued_by<>auth.uid()
        and v.path=v.reporting_path and not app.workforce_locked(p_organization_id,v.user_id,
          v.work_date-(extract(isodow from v.work_date)::integer-1))
    ) order by (v.status='pending') desc,coalesce(v.decided_at,v.issued_at) desc,v.id),'[]'::jsonb)
    from visible v where v.status='pending' or v.recency<=100
  );
end $$;

-- Serialize against punch insertion, authorization changes and accounting
-- submit/lock. Callers take the existing READ COMMITTED tenant lock first.
create function app.workforce_validate_change(p_org uuid,p_user uuid,p_day date,p_delta integer)
returns void language plpgsql stable set search_path = '' as $$
declare
  monday date:=p_day-(extract(isodow from p_day)::integer-1);
  d record;
begin
  if app.workforce_locked(p_org,p_user,monday) then
    raise exception 'time period locked' using errcode='P0001';
  end if;
  if p_day>(select (statement_timestamp() at time zone time_zone)::date from public.organizations where id=p_org)
    then raise exception 'future work date' using errcode='22023'; end if;
  if exists(select 1 from app.accounting_period_manifest where organization_id=p_org and period_start=monday and sealed)
     and not exists(select 1 from app.accounting_roster_day r where r.organization_id=p_org
       and r.period_start=monday and r.user_id=p_user and r.work_date=p_day) then
    raise exception 'outside sealed roster' using errcode='P0001';
  end if;
  select * into strict d from app.workforce_days(p_org,p_user,monday) where work_date=p_day;
  if d.is_open then raise exception 'open attendance session' using errcode='P0001'; end if;
  if d.worked_minutes+p_delta not between 0 and 1440 then
    raise exception 'invalid effective minutes' using errcode='22023';
  end if;
end $$;

create function public.issue_time_adjustment(p_organization_id uuid,p_user_id uuid,p_work_date date,
  p_delta_minutes integer,p_reason text,p_key text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid:=auth.uid();
  message text:=regexp_replace(p_reason,'^[[:space:]]+|[[:space:]]+$','','g');
  receipt text:=regexp_replace(p_key,'^[[:space:]]+|[[:space:]]+$','','g');
  access_row record;
  prior app.workforce_time_issue;
  issue uuid;
begin
  if not app.is_member(p_organization_id) or p_user_id is null or actor=p_user_id then
    raise exception 'forbidden' using errcode='42501';
  end if;
  perform app.accounting_tenant_lock(p_organization_id);
  select * into access_row from app.workforce_scope(p_organization_id,p_user_id);
  if not found or access_row.mode='view' then raise exception 'forbidden' using errcode='42501'; end if;
  if p_work_date is null or not isfinite(p_work_date) or p_delta_minutes is null
    or p_delta_minutes=0 or p_delta_minutes not between -1440 and 1440
    or message is null or length(message) not between 3 and 500
    or receipt is null or length(receipt) not between 8 and 128 then
    raise exception 'invalid time adjustment' using errcode='22023';
  end if;
  select * into prior from app.workforce_time_issue
    where organization_id=p_organization_id and issued_by=actor and idempotency_key=receipt;
  if found then
    if (prior.user_id,prior.work_date,prior.delta_minutes,prior.reason)
       is distinct from (p_user_id,p_work_date,p_delta_minutes,message) then
      raise exception 'idempotency conflict' using errcode='23505';
    end if;
    return prior.id;
  end if;
  if exists(select 1 from app.workforce_time_state where organization_id=p_organization_id
      and user_id=p_user_id and work_date=p_work_date and status='pending') then
    raise exception 'time adjustment pending' using errcode='P0001';
  end if;
  perform app.workforce_validate_change(p_organization_id,p_user_id,p_work_date,p_delta_minutes);
  insert into app.workforce_time_issue(organization_id,user_id,work_date,delta_minutes,reason,
    issued_by,issued_name,direct,reporting_path,idempotency_key)
  values(p_organization_id,p_user_id,p_work_date,p_delta_minutes,message,actor,
    coalesce((select display_name from public.profiles where id=actor),'Member'),
    access_row.mode='direct',access_row.path,receipt) returning id into issue;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
  values(p_organization_id,actor,'time_adjustment.issued','time_adjustment',issue::text,
    jsonb_build_object('direct',access_row.mode='direct'));
  return issue;
end $$;

create function public.decide_time_adjustment(p_organization_id uuid,p_id uuid,p_approve boolean,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid:=auth.uid();
  message text:=nullif(regexp_replace(p_reason,'^[[:space:]]+|[[:space:]]+$','','g'),'');
  a app.workforce_time_state;
  c record;
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(p_organization_id);
  select * into a from app.workforce_time_state where organization_id=p_organization_id and id=p_id;
  if not found or a.direct or actor in (a.user_id,a.issued_by) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  select * into c from app.workforce_chain(p_organization_id,a.user_id);
  if not actor=any(c.managers) or c.path is distinct from a.reporting_path or not a.issued_by=any(c.supervisors) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if p_approve is null or (not p_approve and message is null) or length(message) not between 3 and 500 then
    raise exception 'invalid decision reason' using errcode='22023';
  end if;
  if a.status<>'pending' then
    if (a.decided_by,a.status='approved',a.decision_reason) is not distinct from (actor,p_approve,message) then return; end if;
    raise exception 'decision conflict' using errcode='23505';
  end if;
  if p_approve then
    perform app.workforce_validate_change(p_organization_id,a.user_id,a.work_date,a.delta_minutes);
  elsif app.workforce_locked(p_organization_id,a.user_id,a.work_date-(extract(isodow from a.work_date)::integer-1)) then
    raise exception 'time period locked' using errcode='P0001';
  end if;
  insert into app.workforce_time_decision(issue_id,organization_id,approved,reason,decided_by,decided_name)
  values(a.id,p_organization_id,p_approve,message,actor,
    coalesce((select display_name from public.profiles where id=actor),'Member'));
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
  values(p_organization_id,actor,'time_adjustment.decided','time_adjustment',a.id::text,
    jsonb_build_object('approved',p_approve));
end $$;

revoke all on function app.workforce_validate_change(uuid,uuid,date,integer),
  public.workforce_adjustments(uuid),public.issue_time_adjustment(uuid,uuid,date,integer,text,text),
  public.decide_time_adjustment(uuid,uuid,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.workforce_adjustments(uuid),
  public.issue_time_adjustment(uuid,uuid,date,integer,text,text),
  public.decide_time_adjustment(uuid,uuid,boolean,text) to authenticated;

-- Membership and role changes already hold the accounting tenant barrier.
-- A system return releases the day even if nobody can act in the new chain.
-- Removing one Manager leaves any other active Manager free to decide.
create function app.workforce_return_stale() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  org uuid;
  changed uuid;
begin
  if tg_table_name='memberships' then
    org:=old.organization_id;
    changed:=old.user_id;
  else
    select organization_id,user_id into org,changed from public.memberships where id=old.membership_id;
  end if;
  with dismissed as (
    insert into app.workforce_time_decision(issue_id,organization_id,approved,reason)
    select a.id,org,false,'reporting_chain_changed'
    from app.workforce_time_state a cross join lateral app.workforce_chain(org,a.user_id) c
    where a.organization_id=org and a.status='pending' and (changed=any(a.reporting_path) or changed=any(c.path))
      and (a.reporting_path is distinct from c.path or not a.issued_by=any(c.supervisors)
        or cardinality(c.managers)=0)
    returning issue_id
  )
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id)
    select org,auth.uid(),'time_adjustment.stale_return','time_adjustment',issue_id::text from dismissed;
  return null;
end $$;
revoke all on function app.workforce_return_stale() from public,anon,authenticated,service_role;
create trigger workforce_return_on_transfer after update of status,reports_to on public.memberships
  for each row when (old.status is distinct from new.status or old.reports_to is distinct from new.reports_to)
  execute function app.workforce_return_stale();
create trigger workforce_return_on_role_loss after delete or update on public.membership_roles
  for each row execute function app.workforce_return_stale();

-- Private bridge. A signed number of minutes is not enough evidence to
-- determine holiday/night/OT premiums. An independent payroll operator
-- attests exactly which intervals are added or removed from this workday.
-- Reuse the canonical punch replay, anchored calendar and exact segmenter.
-- No privileges on these objects are granted to any API role.
create table app.workforce_time_review (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  period_start date not null,
  user_id uuid not null,
  work_date date not null,
  issue_ids uuid[] not null check (cardinality(issue_ids)>0),
  event_ids uuid[] not null,
  delta_minutes integer not null,
  changed_intervals tstzmultirange not null,
  pay_lines jsonb,
  evidence_reference text not null check(length(btrim(evidence_reference)) between 8 and 250),
  reviewed_by uuid not null check (reviewed_by<>user_id),
  reviewed_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id,period_start,user_id,work_date) references app.accounting_roster_day,
  foreign key (organization_id,reviewed_by) references public.memberships(organization_id,user_id)
);
create index workforce_reviews on app.workforce_time_review(organization_id,user_id,work_date);
alter table app.workforce_time_review enable row level security;
revoke all on app.workforce_time_review from public,anon,authenticated,service_role;
create trigger workforce_time_review_immutable before update or delete on app.workforce_time_review
  for each row execute function app.forbid_mutation();
create trigger workforce_time_review_barrier before insert on app.workforce_time_review
  for each row execute function app.accounting_write_barrier();

-- Keep the original implementation private. No adjustment means identical
-- canonical JSON, including the pre-existing legacy hours-only path.
alter function app.accounting_reconcile(uuid,date,uuid) rename to workforce_punch_reconciliation;

create function app.workforce_adjusted_lines(p_day app.ph_workday_evidence,p_original jsonb,
  p_delta integer,p_change tstzmultirange)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  original tstzmultirange;
  adjusted tstzmultirange;
  lines jsonb;
begin
  if exists(select 1 from unnest(p_change) r where lower_inf(r) or upper_inf(r)
       or not isfinite(lower(r)) or not isfinite(upper(r)) or not lower_inc(r) or upper_inc(r))
     or (select coalesce(sum(extract(epoch from upper(r)-lower(r))),0) from unnest(p_change) r)
         <>abs(p_delta)*60 then
    raise exception 'intervals must account for the exact change' using errcode='22023';
  end if;
  select coalesce(range_agg(tstzrange((l->>'start')::timestamptz,(l->>'end')::timestamptz,'[)')),'{}')
    into original from jsonb_array_elements(p_original) l where (l->>'workday')::date=p_day.work_date;
  if (p_delta>0 and original && p_change) or (p_delta<0 and not original @> p_change) then
    raise exception 'intervals conflict with actual work' using errcode='22023';
  end if;
  adjusted:=case when p_delta<0 then original-p_change else original+p_change end;
  with segments as (
    select s.*,case s.day_kind
      when 'ordinary' then 'REG' when 'rest' then 'RD' when 'special' then 'SH'
      when 'special_rest' then 'SH_RD' when 'regular_holiday' then 'RH'
      when 'regular_holiday_rest' then 'RH_RD' when 'double_regular' then 'DH'
      when 'double_regular_rest' then 'DH_RD' end
      ||case when s.overtime then '_OT' else '' end
      ||case when s.night_shift then '_ND' else '' end code
    from app.ph_segment_workday(p_day.anchor_at,array(select unnest(adjusted)),p_day.calendar_classes) s
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'date',local_day,'workday',p_day.work_date,'code',code,'start',start_at,'end',end_at,
    'seconds',worked_seconds,'multiplier',app.ph_premium_factor(day_kind,overtime,night_shift)
  ) order by start_at),'[]') into lines from segments;
  return lines;
end $$;
revoke all on function app.workforce_punch_reconciliation(uuid,date,uuid),
  app.workforce_adjusted_lines(app.ph_workday_evidence,jsonb,integer,tstzmultirange)
  from public,anon,authenticated,service_role;

-- p_change is the exact net addition/removal in [start,end) intervals.
-- For the legacy, unclassified hours-only path it must be the empty set.
create function app.workforce_reconcile_day(p_org uuid,p_user uuid,p_day date,
  p_change tstzmultirange,p_reference text)
returns uuid language plpgsql set search_path = '' set timezone = 'UTC' as $$
declare
  actor uuid:=auth.uid();
  monday date;
  raw jsonb;
  v_issues uuid[];
  v_events uuid[];
  delta integer;
  worked integer;
  conflicted boolean;
  day_evidence app.ph_workday_evidence;
  classified jsonb;
  prior app.workforce_time_review;
  review_id uuid;
  sheet public.timesheets;
begin
  perform app.accounting_tenant_lock(p_org);
  if actor is null or actor=p_user or not app.workforce_payroll(p_org)
     or not app.has_permission(p_org,'payroll.prepare') or not app.has_permission(p_org,'timesheet.adjust') then
    raise exception 'independent payroll review required' using errcode='42501';
  end if;
  if p_day is null or not isfinite(p_day) or p_change is null or p_reference is null
    or length(btrim(p_reference)) not between 8 and 250 then
    raise exception 'invalid review evidence' using errcode='22023';
  end if;
  monday:=p_day-(extract(isodow from p_day)::integer-1);
  if app.workforce_locked(p_org,p_user,monday) then
    raise exception 'time period locked' using errcode='P0001';
  end if;
  select array_agg(a.id order by a.id),sum(a.delta_minutes),bool_or(actor in (a.issued_by,a.decided_by))
  into v_issues,delta,conflicted from app.workforce_time_state a
  where a.organization_id=p_org and a.user_id=p_user and a.work_date=p_day and a.status='approved';
  if conflicted then raise exception 'independent payroll review required' using errcode='42501'; end if;
  if v_issues is null or exists(select 1 from app.workforce_time_state where organization_id=p_org
      and user_id=p_user and work_date=p_day and status='pending') then
    raise exception 'resolved adjustments required' using errcode='P0001';
  end if;
  raw:=app.workforce_punch_reconciliation(p_org,monday,p_user);
  select (d->>'worked')::integer into worked from jsonb_array_elements(raw->'days') d
    where (d->>'date')::date=p_day;
  if worked is null or worked+delta not between 0 and 1440 then
    raise exception 'invalid adjusted roster day' using errcode='P0001';
  end if;
  v_events:=array(select (e->>'id')::uuid from jsonb_array_elements(raw->'events') e);
  select * into prior from app.workforce_time_review r
    where r.organization_id=p_org and r.user_id=p_user and r.work_date=p_day
      and r.issue_ids=v_issues and r.event_ids=v_events;
  if found then
    if (prior.changed_intervals,prior.evidence_reference,prior.reviewed_by)
      is distinct from (p_change,btrim(p_reference),actor) then
      raise exception 'review conflict' using errcode='23505';
    end if;
    return prior.id;
  end if;
  if raw ? 'payLines' then
    select * into strict day_evidence from app.ph_workday_evidence where organization_id=p_org
      and period_start=monday and user_id=p_user and work_date=p_day;
    classified:=app.workforce_adjusted_lines(day_evidence,raw->'payLines',delta,p_change);
  elsif p_change<>'{}'::tstzmultirange then
    raise exception 'classified workday required for intervals' using errcode='22023';
  end if;
  insert into app.workforce_time_review(organization_id,period_start,user_id,work_date,issue_ids,event_ids,
    delta_minutes,changed_intervals,pay_lines,evidence_reference,reviewed_by)
  values(p_org,monday,p_user,p_day,v_issues,v_events,delta,p_change,classified,btrim(p_reference),actor)
  returning id into review_id;

  -- Never carry forward a stale approval. Preserve original submitted totals,
  -- punches and approval history. The normal submission and approval gates
  -- must run again. No change to a locked sheet or to any payroll snapshot.
  select * into sheet from public.timesheets where organization_id=p_org and user_id=p_user
    and period_start=monday and status in ('submitted','approved') for update;
  if found then
    update public.approval_steps s set status='skipped' from public.approval_requests r
    where s.request_id=r.id and s.status in ('pending','waiting') and r.organization_id=p_org
      and r.requester_id=p_user and r.kind='timesheet' and r.status='pending'
      and (r.payload->>'periodStart')::date=monday;
    update public.approval_requests set status='cancelled',decided_at=clock_timestamp()
    where organization_id=p_org and requester_id=p_user and kind='timesheet' and status='pending'
      and (payload->>'periodStart')::date=monday;
    update public.timesheets set status='returned',decided_at=clock_timestamp()
      where id=sheet.id and status in ('submitted','approved');
  end if;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
  values(p_org,actor,'time_adjustment.reconciled','time_review',review_id::text,
    jsonb_build_object('returnedSheet',sheet.id,'priorStatus',sheet.status,'priorVersion',sheet.version));
  return review_id;
end $$;
revoke all on function app.workforce_reconcile_day(uuid,uuid,date,tstzmultirange,text)
  from public,anon,authenticated,service_role;

-- The existing private submit, departed review and lock functions all call
-- this entry point under the same tenant transaction lock. Bind the review
-- to every immutable punch and every accepted issue, including zero-net sets.
create function app.accounting_reconcile(p_org uuid,p_period date,p_user uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  r jsonb;
  change record;
  reviewed app.workforce_time_review;
  roster app.accounting_roster_day;
  events uuid[];
  day_index integer;
  minutes integer;
  ot integer;
  approved integer;
  summaries jsonb:='[]';
  lines jsonb;
  seconds numeric;
  ot_seconds numeric;
begin
  if exists(select 1 from app.workforce_time_state where organization_id=p_org and user_id=p_user
      and work_date between p_period and p_period+6 and status='pending') then
    raise exception 'pending time adjustment' using errcode='P0001';
  end if;
  r:=app.workforce_punch_reconciliation(p_org,p_period,p_user);
  for change in
    select work_date,array_agg(id order by id) ids,sum(delta_minutes)::integer delta
    from app.workforce_time_state where organization_id=p_org and user_id=p_user
      and work_date between p_period and p_period+6 and status='approved'
    group by work_date order by work_date
  loop
    if events is null then events:=array(select (e->>'id')::uuid from jsonb_array_elements(r->'events') e); end if;
    select * into reviewed from app.workforce_time_review v where v.organization_id=p_org
      and v.user_id=p_user and v.period_start=p_period and v.work_date=change.work_date
      and v.issue_ids=change.ids and v.delta_minutes=change.delta and v.event_ids=events;
    if not found or (r ? 'payLines')<>(reviewed.pay_lines is not null) then
      raise exception 'unreconciled time adjustment' using errcode='P0001';
    end if;
    select * into strict roster from app.accounting_roster_day where organization_id=p_org and user_id=p_user
      and period_start=p_period and work_date=change.work_date;
    select ord-1,(d->>'worked')::integer+change.delta into strict day_index,minutes
      from jsonb_array_elements(r->'days') with ordinality t(d,ord) where (d->>'date')::date=change.work_date;
    if minutes not between 0 and 1440 then raise exception 'invalid adjusted minutes' using errcode='P0001'; end if;
    ot:=greatest(0,minutes-roster.regular_minutes);
    if ot<roster.minimum_ot_minutes then ot:=0; end if;
    select least(ot,coalesce(sum((payload->>'minutes')::integer),0)) into approved
      from public.approval_requests where organization_id=p_org and requester_id=p_user
      and kind='overtime' and status='approved' and (payload->>'date')::date=change.work_date;
    r:=jsonb_set(r,array['days',day_index::text],(r->'days'->day_index)||jsonb_build_object(
      'worked',minutes,'regular',least(minutes,roster.regular_minutes),'overtime',ot,
      'approvedOvertime',approved,'unapprovedOvertime',ot-approved,
      'excess',greatest(0,minutes-roster.regular_minutes-ot)));
    summaries:=summaries||jsonb_build_array(jsonb_build_object('date',change.work_date,
      'issueIds',change.ids,'deltaMinutes',change.delta,'reviewId',reviewed.id));
    if reviewed.pay_lines is not null then
      select coalesce(jsonb_agg(l order by (l->>'start')::timestamptz),'[]') into lines
      from (
        select l from jsonb_array_elements(r->'payLines') l where (l->>'workday')::date<>change.work_date
        union all select l from jsonb_array_elements(reviewed.pay_lines) l
      ) effective;
      r:=jsonb_set(r,'{payLines}',lines);
    end if;
  end loop;
  if summaries='[]' then return r; end if;
  select r||jsonb_build_object('timeAdjustments',summaries,
    'worked',sum((d->>'worked')::integer),'overtime',sum((d->>'overtime')::integer),
    'approvedOvertime',sum((d->>'approvedOvertime')::integer),
    'unapprovedOvertime',sum((d->>'unapprovedOvertime')::integer))
  into r from jsonb_array_elements(r->'days') d;
  if r ? 'payLines' then
    select coalesce(sum((l->>'seconds')::numeric),0),
      coalesce(sum((l->>'seconds')::numeric) filter(where l->>'code' ~ '_OT(_|$)'),0)
    into seconds,ot_seconds from jsonb_array_elements(r->'payLines') l;
    r:=r||jsonb_build_object('workedSeconds',seconds,'overtimeSeconds',ot_seconds,
      'exactOvertimeReviewSeconds',greatest(0,ot_seconds-(r->>'approvedOvertime')::numeric*60));
  end if;
  return r;
end $$;
revoke all on function app.accounting_reconcile(uuid,date,uuid) from public,anon,authenticated,service_role;

-- accounting_lock walks the sealed roster. Check the entire tenant-week at
-- its final write so even a non-rostered worker cannot be silently omitted.
create function app.workforce_guard_lock() returns trigger language plpgsql set search_path = '' as $$
begin
  if exists(
    select 1 from app.workforce_time_state a
    where a.organization_id=new.organization_id and a.work_date between new.period_start and new.period_start+6
      and (a.status='pending' or (a.status='approved' and not exists(
        select 1 from app.accounting_locked_snapshot s where s.organization_id=a.organization_id
          and s.period_start=new.period_start and s.user_id=a.user_id
          and s.reconciliation->'timeAdjustments' @> jsonb_build_array(jsonb_build_object('issueIds',array[a.id]))
      )))
  ) then raise exception 'unresolved workforce time' using errcode='P0001'; end if;
  return new;
end $$;
revoke all on function app.workforce_guard_lock() from public,anon,authenticated,service_role;
create trigger workforce_guard_lock before insert on public.payroll_periods
  for each row execute function app.workforce_guard_lock();
