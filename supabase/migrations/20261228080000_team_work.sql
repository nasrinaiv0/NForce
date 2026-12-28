-- Moving an open assignment requires current authority over both employees,
-- the original author, the expected assignee, and a single active organization.
create function public.reassign_work_item(p_organization_id uuid,p_id uuid,p_from uuid,p_to uuid)
returns public.work_items language plpgsql security definer set search_path='' as $$
declare
  item public.work_items;
begin
  if not app.is_member(p_organization_id) then raise exception 'forbidden' using errcode='42501'; end if;
  perform app.accounting_tenant_lock(p_organization_id);
  select * into item from public.work_items where id=p_id and organization_id=p_organization_id and created_by=auth.uid()
    and assignee_id=p_from and status<>'done' for update;
  if not found or p_from=p_to or exists(
    select from unnest(array[p_from,p_to]) person
    where person is null or person=auth.uid()
      or not app.has_permission(p_organization_id,'work.assign',person)
      or not exists(select from app.workforce_chain(p_organization_id,person) c where auth.uid()=any(c.path))
  ) then raise exception 'forbidden' using errcode='42501'; end if;
  update public.work_items set assignee_id=p_to,updated_at=now() where id=p_id returning * into item;
  insert into public.audit_events(organization_id,actor_id,action,entity,entity_id,data)
    values(p_organization_id,auth.uid(),'task.reassigned','work_item',p_id::text,jsonb_build_object('from',p_from,'to',p_to));
  return item;
end $$;
revoke all on function public.reassign_work_item(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.reassign_work_item(uuid,uuid,uuid,uuid) to authenticated;
