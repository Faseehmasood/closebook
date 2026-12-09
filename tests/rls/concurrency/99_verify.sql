-- Final verification, run AFTER both sessions of a scenario finished (as postgres / supabase_admin):
--
--   psql "<LOCAL DISPOSABLE connection string>" -f tests/rls/concurrency/99_verify.sql
--
-- Every row in the first result must show cap_respected = true. The second result must show
-- deadlocks_since_setup = 0. Then compare the outcomes with the pass/fail table in README.md.
RESET ROLE;

\echo '--- 1. per-fund invariant: live closed money <= hard cap'
SELECT f.name,
       f.hard_cap_cents,
       COALESCE(SUM(c.amount_cents) FILTER (WHERE c.voided_at IS NULL), 0) AS closed_total_cents,
       (f.hard_cap_cents IS NULL
        OR COALESCE(SUM(c.amount_cents) FILTER (WHERE c.voided_at IS NULL), 0) <= f.hard_cap_cents) AS cap_respected,
       count(c.id) FILTER (WHERE c.voided_at IS NULL) AS live_commitments
FROM public.funds f
LEFT JOIN public.deal_commitments c ON c.fund_id = f.id AND c.organization_id = f.organization_id
WHERE f.organization_id = '22222222-2222-4222-8222-2222222222c1'
GROUP BY f.id, f.name, f.hard_cap_cents
ORDER BY f.name;

\echo '--- 2. money moved consistently: open + closed per deal equals the 30M indication'
SELECT d.id AS deal_id, d.stage, d.open_amount_cents,
       COALESCE(SUM(c.amount_cents) FILTER (WHERE c.voided_at IS NULL), 0) AS closed_cents,
       COALESCE(d.open_amount_cents, 0)
         + COALESCE(SUM(c.amount_cents) FILTER (WHERE c.voided_at IS NULL), 0) AS open_plus_closed_cents,
       (COALESCE(d.open_amount_cents, 0)
         + COALESCE(SUM(c.amount_cents) FILTER (WHERE c.voided_at IS NULL), 0) = 3000000000) AS consistent
FROM public.deals d
LEFT JOIN public.deal_commitments c ON c.deal_id = d.id AND c.organization_id = d.organization_id
WHERE d.organization_id = '22222222-2222-4222-8222-2222222222c1'
GROUP BY d.id, d.stage, d.open_amount_cents
ORDER BY d.id;

\echo '--- 3. event / audit rows written for each accepted close (one event per commitment)'
SELECT (SELECT count(*) FROM public.deal_commitments WHERE organization_id = '22222222-2222-4222-8222-2222222222c1') AS commitments,
       (SELECT count(*) FROM public.deal_stage_events
          WHERE organization_id = '22222222-2222-4222-8222-2222222222c1' AND event_type = 'close_recorded') AS close_events;

\echo '--- 4. deadlocks since setup (must be 0)'
SELECT d.deadlocks - b.deadlocks AS deadlocks_since_setup
FROM pg_stat_database d, qa_concurrency.baseline b
WHERE d.datname = current_database();
