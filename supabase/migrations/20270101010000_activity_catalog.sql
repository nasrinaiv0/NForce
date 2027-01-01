-- Pending. Stable activity codes, historical label lookup and separately
-- authorized time-review settings. Does not change an accounting policy.
create function app.valid_work_thresholds(t jsonb) returns boolean language plpgsql immutable set search_path='' as $$
declare k text;
begin
  if jsonb_typeof(t) is distinct from 'object' then return false; end if;
  if t-array['nightStart','nightEnd','minimumOT','regular']<>'{}' then return false; end if;
  foreach k in array array['nightStart','nightEnd','minimumOT','regular'] loop
    if jsonb_typeof(t->k) is distinct from 'number' or t->>k !~ '^[0-9]{1,4}$' then return false; end if;
  end loop;
  return (t->>'regular')::int between 1 and 960 and (t->>'minimumOT')::int between 0 and 960
    and (t->>'regular')::int+(t->>'minimumOT')::int<=1440
    and (t->>'nightStart')::int<1440 and (t->>'nightEnd')::int<1440 and t->>'nightStart'<>t->>'nightEnd';
end $$;

create or replace function app.valid_hour_rule(candidate jsonb)
returns boolean immutable language plpgsql set search_path='' as $$
declare
  defaults jsonb:=app.default_hour_rule()->'enabled';
  names jsonb:=coalesce(candidate->'labels','{}');
  reserved constant jsonb:='{"work":["regular work","trabajo habitual","regular na trabaho"],"break":["break","descanso","pahinga"],"lunch":["lunch","almuerzo","tanghalian"],"special_project":["special project","proyecto especial","espesyal na proyekto"],"coaching":["coaching","orientación"],"meeting":["meeting","reunión","pulong"],"training":["training","capacitación","pagsasanay"],"admin":["admin work","administración","administrasyon"],"system_issue":["system issue","fallo de sistema","problema sa sistema"]}';
  tags jsonb;
  id text;
  title text;
begin
  if jsonb_typeof(candidate) is distinct from 'object' or jsonb_typeof(names)<>'object'
    or candidate->'deduction' is distinct from '"late_undertime"'::jsonb then return false; end if;
  if not app.valid_work_thresholds(candidate-array['unpaid','enabled','deduction','labels']) then return false; end if;
  for id,title in select * from jsonb_each_text(names) loop
    if id='work' or (not defaults?id and id !~ '^custom_(0[1-9]|1[0-9]|2[0-4])$')
      or jsonb_typeof(names->id)<>'string' or char_length(title) not between 1 and 40
      or title<>normalize(title,NFC) or title<>btrim(title) or title like '%  %' or title !~ '^[[:alnum:]][[:alnum:] .&''’()/-]*$'
      or exists(select from jsonb_each(reserved) r where r.key<>id and r.value?lower(title))
    then return false; end if;
  end loop;
  if (select count(*)<>count(distinct lower(value)) from jsonb_each_text(names)) then return false; end if;
  foreach tags in array array[candidate->'unpaid',candidate->'enabled'] loop
    if jsonb_typeof(tags) is distinct from 'array' then return false; end if;
    if jsonb_array_length(tags)>33 or jsonb_array_length(tags)<>(select count(distinct value) from jsonb_array_elements(tags))
      or exists(select from jsonb_array_elements(tags) where jsonb_typeof(value)<>'string')
      or exists(select from jsonb_array_elements_text(tags) x where not (defaults?x or names?x)) then return false; end if;
  end loop;
  return candidate->'enabled'?'work' and not candidate->'unpaid'?'work';
end $$;

alter table app.activity_mark drop constraint activity_mark_tag_check;
alter table app.activity_mark add constraint activity_mark_tag_check
  check((app.default_hour_rule()->'enabled')?tag or tag ~ '^custom_(0[1-9]|1[0-9]|2[0-4])$');

create function app.save_time_review_policy(tenant uuid,expected integer,payload jsonb,thresholds boolean)
returns jsonb language plpgsql set search_path='' as $$
declare
  previous jsonb;
  candidate jsonb;
  next_day date;
