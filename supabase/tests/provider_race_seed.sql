\set ON_ERROR_STOP on
begin;
\ir provider_rehearsal_fixture.sql
select pg_temp.grants();
select pg_temp.release();
select pg_temp.month_report();
set local role authenticated;
select pg_temp.prepare(c) is not null from unnest(array['bank','ledger','filing']) c;
select pg_temp.actor(3);
select pg_temp.prepare(c,'approve') is not null from unnest(array['bank','ledger','filing']) c;
commit;
