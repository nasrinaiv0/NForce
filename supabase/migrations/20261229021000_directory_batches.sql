-- The signed-in invitation recipient still has to accept with a verified address.
-- A failing row cancels the whole operation, including changes to approval routing.
create function public.apply_directory_batch(p_organization_id uuid,p_version int,p_batch jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_organization_id; kind text:=p_batch->>'kind'; entry jsonb; changes jsonb:=p_batch->'change';
  uids uuid[]; m public.memberships; n integer:=0;
begin
  perform app.staff_lock(tenant,p_version);
  if not app.has_permission(tenant,'people.manage') then raise exception 'forbidden' using errcode='42501'; end if;
  if octet_length(p_batch::text)>200000 then raise exception 'batch too large' using errcode='22023'; end if;
  if kind='invite' then
    if jsonb_typeof(p_batch->'rows') is distinct from 'array' or jsonb_array_length(p_batch->'rows') not between 1 and 100 then
      raise exception 'invalid selection' using errcode='22023'; end if;
    for entry in select value from jsonb_array_elements(p_batch->'rows') loop
      if jsonb_typeof(entry) is distinct from 'object'
        or entry-array['email','role','managerId','title','departmentId','teamId']<>'{}'
        or jsonb_typeof(entry->'email') is distinct from 'string' or entry->>'role'='owner'
        then raise exception 'invalid invitation' using errcode='22023'; end if;
      perform public.create_employee_invitation(tenant,entry->>'email',entry-'email');
      n:=n+1;
    end loop;
  elsif kind='transfer' then
    if jsonb_typeof(p_batch->'users') is distinct from 'array' or jsonb_array_length(p_batch->'users') not between 1 and 100
      or jsonb_typeof(changes) is distinct from 'object' or changes='{}' or changes-array['managerId','title','placement']<>'{}'
      then raise exception 'invalid selection or change' using errcode='22023'; end if;
    if changes ? 'placement' then
      if jsonb_typeof(changes->'placement')<>'object' or (changes->'placement')-array['departmentId','teamId']<>'{}'
        or not (changes->'placement') ?& array['departmentId','teamId'] then raise exception 'invalid placement' using errcode='22023'; end if;
      changes:=(changes-'placement') || (changes->'placement');
    end if;
    uids:=array(select value::uuid from jsonb_array_elements_text(p_batch->'users'));
    for m in select * from public.memberships where organization_id=tenant and status='active' and user_id=any(uids) order by id for update loop
      perform public.save_employee(tenant,m.id,null,changes);
      n:=n+1;
    end loop;
    if n<>cardinality(uids) then raise exception 'invalid selection' using errcode='42501'; end if;
  else raise exception 'unknown operation' using errcode='22023'; end if;
  update app.staff_config set revision=revision+1 where org=tenant;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(tenant,auth.uid(),'directory.'||kind,'organization',tenant::text,jsonb_build_object('count',n));
  return n;
end $$;
revoke all on function public.apply_directory_batch(uuid,int,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.apply_directory_batch(uuid,int,jsonb) to authenticated;
