-- Fictional identities in the socket-only recovery drill.
create function pg_temp.u(i int) returns uuid language sql as $$
 select ('fd6e0000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid
$$;
create function pg_temp.org() returns uuid language sql as $$select pg_temp.u(100)$$;
create function pg_temp.actor(i int) returns void language sql as $$
 select set_config('request.jwt.claim.sub',pg_temp.u(i)::text,true)
$$;
create function pg_temp.expect(ok boolean,label text) returns void language plpgsql as $$
begin
 if ok is distinct from true then raise exception 'FAILED: %',label; end if;
 raise notice 'ok - %',label;
end $$;
create function pg_temp.denied(stmt text,state text,label text) returns void language plpgsql as $$
begin
 begin execute stmt;
 exception when others then
   if sqlstate<>state then raise exception 'FAILED: % (% %)',label,sqlstate,sqlerrm; end if;
   raise notice 'ok - %',label;
   return;
 end;
 raise exception 'FAILED: % (no error)',label;
end $$;
create function pg_temp.audit_row() returns jsonb language sql as $$
 select public.payroll_audits(pg_temp.org(),auth.uid(),'2026-01-12')#>'{rows,0}'
$$;
create function pg_temp.statement() returns jsonb language sql as $$
 select public.payroll_self_detail(pg_temp.org(),'2026-01-12')
$$;
create function pg_temp.finance() returns jsonb language sql as $$
 select public.payroll_reconciliation(pg_temp.org(),auth.uid(),'2026-01-12')
$$;
create function pg_temp.post_week(id uuid) returns jsonb language sql as $$
 select public.confirm_payroll_posting(pg_temp.org(),auth.uid(),id,'post',null,null,'fictional verified week','restore-week-post')
$$;
