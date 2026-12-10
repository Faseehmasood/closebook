-- Scenario 2, the CAP EDIT side: lower Fund II's hard cap from 50M to 25M (target is 20M, so the
-- funds CHECK hard_cap >= target still holds; only the closed-money rule can reject it).
--
--   psql "<LOCAL DISPOSABLE connection string>" -v hold=0 -f tests/rls/concurrency/02_scenario2_cap_edit.sql
--
-- See 02_scenario2_close.sql for the two run orders (2a: close first, 2b: cap edit first).
-- Run 2a EXPECTED here: blocks until the close commits, then
--   ERROR:  P0001: HARD_CAP_BELOW_CLOSED: hard cap cannot be lower than the money already closed
-- Run 2b EXPECTED here: succeeds ("UPDATE 1") and holds the row lock for `hold` seconds.
\if :{?hold}
\else
  \set hold 0
\endif
\set ON_ERROR_STOP off
\set VERBOSITY verbose
\set SHOW_CONTEXT never

\echo '--- cap edit: begin'
BEGIN;
\ir _impersonate_owner.sql
SELECT clock_timestamp() AS cap_edit_started;
UPDATE public.funds
SET hard_cap_cents = 2500000000
WHERE id = '66666666-6666-4666-8666-0000000000c2'
  AND organization_id = '22222222-2222-4222-8222-2222222222c1';
SELECT pg_sleep(:hold);
COMMIT;
SELECT clock_timestamp() AS cap_edit_finished;
