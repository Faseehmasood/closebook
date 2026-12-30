# Closebook — Backend, Database & Security Guide (`docs/BACKEND.md`)

> **Primary Owners:** `db-backend-builder` & `integrations-ai-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Current State:** Cycles 1-7 are merged to `main` (`691f559`). Hosted `closebook-dev` holds the six Cycle 2-7 migrations, `vdr-access` and `ai-extract`, without seed data. `sync-ingest` and `sync-connections` are **not claimed as deployed**. PR 8.1 (§14) is built on `cycle-8-1-truth-foundation`; its migration is **not on hosted yet**. `1328` Vitest tests in `62` files. Cycle 4 F1 two-connection check: still NOT RUN. Cycle 2 follow-ups are in §7.

---

## 1. Active Backend Modules (Cycle 1)

### 1.1 Environment & Shared Domain Schemas (`src/lib/schemas/**`)
- `src/lib/schemas/env.ts` *(Client-Safe Public Contract)*:
  - `httpUrlSchema`: Restricts URLs strictly to `http:` and `https:` protocols (blocking `javascript:`, `data:`, `ftp:`).
  - `isServiceRoleOrSecretKey(key)`: Rejects `sb_secret_*` (case-insensitive) and 3-segment Base64 / Base64URL JWTs carrying `"role": "service_role"`.
  - `publicEnvSchema`, `parsePublicEnv`, `getPublicEnv`, `getPublicEnvStatus`: Static `process.env.NEXT_PUBLIC_*` reads for Next.js client bundling plus non-throwing readiness checks.
- `src/lib/schemas/env.server.ts` *(Guarded by `import "server-only"` on line 1)*:
  - `serverEnvSchema`, `parseServerEnv`, `getServerEnv`: Extends `publicEnvSchema` with `NODE_ENV` and the optional sandbox demo credentials, plus a `typeof window !== "undefined"` runtime throw. It holds neither `SUPABASE_SERVICE_ROLE_KEY` nor `GEMINI_API_KEY`: both exist only in Edge Functions (static tests in `tests/backend/env.test.ts`).
- `src/lib/schemas/common.ts` *(Pure Shared Contracts & Deterministic Formatters)*:
  - `ActionResult<T>` discriminated union, `uuidSchema`, `orgSlugSchema` (`3..48` lowercase kebab-case), `centsSchema` (safe non-negative integers explicitly rejecting IEEE-754 `-0` via `!Object.is(val, -0)`), `supportedCurrencySchema` (`"USD" | "EUR" | "GBP"`).
  - `formatCompactCurrencyFromCents` & `formatExactCurrencyFromCents`: Integer-cents formatters rejecting `-0`, floats, negatives, and unsafe integers.
  - `formatInstitutionalUtcDate`: Accepts strict `YYYY-MM-DD` or explicit-timezone ISO/PostgreSQL `TIMESTAMPTZ` strings (`Z`, `[+-]HH`, `[+-]HH:MM`), computing UTC epoch milliseconds deterministically via `setUTCFullYear`/`setUTCHours` (rejecting ambiguous timezone-less date-time strings).

### 1.2 Supabase SSR 3-Client Pipeline (`src/lib/supabase/**` + `src/middleware.ts`)
- `src/lib/supabase/client.ts`: `createBrowserSupabaseClient()` using `createBrowserClient` + `getPublicEnv()`.
- `src/lib/supabase/server.ts` *(Guarded by `import "server-only"` on line 1)*: `createServerSupabaseClient()` using `await cookies()` + safe `try / catch` inside `setAll` for read-only RSC renders vs cookie-writing Server Actions.
- `src/lib/supabase/middleware.ts` (+ `src/middleware.ts` delegator): `updateSession(request)` checks `getPublicEnvStatus()` (passing through gracefully when unconfigured), invokes `await supabase.auth.getUser()` (never `getSession()`), syncs refreshed cookies onto both `request.cookies` and `NextResponse`, and passes unauthenticated traffic through until Cycle 2 auth routes arrive.

### 1.3 Auth, Organizations & Invitations (Cycle 2)
- **Server Actions (`src/actions/auth.ts`):** `signInWithPasswordAction`, `signUpAction` (hard-codes `is_sandbox_demo: false`; if a session is returned immediately it signs out globally, falling back to a local sign-out on a returned error or a throw, and returns the generic `EMAIL_CONFIRMATION_REQUIRED`), `signInSandboxAction` (env-driven shared demo login), `signOutAction`. Redirect targets pass through `sanitizeInternalRedirectPath` (also used by `src/app/api/auth/callback/route.ts` and middleware).
- **Server Actions (`src/actions/organizations.ts`):** `createOrganizationAction`, `updateOrganizationAction`, `addOrganizationMemberAction` (creates an invitation), `acceptOrganizationInviteAction`, `revokeOrganizationInvitationAction`, `updateOrganizationMemberRoleAction`, `removeOrganizationMemberAction`. All use the cookie-bound client, Zod `safeParse` first, `ActionResult<T>`; RLS + triggers stay the authority.
- **Services:** `src/lib/services/auth.ts`, `src/lib/services/organizations.ts` (every reader goes through the `React.cache()`-wrapped `getVerifiedRequestAuth()` in `src/lib/services/request-auth.ts`, the only service-layer `getUser()` call).
- **RPCs (all `SECURITY DEFINER`, `SET search_path = ''`, EXECUTE only to `authenticated`):** `create_organization_with_owner`, `add_organization_member_by_email` (never reads `auth.users`, identical response for any email; replacing a stale invitation writes exactly one `member.invitation_superseded` audit row with old id, role, inviter, expiry and reason), `list_my_pending_invitations`, `list_org_invitations` (owner/admin only; returns `is_expired` and `is_acceptable` from the shared predicate; the DTO `status` is `expired` > `inactive` > `active`), `accept_organization_invite`, `revoke_organization_invitation`. Helper `private.invitee_profile()` enforces confirmed / not deleted / not anonymous / not SSO / not banned.
- **Seed (`supabase/seed.sql`):** local-only, all fictitious `.example` entities, one shared bcrypt hash of a documented DEV-ONLY password (see file header). NEVER run against a hosted project.

---

## 2. Schema Registry (Updated Per Cycle)

*Planned domain progression across Cycles 2–8:*

1. **Identity & Multi-Tenancy (Cycle 2, done):** `organizations`, `organization_members`, `organization_invitations`, `audit_logs`. One migration, RLS enabled in the creating migration. Dropped redundant indexes are covered by leading columns of `UNIQUE(organization_id, user_id)`, `idx_organization_members_user_status_org`, `idx_audit_logs_org_created_at_desc`, and `UNIQUE(organization_id, email)`.
2. **Funds & LP CRM (Cycle 3, done):** `funds`, `lp_institutions`, `lp_contacts` (§9)
3. **Pipeline & Commitments (Cycle 4, done, merged):** `deals`, `deal_commitments`, `deal_stage_events` (§10)
4. **Virtual Data Room (Cycle 5, built, deployed to `closebook-dev`):** `lp_portal_access`, `vdr_folders`, `vdr_documents`, `vdr_document_versions`, `vdr_permissions`, `vdr_access_logs` + private Storage bucket `vdr-documents` (§11)
5. **Communications & Sync (Cycle 6, merged, migration on `closebook-dev`):** `sync_connections`, `communications`, `communication_participants`, `webhook_events` (§12)
6. **AI Deal Intelligence (Cycle 7, merged, deployed to `closebook-dev`):** `ai_suggestions` (`status IN ('pending', 'approved', 'dismissed', 'superseded')`) (§13)
7. **Fundraise Desk (Cycle 8.2, not started):** `deal_plans`, `lp_activities` (`docs/CYCLE_8_BLUEPRINT.md`)

---

## 3. PostgreSQL & RLS Engineering Standards (Enforced Starting Cycle 2)

### 3.1 Mandatory Table Anatomy & `initPlan` RLS Pattern
Every tenant-scoped table MUST include `organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`, explicit composite/FK indexes, `ENABLE ROW LEVEL SECURITY` in its creation migration, and scalar subselects `(SELECT auth.uid())` inside all RLS predicates:
```sql
CREATE POLICY "<table_name>_select_org_member"
  ON public.<table_name>
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.organization_members om
      WHERE om.organization_id = <table_name>.organization_id
        AND om.user_id = (SELECT auth.uid())
        AND om.status = 'active'
    )
  );
```

### 3.2 Privilege-Escalation & Tenant-Immutability Triggers
Attach `BEFORE UPDATE` triggers on `organization_members` and sensitive tables blocking `organization_id` mutation, self-role escalation, and tampering with immutable audit fields (`created_at`, `created_by`).

---

## 4. Living RLS Policy Matrix

| Table / Bucket | Tenant Key | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | Trigger / Extra Guard | Cycle |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `organizations` | `id` | Active member | None directly (`create_organization_with_owner` RPC) | `owner`, `admin` (name, currency) | `owner` only | `BEFORE UPDATE/DELETE` immutability (slug, creator, sandbox flag), sandbox lock, audit `AFTER` triggers | 2 |
| `organization_members` | `organization_id` | Active members of same org (RBAC policy) | None directly (definer RPCs only) | `owner`, `admin` on role/status; self may edit own `display_name` | `owner`, `admin` | `BEFORE UPDATE` blocks self-escalation, admin touching owners, `organization_id`/`user_id`/`email` change, `status = 'invited'` (CHECK); last-active-owner protection takes `FOR UPDATE` on the org row first | 2 |
| `organization_invitations` | `organization_id` | `owner`, `admin` of that org only | None (RPC only) | None (trigger always raises `42501`) | None directly (revoke / accept RPCs) | `UNIQUE(organization_id, email)`, email CHECK equals `lower(btrim(email))`, `expires_at` default now()+14 days; acceptable only while inviter is still an active owner/admin allowed to grant the role | 2 |
| `audit_logs` | `organization_id` | Internal team of that org; Deal Leads never see invitation rows or rows with an `email` key (§14.1) | None directly (written by triggers/RPCs) | Never (trigger) | Never while org exists (trigger) | Immutable; deleted only by org cascade | 2 |
| `funds` | `organization_id` | `owner`, `admin`, `deal_lead` | `owner`, `admin` (non-sandbox) | `owner`, `admin` (non-sandbox) | No grant, no policy | `currency` immutable; archive = `status='archived'` (read-only until restored) | 3 |
| `lp_institutions` | `organization_id` | `owner`, `admin`, `deal_lead` | same three (non-sandbox) | same three; archive/unarchive `owner`/`admin` only | No grant, no policy | Archived rows read-only; unarchive may rename in the same UPDATE | 3 |
| `lp_contacts` | `organization_id` | `owner`, `admin`, `deal_lead` | same three (non-sandbox) | same three; archive/unarchive `owner`/`admin` only | `owner`, `admin` | Composite FK; one active primary; unarchive may change email; read-only under an archived institution | 3 |
| `deals` | `organization_id` | `owner`, `admin`, `deal_lead` | None directly: RPCs `create_deal`, `move_deal_stage` (`owner`, `admin`, `deal_lead`; reopening a `closed` deal `owner`/`admin` only) | None directly (RPCs) | No grant, no policy | One deal per org + fund + LP; guard trigger (immutability, sandbox, archived parents, reopen); stage/amount CHECK | 4 |
| `deal_commitments` | `organization_id` | `owner`, `admin`, `deal_lead` | RPC `record_deal_close` only (`owner`, `admin`); direct INSERT blocked for every session unless the close core flag is on | RPC `void_deal_commitment` (`owner`, `admin`) sets the one-way void columns only | No grant, no policy | Append-only; `trg_20_hard_cap`; partial unique live close per deal; `client_request_id` idempotency | 4 |
| `deal_stage_events` | `organization_id` | `owner`, `admin`, `deal_lead` | Written by the RPCs only | Never (trigger) | Never while the org exists (trigger) | Composite FK `(organization_id, deal_id, commitment_id)` | 4 |
| `lp_portal_access` | `organization_id` | `owner`, `admin`, `deal_lead` | RPC `grant_lp_portal_access` (`owner`, `admin`) | RPC `revoke_lp_portal_access` (`owner`, `admin`) | No grant | One active link per external user per org, bound to the current membership id; revoked by member delete/suspend/role change and institution archive | 5 |
| `vdr_folders` | `organization_id` | `owner`, `admin`, `deal_lead` | RPC `create_vdr_folder` (`owner`, `admin`) | RPCs `rename_vdr_folder` (`expected_row_version`), `archive_vdr_folder` (`FOLDER_NOT_EMPTY`) (`owner`, `admin`) | No grant | Flat folders, per fund; no permission inheritance | 5 |
| `vdr_documents` | `organization_id` | `owner`, `admin`, `deal_lead` | RPC `begin_vdr_upload` (`deal_lead` uploads are forced `internal_only = true`) | RPCs `set_vdr_document_internal_only`, `archive_vdr_document` (`owner`, `admin`) | No grant | `current_version_id` composite FK to its own version; `internal_only` defaults `true` | 5 |
| `vdr_document_versions` | `organization_id` | `owner`, `admin`, `deal_lead` | RPCs `begin_vdr_upload` (`owner`, `admin`, `deal_lead`), `begin_vdr_replacement` (`owner`, `admin`) | RPC `finalize_vdr_upload` (uploader or `owner`/`admin`); discard via Edge Function + service_role RPC | No grant | Status `pending -> available/failed/discarding -> discarded`; `available`/`discarded` are final; upload window 1 h | 5 |
| `vdr_permissions` | `organization_id` | `owner`, `admin`, `deal_lead` | RPC `share_vdr_document` (`owner`, `admin`) | RPC `revoke_vdr_permission` (`owner`, `admin`) | No grant | Document-level grants to an LP institution; revoked when the document becomes `internal_only` | 5 |
| `vdr_access_logs` | `organization_id` | `owner`, `admin`, `deal_lead` | RPC `authorize_vdr_access` (`authorized`); service_role RPC `record_vdr_sign_result` (`signed`/`sign_failed`) | Never | Never | Append-only; one `authorized` + at most one terminal row per attempt (partial unique indexes + composite self-FK) | 5 |
| `sync_connections` | `organization_id` | No table grant; `list_sync_connections` (`owner`, `admin`) | RPC `create_sync_connection` (`owner`, `admin`, max 10 active) | RPCs `rotate_…`, `disable_…` (`owner`, `admin`) | Never while org exists | Ciphertext only; disable erases key material; sandbox locked | 6 |
| `communications` | `organization_id` | `owner`, `admin` (live rows); `deal_lead` only if `matched` AND `unknown_participant_count = 0` | `ingest_sync_event` (service_role) only | Ingest only; tombstone frozen | Org cascade only | Ingest-core flag guard; 64 KiB text | 6 |
| `communication_participants` | `organization_id` | `owner`, `admin`; `deal_lead` only if `deal_lead_visible` | Ingest only | Only `lp_contact_id` -> NULL on contact delete | Ingest rewrite / cascade | `deal_lead_visible` written atomically with the parent | 6 |
| `webhook_events` | `organization_id` | `owner`, `admin` | Ingest only | Never | Org cascade only | Append-only ledger; no payload, text or addresses | 6 |
| `ai_suggestions` | `organization_id` | `owner`, `admin`, `deal_lead`, and only while the source communication is visible to them (`EXISTS` under live `communications` RLS) | `record_ai_suggestion` (service_role) only | RPCs `approve_ai_suggestion`, `dismiss_ai_suggestion` (`owner`, `admin`, `deal_lead`); source change -> `superseded` | Org cascade only | Proposal frozen; quote can only be cleared; decisions are final; sandbox locked | 7 |
| Bucket `vdr-documents` | path `org/{org}/doc/{doc}/v/{version}.pdf` | None for clients (signed URLs only) | `authenticated`: own pending upload path only (`private.vdr_can_insert_object`) | None | None for clients (discard runs in the Edge Function) | Private, 25 MB, `allowed_mime_types = application/pdf` (declared type) | 5 |

---

## 5. Server Action, Webhook & HITL AI Contract Standards

1. **User-Facing Server Actions (`src/actions/**`):** Cookie-bound `createServerSupabaseClient()` ONLY (never `service_role`), Zod `safeParse` validation first, returning `ActionResult<T>` without leaking SQL/stack traces.
2. **Webhooks & Sync (`supabase/functions/**`, `src/app/api/webhooks/**`, `src/lib/sync/**`):** constant-time raw-body HMAC verification before any write, provider-ID idempotency, organization derived from the verified connection (never the payload). Next.js receivers also need `import "server-only"` (not applicable to Deno). Cycle 6 reads ciphertext with service_role before verification (approved); all writes happen after it.
3. **Gemini HITL Pipeline (`supabase/functions/ai-extract/`, never `src/`):** `@google/genai` structured JSON schema + Zod re-validation, writing strictly to `ai_suggestions` with `status = 'pending'` and verbatim source quotes. Live deal/commitment mutations require an explicit authenticated user approval action + `audit_logs` record.

---

## 6. Pre-Merge Backend Security Checklist

- [x] `import "server-only"` guards server-only Supabase & env modules; `.gitignore` blocks `.env*` (`!.env.example`).
- [x] `publicEnvSchema` enforces `http:`/`https:` URLs and blocks `sb_secret_*` / `service_role` JWTs.
- [x] `centsSchema` rejects IEEE-754 `-0`/floats; `formatInstitutionalUtcDate` rejects timezone-less date-time strings.
- [x] *(Cycle 2)* Every Cycle 2 table has `organization_id`, indexes, `ENABLE ROW LEVEL SECURITY`, `(SELECT auth.uid())`, `BEFORE UPDATE` triggers, and cross-tenant PGlite RLS tests.
- [x] *(Cycle 3)* Done for `funds`, `lp_institutions`, `lp_contacts`.
- [x] *(Cycle 4)* Done for `deals`, `deal_commitments`, `deal_stage_events` (migration applied to `closebook-dev`).
- [x] *(Cycle 5)* Done for the 6 VDR tables; service_role used only inside `supabase/functions/vdr-access` after `getClaims()` and a user-scoped authorization RPC; never in `src/`.
- [x] *(Cycle 6)* Done for the four sync tables (PGlite).
- [ ] *(Cycle 7+)* Repeat for every new tenant table.

---

## 7. Final Cycle 2 Status, Open Follow-Ups & Intentional Trade-Offs

**Final results (Retry 2/2 + scoped final cleanup):** `npx tsc --noEmit` exit 0; `npm run lint` exit 0; `npm run build` exit 0; `npm test`: 16 files / 136 tests pass, but the first run on the final tree crashed with the known Vitest `Channel closed` worker error (`ERR_IPC_CHANNEL_CLOSED`, exit 1) and two reruns passed. Vitest settings were intentionally left unchanged. `security-qa-reviewer` verdicts: Retry 2 **PASS** (4 LOW); scoped review of the final cleanup diff **PASS** (0 CRITICAL / HIGH / MEDIUM, 5 new LOW). At the close of Cycle 2 nothing was committed, pushed or applied to any hosted database (superseded: see §9.6).

**Resolved this cycle:** H-1 (invite accept requires confirmed, live, non-anonymous, non-SSO, non-banned, matching-email caller), M-1 (`organization_invitations`, uniform invite response, no `auth.users` read at invite time), M-2 (org-row `FOR UPDATE` before last-owner count), M-3 (all demo memberships in `is_sandbox` orgs), M-B (`expires_at` 14 days plus shared predicate `private.invitation_is_acceptable`: not expired AND inviter still an active owner/admin allowed to grant that role; re-invite deletes only rows the predicate rejects), L-B (authority re-read after the lock), L-3, L-4 (single `getVerifiedRequestAuth()` in `src/lib/services/request-auth.ts`; service-layer `getUser()` call sites 7 -> 1, members page 4 -> 1, middleware still makes its own), L-E, L-F, L-G. M-A is mitigated, not closed: see §8.

**Closed in the final cleanup:** signup guard now handles both a returned error and a thrown error from global sign-out (local fallback; mocked tests prove the control flow only); stale-invitation replacement is audited (`member.invitation_superseded`); owner/admin listing uses the DB predicate with Expired vs Inactive status; `supabase/config.toml` allow-list statically matches the callback URL (see §8).

**Open LOW findings (record for later; no further cleanup cycle opened):**
1. Re-invite as a lower role lets an admin delete a stale owner-role invitation that revoke forbids (migration stale-row DELETE vs revoke rule). Fix: add `AND NOT (v_actor_role = 'admin' AND oi.role = 'owner')` to the DELETE and test it.
2. `list_org_invitations` has `LIMIT 200` with no tie-breaker and no truncation notice. Fix: `ORDER BY created_at DESC, id DESC`, fetch 201 or return a count, show a "showing first 200" notice.
3. Rows failing Zod in `listPendingInvitationsForOrg` are dropped silently. Fix: log counts and issue paths (no PII), optionally surface a hidden count.
4. Some new tests could pass hollowly or depend on file order: sandbox parity test accepts two empty results; "unknown org id" is untested (only NULL); tests (f)/(h) share fixture ids and rely on sequential order.
5. Gate in `list_org_invitations` is not wrapped as `(SELECT private.current_user_org_role(...))` (correct, but may evaluate per row and runs after the row read).
6. `AUTH_REQUIRE_EMAIL_CONFIRMATION=false` is still allowed in production.
7. `member.invitation_revoked` has no UI label in `AUDIT_ACTION_LABELS`.
8. Email addresses are stored in immutable audit metadata (`member.invited`, `member.invitation_revoked`, `member.invitation_superseded`) and `deal_lead` can read audit logs: decide a data-minimisation policy later.
9. Vitest `Channel closed` worker crashes recur when the seven PGlite WASM suites run in parallel (likely memory pressure on Windows; consider `poolOptions.forks.maxForks: 2`). The L-B tests run on one connection and would also pass with the old lock order.
10. Ownership of `supabase/config.toml` is not assigned in AGENTS.md (currently Orchestrator).

**Original MEDIUM-count discrepancy: UNRESOLVED.** The first audit said "four MEDIUM" but detailed three (M-1..M-3); its raw output was lost (0-byte file). M-B (found by the second audit) is the likeliest candidate for the missing one, but this is a guess.

**Intentional trade-offs (documented skips):** L-1 audit rows lose actor / cascade-delete with the org; L-2 `service_role` cannot update orgs/members (recovery needs `postgres`); L-5 hygiene (no invite decline, no member self-leave, `.env.example` persona name mismatch); the ~250-330 line migration cleanup; L-A `FOR UPDATE` kept (blocks FK inserts while held; `FOR NO KEY UPDATE` is gentler) and org-delete vs owner-demotion can deadlock (Postgres aborts one side with `40P01`, safe to retry); L-D no throttle on org/invite creation.

**Accepted risk:** the shared sandbox user can call Supabase Auth `updateUser` (password/email) from the browser with her own session; app code cannot block it. Her `is_sandbox_demo` flag lives in `raw_app_meta_data` and keeps blocking invite accept and org creation.

**Migration deployment state:** **Current:** `20261203000001` is applied to `closebook-dev` (§9.6); never edit it, use forward migrations. *Historical check of 2026-12-06, now superseded:* the four tables return `PGRST205` through the hosted project's PostgREST, and `supabase/` has no git history, so this migration was never committed and is not applied to the hosted project (limits: this only shows the exposed API schema, not the migration history table or other machines' local databases; Docker/psql are absent here). Therefore in-place edits are acceptable and NO corrective migration was written. **From the first commit onward, every schema change must be a new forward migration.** First deployment will apply this single migration with all changes at once.

**Pending real-Supabase verification (none of these ran):** (1) `supabase start` / CLI parse of `supabase/config.toml` (CLI 2.108.0 installed, Docker absent); (2) two-connection last-owner race, demote/remove race under the reordered lock, delete-vs-demote deadlock `40P01`, and accept racing an inviter demotion; (3) `supabase db reset` then real GoTrue `signInWithPassword` with the seed hash and the seed's `auth.identities` insert; (4) real `auth.users` columns `deleted_at`, `is_anonymous`, `is_sso_user`, `banned_until`; (5) Supabase's real default privileges vs the harness emulation; (6) real auth-js sign-out failure behaviour (open LOW 1) and the local email-confirm redirect flow end to end; (7) "Confirm email" ON in every environment (see §8). (8) with Confirm email OFF and the guard on, sign up and confirm the `sb-*` cookies are cleared and `/app` redirects to login; (9) block `/auth/v1/logout` in DevTools to simulate a global sign-out failure and confirm cookies are still cleared; (10) real PostgREST `rpc('list_org_invitations')` row shape and `timestamptz` string format vs the Zod regex, real `auth.uid()` inside the definer function, and `DELETE ... RETURNING ... INTO` / `to_char` on real Postgres; (11) two concurrent replacements of the same stale invitation produce exactly one superseded row; (12) more than 200 invitations: stable ordering and UI cap.

---

## 8. Auth Configuration Checklist (required for invitation security)

`accept_organization_invite` treats `auth.users.email_confirmed_at` as proof of inbox ownership. With "Confirm email" OFF (auto-confirm) that proof is worthless, so every environment MUST have:

| Setting | Required | Local (`supabase/config.toml`) | Hosted dashboard (Authentication > Providers > Email) |
| :--- | :--- | :--- | :--- |
| Confirm email (`enable_confirmations`) | ON | Pinned `true` in the repo; NOT verified by running the CLI | Observed `mailer_autoconfirm: false` (auto-confirm off, so confirmation is required) via the public `/auth/v1/settings` endpoint on 2026-12-06. Left unchanged. Re-check before each release. |
| Secure email change (`double_confirm_changes`) | ON | Pinned `true`; not verified by running | NOT observable with the anon key: unverified. Check manually. |
| Redirect URLs / Site URL | Same host as `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` (+ `/api/auth/callback`). **Static check:** `new URL('/api/auth/callback', NEXT_PUBLIC_APP_URL from .env.example)` equals the allow-list entry exactly. **Not verified live:** `signUpAction` appends `?next=...` to `emailRedirectTo`, and whether GoTrue's allow-list match ignores the query string or needs a wildcard was not tested; a live email-confirmation run is required. | Add the production URL and callback: unverified. |
| App guard | `AUTH_REQUIRE_EMAIL_CONFIRMATION` default `true` | n/a | Defence-in-depth only (see §7 open LOW 1). |

Other environments (staging, preview, teammates' local setups) are unverified. Never run `supabase/seed.sql` against a hosted project: it creates users with a documented dev-only password.

---

## 9. Cycle 3 — Funds & LP CRM

### 9.1 Modules
- Schemas: `src/lib/schemas/crm.ts` (enums, string-to-cents money parser, search escaping, URL query, DTOs).
- Services: `funds.ts`, `lp-directory.ts`, `crm-mutations.ts` (error mapping), `crm-pagination.ts`.
- Actions: `src/actions/funds.ts` (create, update; archive is a status change) and `lp-crm.ts` (institution create/update/archive; contact create/update/archive/delete). Optimistic concurrency on `row_version`.
- Money is `BIGINT` cents, `> 0`, `<= 2^53-1`. LP ticket sizes carry their own currency (bidirectional CHECK); org `base_currency` is never used to compare amounts.

### 9.2 Triggers and rules
- `trg_10_guard` (definer): authorizes before reading the sandbox flag or locking, immutability, archive rules, server-set actor/timestamps. `trg_20_primary` (invoker) demotes the previous primary within the same org. `trg_30_single_primary_*` rejects one statement naming two primaries (`27000`).
- Trusted seed session = `session_user` postgres/supabase_admin, no role switch, no JWT claims, no `auth.uid()`.
- Audit metadata for institutions and contacts holds only IDs and `changed_fields`.
- **Any future `SECURITY DEFINER` writer to CRM tables must do its own authorization**: the guard's outsider early return trusts the `role` setting. Future FKs to contacts must use `ON DELETE SET NULL (column)`, never plain `SET NULL` on a composite key.
- Seeding writes audit rows (no actor), which push older seeded entries out of the audit view. The workspace overview loads the latest **30** events (`listOrganizationAuditLogs(orgId, 30)`; the service default is 50 and its maximum 200).
- Deviations accepted by the audit: one-primary index is `(organization_id, lp_institution_id)` (a narrower one leaked a `23505` oracle); extra `trg_30`; `23503` maps to `NOT_FOUND`; unknown unique constraint maps to `CONSTRAINT_VIOLATION`.

### 9.3 LOW findings from the Cycle 3 audit (all fixed; focused review PASS)
1. The institution detail read returns `null` only when there is no row; a row failing validation throws a generic error.
2. An `authenticated` caller with no `sub` is treated as an outsider by the insert guards, so on INSERT **only RLS** stops it (every INSERT policy requires a non-null uid; keep it that way).
3. Seed contacts no longer reuse login users' emails (asserted by a test). An existing local database shows the new names only after a reset.
4. Tests added for `deal_lead` restore rejection and for `service_role` having no EXECUTE on private CRM functions.

The Cycle 3 migration is now applied to `closebook-dev`: never edit it, use a forward migration.

### 9.4 Still pending verification (Docker/psql are absent on the dev machine)
- Local Docker seed run: `supabase db reset` must run the seed as a trusted session (otherwise sandbox rows fail with `SANDBOX_LOCKED`).
- Session identity: under PostgREST `session_user` should be `authenticator` and `role` `authenticated`; check what Studio SQL editor and cron sessions resolve to.
- Hosted Sandbox and External-LP accounts; cross-tenant isolation with real users of two organizations.
- Browser paths not reported in §9.7: LP institution archive/restore, contact archive/restore, restore-with-new-name/email collisions, stale-write conflict between two tabs.
- Console tab check (errors, hydration warnings); expanded `Response headers` inspection for `Referrer-Policy: same-origin`.
- PostgREST details not inspected at request level: `ilike` backslash escaping, `ov` on enum arrays, `PGRST103`, FK-hint embed order/limit, `23505` message format, column grants with returning, bigint/timestamp formats.
- Concurrent race conditions (two connections): primary switch, institution archive vs contact insert, `40P01`.
- `EXPLAIN ANALYZE` checks (§9.5).

### 9.5 `EXPLAIN (ANALYZE, BUFFERS)` checklist (local or scratch only, synthetic volume, as `authenticated`, then `ROLLBACK`; no performance has been measured)
| # | Query | Look for |
| :--- | :--- | :--- |
| 1 | Default LP page (`archived_at IS NULL`, order `name_key, id`, limit 25) | Index scan, no full sort |
| 2 | Exact count for the same filter | Index-only scan after `VACUUM` |
| 3 | Strategy `&&` filter | Org B-tree vs GIN `BitmapAnd`; note the planner's choice |
| 4 | Ticket filter (currency, `min_eff <= t <= max_eff`) | Rows removed by filter; add an index only if dominant |
| 5 | `ILIKE '%term%'`, including 2 letters | Per-org filter cost; decides on `pg_trgm` |
| 6 | `OFFSET 1975 LIMIT 25` | Cost vs page 1 |
| 7 | Same list without explicit org filter | Helper evaluated once, not per row |
| 8 | Contacts of one institution | `idx_lp_contacts_org_institution` |
| 9 | Contact list embed through PostgREST SQL | No per-contact subplans |
| 10 | Org delete with CRM data | Succeeds; inspect trigger time and calls |

### 9.6 Hosted deployment and catalog results (`closebook-dev`, 2026-12-07)
`supabase migration list` shows `20261203000001` and `20261208000001` in both Local and Remote. Cycle 2 was already applied when first listed; Cycle 3 was applied with `supabase db push`. No seed was run (the three CRM tables held 0 rows right after the apply). The list compares version numbers, not file content.

Read-only catalog queries on PostgreSQL 17.12 (UTF8) for the Cycle 3 objects. These show configuration, not behaviour:

| Check | Result |
| :--- | :--- |
| RLS | Enabled (not forced) on `funds`, `lp_institutions`, `lp_contacts`; 3 / 3 / 4 policies, all `TO authenticated` with an `auth.uid()` check; write checks use the non-sandbox helper |
| Table and column privileges | `anon`, `service_role`: none; no PUBLIC grants; `authenticated`: SELECT, the approved INSERT/UPDATE columns, DELETE on `lp_contacts` only |
| 16 private CRM functions | `search_path` empty; no EXECUTE for PUBLIC, `anon`, `service_role`; `authenticated` only on the two org-id helpers |
| `private` schema usage | `authenticated` only (of `anon`, `authenticated`, `service_role`) |
| Definer owner | `postgres` (bypasses RLS and owns `organization_members`) |
| Objects | Triggers enabled, indexes and composite FK present, generated columns (including NFKC `name_key`) created |

### 9.7 Browser QA (performed and reported by the user on a non-sandbox "Alderbrook" workspace)
**Owner:**
- Created a fund; a duplicate name showed a readable error in the UI (the raw database error code was not observed); archived and restored the fund.
- Created two LP institutions (`USD` and `GBP` tickets) and tested the directory filters: `%` name search, `Buyout` strategy, `USD` ticket range, and `?page=99` clamping back to page 1.
- Added, updated, switched primary and deleted LP contacts.
- Audit ledger showed 21 events with readable action labels and did not expose contact email or phone.

**Deal Lead:** Funds were read-only; LP and contact create/edit were available, with no archive or delete controls.

**UI readability follow-up:** the visible contact audit entries showed record IDs and the date, but not which fields changed or the time of day.

---

## 10. Cycle 4 — Capital Pipeline (Phase 1 backend `5436187`; Phase 2 UI `ed0df5a`; merged to `main` in `24a5222`; migration `20261209000001` applied to `closebook-dev`)

### 10.1 Phase 1 backend

- **Tables:** `deals` (one per org + fund + LP), `deal_commitments` (append-only closed money), `deal_stage_events` (append-only history). Amounts are BIGINT cents in the fund's currency (no currency column). SELECT for owner/admin/deal_lead only; no write grants, so every write goes through `SECURITY DEFINER` RPCs (`search_path = ''`, EXECUTE to `authenticated` only) that check uid, active membership role and sandbox before any row lookup.
- **Roles:** `deal_lead` may create and move deals through `hard_circle`. Only active owner/admin may record a close, void, release, or reopen a `closed` deal (F5, enforced in the RPC and in the deals guard trigger). Closes need a `raising` fund; void needs a `raising` fund (reopen a closed fund first).
- **Seed rule (F3):** direct INSERT into `deal_commitments` is rejected for every session unless the transaction-local setting `closebook.pipeline_close_core` is `on`, which only the shared close core sets. Seeds must call `private.seed_record_deal_close(...)` (trusted session only), which runs the same core as `record_deal_close`.
- **Retry contract (F4):** reuse the SAME `clientRequestId` for retries of one close submission; use a FRESH id for each new close. A replay after the commitment was voided returns it with `replayed = true` and `voidedAt` set and changes nothing; the UI must show the voided state, never "closed".
- **Hard cap:** closes/voids/releases lock the fund `FOR NO KEY UPDATE` (order fund, institution, deal); create/move take the fund `FOR SHARE`; `trg_20_hard_cap` re-sums live closed money under the fund lock; fund edits that lower the cap below closed money, or close/archive a fund with open amounts, are rejected by `trg_25_pipeline_guard`.
- **F1 status: NOT RUN.** No disposable PostgreSQL exists on the dev machine. The runbook is `tests/rls/concurrency/README.md` (two simultaneous closes against one cap; close vs cap edit in both orders). Single-connection PGlite cannot prove lock waits, the cap race or deadlock freedom.
- **Hosted behaviour:** the Owner walkthrough in §10.8 exercised create, move, amount edit, close and void through the real RPCs and the `lp_institutions!deals_lp_institution_fk` embed on `closebook-dev`. Still unverified: other roles on hosted, and high-volume reads (§10.6).

### 10.2 Phase 2 backend support (no migration)
- `formatInstitutionalUtcDateTime` in `src/lib/schemas/common.ts`: `Mar 15, 2026, 14:30 UTC` (24 h, minutes). Same strict parser as the date formatter; timezone-less and date-only input throw.
- `src/lib/schemas/audit-display.ts`: audit labels (including all six `deal.*` actions, `deal.amount_changed` among them), `changed_fields` humanized from column names only (Zod-validated, never values), context chips that exclude PII-like keys, `*_cents`, `previous_*` and full UUIDs. Cycle 3 fund audit rows still store name and amounts in metadata; the UI deliberately never shows them.
- `src/lib/schemas/pipeline-ui.ts`: pure move-target and action rules mirroring the database, `interpretCloseResult`, the close-attempt helpers (`closeFingerprint`, `resolveCloseAttempt`, `resetCloseAttempt`), error guidance copy, percent and hard-cap headroom helpers.
- `src/lib/services/pipeline.ts`: `listLpDeals`, `listPipelineFunds` (cap 200), `getPipelineFund`, `listPipelineLpOptions`.
  - `getPipelineFund(orgId, fundId)`: one fund by `organization_id` + `id` via `maybeSingle()`, cookie-bound client and RLS like every reader; `null` for bad ids or no visible row, generic throw on query error or invalid row. Used by the deal detail page instead of searching the capped picker list.
  - `listLpDeals` now returns `{ deals, truncated, droppedRowCount }` (`LpDealsResult`). Deals and each deal's embedded ledger are fetched one row past their bound (201) to DETECT truncation; each `LpDealDTO` carries `ledgerComplete` (false if its ledger was truncated or a row failed validation).
  - `DealDetailDTO`: `listsTruncated` is replaced by `commitmentsTruncated`, `eventsTruncated` and `ledgerComplete` (ledger fully returned and validated).
- `getMoveTargets` / `deriveDealActions` take optional `ledgerComplete`. When `false` and no live close was SEEN on a `hard_circle` or `closed` deal, only targets valid in both cases are returned (the only stages that can hold live closes).

### 10.3 Audit-log UI follow-up (closed in Phase 2)
`changed_fields` and the full `created_at` were already stored, so no migration was needed. The ledger now shows "Changed: ..." labels and a UTC date+time. Entries without `changed_fields` (created/deleted) show context chips only.

### 10.4 Close retry contract (F4, enforced in the UI)
The dialog generates `crypto.randomUUID()` only inside client event handlers. A retry of the same close attempt reuses the id; changing the payload or reopening the dialog gets a fresh id. A `replayed: true` result with `commitment.voidedAt` set is shown as "already voided, nothing changed", never as a close. Tests in `tests/ui/pipeline-dialogs.test.ts` drive the dialog's real submit handler (`submitRecordClose` + `runPipelineSubmit`) with a mocked `recordDealCloseAction`: unchanged retry after a network error or server rejection reuses the id, any changed field or a new dialog gets a fresh id, a double click while pending sends one request, and repeated Escape while saving keeps the attempt and its result.

### 10.5 Seed rule (F3)
Seeds must record closed money with `private.seed_record_deal_close(...)` in a trusted session. Direct inserts into `deal_commitments` are rejected for every session.

### 10.6 Verification status
- Gates on the Phase 2 tree after the review fixes: `npx tsc --noEmit` 0, `npm run lint` 0, `npm run build` 0 (local-only placeholder env set in the process, so `.env.local` values were not used), plain `npx vitest run` 0 with 364 tests in 32 files, and `npx vitest run --no-file-parallelism` 0 with 364 tests in 32 files (C: had about 6 GB free). Focused security/QA review of these fixes: PASS; two of its LOW items fixed (attempt stored only when actually sent; refresh assertions added); one LOW stays open and is deferred: a request that never settles keeps the close dialog locked until reload (no client timeout yet). Earlier, before these fixes, plain runs had crashed with the known `Channel closed` worker error while C: had under 1 GB free (open LOW 9 in §7).
- **F1 two-connection concurrency check: NOT RUN** (no disposable PostgreSQL available; runbook `tests/rls/concurrency/README.md`). Still pending with it: cap race between simultaneous closes, close vs cap edit, close vs fund close, move vs LP archive, duplicate-request race, lock-order deadlock freedom.
- **Still pending (not verified by automated tests, catalog checks or the Owner walkthrough):**
  - Cycle 4 browser checks for Deal Lead, External LP and the sandbox workspace.
  - Repeated Escape while saving (the dialog re-open), keyboard-only use of dialogs and the "Move to..." menu, screen-reader output (including board stage counts), contrast.
  - High-volume data: partial-total labels and withheld actions with more than 200 ledger rows per deal or 1000 per fund, and PostgREST's per-parent embedded `limit` used for truncation detection.
  - Retry/idempotency and concurrency on hosted: the single throttled Save in §10.8 completed once and verifies neither.
- **Deferred (optional):** a ~30 s client timeout so a request that never settles does not lock the close dialog until reload.

### 10.7 Hosted migration and catalog results (`closebook-dev`, ref `apyrbibwovzhpvviagqm`)
`npx supabase db push --dry-run` listed only `20261209000001_pipeline_commitments.sql`; `npx supabase db push` (no `--include-seed`, CLI v2.108.0) applied it. `npx supabase migration list` then showed all three versions in both Local and Remote (it compares version numbers, not file content). Read-only catalog queries via `supabase db query --linked` (configuration only, not behaviour):

| Check | Result |
| :--- | :--- |
| Tables | `deals`, `deal_commitments`, `deal_stage_events` exist, owner `postgres`, 0 rows right after the apply |
| RLS | Enabled (not forced) on all three; one SELECT policy each, `TO authenticated`, `auth.uid()` wrapped in a subselect |
| Table privileges | `authenticated`: SELECT only; `anon`, `service_role`, PUBLIC: none; no column-level grants |
| 6 public RPCs | EXECUTE for `authenticated` only; `search_path=""`; 5 write RPCs `SECURITY DEFINER`, `fund_pipeline_summary` `SECURITY INVOKER`; owner `postgres` |
| 13 private pipeline functions | No EXECUTE for any role; `search_path=""`; definer/invoker as in the migration |
| Triggers | All 7 from the migration present and enabled (`trg_10_guard` x3, `trg_20_hard_cap`, `trg_40_audit`, `trg_25_pipeline_guard` on `funds` and `lp_institutions`) |

### 10.8 Owner browser QA on hosted (performed and reported by the user)
Workspace **Alderbrook Capital Partners**, fund **QA Test Fund I**, LP/investor **Alpha_50% Capital**, role Owner. (An earlier version of this section wrongly named Alpha_50% Capital as the workspace.) These are observations, not automated evidence. The QA records were left in place on `closebook-dev`.
- **Board and table:** both views rendered the fund's deals; stage moves and open-amount changes were applied from the UI.
- **Close guard:** with the fund in Planning, recording a close was not available; after switching the fund to Raising it was.
- **Close:** a $15M hard-circle deal recorded a $5M close, leaving **$5M closed + $10M open**; the values persisted after a page reload.
- **Void:** voiding that close returned the deal to **$15M open + $0 closed**; the voided ledger entry stayed visible (retained, not counted).
- **LP detail:** the institution's Pipeline section showed the deal read-only.
- **Audit log:** pipeline events showed readable action labels and UTC timestamps.
- **Console:** the browser console was checked during the walkthrough (user-reported).
- **Fund archive guard:** archiving QA Test Fund I while it held open pipeline was refused. The archive message wording is duplicated: **cosmetic**, not fixed.
- **Throttled Save:** one Save under network throttling completed once. This is NOT evidence for retry, idempotency or concurrency behaviour.

---

## 11. Cycle 5 — Virtual Data Room (Phase 1 backend `37e5aa6`; Phase 2 UI `d3a6ccd`; migration `20261210000001` and `vdr-access` deployed to `closebook-dev`)

### 11.1 Data model and grants
- **Tables (6):** `lp_portal_access` (external user <-> LP institution link), `vdr_folders` (flat, per fund), `vdr_documents` (title, `internal_only`, `current_version_id`), `vdr_document_versions` (one storage object each), `vdr_permissions` (document-level grant to an LP institution), `vdr_access_logs` (append-only signing audit). RLS enabled in the creating migration; `REVOKE ALL` from PUBLIC/`anon`/`authenticated`/`service_role`, then `GRANT SELECT` to `authenticated`; SELECT policies admit only active `owner`/`admin`/`deal_lead` via `(SELECT auth.uid())` + `private.current_user_org_ids(...)`. External LPs read no VDR table directly; they use `list_lp_shared_vdr_documents(p_org)` (title, fund, version number, size, finalized time; no folder names, no institution name).
- **Writes:** all through `SECURITY DEFINER` RPCs (`search_path = ''`, EXECUTE to `authenticated`): `grant_lp_portal_access`, `revoke_lp_portal_access`, `create_vdr_folder`, `rename_vdr_folder` (optimistic `expected_row_version`), `archive_vdr_folder` (`FOLDER_NOT_EMPTY`), `begin_vdr_upload`, `begin_vdr_replacement`, `finalize_vdr_upload`, `share_vdr_document`, `revoke_vdr_permission`, `set_vdr_document_internal_only`, `archive_vdr_document`, `list_lp_shared_vdr_documents`, `authorize_vdr_access`, `authorize_vdr_discard`.
- **service_role-only:** `record_vdr_sign_result(p_attempt_id, p_outcome, p_error_code)` and `finalize_vdr_discard(p_version, p_success)`; EXECUTE revoked from PUBLIC, `anon`, `authenticated`. Called only by the Edge Function.
- **Roles:** owner/admin manage links, sharing, `internal_only`, archive and replacement. Folders (create, rename, archive) are owner/admin only. `deal_lead` may upload (`begin_vdr_upload` forces `internal_only = true` for them), finalize their own upload and discard only their own uploads; they cannot replace, share or archive. Sandbox orgs are denied.
- **PostgREST embeds used by `src/lib/services/vdr.ts`** (constraint names checked against the migration): `vdr_documents_current_version_fk` (aliased `current_version`), `vdr_permissions_document_fk`, `vdr_document_versions_document_fk`. The `current_version` embed was confirmed live on hosted during browser QA (§11.6).

### 11.2 Storage bucket `vdr-documents`
- Private, `file_size_limit = 26214400` (25 MB), `allowed_mime_types = ['application/pdf']`. The migration upserts the bucket row and never enables RLS on or changes ownership of `storage.objects`.
- **One storage policy:** `vdr_documents_insert_own_pending_upload` (`INSERT`, `authenticated`) via `private.vdr_can_insert_object(name)`: the path must be the caller's own `pending`, unexpired version at `org/{org}/doc/{doc}/v/{version}.pdf`. There is no client `SELECT`, `UPDATE` or `DELETE` policy, so clients cannot list, download, overwrite (`upsert: false`) or remove objects. Reads happen only through signed URLs.

### 11.3 Upload and discard lifecycle
1. `begin_vdr_upload` / `begin_vdr_replacement` validate the declared size (1..25 MB) and create a `pending` version with a 1 h upload window; they return `{bucket, storage_path, upload_expires_at}`.
2. The browser uploads with `uploadVdrFile` (`src/lib/supabase/vdr-upload.ts`: `upsert: false`, `contentType: application/pdf`, `cacheControl: 0`).
3. `finalize_vdr_upload` reads `storage.objects.metadata` for that exact path and sets `available` (and `current_version_id`) or `failed` with a reason: `expired`, `object_missing`, `invalid_metadata`, `empty`, `too_large`, `wrong_mime`.
4. **Discard** (failed or abandoned version): `discardVdrVersionAction` -> `vdr-access` `{action:'discard'}` -> `authorize_vdr_discard` (marks `discarding`; another user's live pending upload cannot be discarded before it expires; a version stuck in `discarding` can be re-entered after a 2-minute stale lease) -> service_role `storage.remove` -> `finalize_vdr_discard(success)`. If the object is still/again present, the version becomes `failed` (`object_reappeared`). A `success: true` response can still carry `status: 'failed'`; the UI handles it.
- Version status transitions are guarded by trigger: `pending -> available | failed | discarding`, `failed -> discarding`, `discarding -> discarded | failed`; `available` and `discarded` are final.

### 11.4 `vdr-access` Edge Function (`supabase/functions/vdr-access/`)
- `supabase/config.toml`: `[functions.vdr-access] verify_jwt = true`. `index.ts` additionally verifies the bearer token with `auth.getClaims()` on an anon client, then runs the user-scoped RPC with the caller's JWT. `handler.ts` is pure, dependency-injected logic validated with Zod (tested in `tests/integrations/vdr-access.test.ts`).
- **Sign:** `authorize_vdr_access(p_org, p_document)` re-checks everything live on every call (active membership; for `external_lp` an active link bound to the CURRENT membership id; institution not archived; active grant; `internal_only = false`; document and fund not archived; an `available` current version; not sandbox) and inserts the `authorized` row with watermark metadata. The handler checks bucket, path prefix, path shape, the `/v/{version}.pdf` suffix and the server TTL constant (`VDR_SIGNED_URL_TTL_SECONDS = 60`), signs with service_role, then calls `record_vdr_sign_result`. The URL is returned only after `signed` is recorded; if recording fails, no URL is returned. Retries are new attempts and re-check access.
- **Logs:** one JSON line per event with `fn`, `event`, `action`, `organizationId`, `attemptId`, `outcome` (lowercase error codes such as `path_mismatch`, `storage_sign_error`, `invalid_signed_url`, `record_failed`). Signed URLs, storage paths and tokens are never logged (confirmed in the hosted log audit, §11.6).
- **Watermark:** metadata only (attempt, actor, LP institution id/name, document, version, issue time; never an email), stored in `vdr_access_logs.watermark`. PDFs are NOT stamped.

### 11.5 v1 security boundaries and limitations (honest scope)
- **File checks are declared-only:** size and MIME come from the upload's declared content type and Storage metadata. There is no magic-byte/content inspection and no malware scanning.
- **60 s is the link token lifetime, not a hard cutoff:** browser caches, CDN propagation and already-downloaded copies can outlive it. Individual signed URLs cannot be revoked; revocation stops NEW links.
- **Audit means link issuance, not viewing:** `vdr_access_logs` events are `authorized`, `signed`, `sign_failed`, shown as "Access link issued", "Authorized (signing outcome unknown)" and "Link signing failed". Nothing records "Viewed" or "Downloaded".
- **LP portal does not show the linked institution:** an LP cannot read their link or institution name in v1, so the portal uses the neutral "Shared documents" heading and an empty state that names both possibilities (not linked yet, or linked with nothing shared). Exposing the name needs a new migration (not approved yet).
- **`internal_only` is one-way for grants:** turning it on revokes all active grants (`made_internal`); turning it off does NOT restore them. Likewise, revocations from member removal/suspension/role change, institution archive, fund archive and document archive are never auto-restored.
- **Known edge races (documented, not fixed):** the discard stale lease does not renew; a narrow orphan-object race remains between upload and discard (the reappeared-object check marks the version `failed`).
- **Free plan:** Supabase's global 50 MB upload limit sits above the 25 MB bucket limit.

### 11.6 Hosted verification (`closebook-dev`, performed and reported by the user)
- **Deploy:** migration `20261210000001` applied and `vdr-access` deployed. Catalog/privilege checks: **10/10**. Hosted smoke script (temporary, since deleted): **9/9**.
- **Two-session browser QA** (Owner of **Alderbrook Capital Partners**, fund **QA Test Fund I**, and an External LP user linked to **Beacon Endowment**), all observed working:
  - folder create and rename (`expectedRowVersion`); archive of a non-empty folder refused (`FOLDER_NOT_EMPTY`);
  - non-PDF rejected; a shareable PDF and an `internal_only` PDF uploaded;
  - hosted PostgREST composite FK embed (`current_version`) worked;
  - LP invite acceptance, then the honest unlinked empty state; LP sidebar shows only "Shared Documents"; direct internal route URLs redirect to `/vdr`;
  - Portal access linking (single-link picker guard); selective sharing: the LP saw no folder names and not the `Internal Legal Memo`;
  - `Open PDF` opened without a pop-up block in Chrome; the signed URL stopped working after about 70 s (`400 InvalidJWT`);
  - "Access link issued" history shown honestly for both Owner and LP;
  - replacement: `v2` became current and the LP was served the new version id;
  - manual LP revocation removed the document from the LP view immediately;
  - `vdr-access` logs: HTTP 200, only `fn`, `event`, `action`, `organizationId`, `attemptId`, `outcome`; no signed URLs, storage paths or tokens.
- These are user-reported observations, not automated evidence.

### 11.7 Gates and open follow-ups
- Gates on `d3a6ccd`: `npx tsc --noEmit` 0, `npm run lint` 0, `npx vitest run` 604/604 (43 files), `deno check --no-lock --config supabase/functions/vdr-access/deno.json supabase/functions/vdr-access/index.ts` 0, `npm run build` 0 (placeholder env). Phase 1 and Phase 2 security reviews: PASS.
- **Non-blocking follow-ups:**
  - L2: Safari may block the pop-up opened after the async sign call; the pop-up hint behaviour is untested outside Chrome.
  - After a folder rename, the earlier "folder created" banner can stay visible (cosmetic).
  - `deno check` was added to CI in Cycle 6 (Gate 5).
  - LP institution name in the portal needs a migration (§11.5).
  - Not checked in a browser: Deal Lead VDR flows, sandbox VDR, Safari/Firefox.
  - Cycle 4 F1 two-connection concurrency check: still **NOT RUN** (§10.6).

---

## 12. Cycle 6 — Signed Email & Meeting Sync (merged in `13bd36f`; migration `20261211000001` on `closebook-dev`; sync functions not claimed as deployed)

Scope: a **synthetic** provider only. No Gmail/Outlook OAuth, sending, attachments, HTML, manual matching or AI.

### 12.1 Endpoints
- **`sync-ingest`** (`verify_jwt = false`): headers `X-Closebook-Connection` (strict UUID), `-Key-Version`, `-Timestamp` (unix s), `-Signature: v1=<hex>`. Signature = HMAC-SHA256(secret, `v1:<ts>:<connection>:<keyVersion>:` + raw body bytes). Order: headers -> ±300 s window -> streamed body capped at 128 KiB (with or without `Content-Length`) -> key lookup -> master-key check -> decrypt -> HMAC -> UTF-8/JSON/Zod -> `ingest_sync_event`.
- Responses: 200 `accepted` (`applied`, `duplicate`, `stale_ignored`, `deleted`, `tombstoned`, `already_deleted`, `ignored_after_delete`); 401 one uniform body; 409 `EVENT_ID_CONFLICT`; 413; 422 (incl. `BODY_TEXT_TOO_LARGE`, any `organization_id`); 500 retryable. Logs carry an allow-list of ids and outcomes only.
- **`sync-connections`** (`verify_jwt = true` + `getClaims()`): `create` / `rotate`, user-scoped RPCs, no service_role. The secret is returned once. Disable is a direct RPC from a Server Action.

### 12.2 Keys, rotation and master-key recovery
- AES-256-GCM, AAD = org | connection | key version; master key `SYNC_KEY_ENCRYPTION_KEY` (32 random bytes, base64) is an Edge secret. Back it up.
- Rotation: 24 h grace (default) or `none` for a suspected leak. Disable is one-way and erases key material.
- `kek_check` (truncated, domain-separated SHA-256 of the master key) is stored per connection. On mismatch or unsupported `kek_version`, ingest returns **500** and logs `master_key_mismatch`.
- **Runbook for `master_key_mismatch`: restore the OLD master key** (`supabase secrets set`). Senders retry, so nothing is lost. Do **not** rotate connections under the wrong key: old-secret deliveries would get a non-retryable 401, and the 24 h grace would not help because the previous ciphertext is still under the old master key.
- Master-key rotation is not built; it needs a `previous_kek_version` column first.

### 12.3 Ordering, idempotency and locking
- Event id and communication id are scoped to the connection. Same event id and content = `duplicate`; different content = 409. Upserts apply only if `(provider_updated_at, event_id)` is strictly newer.
- **Delete wins and is final.** A delete always tombstones an active row and stores the delete event's own `updated_at`. A later upsert is `ignored_after_delete`; no UPDATE touches a tombstone. (L4: two deletes keep whichever arrived first; hidden, so accepted.)
- The tombstone keeps ids and timestamps only; text and participants are removed.
- Locks: ingest takes a shared advisory lock then `FOR SHARE`; rotate/disable check ownership **without a lock**, then take the exclusive advisory lock and `FOR UPDATE`, so a waiting disable is not starved and a foreign tenant's id cannot throttle ingest. Ingest has `lock_timeout = '5s'` (retryable 500).

### 12.4 Matching and visibility
- Exact `lower(btrim(email))` match to an active contact under an active institution; 2+ = `ambiguous`; internal member; else `unknown`. Matching happens at ingest only ("Matched when received").
- **Deal Lead rule (strict):** visible only if matched AND `unknown_participant_count = 0`, enforced on both tables. Known limit: the body of a visible item can still quote a third-party address.

### 12.5 Accepted risks and deferrals
- **No rate limiting** (deferred). A well-formed unauthenticated request costs one key lookup, and timing can hint that a connection id exists.
- **N2:** during a master-key misconfiguration (or a junk `kek_check` an Owner created) an unauthenticated caller sees 500 instead of 401 for that id. No secret is revealed.
- `webhook_events` retention is **30 days by policy; the purge job is not built**.

### 12.6 Local evidence
Gates on the final tree: `tsc` 0, `npm run lint` 0, `npm test` 0 (`870` tests, `53` files), `deno check` 0 for all three functions, `npm run build` 0 (copy without `.env.local`, placeholder env). Security review: Phase 1 PASS (M1, M2, then N1 fixed), Phase 2 PASS (M1 fixed). CI passed on the merge commit `13bd36f`.

### 12.7 PENDING / NOT YET RUN
- `sync-ingest` / `sync-connections` deploy status and the manual checks below. The migration itself is on `closebook-dev`.
- Real Deno streaming and `cancel()`; hosted gateway behaviour with `verify_jwt = false`; bundling of `../_shared`; `getClaims()`; secret injection; PostgREST cursor/timestamp formats.
- Two-session concurrency: parallel duplicates, rotate/disable racing ingest, lock fairness, deadlock freedom.

### 12.8 Deploy and manual QA (user runs; synthetic data only)
1. `supabase link --project-ref apyrbibwovzhpvviagqm`, then `supabase db push`.
2. Set `SYNC_KEY_ENCRYPTION_KEY` (32 random bytes, base64) with `supabase secrets set`; store a copy in a password manager.
3. `supabase functions deploy sync-connections`; `supabase functions deploy sync-ingest --no-verify-jwt`. Confirm in the dashboard that only `sync-ingest` has JWT verification off.
4. Contacts: `dana.whitfield@beaconendowment.example` (Beacon Endowment), `rafael.ortiz@solsticepension.example` (Solstice Municipal Pension). Create a connection and set `CLOSEBOOK_SYNC_SIGNING_SECRET`, `_INGEST_URL`, `_CONNECTION_ID`, `_KEY_VERSION`.
5. Clean meeting: `node tests/integrations/tools/send-synthetic-event.mjs --host dana.whitfield@beaconendowment.example --attendee rafael.ortiz@solsticepension.example --event-id evt_clean_1 --id mtg_clean_1` -> `applied`; Owner and Deal Lead see it on both LP timelines.
6. Unknown attendee: run with defaults -> Owner sees 4 participants; Deal Lead sees nothing and the direct URL is not-found.
7. Repeat -> `duplicate`; same `--event-id` with `--subject x` -> 409; new event id with older `--updated-at` -> `stale_ignored`; `--type delete` -> gone for both; later upsert -> `ignored_after_delete`.
8. `--tamper` -> 401; `--timestamp-offset -600` -> 401; `--pad-bytes 200000 --chunked` -> 413 (a connection reset is possible; record it).
9. Rotate 24 h (old and new keys accepted), rotate `none` (old 401), disable (401).
10. `--repeat 10` with a new event id -> exactly one `applied`, nine `duplicate`.
11. Commit-order check (L7): start a burst, click Disable, wait for it to succeed, then send again -> must be 401. Do not compare `received_at` with `disabled_at`: both are transaction start times.
12. Roles and UI: Deal Lead has no sync/unmatched links and gets restricted cards with no `list_sync_connections` call; External LP is redirected from all three routes; sandbox writes are disabled; HTML in a body shows as text; function logs contain only allowed fields.

---

## 13. Cycle 7 — AI Suggestions with Human Review (merged in `691f559`; migration `20261222000001` and `ai-extract` deployed to `closebook-dev`)

Scope (approved, narrower than the original roadmap): a **soft-circle amount** and the **verbatim sentence** it came from. No sentiment, objections, next steps, hard circles or closes. Extraction runs only when a user clicks Analyze.

### 13.1 Table and visibility
- `ai_suggestions`: source version (`source_event_id` = `communications.last_provider_event_id`), proposed cents, currency, quote, model, status, final cents, requester and decider. One row per (communication, deal, source version).
- SELECT requires an internal role AND a source communication the caller can see now, so the strict Deal Lead rule and tombstones are inherited, not copied. The RPCs bypass RLS, so `private.ai_source_visible` mirrors those policies: **change both together**.
- Guard trigger: proposal, identity and model are frozen; only `pending` can move; the quote can only become NULL.
- **F2 closed:** the same migration revokes every `service_role` grant on `organizations`, `organization_members`, `organization_invitations` and `audit_logs`.

### 13.2 RPCs (`SECURITY DEFINER`, `search_path = ''`)
| RPC | Caller | Rules |
| :--- | :--- | :--- |
| `authorize_ai_extraction` | `authenticated` | Role, sandbox, visibility, eligible deal whose LP took part, text present and <= 16 KiB, 20 requests per org per 24 h. Returns an existing suggestion without using quota |
| `record_ai_suggestion` | `service_role` only | Re-checks requester, source version (`FOR SHARE`), exact quote (`strpos`), fund currency. `ON CONFLICT DO NOTHING` |
| `approve_ai_suggestion` | `authenticated` | Locks communication, then suggestion, then calls `move_deal_stage`. Same user + same amount replays; anything else decided is `ALREADY_DECIDED` |
| `dismiss_ai_suggestion` | `authenticated` | Same visibility rules |

- **No downgrade:** `move_deal_stage` itself allows `hard_circle -> soft_circle`. Approval accepts only `prospect`, `engaged` or `soft_circle`, at the exact `row_version` it passes on, so a concurrent move to hard circle ends in `STALE_WRITE`.
- **Source change or delete:** `trg_50_ai_supersede` clears quotes and marks pending rows `superseded` inside the ingest transaction. An already approved amount stays: it is the user's decision.
- The quota counts authorized requests, including ones where Gemini then fails.

### 13.3 `ai-extract` Edge Function
- `verify_jwt = true` + `getClaims()` -> authorize as the user -> Gemini -> Zod -> quote and money checks -> record as `service_role`. The SDK (`npm:@google/genai@3.12.0`) is imported only in `index.ts`.
- Secrets: `GEMINI_API_KEY` (missing -> `NOT_CONFIGURED`, no quota used), optional `GEMINI_MODEL` (default `gemini-helium`).
- Sent to Google: kind, date, subject and body. Never the participant list or ids. The body itself may contain names. Free-tier content may be used by Google and seen by reviewers: **synthetic data only**.
- 30 s per attempt, 2 attempts, 40 s overall. Only `finishReason = STOP` proceeds.
- `evidence.ts` widens the model's quote to the whole enclosing sentence before it is stored, so a clipped quote does not hide a negation in the same sentence ("we can no longer commit $25 million"). A blank line ends a sentence only after `.`, `!` or `?`; an unlisted abbreviation can still split one. Over 1000 characters, or the same quote in different sentences, is rejected.
- `amount.ts` uses BigInt and accepts one money figure and one currency per sentence. Ranges, a second figure, another recognised currency, an unscaled amount under 100,000 or an amount cut out of a longer one give `no_commitment_found`. Known safe misses: "increase from $15M to $25M", "$25 million alongside our $1 billion platform", a USD amount in a sentence that says "Canadian".
- **The reviewer is the only control for meaning.** Code does not detect a negated or conditional commitment, a negation in a neighbouring sentence, or a currency stated elsewhere in the message.
- Logs: ids, outcome, model, finish reason, latency, sizes and token counts only.

### 13.4 Audit
`ai_suggestion.requested`, `.approved`, `.edited_and_approved`, `.dismissed`, `.superseded`. Metadata is deal id and model; never quotes or amounts. Approval also writes the normal deal event. `audit-display.ts` has an explicit allow-list for this prefix. Accepted: Deal Leads can read every audit row, so they can infer that a message they cannot see was analyzed for a deal (no text, amount or message id).

### 13.5 App layer
`src/lib/schemas/ai-suggestions.ts`, `src/lib/services/ai-suggestions.ts`, `src/actions/ai-suggestions.ts`. Actions use the cookie-bound client only. `countPendingSuggestions` returns `null` (not 0) when unknown.

### 13.6 Local evidence
Gates on the final tree: `tsc` 0, `npm run lint` 0, Vitest 0 (`1262` tests, `58` files), `deno check` 0 for all four functions, `npm run build` 0 (placeholder env). Security review: PASS, then PASS again after fixes; the last fixes (N1-N3, quote widening and money parsing) were checked by tests and a separate probe, not by a third review.

The real `index.ts` was also run on Deno 2.9 against local stub servers (fake Supabase and fake Gemini): forged JWT, sandbox, 400/429/503, blocked, truncated, fabricated quote, nothing found, a hung provider (40 s timeout) and success. This proves the wiring, not model quality.

### 13.7 PENDING / NOT YET RUN
- **Done (user-reported):** hosted deploy and a browser check of the review flow against live `gemini-helium`.
- Still open: extraction quality over many messages, and injection resistance with a live model.
- **No global cost ceiling:** the quota is per organization and a user can create several. Keep a budget or quota cap set at Google.
- Two-connection checks: double approve, approve racing ingest or a hard-circle move, parallel requests at the quota limit.

### 13.8 Deploy order (for a new environment; user runs)
1. Finish the Cycle 6 deploy (§12.8). 2. `supabase db push`. 3. Set a spend or quota cap on the Google project, then `supabase secrets set GEMINI_API_KEY=...`. 4. `supabase functions deploy ai-extract`. 5. Send a synthetic email with `send-synthetic-event.mjs --body-text "We are pleased to commit $25 million to the fund."`, then Analyze, Edit & approve, and check the pipeline and activity log.

---

## 14. Cycle 8.1 — Truth & Foundation (branch `cycle-8-1-truth-foundation`; migration `20261230000001`; NOT on hosted yet)

### 14.1 Audit log: invitee emails hidden from Deal Leads
M2-M7 write an email into `audit_logs.metadata` in three places only (`member.invited`, `member.invitation_superseded`, `member.invitation_revoked`), always with `entity_type = 'organization_invitation'` and the key `email`. The old policy let every internal role read them through PostgREST. Two policies replace it:

| `audit_logs` SELECT | Owner/Admin | Deal Lead | External LP, non-member | Anon, `service_role` |
| :--- | :--- | :--- | :--- | :--- |
| `audit_logs_select_owner_admin`, `audit_logs_select_deal_lead` | All rows of the org | All except invitation rows and any row with an `email` key | 0 rows | Denied |

- Audit rows are immutable, so old rows are hidden, not rewritten. Writes stay denied for everyone.
- **Until `20261230000001` is on hosted, Deal Leads there can still read invitee emails.** Push it soon after merge.
- **Rule for new audit events:** put ids and field names in metadata, never an address. A new key such as `invitee_email` would not be caught by the policy; `tests/rls/audit-invitee-privacy.rls.test.ts` checks the rows it generates (seed, invites, deals, LP contacts, portal links, roles), but not sync, AI or VDR document events.
- The policy follows the role in each workspace: someone who is Deal Lead in one and Owner in another still sees invitations in the second.

### 14.2 Sandbox sign-in guard (`signInSandboxAction`)
- Lands only in a workspace with `is_sandbox = true` (canonical slug first, then any other). It never falls back to a real workspace or `/app`.
- No sandbox, a query error, a malformed row or a thrown error returns `SANDBOX_AUTH_FAILED` and signs out with `scope: "local"`. Global scope would end the session of every other visitor, because they share one demo account.
- Known edge: if a visitor signs in as themselves in another tab and then launches the demo from an old login tab, a failed launch also signs that browser out. Their other sessions are untouched.
- Open: the shared demo user can still change its own password. Fix before a public demo.

### 14.3 Response headers (`next.config.ts`, every route)
`Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`. This stops another site framing the Approve button. **It is not protection against script injection:** there is no `script-src`.

### 14.4 Hosted step (user runs)
`supabase db push` applies `20261230000001`; any order with the app deploy. Then, as a Deal Lead, open the Activity log and check that no invitation event is listed.

### 14.5 Local evidence
`tsc` 0, `npm run lint` 0, `npm test` 0 (`1328` tests, `62` files), `npm run build` 0 (placeholder env). Policies tested in PGlite only. `npm audit` reports 7 findings: 2 critical (vitest, tinypool: test tools), 2 high (zod, postcss), 3 moderate (next, minimatch, `@vitest/mocker`). `next` and `zod` are runtime dependencies. All were there before the six new packages; the fixes for all but minimatch are major upgrades and need their own PR.
