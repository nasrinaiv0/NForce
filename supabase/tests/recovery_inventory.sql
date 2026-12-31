-- Stable, order-independent comparison for the small synthetic fixtures.
-- Only table names, counts, security flags and digests are written to disk.
\set ON_ERROR_STOP on
set timezone='UTC';
set datestyle='ISO, YMD';
select format('select %L, count(*), encode(sha256(convert_to(coalesce(string_agg(to_jsonb(x)::text, chr(10) order by to_jsonb(x)::text collate "C"),''''),''utf8'')),''hex'') from %I.%I x',
  schemaname||'.'||tablename,schemaname,tablename)
from pg_tables where schemaname in ('auth','app','public') order by schemaname,tablename
\gexec
select 'relation',n.nspname,c.relname,c.relkind,c.relrowsecurity,c.relforcerowsecurity,
 has_table_privilege('authenticated',c.oid,'SELECT'),has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE'),
 has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE')
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('app','auth','public') and c.relkind in ('r','v','m','p') order by 2,3;
select 'policy',schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
 from pg_policies where schemaname in ('app','auth','public') order by 2,3,4;
select 'trigger',n.nspname,c.relname,t.tgname,t.tgenabled
 from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
 where not t.tgisinternal and n.nspname in ('app','auth','public') order by 2,3,4;
select 'function',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),p.prosecdef,
 has_function_privilege('authenticated',p.oid,'execute'),has_function_privilege('anon',p.oid,'execute'),
 has_function_privilege('service_role',p.oid,'execute'),encode(sha256(convert_to(p.prosrc,'utf8')),'hex')
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('app','auth','public') order by 2,3,4;
