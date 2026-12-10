-- Scenario 2, the CLOSE side: close D3 (30M) on Fund II (cap 50M).
--
--   psql "<LOCAL DISPOSABLE connection string>" -v hold=20 -f tests/rls/concurrency/02_scenario2_close.sql
--
-- Run 2a: start THIS first with hold=20, then 02_scenario2_cap_edit.sql within 20 s.
--   EXPECTED: the close succeeds; the cap edit (to 25M) waits, then fails HARD_CAP_BELOW_CLOSED.
-- Run 2b: re-run 00_setup.sql, start 02_scenario2_cap_edit.sql FIRST with hold=20, then THIS
--   script (use -v hold=0). EXPECTED: the cap edit succeeds (cap 25M); this close waits for the
--   fund row lock, then fails HARD_CAP_EXCEEDED (30M > 25M).
\if :{?hold}
\else
  \set hold 0
\endif
\set ON_ERROR_STOP off
\set VERBOSITY verbose
\set SHOW_CONTEXT never

\echo '--- close: begin'
BEGIN;
\ir _impersonate_owner.sql
SELECT clock_timestamp() AS close_started;
SELECT (public.record_deal_close(
  '22222222-2222-4222-8222-2222222222c1',
  '55555555-5555-4555-8555-0000000000d3',
  1,
  3000000000,
  1::smallint,
  '2026-12-09',
  'cccccccc-cccc-4ccc-8ccc-0000000000c1'
))->'deal'->>'stage' AS close_deal_stage;
SELECT pg_sleep(:hold);
COMMIT;
SELECT clock_timestamp() AS close_finished;
