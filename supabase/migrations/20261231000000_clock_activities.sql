-- Pending. Store each policy version and the paid flag at the time of the
-- tag. Raw attendance remains the authority for deducted, unpaid intervals.
create function app.default_hour_rule() returns jsonb immutable language sql set search_path='' as $$
 select '{"unpaid":["lunch"],"deduction":"late_undertime","nightStart":1320,"nightEnd":360,
    "minimumOT":30,"regular":480,"enabled":["work","break","lunch","special_project","coaching","meeting","training","admin","system_issue"]}'::jsonb
$$;
create function app.valid_hour_rule(candidate jsonb) returns boolean immutable language plpgsql set search_path='' as $$
declare
  source jsonb:=app.default_hour_rule();
  tags jsonb;
begin
  if jsonb_typeof(candidate) is distinct from 'object' or candidate-array['unpaid','enabled'] is distinct from source-array['unpaid','enabled']
     or not candidate ?& array['enabled','unpaid'] then return false; end if;
  foreach tags in array array[candidate->'unpaid',candidate->'enabled'] loop
    if jsonb_typeof(tags) is distinct from 'array' or not ((source->'enabled') @> tags) or
      jsonb_array_length(tags)<>(select count(distinct value) from jsonb_array_elements(tags)) or
      exists(select from jsonb_array_elements(tags) where jsonb_typeof(value)<>'string') then return false; end if;
  end loop;
  return candidate->'enabled'?'work' and not candidate->'unpaid'?'work';
end $$;
create table app.hour_rules(
  org uuid not null references public.organizations(id),
  version integer not null check(version>0),
  rule jsonb not null check(app.valid_hour_rule(rule)),
  effective date not null,
  author uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key(org,version),foreign key(org,author) references public.memberships(organization_id,user_id)
);
create table app.activity_mark(
  organization_id uuid not null,
  user_id uuid not null,
  clock_in uuid not null references public.attendance_events(id),
  happened_at timestamptz not null,
  tag text not null check((app.default_hour_rule()->'enabled')?tag),
  paid boolean not null,
  version integer not null check(version>=0),
  receipt text not null check(length(btrim(receipt)) between 8 and 128),
  source public.attendance_source not null check(source in ('mobile','web')),
  primary key(organization_id,user_id,receipt),
  unique(organization_id,user_id,clock_in,happened_at),
  foreign key(organization_id,user_id) references public.memberships(organization_id,user_id)
);
alter table app.hour_rules enable row level security;
alter table app.activity_mark enable row level security;
revoke all on app.hour_rules,app.activity_mark from public,anon,authenticated,service_role;
create function app.keep_time_evidence() returns trigger language plpgsql set search_path='' as $$
begin
 raise exception 'Historical time entries are immutable' using errcode='42501';
end $$;
create trigger retain_hour_rules before update or delete on app.hour_rules for each row execute function app.keep_time_evidence();
create trigger retain_activity_tag before update or delete on app.activity_mark for each row execute function app.keep_time_evidence();

create function app.hour_rule(tenant uuid,d date default null) returns jsonb language sql stable set search_path='' as $$
 select coalesce((select rule from app.hour_rules where org=tenant and (d is null or effective<=d) order by version desc limit 1),
    app.default_hour_rule())
$$;
-- The roster keeps the length of a planned meal even when it is paid.
create or replace function app.roster_paid_lunch(tenant uuid,d date) returns boolean
language sql stable set search_path='' as $$
 select not (app.hour_rule(tenant,d)->'unpaid'?'lunch')
$$;

