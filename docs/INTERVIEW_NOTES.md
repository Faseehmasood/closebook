# Closebook — Engineering Trade-Offs, Audit Lessons & Interview Log (`docs/INTERVIEW_NOTES.md`)

> **Purpose:** Cumulative, cycle-by-cycle engineering journal capturing real **Option A vs Option B** architectural trade-offs, **`security-qa-reviewer` lessons ("Mistakes Caught & Why They Matter")**, end-to-end flow traces, and **interview Q&As** grounded strictly in Closebook's code.

---

## Cycle 0 — Production Engineering Constitution & Subagent Architecture

- **Core Decisions:** PostgreSQL RLS with `(SELECT auth.uid())` `initPlan` subselects + `BEFORE UPDATE` privilege-escalation triggers over app-only tenant filtering; Human-in-the-Loop `status = 'pending'` AI suggestions over autonomous CRM writes; 5 role-isolated subagents over a single unrestricted agent.

---

## Cycle 1 — Foundation, Supabase SSR Wiring, Vitest & CI

### 1. Key Technical & Tool Trade-Offs (Option A vs Option B)

- **`@supabase/ssr` Cookie Pipeline:** Chose the **3-client `@supabase/ssr` architecture** (`client.ts`, `server.ts`, `middleware.ts` calling `supabase.auth.getUser()`) over component-only cookies or `getSession()`. Server Components cannot set `Set-Cookie` headers once streaming starts, and `getSession()` does not cryptographically re-verify tokens with Supabase Auth—so middleware refreshes tokens first and writes updated cookies to both `request.cookies` and `NextResponse`.
- **Vitest vs Jest:** Chose **Vitest** (`34` tests running in `~1.3s`) over Jest + `ts-jest` for native TypeScript/ESM compatibility, clean `@/*` alias resolution, and readiness for Cycle 2+ live PostgreSQL RLS isolation tests.
- **Layered Ownership vs Feature Colocation:** Chose horizontal trust-boundary folders (`src/lib/{supabase,schemas}`, `src/components`, `src/app`) and mapped `shadcn/ui` `utils` to `@/components/ui/utils` (`src/components/ui/utils.ts`) so `ui-builder` and `db-backend-builder` never share write paths. Deferred `@playwright/test` to Cycle 8 to keep `npm ci` lean and added compile-time `import "server-only"` to `src/lib/supabase/server.ts` and `src/lib/schemas/env.server.ts`.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter

