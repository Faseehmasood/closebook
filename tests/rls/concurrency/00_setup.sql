-- =============================================================================
-- Closebook Cycle 4 concurrency runbook: fixtures (re-runnable)
-- =============================================================================
-- Run ONLY against a DISPOSABLE local PostgreSQL / local Supabase database that already has
-- ALL migrations applied. NEVER run against a hosted project.
--
--   psql "<LOCAL DISPOSABLE connection string>" -v ON_ERROR_STOP=1 -v confirm_disposable=yes \
--        -f tests/rls/concurrency/00_setup.sql
--
-- Must run as the migration owner / superuser (postgres or supabase_admin) WITHOUT a JWT
-- (a "trusted seed session"). All entities are fictitious.
--
-- Money is in cents: 1M = 100000000.
--   Fund I  (scenario 1): target 40M, hard cap 50M, deals D1 and D2 each 30M hard_circle.
--   Fund II (scenario 2): target 20M, hard cap 50M, deal D3 30M hard_circle.
-- Fixture deals are inserted directly in `hard_circle` with row_version 1. They carry no
-- `created` stage event (irrelevant here). Closed money is NEVER inserted directly: the
-- commitments guard rejects it; closes in this runbook go through public.record_deal_close.
-- =============================================================================

-- The value must be exactly 'yes'; merely defining the variable (for example =no) is refused.
\set ok false
\if :{?confirm_disposable}
  SELECT (:'confirm_disposable' = 'yes') AS ok \gset
\endif
\if :ok
\else
  \echo 'REFUSING TO RUN: pass -v confirm_disposable=yes and make sure this is a DISPOSABLE LOCAL database.'
  \quit
\endif

\set ON_ERROR_STOP on

-- Trusted-session sanity check: the seed guards only relax for postgres / supabase_admin.
DO $$
BEGIN
  IF session_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Run this setup as postgres or supabase_admin (current session_user = %)', session_user;
  END IF;
END
$$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '', false);

-- Clean slate: the organization cascade removes every dependent row (including pipeline data).
DELETE FROM public.organizations WHERE id = '22222222-2222-4222-8222-2222222222c1';

INSERT INTO auth.users (id, email, aud, role, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES (
  '99999999-9999-4999-8999-9999999999c1',
  'ingrid.valdes@halcyonridge.example',
  'authenticated',
  'authenticated',
  now(),
  '{}'::jsonb,
  '{"full_name": "Ingrid Valdes"}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
VALUES (
  '22222222-2222-4222-8222-2222222222c1',
  'Halcyon Ridge Capital',
  'halcyon-ridge-capital',
  'USD',
  false,
  '99999999-9999-4999-8999-9999999999c1'
);

INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
VALUES (
  '22222222-2222-4222-8222-2222222222c1',
  '99999999-9999-4999-8999-9999999999c1',
  'ingrid.valdes@halcyonridge.example',
  'owner',
  'active',
  'Ingrid Valdes',
  '99999999-9999-4999-8999-9999999999c1'
);

INSERT INTO public.funds (id, organization_id, name, strategy, currency, target_size_cents, hard_cap_cents, status)
VALUES
  ('66666666-6666-4666-8666-0000000000c1', '22222222-2222-4222-8222-2222222222c1',
   'Concurrency Test Fund I', 'buyout', 'USD', 4000000000, 5000000000, 'raising'),
  ('66666666-6666-4666-8666-0000000000c2', '22222222-2222-4222-8222-2222222222c1',
   'Concurrency Test Fund II', 'buyout', 'USD', 2000000000, 5000000000, 'raising');

INSERT INTO public.lp_institutions (id, organization_id, name, institution_type)
VALUES
  ('77777777-7777-4777-8777-0000000000c1', '22222222-2222-4222-8222-2222222222c1', 'Alder Bay Endowment', 'endowment'),
  ('77777777-7777-4777-8777-0000000000c2', '22222222-2222-4222-8222-2222222222c1', 'Birchfield Pension Trust', 'endowment'),
  ('77777777-7777-4777-8777-0000000000c3', '22222222-2222-4222-8222-2222222222c1', 'Cedar Hollow Family Office', 'endowment');

INSERT INTO public.deals (id, organization_id, fund_id, lp_institution_id, stage, open_amount_cents)
VALUES
  ('55555555-5555-4555-8555-0000000000d1', '22222222-2222-4222-8222-2222222222c1',
   '66666666-6666-4666-8666-0000000000c1', '77777777-7777-4777-8777-0000000000c1', 'hard_circle', 3000000000),
  ('55555555-5555-4555-8555-0000000000d2', '22222222-2222-4222-8222-2222222222c1',
   '66666666-6666-4666-8666-0000000000c1', '77777777-7777-4777-8777-0000000000c2', 'hard_circle', 3000000000),
  ('55555555-5555-4555-8555-0000000000d3', '22222222-2222-4222-8222-2222222222c1',
   '66666666-6666-4666-8666-0000000000c2', '77777777-7777-4777-8777-0000000000c3', 'hard_circle', 3000000000);

-- Deadlock baseline (pg_stat_database is cluster-wide per database; compare in 99_verify.sql).
CREATE SCHEMA IF NOT EXISTS qa_concurrency;
DROP TABLE IF EXISTS qa_concurrency.baseline;
CREATE TABLE qa_concurrency.baseline AS
  SELECT now() AS taken_at, d.deadlocks
  FROM pg_stat_database d
  WHERE d.datname = current_database();

\echo 'Setup done. Expected: 3 deals in hard_circle, row_version 1, no commitments.'
SELECT d.id, d.stage, d.open_amount_cents, d.row_version,
       (SELECT count(*) FROM public.deal_commitments c WHERE c.deal_id = d.id) AS commitments
FROM public.deals d
WHERE d.organization_id = '22222222-2222-4222-8222-2222222222c1'
ORDER BY d.id;