begin
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(tenant);
  if not app.has_permission(tenant,'admin.settings') then raise exception 'forbidden' using errcode='42501'; end if;
  if expected is distinct from coalesce((select max(version) from app.hour_rules where org=tenant),0) then
    raise exception 'Refresh organization settings' using errcode='40001';
  end if;
  previous:=app.hour_rule(tenant);
  if thresholds then
    if app.valid_work_thresholds(payload) is not true then raise exception 'Invalid thresholds' using errcode='22023'; end if;
    candidate:=previous||payload;
  else
    candidate:=payload;
    -- A pasted decomposed accent and the corresponding composed letter
    -- identify the same name. Keep non-string values invalid.
    if jsonb_typeof(candidate->'labels')='object' then
      candidate:=jsonb_set(candidate,'{labels}',(
        select coalesce(jsonb_object_agg(k,case when jsonb_typeof(v)='string'
          then to_jsonb(normalize(v#>>'{}',NFC)) else v end),'{}')
        from jsonb_each(candidate->'labels') n(k,v)
      ));
    end if;
    if app.valid_hour_rule(candidate) is not true
       or candidate-array['enabled','unpaid','labels'] is distinct from previous-array['enabled','unpaid','labels']
       or exists(select from jsonb_object_keys(previous->'labels') k where k like 'custom_%'
           and not coalesce((candidate->'labels')?k,false))
    then raise exception 'Invalid activity policy' using errcode='22023'; end if;
  end if;
  select (clock_timestamp() at time zone time_zone)::date+1 into next_day from public.organizations where id=tenant;
  insert into app.hour_rules(org,version,rule,effective,author) values(tenant,expected+1,candidate,next_day,auth.uid());
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),case when thresholds then 'time.thresholds_updated' else 'time.policy_updated' end,
      'organizations',tenant,jsonb_build_object('version',expected+1,'scheduleEffective',next_day));
  return public.hours_settings(tenant);
end $$;

create or replace function public.save_hours_settings(p_organization_id uuid,p_version integer,p_rule jsonb)
returns jsonb language sql security definer set search_path='' as $$
 select app.save_time_review_policy(p_organization_id,p_version,p_rule,false)
$$;
create function public.save_work_thresholds(p_organization_id uuid,p_version integer,p_thresholds jsonb)
returns jsonb language sql security definer set search_path='' as $$
 select app.save_time_review_policy(p_organization_id,p_version,p_thresholds,true)
$$;
revoke all on function app.valid_work_thresholds(jsonb),app.save_time_review_policy(uuid,integer,jsonb,boolean),
  public.save_work_thresholds(uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_work_thresholds(uuid,integer,jsonb) to authenticated;

-- The mark may have a newer version than the shift plan. Resolve names using
-- the exact version shown to the employee, including across a midnight boundary.
create or replace function public.clock_activities(p_organization_id uuid) returns jsonb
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
     select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('at',h.stamp,'tag',h.activity,'paid',h.paid,
         'label',r.rule->'labels'->>h.activity)) order by stamp),'[]') into items
      from app.activity_log(tenant,employee,c.id,statement_timestamp()) h
      left join app.activity_mark m on m.organization_id=tenant and m.user_id=employee and m.clock_in=c.id
        and m.happened_at=h.stamp and m.tag=h.activity
      left join app.hour_rules r on r.org=tenant and r.version=m.version;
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

create or replace function app.hour_tags(tenant uuid,employee uuid,d date,zone text,cutoff timestamptz)
returns jsonb language sql stable set search_path='' set timezone='UTC' as $$
 with tags as (
   select h.activity,h.paid,r.rule->'labels'->>h.activity label,h.stamp a,lead(h.stamp,1,c.finished) over (partition by c.clock_in order by h.stamp) b
   from app.hour_sessions(tenant,employee,d,zone,cutoff) c
   cross join lateral app.activity_log(tenant,employee,c.clock_in,c.finished) h
   left join app.activity_mark m on m.organization_id=tenant and m.user_id=employee
     and m.clock_in=c.clock_in and m.happened_at=h.stamp and m.tag=h.activity
   left join app.hour_rules r on r.org=tenant and r.version=m.version
 )
 select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('start',a,'end',b,'tag',activity,'paid',paid,'label',label)) order by a),'[]')
 from tags where activity<>'work' and b>a
$$;

create or replace function public.working_hours_people(p_organization_id uuid,p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare tenant uuid:=p_organization_id;
begin
 if auth.uid() is null or auth.uid() is distinct from p_actor or not app.is_member(tenant)
   then raise exception 'forbidden' using errcode='42501'; end if;
 return case when app.hour_rule(tenant)?'labels' then jsonb_build_object('labels',app.hour_rule(tenant)->'labels') else '{}'::jsonb end ||
    jsonb_build_object('organizationId',tenant,'viewerId',p_actor,'people',(
   select coalesce(jsonb_agg(jsonb_build_object(
     'userId',s.user_id,'name',coalesce(p.display_name,'Member'),'department',d.name,'team',team.name,
     'managers',array(
       select coalesce(boss.display_name,'Member') from unnest(s.path) with ordinality path(id,n)
       join public.profiles boss on boss.id=path.id
       where path.n>1 and (s.depth<0 or path.n<=s.depth+1) order by path.n
     )
   ) order by p.display_name,s.user_id),'[]'::jsonb)
   from app.workforce_scope(tenant) s
   join public.memberships m on m.organization_id=tenant and m.user_id=s.user_id and m.status='active'
   left join public.profiles p on p.id=s.user_id
   left join public.departments d on d.id=m.department_id and d.organization_id=tenant
   left join lateral (
     select t.name from public.team_members a join public.teams t on t.organization_id=tenant and t.id=a.team_id
     where a.organization_id=tenant and a.membership_id=m.id order by t.id limit 1
   ) team on true
   where s.user_id<>p_actor and app.has_permission(tenant,'timesheet.view',s.user_id)
 ));
end $$;
