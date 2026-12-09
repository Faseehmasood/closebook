-- Scenario 1, SESSION A: close D1 (30M) on Fund I (cap 50M), then HOLD the transaction open.
--
--   psql "<LOCAL DISPOSABLE connection string>" -v hold=20 -f tests/rls/concurrency/01_scenario1_session_a.sql
--
-- Start this FIRST, then start 01_scenario1_session_b.sql in a second terminal within `hold`
-- seconds. While A sleeps it holds the Fund I row lock (FOR NO KEY UPDATE) taken by the RPC.
-- EXPECTED: A succeeds (30M closed).
\if :{?hold}
\else
  \set hold 20
\endif
\set ON_ERROR_STOP off
\set VERBOSITY verbose
\set SHOW_CONTEXT never

\echo '--- A: begin'
BEGIN;
\ir _impersonate_owner.sql
SELECT clock_timestamp() AS a_started;
SELECT (public.record_deal_close(
  '22222222-2222-4222-8222-2222222222c1',
  '55555555-5555-4555-8555-0000000000d1',
  1,
  3000000000,
  1::smallint,
  '2026-12-09',
  'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a1'
))->'deal'->>'stage' AS a_deal_stage_after_close;
\echo '--- A: holding the transaction open (start session B now)'
SELECT pg_sleep(:hold);
COMMIT;
SELECT clock_timestamp() AS a_committed;
