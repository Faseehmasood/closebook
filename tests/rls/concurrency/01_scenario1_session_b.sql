-- Scenario 1, SESSION B: close D2 (30M) on the SAME fund while session A holds its transaction.
--
--   psql "<LOCAL DISPOSABLE connection string>" -f tests/rls/concurrency/01_scenario1_session_b.sql
--
-- A (30M) + B (30M) = 60M > 50M cap. B must BLOCK on the Fund I row lock until A commits
-- (b_finished is roughly when A committed), then fail with
--   ERROR:  P0001: HARD_CAP_EXCEEDED: This close would exceed the fund hard cap
-- and NOT with 40P01 (deadlock) or 40001 (serialization failure).
-- If you start B first and A second the roles swap: the later one must fail.
\set ON_ERROR_STOP off
\set VERBOSITY verbose
\set SHOW_CONTEXT never

\echo '--- B: begin'
BEGIN;
\ir _impersonate_owner.sql
SELECT clock_timestamp() AS b_started;
SELECT (public.record_deal_close(
  '22222222-2222-4222-8222-2222222222c1',
  '55555555-5555-4555-8555-0000000000d2',
  1,
  3000000000,
  1::smallint,
  '2026-12-09',
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000000b1'
))->'deal'->>'stage' AS b_deal_stage_after_close;
-- Reached only if the close was ACCEPTED (that would be a FAIL together with A succeeding).
COMMIT;
SELECT clock_timestamp() AS b_finished;
