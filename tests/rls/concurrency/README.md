# Cycle 4 two-connection concurrency runbook

**Status: NOT RUN.** These scripts were written but never executed. The machine that produced
them had no PostgreSQL server, no `psql`, no Docker and no `pg` driver, and the PGlite test
harness is single-connection, so no concurrency property of the Cycle 4 pipeline has been
proven by a test. Treat every expected result below as a hypothesis from reading the code until
someone fills in the results table at the bottom.

Vitest does not pick these files up (it only includes `tests/**/*.test.ts`); they are `.sql`
and `.md` on purpose.

## Purpose

The close / void / release RPCs, the fund hard-cap edit guard and the commitments hard-cap
trigger rely on row locks (lock order: fund row, then institution row, then deal row). That
design is meant to guarantee, under real concurrency, that live closed money never exceeds the
fund hard cap. This runbook forces two interleavings deterministically with `pg_sleep` inside an
open transaction:

1. Two closes on DIFFERENT deals of the SAME fund that together exceed the cap.
2. A close racing a `hard_cap_cents` edit on the same fund (both orders).

## Prerequisites

- A **DISPOSABLE local** PostgreSQL 15+ or local Supabase (`supabase start`) database with ALL
  migrations from `supabase/migrations/` applied, including `20261209000001_pipeline_commitments.sql`.
  **NEVER a hosted project, a shared database or anything holding real data.**
- `psql` 12 or newer (uses `\if :{?var}`), two terminals, and permission to run as `postgres`
  or `supabase_admin` for the setup/verify scripts. The `authenticated` role must exist
  (it does in local Supabase).
- Replace `<CONN>` below with the connection string of that disposable database.
- The setup script refuses to run without `-v confirm_disposable=yes`.

## Files

| File | Purpose |
| :-- | :-- |
| `00_setup.sql` | Re-runnable fixtures: org *Halcyon Ridge Capital*, owner, Fund I (cap 50M), Fund II (cap 50M, target 20M), three deals at `hard_circle` 30M, deadlock baseline |
| `_impersonate_owner.sql` | Included by the session scripts: `SET LOCAL ROLE authenticated` + `set_config('request.jwt.claims', ...)`, like the PGlite harness |
| `01_scenario1_session_a.sql` / `01_scenario1_session_b.sql` | Scenario 1 sessions |
| `02_scenario2_close.sql` / `02_scenario2_cap_edit.sql` | Scenario 2 sessions |
| `99_verify.sql` | Final invariant queries |

All amounts are cents. 30M = `3000000000`.

## Scenario 1: two closes on one fund (30M + 30M against a 50M cap)

```bash
psql "<CONN>" -v ON_ERROR_STOP=1 -v confirm_disposable=yes -f tests/rls/concurrency/00_setup.sql
# terminal 1 (holds its transaction open for 20 s):
psql "<CONN>" -v hold=20 -f tests/rls/concurrency/01_scenario1_session_a.sql
# terminal 2, started within those 20 s:
psql "<CONN>" -f tests/rls/concurrency/01_scenario1_session_b.sql
# after both finished:
psql "<CONN>" -f tests/rls/concurrency/99_verify.sql
```

Pass criteria (all must hold):

- Exactly one close succeeds (A prints `a_deal_stage_after_close = closed`); the other prints
  `ERROR:  P0001: HARD_CAP_EXCEEDED`.
- B's `b_finished` is roughly when A committed (B waited for the fund lock instead of racing).
- No `40P01` (deadlock detected) and no `40001` in either terminal; `99_verify.sql` check 4
  shows `deadlocks_since_setup = 0` (statistics can lag a few seconds; re-run once).
- `99_verify.sql` check 1: Fund I `closed_total_cents = 3000000000` and `cap_respected = true`.
- Check 2: all three deals `consistent = true`; check 3: `commitments = 1`, `close_events = 1`.

Fail: both closes succeed (closed total 60M), a deadlock, or a hang that does not end when A commits.

## Scenario 2: a close racing a hard-cap edit

Run 2a (close holds the lock; the cap edit arrives second):

```bash
psql "<CONN>" -v ON_ERROR_STOP=1 -v confirm_disposable=yes -f tests/rls/concurrency/00_setup.sql
psql "<CONN>" -v hold=20 -f tests/rls/concurrency/02_scenario2_close.sql        # terminal 1
psql "<CONN>" -v hold=0  -f tests/rls/concurrency/02_scenario2_cap_edit.sql     # terminal 2, within 20 s
psql "<CONN>" -f tests/rls/concurrency/99_verify.sql
```

Expected 2a: close succeeds; the cap edit waits, then `ERROR:  P0001: HARD_CAP_BELOW_CLOSED`;
Fund II ends with cap 50M and 30M closed.

Run 2b (cap edit holds the lock; the close arrives second). Re-run `00_setup.sql` first:

```bash
psql "<CONN>" -v hold=20 -f tests/rls/concurrency/02_scenario2_cap_edit.sql     # terminal 1
psql "<CONN>" -v hold=0  -f tests/rls/concurrency/02_scenario2_close.sql        # terminal 2, within 20 s
psql "<CONN>" -f tests/rls/concurrency/99_verify.sql
```

Expected 2b: cap edit succeeds (`UPDATE 1`); the close waits, then `ERROR:  P0001: HARD_CAP_EXCEEDED`;
Fund II ends with cap 25M and 0 closed.

Pass criteria for both runs: the final state always satisfies `closed_total <= hard_cap`
(`cap_respected = true`), exactly one of the two operations is rejected (never both accepted,
and never both rejected), no `40P01`, `deadlocks_since_setup = 0`, deals `consistent = true`.
Fail: Fund II ends with 30M closed AND cap 25M, or either session deadlocks.

## What this does not cover

Void / release racing a close, institution archive racing `create_deal`, more than two
connections, and PostgreSQL versions other than the one you run. Add scenarios here if those
become release gates.

## Results (fill in; leave as NOT RUN until executed)

| Run | Date | PostgreSQL version | Result | Notes |
| :-- | :-- | :-- | :-- | :-- |
| Scenario 1 | | | NOT RUN | |
| Scenario 2a | | | NOT RUN | |
| Scenario 2b | | | NOT RUN | |