1. **Timezone-less ISO Date-Time Strings (`"2026-03-15T01:30:00"`) & Hydration Drift (`HIGH`):**
   - *Lesson:* In JavaScript, `new Date("2026-09-30")` parses as UTC, whereas `new Date("2026-03-15T01:30:00")` (date-time without `Z` or `±HH:MM`) parses in the **host local timezone**—shifting `"Mar 15, 2026 UTC"` on a UTC server to `"Mar 14, 2026 UTC"` on a `UTC+5` client browser (React Hydration Error #418 + 1-day ledger drift). Fixed by requiring explicit timezone designators whenever time is present (including Postgres `+00` format) and computing UTC epoch ms directly via `setUTCFullYear`/`setUTCHours`.
2. **IEEE-754 Negative Zero (`-0`) Emitting `"-$0"` (`MEDIUM`):**
   - *Lesson:* `Number.isInteger(-0)` and `-0 >= 0` both evaluate to `true` in JS, letting `-0` pass naive Zod `.int().nonnegative()` checks while `Intl.NumberFormat` outputs `"-$0"`. Fixed with `!Object.is(val, -0)` in `centsSchema` and formatter guards.
3. **Permissive Zod `.url()` Schemes & Standard Base64 Secret Variants (`MEDIUM`):**
   - *Lesson:* `z.string().url()` accepts `javascript:` and `data:` schemes; restricting `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_SUPABASE_URL` to `http:`/`https:` blocks protocol-injection XSS, while decoding both Base64 (`+`, `/`) and Base64URL (`-`, `_`) catches non-standard `service_role` JWTs in `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

### 3. Plain-English End-to-End Flow Trace (Cycle 1)
- `Browser GET /` -> `src/middleware.ts` -> `updateSession()` (`src/lib/supabase/middleware.ts`) checks `getPublicEnvStatus()` (Zod-validated via `src/lib/schemas/env.ts`) -> if configured, creates `@supabase/ssr` server client, calls `supabase.auth.getUser()`, syncs any refreshed cookies to `request` & `NextResponse`, and passes through -> `src/app/page.tsx` (RSC) calls `getPublicEnvStatus()` + `formatCompactCurrencyFromCents()` / `formatInstitutionalUtcDate()` (`src/lib/schemas/common.ts`) -> streams deterministic HTML with zero client JS on the page itself (`src/app/error.tsx` remains the sole `"use client"` boundary).

### 4. Cycle 1 Interview Questions & Model Answers

1. **Q1: Why does `src/lib/supabase/middleware.ts` call `supabase.auth.getUser()` and write cookies to *both* `request.cookies` and `supabaseResponse.cookies`, while `src/lib/supabase/server.ts` wraps `cookieStore.set` in a `try / catch`?**
   - **Model Answer:** Next.js Server Components stream HTML and cannot mutate HTTP response headers (`Set-Cookie`) during render—so calling `cookieStore.set` inside an RSC throws (hence the `try / catch` in `server.ts`, which still succeeds when called from a Server Action or Route Handler). Middleware runs *before* RSC rendering: calling `auth.getUser()` (unlike `getSession()`, which only reads unverified cookie state) cryptographically validates and refreshes expired access tokens with Supabase Auth, mutating `request.cookies` so downstream RSCs in the *same* request see the fresh JWT and mutating `supabaseResponse.cookies` so the browser persists the rotated cookie.
2. **Q2: How did we design Defense-in-Depth against leaking `SUPABASE_SERVICE_ROLE_KEY` into the Next.js client bundle in Cycle 1?**
   - **Model Answer:** Three independent layers: (1) **Compile-time boundary:** `src/lib/schemas/env.server.ts` and `src/lib/supabase/server.ts` start with `import "server-only"`, failing `next build` if any `"use client"` module imports them; (2) **Static public env lookup:** `src/lib/schemas/env.ts` only reads explicit `process.env.NEXT_PUBLIC_*` properties and never touches server secret keys; (3) **Runtime Zod secret-inspection:** `publicEnvSchema` inspects `NEXT_PUBLIC_SUPABASE_ANON_KEY` via `isServiceRoleOrSecretKey()`, rejecting `sb_secret_*` prefixes and Base64/Base64URL JWT payloads where `"role" === "service_role"` in case a developer pastes the wrong key into `.env.local`.
3. **Q3: Why did `formatInstitutionalUtcDate` reject `"2026-03-15T01:30:00"` even though `Intl.DateTimeFormat` already specified `timeZone: "UTC"`?**
   - **Model Answer:** `Intl.DateTimeFormat(..., { timeZone: "UTC" })` only controls *display*; the bug happens earlier during *parsing*. Per the ECMAScript specification, date-only strings (`"2026-03-15"`) parse as UTC midnight, whereas ISO date-time strings lacking `Z` or `±HH:MM` parse in the host OS's local timezone. A UTC server and a `UTC+5` browser therefore parse `"2026-03-15T01:30:00"` to two different epoch timestamps (`5` hours apart, crossing midnight into March 14), causing React SSR hydration errors and misreporting institutional dates. Requiring an explicit offset on date-time strings and computing epoch ms via `setUTCFullYear`/`setUTCHours` guarantees timezone-invariant output everywhere.

---

## Cycle 2 — Multi-Tenant Auth, Orgs, RBAC & RLS

### 1. Key Technical & Tool Trade-Offs (Option A vs Option B)

- **Invitations: dedicated `organization_invitations` (A) vs 'invited' rows in `organization_members` (B).** Chose A. In B the invite RPC had to look up `auth.users` and only inserted a row when an account existed, so an inviter could read back who has an account (enumeration) and the invite was bound to a `user_id` before the invitee proved anything. In A the invite is keyed by normalized email, the RPC never touches `auth.users`, and the binding to a real user happens at accept time through `private.invitee_profile()` (confirmed, live, non-anonymous, non-SSO, non-banned, matching email). `UNIQUE(organization_id, email)` lets two orgs invite the same address independently. The trade-off: more tables and RPCs, and pending invites are no longer in the members list (new revoke RPC + UI).
- **PGlite RLS harness (A) vs real local Supabase in CI (B).** Chose A for speed and zero Docker (`94` tests in about 10 s), but it is a single connection with a stubbed `auth` schema and no pgcrypto, so concurrency and real GoTrue login stay on the pending-verification list.
- **Last-owner protection: row lock on the parent org (A) vs advisory lock / SERIALIZABLE (B).** Chose a `FOR UPDATE` on `organizations` before counting active owners. Audit follow-up: `FOR NO KEY UPDATE` is gentler on FK inserts, and the role check should be re-read after the lock.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter

1. **Binding an invite to an unverified email (`HIGH`):** an invite is a key to a tenant. Matching on email alone lets anyone who registered an address first (with Confirm email off) walk into the workspace. Fix: require `email_confirmed_at` etc. at accept time. Residual risk: it still depends on the Auth setting being ON (open MEDIUM M-A).
2. **A uniform response can still leak through state (`MEDIUM`):** the old RPC returned identical JSON, but the row it created was readable by the inviter's org. Information leaks through any observable side effect, not just return values.
3. **Check-then-act without a lock (`MEDIUM`):** two owners demoting each other concurrently each saw the other as an active owner. Single-connection tests cannot show it; locking the org row serializes them.
4. **A public shared login must live only in sandbox tenants (`MEDIUM`):** the demo user belonged to a non-sandbox org, so any visitor could affect shared data. Fix: all demo memberships are in `is_sandbox = true` orgs, locked against mutation.
5. **Grants need a lifetime (`MEDIUM`, fixed in Retry 2):** invitations never expired and accept did not re-check the inviter, so a removed admin's pre-planted invites stayed valid. Now `expires_at` (14 days) plus one shared predicate `private.invitation_is_acceptable` used by list, accept and re-invite cleanup.
6. **Ignoring an SDK result object (`LOW`):** the fail-closed sign-up guard wrapped `signOut` in `try/catch`, but auth-js reports API failures as a returned `{ error }` and keeps the local session, so the browser could stay logged in. Always read the result; fall back to `scope: "local"`.
7. **Silent deletes and two sources of truth (`LOW`):** the stale-invite cleanup writes no audit row, and the admin table re-derives only half of the acceptability rule in TypeScript. Compute status in Postgres with the same function and audit every delete.
8. **A lock-order test that cannot fail:** the re-read-after-lock tests run on one connection and would pass with the old order; only a real two-connection run (still pending) proves it.
9. **Test harness fidelity:** the harness now emulates Supabase default privileges and extra `auth.users` columns so a forgotten `REVOKE` or an unconfirmed-user case is actually testable.

### 3. Plain-English End-to-End Flow Trace (Invite -> Accept)
- Owner clicks **Send invite** in `add-member-form.tsx` -> `addOrganizationMemberAction` -> Zod parses org id, email, role -> cookie-bound Supabase client calls RPC `add_organization_member_by_email` under the owner's JWT -> RPC checks caller role (owner/admin, role rules), org not sandbox, inserts `organization_invitations` row `ON CONFLICT DO NOTHING` and an audit row -> returns the same message for any email -> `revalidatePath` refreshes the members page, which lists the pending invite via RLS (owner/admin SELECT).
- Invitee signs in with the same confirmed email -> `/app/onboarding` shows `list_my_pending_invitations()` -> clicks **Accept** -> `acceptOrganizationInviteAction` -> Zod -> RPC `accept_organization_invite` -> `invitee_profile()` checks -> locks the invitation row, inserts an `active` member, deletes the invitation, audits `member.accepted` -> redirect/revalidate into `/app/[orgSlug]`.

### 4. Cycle 2 Interview Questions & Model Answers

1. **Q1: Why does `add_organization_member_by_email` never query `auth.users`, and why is `accept_organization_invite` the place that does?**
   - **Model Answer:** Invite time is controlled by the inviter, an untrusted party for the purpose of learning who has accounts, so any branch that depends on account existence leaks it (via the response or via a row the inviter can read). Accept time is controlled by the invitee, whose identity we can check: `private.invitee_profile()` joins `auth.users` for the caller's own uid and requires a confirmed, non-deleted, non-anonymous, non-SSO, non-banned account whose normalized email matches the invitation. Every failure raises the same `INVITE_NOT_FOUND`, so even the accept path does not reveal why it failed.
2. **Q2: The last-owner trigger takes `SELECT ... FROM public.organizations WHERE id = OLD.organization_id FOR UPDATE` before counting owners. Why, and what could still go wrong?**
   - **Model Answer:** Without it, under READ COMMITTED two transactions updating different owner rows each see the other as an active owner and both commit, leaving zero owners (write skew). Locking the shared parent row forces them to run one after the other so the second re-evaluates the count. Caveats from the audit: org delete locks org -> members while a demotion locks member -> org, so Postgres can abort one with `40P01`; `FOR UPDATE` blocks FK inserts, so `FOR NO KEY UPDATE` is better; and the actor's role should be re-read after the lock. PGlite cannot test any of this because it has one connection.
3. **Q3: How do the RLS policies and definer functions in this cycle avoid both per-row `auth.uid()` evaluation and privilege escalation through `SECURITY DEFINER`?**
   - **Model Answer:** Policies wrap the helper in a scalar subselect, `(SELECT auth.uid())`, so Postgres evaluates it once per query as an initPlan. Definer RPCs are the only write path for sensitive tables, and each sets `search_path = ''` with fully-qualified names (blocking search-path hijack), has EXECUTE revoked from `PUBLIC`/`anon` and granted only to `authenticated`, and re-derives the caller from `auth.uid()` rather than trusting arguments. `BEFORE UPDATE` triggers additionally forbid self-role escalation and `organization_id` / `user_id` / `email` changes, and a privileges test run under emulated Supabase default grants proves a forgotten `REVOKE` would be caught.


### 5. Final Cycle 2 Outcome
- Gates: tsc 0, lint 0, build 0, `136` tests / `16` files (first run on the final tree hit the known Vitest `Channel closed` worker crash; two reruns passed). Final audits: Retry 2 PASS, scoped final cleanup PASS (LOW items recorded in `docs/BACKEND.md` §7). Retries used: 2/2 plus one scoped cleanup. Not committed.
- Final-cleanup lessons: a `try/catch` around an SDK call misses `{ error }` results; every destructive branch (re-invite delete) must repeat the role rule of its canonical action (revoke); silent truncation (`LIMIT 200`) and silent Zod row-dropping are integrity risks in an admin screen; a parity test must assert the rows are non-empty.
- Still unresolved: the first audit's "four MEDIUM" vs three detailed (raw output lost). Real-Supabase checks pending (two-connection races, GoTrue login with seed, CLI parse of `config.toml`, hosted Auth settings); see `docs/BACKEND.md` §7-8.

---

## Cycle 3 — Funds & Institutional LP CRM

### 1. Key Trade-Offs (Option A vs Option B)
- **Direct writes + RLS + column grants (A) vs definer RPCs (B).** Chose A: the rules are row-local. Cost: Zod is only a UX layer, so every invariant must also be a CHECK or trigger.
- **Set-returning org helper (A) vs per-row role function (B).** Chose A so the membership lookup need not repeat per row (plan shape still to be confirmed with `EXPLAIN`).
- **Generated `check_size_*_eff` columns (A) vs `.or()` filter strings (B).** Chose A: NULL bounds become plain `<=`/`>=` and no user text enters filter grammar.
- **Archive (A) vs delete (B)** for funds and institutions: chose A so later deal history cannot lose its parent.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
1. **Definer trigger ran before authorization (`HIGH`, pre-code):** BEFORE triggers fire before RLS `WITH CHECK` and FK checks, so a definer trigger could touch or lock another tenant's rows before the rollback.
2. **"No user id means trusted" (`HIGH`, pre-code):** a service key has no `auth.uid()`. Trust is now decided by session role, not by missing claims.
3. **A unique index can be an oracle:** a one-primary index without `organization_id` answered `23505` vs `23503` and revealed another tenant's data, because unique indexes are checked before FKs.
4. **Row triggers cannot judge a whole statement:** bulk "make primary" depended on row order; a statement-level trigger rejects it.
5. **`NULL NOT IN (...)` does not raise** in PL/pgSQL; use `COALESCE(..., false) IS NOT TRUE`.

### 3. End-to-End Flow Trace (Create Fund)
Owner submits the fund form -> `createFundAction` -> `createFundSchema.safeParse` (money string to cents) -> `requireCrmSession` -> cookie-bound insert into `funds` -> `trg_10_guard` sets actor fields and checks sandbox -> RLS `WITH CHECK` (owner/admin, non-sandbox org) -> constraints -> audit trigger writes `fund.created` -> row validated into `FundDTO` -> `revalidateCrm("funds")` refreshes the page.

### 4. Interview Questions & Model Answers
1. **Why is `lp_contacts` linked by `(organization_id, lp_institution_id)`?** FK checks bypass RLS, so a single-column FK would let one tenant link to another's institution. The composite key makes a foreign ID and a random ID fail the same way.
2. **Why does `updateFundAction` filter on `row_version` instead of `updated_at`?** JavaScript dates keep milliseconds and Postgres microseconds, so a round-tripped timestamp would not match. An integer detects stale writes exactly; zero rows are then explained as stale, forbidden or missing.
3. **Why do `deal_lead` archive limits live in a trigger and not the UI?** PostgREST exposes the table directly and `deal_lead` holds UPDATE on it, so only the database can stop them changing `archived_at`.

---

## Cycle 4 — Capital Pipeline & Commitments

### 1. Key Trade-Offs (Option A vs Option B)
- **Open amount on the deal plus an append-only closed ledger (A) vs every indication as a ledger row (B).** Chose A: money moves between exactly one open amount and the ledger, so buckets cannot overlap and totals are plain sums. Cost: soft/hard history lives in `deal_stage_events`.
- **Definer RPCs (A) vs direct writes under RLS (B).** Chose A (the reverse of Cycle 3): a close touches three tables and must take locks and check the cap atomically. Cost: RLS no longer applies, so every RPC authorizes itself before any lookup.
- **Amounts in the fund's currency only (A) vs LP-ticket currency (B).** Chose A: no FX source exists, so mixed currencies could not be summed. The LP ticket is shown as reference only.
- **"Move to..." menu (A) vs drag-and-drop (B).** Chose A: no new dependency and keyboard-accessible; both call the same action.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
1. **Event link checked only the organization (`LOW`):** a stage event could point at another deal's commitment. Now a composite FK includes `deal_id`; history is only worth something if each event points at the right money.
2. **A trusted seed could make closed money and open amount disagree (`LOW`):** seeds now go through the same close core, and direct commitment inserts are rejected for everyone.
3. **A deal lead could reopen an owner's closed deal (`LOW`, product rule):** reopening is now owner/admin only, enforced in the RPC and the guard trigger.
4. **A retry after a void returns the voided row:** the UI must show the voided state, never "closed".
5. **A confirm flag that only checked presence (`LOW`):** `-v confirm_disposable=no` still ran the destructive setup script; it now requires the value `yes`.
6. **Phase 2 review: partial sums labelled as totals.** The LP section read deals and ledgers with a hard `limit` and no "+1" row, so truncation was invisible and a partial sum showed as "Closed to date". Readers now fetch one row past each bound, carry `ledgerComplete`, and the UI labels partial subtotals and withholds moves that depend on an unseen live close. Money shown as a total must actually be the total.
7. **Phase 2 review: a fund looked up in a capped picker.** The deal page searched the first 200 funds for the deal's fund and degraded to read-only beyond that. It now reads the fund directly by `(organization_id, id)` under RLS. Never derive authorization-relevant state from a list that can be truncated.
8. **Phase 2 review: idempotency tested only through a helper.** The close request-id rules are now tested by driving the dialog's real submit handler with a mocked Server Action (retry, changed payload, new dialog, double click, repeated Escape while saving).

### 3. End-to-End Flow Trace (Record a Close)
Owner opens the close dialog (attempt reset) -> submit handler (`submitRecordClose`) calls `resolveCloseAttempt` with `crypto.randomUUID()` -> `runPipelineSubmit` (in-flight guard) -> `recordDealCloseAction` -> `recordDealCloseSchema.safeParse` -> cookie-bound `rpc('record_deal_close')` -> the RPC checks uid, active role and sandbox, locks fund then LP then deal, replays a stored result for the same `client_request_id` -> moves cents from open amount to a ledger row -> `trg_20_hard_cap` re-sums closed money under the fund lock -> stage event and audit row -> `PipelineMutationDTO` -> `interpretCloseResult` -> `revalidatePath` and `router.refresh()`.

**Observed on hosted `closebook-dev` (user-reported Owner QA):** on QA Test Fund I a $15M hard-circle deal recorded a $5M close ($5M closed + $10M open, persisted after reload); voiding it restored $15M open + $0 closed and kept the voided ledger row. One throttled Save completed once; that is not evidence of retry or concurrency behaviour (F1 two-connection check: NOT RUN).

### 4. Interview Questions & Model Answers
1. **How does the database keep the fund total under the hard cap when two admins close at once?** Closes lock the fund row `FOR NO KEY UPDATE`, so they run one after another; each re-reads the cap from that locked row and `trg_20_hard_cap` re-sums live closed money. The two-connection proof is still NOT RUN.
2. **Why does `record_deal_close` take a `client_request_id` as well as `row_version`?** `row_version` rejects stale edits, but a retry after a lost response is stale too. The request id lets the server return the stored result (`replayed = true`) instead of an error or a duplicate.
3. **Why can a `deal_lead` reach `hard_circle` but not close?** Hard-circle is pipeline intent; a close is a ledger entry that counts against the hard cap. The split lives in the RPCs and a guard trigger because PostgREST bypasses any UI hiding.

---

## Cycle 5 — Virtual Data Room (VDR) & Access Audit

### 1. Key Trade-Offs (Option A vs Option B)
- **Sign in an Edge Function with a user-scoped authorization RPC (A) vs give users Storage `SELECT` and call `createSignedUrl` from the browser (B).** Chose A. In B the caller picks `expiresIn` (no documented cap) and `SELECT` also allows listing and downloading directly, so the 60 s rule and the audit row would be optional. In A users have only `INSERT` on their own pending path; the function verifies the JWT (`verify_jwt` + `getClaims()`), lets `authorize_vdr_access` decide under the caller's identity, and uses service_role only to sign the exact path the RPC returned.
- **Document-level grants with flat folders (A) vs inherited folder permissions (B).** Chose A for v1: one place to check, one place to revoke; folders are organisation only and never shown to LPs.
- **Explicit Owner/Admin link of an external user to an LP institution (A) vs matching by email domain (B).** Chose A: an email is not proof of who an institution is. The link is bound to the current membership id, so a removed and re-invited user does not inherit old access.
- **Separate versions table (A) vs overwrite in place (B).** Chose A: replacement creates a new object path, old signed URLs keep pointing at the old version, and the audit records which version was signed.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
1. **Discard could get stuck (`MEDIUM`, Phase 1):** a crash between `discarding` and finalize left a version locked forever. Fix: a 2-minute stale lease lets it be re-entered. Any multi-step state machine needs a way out of its middle state.
2. **Discard could race an in-flight upload (`MEDIUM`, Phase 1):** deleting a path another user is still uploading to could leave an orphan object. Fix: someone else's live pending upload cannot be discarded until it expires, and finalize checks whether the object reappeared (`failed`, `object_reappeared`).
3. **Signed path not tied to the version (`LOW`):** the handler checked the org/document prefix only. Now the path must end in `/v/{version_id}.pdf` as well, so a wrong row can never sign a different file.
4. **URL length grew with the document count (`LOW`, Phase 2):** `.in(id, [...])` lists can exceed URL limits. Replaced with a fund-scoped embed on verified FK names (`!constraint!inner`).
5. **UI claimed a link that the LP cannot see (`LOW`, Phase 2):** the portal heading assumed "your institution". The LP has no read path for that, so the copy now names both possibilities. UI copy must not assert facts the data does not prove.
6. **Redirect tests did not cover every route (`LOW`, Phase 2):** all 8 internal routes are now tested, asserting that no internal reader runs before the redirect.

### 3. End-to-End Flow Trace (LP clicks Open PDF)
LP clicks **Open PDF** (`open-pdf-button.tsx`) -> `requestVdrDocumentUrlAction(orgId, documentId)` -> Zod -> cookie-bound client `functions.invoke('vdr-access', {action:'sign'})` -> function verifies the JWT (`getClaims()`), Zod-parses the body -> user-scoped `rpc('authorize_vdr_access')` re-checks membership, the LP link for the current membership, the grant, `internal_only`, archive state and the current version, and inserts `authorized` with watermark metadata -> handler checks bucket, path and TTL -> service_role `createSignedUrl(path, 60)` -> `record_vdr_sign_result('signed')` -> only then returns `{signedUrl, expiresAt, attemptId}` -> the browser opens it in a new tab. The Owner's access history later shows "Access link issued".

**Observed on hosted `closebook-dev` (user-reported):** the link stopped working after about 70 s (`400 InvalidJWT`); after replacement the LP received the `v2` version id; after manual revocation the document disappeared from the LP view; function logs contained only safe metadata.

### 4. Interview Questions & Model Answers
1. **Why does the Edge Function record `signed` before returning the URL, and what happens if recording fails?** The audit must never miss a URL that was actually handed out. The URL is returned only after `record_vdr_sign_result('signed')` succeeds; if it fails the function returns an error (`record_failed`) and no URL. The cost is that a valid URL may be discarded; the benefit is no unlogged access.
2. **Why doesn't the access history say "Viewed"?** The server only knows it issued a short-lived link. Whether the PDF was opened, cached or downloaded happens in the browser and on the CDN, outside our logs. Labels are "Access link issued", "Authorized (signing outcome unknown)" and "Link signing failed".
3. **If an Owner revokes access, can the LP still read the PDF?** New links are refused immediately because `authorize_vdr_access` re-checks the grant on every call. A link issued just before revocation stays valid until its 60 s token expires, and a copy already downloaded or cached cannot be recalled. Individual Supabase signed URLs cannot be revoked; deleting or moving the object, or rotating the signing key project-wide, are the only stronger options.

---

## Cycle 6 — Signed Email & Meeting Sync

### 1. Key Trade-Offs (Option A vs Option B)
- **Edge-managed AES-GCM (A) vs Supabase Vault (B).** Chose A: a SQL bug or dump alone yields no usable key, and it is testable locally. Cost: we own the master key and its backup.
- **One atomic ingest RPC (A) vs several writes from the function (B).** Chose A: receipt, communication and participants commit together.
- **Withhold the whole item from Deal Leads when anyone is unknown (A) vs mask participants (B).** Chose A: a body or signature can expose the address that masking hid.
- **Match at ingest (A) vs re-match on every CRM edit (B).** Chose A, and say so in the UI.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
1. **Wrong master key looked like a forged request:** 401 tells senders not to retry, so events would be lost. Now a key check value gives a retryable 500.
2. **A kill switch could be starved:** overlapping `FOR SHARE` locks can keep `FOR UPDATE` waiting. A fair advisory lock queues them.
3. **The fix introduced a cross-tenant delay:** the exclusive lock was taken before checking ownership. Review fixes need review too.
4. **A failed read looked like an empty list:** an active (maybe leaked) connection could be invisible and impossible to disable. Readers now throw or report dropped rows.
5. **Spec contradiction:** `GREATEST(timestamps)` plus frozen tombstones could not converge in both arrival orders. Caught before coding.

### 3. End-to-End Flow Trace (a signed meeting arrives)
Sender signs the bytes -> `sync-ingest` checks headers and time window, reads at most 128 KiB, loads ciphertext, checks the master key, decrypts, verifies HMAC, parses with Zod -> `ingest_sync_event` re-checks the connection under lock, records the event, upserts the communication, matches participants -> RLS decides who sees it -> the LP page reader shows it on the next load.

### 4. Interview Questions & Model Answers
1. **Why check the connection again inside the database after the function verified the signature?** It could be rotated or disabled in between; the check and the write share one transaction and lock.
2. **Why is the signature computed over raw bytes, not parsed JSON?** Re-serialising changes bytes; verifying first also avoids parsing untrusted input.
3. **Provider sends "delete" before "create". What happens?** A content-free tombstone is written; the late create is ignored, so deleted data cannot come back.

---

## Cycle 7 — AI Suggestions with Human Review

### 1. Key Trade-Offs (Option A vs Option B)
- **One narrow workflow (A) vs sentiment, objections and next steps too (B).** Chose A: one suggestion type with one visible effect, and everything shown is copied from the source.
- **Gemini in an Edge Function (A) vs a Next.js server module (B).** Chose A: the key never enters `src/`, and only a `service_role` RPC can record a suggestion, so users cannot forge "AI" rows.
- **Reuse `move_deal_stage` for approval (A) vs a separate write (B).** Chose A: the pipeline's version, archive and sandbox rules apply unchanged. Cost: approval must block the one transition that RPC allows and we do not want.
- **Inherit visibility through RLS on `communications` (A) vs copy a flag (B).** Chose A: a flag goes stale when a message changes.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
1. **Verbatim is not the same as faithful:** "commit $25 million" is an exact quote from "we can no longer commit $25 million". The code now stores the whole sentence, because the human can only judge what they are shown.
2. **Blocklists leak:** the money parser rejected "CAD" but read "Cdn $25 million" as US dollars. The rule is now one figure and one currency per sentence.
3. **Two guards with the same error hide each other:** deleting approval's own version check left every test green, because the inner RPC raised the same `STALE_WRITE`. The test now checks which function raised it.
4. **Per-tenant limits do not cap total spend:** tenants are free to create, so the provider account needs its own cap.
5. **Line endings are part of the input:** a Windows checkout turned SQL into CRLF and broke a test that reads function source. `.gitattributes` pins `*.sql` to LF.

### 3. End-to-End Flow Trace (Edit & approve)
Click **Edit & approve** -> confirm the amount -> `approveAiSuggestionAction` -> Zod -> cookie-bound client `rpc('approve_ai_suggestion')` -> checks role, sandbox and visibility, locks the message then the suggestion, checks stage and version -> `move_deal_stage` writes the deal and its event -> suggestion marked approved and audited in the same transaction -> paths revalidated -> the card leaves the queue and the pipeline shows the new amount.

### 4. Interview Questions & Model Answers
1. **How do you stop prompt injection from moving money?** The model has no tools and its output can only become one `pending` row. Quotes and amounts are checked in code, and a person approves. Injection can waste a reviewer's time, not change a deal.
2. **A colleague moves the deal to hard circle while you approve. What happens?** Approval accepts the stage only at the exact `row_version` it passes on, and `move_deal_stage` compares that version on the locked row. The approval fails with `STALE_WRITE` and everything rolls back. The two-connection proof is still NOT RUN.
3. **The LP's email is deleted after extraction. Where can the quote survive?** Not in the database: a trigger clears it in the ingest transaction, and audit rows and logs never held it. A browser tab that is already open keeps it until refresh. An approved amount stays, because it is the user's decision.

---

## Cycle 8.1 — Truth & Foundation

### 1. Key Trade-Offs (Option A vs Option B)
- **Hide invitee emails in RLS (A) vs in the UI (B).** Chose A: a Deal Lead can call PostgREST directly, so a UI filter protects nothing. Audit rows are immutable, so old rows are hidden, not rewritten.
- **Radix for the shared dialog (A) vs the native `<dialog>` (B).** Chose A: menus, a drawer and toasts must stack with dialogs in 8.2. Cost: we now provide guarantees the browser gave for free.
- **Anti-framing headers (A) vs a full script policy (B).** Chose A now: a script policy needs a nonce per request. We say plainly that this does not stop script injection.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
1. **Replacing a browser feature means listing its guarantees first.** The native modal made the page behind it inert; Radix does not. While a close was saving, Shift+Tab reached a live button on another deal. All tests were green; the review found it by reading, and a real browser confirmed it.
2. **"Restores focus" was only true with a trigger.** Radix returns focus to its own trigger component. We have none, so focus would have been lost on every dialog that relied on the default.
3. **A truth fix needs a search for the opposite claim.** We hid invitee emails while the README still said the audit log never stores raw emails.
4. **Fail closed includes how you sign out.** Demo visitors share one account, so a global sign-out on one visitor's error would log everyone out.

### 3. End-to-End Flow Trace (a Deal Lead opens the Activity log)
Click **Activity log** -> Server Component loads the workspace context (External LPs are redirected here, before any read) -> `listOrganizationAuditLogs(orgId, 100)` -> cookie-bound client -> Postgres applies `audit_logs_select_deal_lead`: own org, no invitation rows, no row with an `email` key -> rows mapped to labels -> table, with a note that invitation events are visible to owners and admins.

### 4. Interview Questions & Model Answers
1. **Why two policies instead of one with a CASE?** Permissive policies are OR-ed, so each role's rule reads on its own and the Owner rule cannot be loosened by editing the Deal Lead rule.
2. **All fields are disabled while saving. Why is that a focus problem?** A disabled element cannot hold focus, so the browser drops it to `body`. The trap has nothing to hold and Tab continues in the page behind. Focus must move to the dialog container.
3. **Does `frame-ancestors 'none'` protect against XSS?** No. It stops another site from framing our Approve button. Injected script would run in our own page; that needs a script policy.