create function public.hours_settings(p_organization_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r app.hour_rules;
begin
  if not app.has_permission(p_organization_id,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  select * into r from app.hour_rules where org=p_organization_id order by version desc limit 1;
  return jsonb_build_object('version',coalesce(r.version,0),'rule',coalesce(r.rule,app.default_hour_rule()),'effective',r.effective);
end $$;
create function public.save_hours_settings(p_organization_id uuid,p_version integer,p_rule jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id;
begin
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(tenant);
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  if p_version is distinct from coalesce((select max(version) from app.hour_rules where org=tenant),0) then
    raise exception 'Refresh organization settings' using errcode='40001';
  end if;
  if app.valid_hour_rule(p_rule) is not true then raise exception 'Invalid activity policy' using errcode='22023'; end if;
  insert into app.hour_rules(org,version,rule,effective,author)
    select tenant,p_version+1,p_rule,(clock_timestamp() at time zone time_zone)::date,auth.uid()
    from public.organizations where id=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'time.policy_updated','organizations',tenant,jsonb_build_object('version',p_version+1));
  return public.hours_settings(tenant);
end $$;

-- Emit actual session transitions. Prior untagged breaks stay unpaid. A new
-- unpaid tag and its break_start are the same transition, never two pauses.
create function app.activity_log(tenant uuid,employee uuid,p_clock_in uuid,until_at timestamptz)
returns table(stamp timestamptz,activity text,paid boolean) language sql stable set search_path='' as $$
  with c as (
    select e.id,e.occurred_at,coalesce((select min(e2.occurred_at) from public.attendance_events e2
       where e2.organization_id=tenant and e2.user_id=employee and e2.type in ('clock_in','clock_out')
         and e2.occurred_at>e.occurred_at and e2.occurred_at<=until_at),until_at) until_stamp
    from public.attendance_events e where e.organization_id=tenant and e.user_id=employee and e.id=p_clock_in and e.type='clock_in'
  ), entries as (
    select occurred_at stamp,'work'::text activity,true paid from c
    union all
    select m.happened_at,m.tag,m.paid from c join app.activity_mark m on m.organization_id=tenant and m.user_id=employee
      and m.clock_in=c.id and m.happened_at<=c.until_stamp
    union all
    select e.occurred_at,case when e.type='break_start' then 'break' else 'work' end,e.type='break_end'
    from c join public.attendance_events e on e.organization_id=tenant and e.user_id=employee
    and e.occurred_at>c.occurred_at and e.occurred_at<=c.until_stamp and e.type in ('break_start','break_end')
    where not exists(select from app.activity_mark a where a.organization_id=tenant and a.user_id=employee and a.clock_in=c.id and a.receipt=e.idempotency_key)
  ) select * from entries order by stamp
$$;

create function public.clock_activities(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
 tenant uuid:=p_organization_id;
 employee uuid:=auth.uid();
 zone text;
 c public.attendance_events;
 items jsonb:='[]';
 is_open boolean:=false;
 work_date date;
 target jsonb;
begin
 if employee is null or not app.has_permission(tenant,'attendance.view',employee) then raise exception 'forbidden' using errcode='42501'; end if;
 select time_zone into zone from public.organizations where id=tenant;
 select * into c from public.attendance_events where organization_id=tenant and user_id=employee and type='clock_in'
   order by occurred_at desc,created_at desc,id desc limit 1;
 if found then
   is_open:=not exists(select from public.attendance_events where organization_id=tenant and user_id=employee
      and type='clock_out' and occurred_at>=c.occurred_at);
   if is_open or (c.occurred_at at time zone zone)::date=(statement_timestamp() at time zone zone)::date then
     select coalesce(jsonb_agg(jsonb_build_object('at',stamp,'tag',activity,'paid',paid) order by stamp),'[]') into items
      from app.activity_log(tenant,employee,c.id,statement_timestamp());
   end if;
 end if;
 -- Follow the work date of a shift still in progress across midnight.
 work_date:=(case when is_open then c.occurred_at else statement_timestamp() end at time zone zone)::date;
 if app.has_permission(tenant,'schedule.view',employee) then
   select jsonb_build_object('date',s.work_date,'minutes',case s.kind
     when 'shift' then s.base_minutes
     when 'partial' then floor(extract(epoch from s.finishes-s.begins)/60)::int else 0 end)
   into target from app.roster_planned_shifts(tenant,employee,work_date,work_date) s;
 end if;
 return jsonb_build_object('userId',employee,'organizationId',tenant,'rule',app.hour_rule(tenant),'schedule',target,
    'version',coalesce((select max(version) from app.hour_rules where org=tenant),0),
    'active',case when is_open then items->-1->'tag' end,'since',case when is_open then items->-1->'at' end,'items',items);
end $$;

create function app.guard_tag_key() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select from app.activity_mark where organization_id=new.organization_id and user_id=new.user_id and receipt=new.idempotency_key)
    then raise exception 'Clock receipt already used' using errcode='23505'; end if;
  return new;
end $$;
create trigger clock_tag_key before insert on public.attendance_events for each row execute function app.guard_tag_key();

create function public.tag_clock_activity(p_organization_id uuid,p_actor uuid,p_activity text,p_key text,
 p_source public.attendance_source,p_clock_in uuid,p_version integer)
returns void language plpgsql security definer set search_path='' as $$
declare
 tenant uuid:=p_organization_id;
 c public.attendance_events;
 earlier app.activity_mark;
 policy jsonb;
 paid_flag boolean;
 last_tag text;
 instant timestamptz;
begin
 if auth.uid() is null or p_actor is distinct from auth.uid() or not app.has_permission(tenant,'attendance.clock',p_actor)
   then raise exception 'forbidden' using errcode='42501'; end if;
 if p_clock_in is null or p_activity is null or coalesce(length(btrim(p_key)),0) not between 8 and 128
   or length(p_key)>128 or p_source is null or p_source not in ('web','mobile') then
   raise exception 'Invalid activity' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(tenant::text||':'||p_actor::text,0));
 perform app.accounting_tenant_lock(tenant);
 if not app.has_permission(tenant,'attendance.clock',p_actor) then raise exception 'forbidden' using errcode='42501'; end if;
 select * into earlier from app.activity_mark where organization_id=tenant and user_id=p_actor and receipt=p_key;
 if found then
    if (earlier.tag,earlier.clock_in) is distinct from (p_activity,p_clock_in)
     then raise exception 'Activity receipt mismatch' using errcode='23505'; end if;
    return;
 end if;
 if exists(select from public.attendance_events where organization_id=tenant and user_id=p_actor and idempotency_key=p_key)
   or exists(select from app.clock_recovery where organization_id=tenant and user_id=p_actor and receipt=p_key)
   then raise exception 'Clock receipt already used' using errcode='23505'; end if;
 select * into c from public.attendance_events where organization_id=tenant and user_id=p_actor and type='clock_in'
   order by occurred_at desc,created_at desc,id desc limit 1;
 if c.id is distinct from p_clock_in then raise exception 'The shift changed' using errcode='22023'; end if;
 -- A receipt already committed before a policy update remains valid.
 -- A new action must agree with the version the employee actually saw.
 if p_version is distinct from coalesce((select max(version) from app.hour_rules where org=tenant),0) then
   raise exception 'policy_changed: Clock activities changed. Review your activity and select it again.' using errcode='40001';
 end if;
 policy:=app.hour_rule(tenant);
 if not (policy->'enabled'?p_activity) then raise exception 'Activity disabled' using errcode='42501'; end if;
 paid_flag:=not (policy->'unpaid'?p_activity);
 instant:=clock_timestamp();
 -- Same legal transition, manifest, sheet and freshness tests as a pause.
 perform app.check_recovery(tenant,p_actor,'break_start',instant);
 select activity into last_tag from app.activity_log(tenant,p_actor,c.id,instant) order by stamp desc limit 1;
 if last_tag=p_activity then raise exception 'Activity already active' using errcode='22023'; end if;
 if not paid_flag then
   insert into public.attendance_events(organization_id,user_id,type,occurred_at,source,idempotency_key)
     values(tenant,p_actor,'break_start',instant,p_source,p_key);
 end if;
 insert into app.activity_mark(organization_id,user_id,clock_in,happened_at,tag,paid,version,receipt,source)
    values(tenant,p_actor,c.id,instant,p_activity,paid_flag,p_version,p_key,p_source);
end $$;
revoke all on function app.default_hour_rule(),app.valid_hour_rule(jsonb),app.keep_time_evidence(),app.hour_rule(uuid,date),
  app.activity_log(uuid,uuid,uuid,timestamptz),app.guard_tag_key() from public,anon,authenticated,service_role;
revoke all on function public.hours_settings(uuid),public.save_hours_settings(uuid,integer,jsonb),public.clock_activities(uuid),
  public.tag_clock_activity(uuid,uuid,text,text,public.attendance_source,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.hours_settings(uuid),public.save_hours_settings(uuid,integer,jsonb),public.clock_activities(uuid),
  public.tag_clock_activity(uuid,uuid,text,text,public.attendance_source,uuid,integer) to authenticated;
