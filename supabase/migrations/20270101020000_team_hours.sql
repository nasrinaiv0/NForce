-- Time-only comparison. Every employee is rechecked by the same authority
-- as the individual sheet. No partial results are returned on scope failure.
create function public.team_working_hours(p_organization_id uuid,p_actor uuid,p_user_ids uuid[],p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare result jsonb:='[]'; subject uuid;
begin
 if auth.uid() is null or auth.uid() is distinct from p_actor or not app.is_member(p_organization_id)
   then raise exception 'Team unavailable' using errcode='42501'; end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
    or p_from<'1900-01-01'::date or p_to>'9998-12-31'::date or p_to<p_from or p_to-p_from>30
    or p_user_ids is null or array_ndims(p_user_ids)<>1 or cardinality(p_user_ids) not between 1 and 12
    or cardinality(p_user_ids)*(p_to-p_from+1)>93
    or (select count(distinct id) from unnest(p_user_ids) id)<>cardinality(p_user_ids) then
   raise exception 'Invalid report page' using errcode='22023';
 end if;
 if p_actor=any(p_user_ids) then raise exception 'Team unavailable' using errcode='42501'; end if;
 perform app.accounting_tenant_lock(p_organization_id);
 foreach subject in array p_user_ids loop
   result:=result||jsonb_build_array(public.working_hours(p_organization_id,subject,p_from,p_to));
 end loop;
 return result;
end $$;
revoke all on function public.team_working_hours(uuid,uuid,uuid[],date,date) from public,anon,authenticated,service_role;
grant execute on function public.team_working_hours(uuid,uuid,uuid[],date,date) to authenticated;
