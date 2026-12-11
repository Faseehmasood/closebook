# Closebook — System Architecture (`docs/ARCHITECTURE.md`)

> **Living Document Rule:** Keep this file **under 120 lines**. Every agent MUST read this file before scanning directories.
> **Current State:** Cycle 5 (Virtual Data Room) on branch `cycle-5-vdr`, not yet pushed or merged: Phase 1 backend + `vdr-access` Edge Function `37e5aa6`, Phase 2 UI `d3a6ccd`. Cycle 4 is merged to `main` (`24a5222`). All four migrations (`20261203000001`, `20261208000001`, `20261209000001`, `20261210000001`) and the `vdr-access` function are deployed to `closebook-dev`, without seed data. Cycle 5 hosted catalog checks (10/10), hosted smoke test (9/9) and two-user browser QA (Owner + External LP) were run and reported by the user (`docs/BACKEND.md` §11.6). `604` Vitest tests in `43` files. Still NOT RUN: Cycle 4 F1 two-connection concurrency check (§10.6). Other pending items: `docs/BACKEND.md` §9.4-9.5, §10.6, §11.7; Auth config: §8.

## 1. System Overview

**Closebook** is a multi-tenant, AI-native institutional B2B SaaS platform for **Private Markets Capital Formation & Investor Relations** (GP fundraises, LP pipeline CRM, Virtual Data Rooms, AI email/meeting intelligence, and investor roadshows).

```mermaid
flowchart LR
  REQ["Browser Request"] -->|Cookies| MW["src/middleware.ts\nupdateSession (auth.getUser)"]
  MW --> UI["Next.js App Router UI\n(RSC + Client Leaves)"]
  UI -->|Typed Server Actions + Zod| SA["Server Actions & API\n(@supabase/ssr + server-only)"]
  SA -->|JWT + RLS (initPlan)| DB[("Supabase Postgres\n+ Private VDR Storage")]
  EXT["External Providers"] -->|HMAC + Idempotent| WH["Webhooks & Sync\n(Scoped service_role)"]
  WH --> AI["Gemini Structured Output\n(Zod Validated)"]
  AI -->|status = 'pending' ONLY| DB
```

### Core Trust & Isolation Invariants
1. **Database-Enforced Multi-Tenancy:** Every tenant table carries `organization_id`, composite indexes, RLS policies using `(SELECT auth.uid())`, and `BEFORE UPDATE` triggers blocking self-role escalation. Cycle 2 tables: `organizations`, `organization_members`, `organization_invitations`, `audit_logs`; all writes beyond owner/admin edits go through `SECURITY DEFINER` RPCs (`search_path = ''`, EXECUTE revoked from `PUBLIC`/`anon`).
   - **Invitations are consent-based:** pending invites live in `organization_invitations` keyed by normalized email (no `auth.users` lookup at invite time, uniform response, so no account enumeration). `accept_organization_invite` requires a confirmed, live, non-anonymous, non-SSO, non-banned caller whose email matches. Invites expire after 14 days and require the inviter to still be authorized. This is only as strong as Supabase Auth "Confirm email" being ON: pinned for local in `supabase/config.toml` (unverified by CLI), hosted observed ON but must be re-checked (`docs/BACKEND.md` §8).
   - **Sandbox demo:** the shared demo user may only belong to `is_sandbox = true` orgs, which are locked against member/org/invite and CRM mutation (only a trusted local seed session may write).
   - **CRM (Cycle 3):** direct writes under RLS + column grants (no RPCs); composite `(organization_id, id)` keys for cross-table links; funds and LP institutions are archive-only; `anon` and `service_role` have no privileges on CRM tables.
   - **Pipeline (Cycle 4):** read-only table grants; every write is a `SECURITY DEFINER` RPC that authorizes (uid, active role, sandbox) before any lookup. Closed money moves out of a deal's open amount into an append-only ledger in one transaction (buckets never overlap); the hard cap holds fund-wide under a fund-row lock; closes are idempotent via `client_request_id`. Only owner/admin close, void, release or reopen; `deal_lead` works through `hard_circle`.
   - **VDR (Cycle 5):** 6 tables (`lp_portal_access`, `vdr_folders`, `vdr_documents`, `vdr_document_versions`, `vdr_permissions`, `vdr_access_logs`), SELECT-only grants for the internal team (owner/admin/deal_lead), every write via `SECURITY DEFINER` RPCs. Private bucket `vdr-documents` (25 MB, `application/pdf`) has ONE storage policy: `INSERT` of the caller's own pending upload path. No client `SELECT`/list/download on the bucket. Lifecycle: `begin_vdr_upload` -> client upload -> `finalize_vdr_upload` (checks object metadata) or discard. Signing and discard run in the `vdr-access` Edge Function (`verify_jwt = true` + `getClaims()`): a user-scoped RPC authorizes live (membership, LP link, grant, `internal_only`, archive state) and logs `authorized`, then service_role signs a 60 s URL and records exactly one outcome (`signed` XOR `sign_failed`). No URL is returned unless `signed` was recorded. External LPs see only granted documents via `list_lp_shared_vdr_documents` and are redirected from every internal route to `/vdr`.
2. **Zero Secret Leakage:** `src/lib/supabase/server.ts` and `src/lib/schemas/env.server.ts` enforce compile-time `import "server-only"`, while `publicEnvSchema` blocks `sb_secret_*` and `service_role` JWTs from `NEXT_PUBLIC_*` vars.
3. **Strict Validation & Idempotency:** Zod validates every boundary (`http:`/`https:` URLs, non-`-0` integer cents, explicit-TZ timestamps, forms, actions, webhooks, and Gemini JSON). Syncs deduplicate on unique provider IDs.
4. **Human-in-the-Loop AI:** AI extractions are stored as `pending` suggestions and NEVER mutate live deal stages or commitment totals without an explicit user click.

## 2. Repository & Subagent Ownership Map

| Path / Glob | Owner | Purpose |
| :--- | :--- | :--- |
| `AGENTS.md`, `docs/*.md`, root toolchain & `src/middleware.ts` | `Orchestrator` | Constitution, living docs, build/lint/test/CI configs (`playwright` deferred to Cycle 8) & middleware entry |
| `.agents/agents/*.md` | `Orchestrator` | 5 specialized read-only & write-scoped subagent definitions |
| `supabase/config.toml` | `Orchestrator` | Local Supabase CLI config pinning Auth email-confirmation settings and `[functions.vdr-access] verify_jwt = true` (ownership not yet assigned in AGENTS.md) |
| `supabase/migrations/**`, `supabase/seed.sql` | `db-backend-builder` | Versioned SQL schemas, indexes, RLS policies, triggers, synthetic seeds (starts Cycle 2) |
| `src/lib/supabase/**`, `src/lib/schemas/**` | `db-backend-builder` | `@supabase/ssr` client/server/middleware helpers & shared Zod/env/currency/UTC contracts |
| `src/lib/services/**`, `src/actions/**` | `db-backend-builder` | Domain read/write services & authenticated, Zod-validated Server Actions |
| `src/app/api/**` *(excl. `webhooks/**`)* | `db-backend-builder` | User-scoped Route Handlers (VDR signing is NOT here: it lives in the `vdr-access` Edge Function) |
| `supabase/functions/**`, `src/lib/sync/**` | `integrations-ai-builder` | Edge Functions (Cycle 5: `vdr-access`, Deno, checked with `deno check`, excluded from `tsc`) & idempotent external sync workers |
| `src/lib/ai/**`, `src/app/api/webhooks/**` | `integrations-ai-builder` | Gemini structured extraction pipelines & HMAC-verified webhook receivers |
| `src/components/**` (incl. `ui/utils.ts`), `src/hooks/**` | `ui-builder` | Institutional light-mode `shadcn/ui` primitives, layouts, forms & HITL review cards |
| `src/app/**/{page,layout,loading,error,not-found}.tsx`, `globals.css` | `ui-builder` | Next.js App Router RSC views, design tokens (`tabular-nums`), skeletons & error boundaries |
| `tests/{backend,rls}/**` | `db-backend-builder` | Vitest unit tests & PGlite-based cross-tenant RLS isolation suites (`604` passing total after Cycle 5, all suites; harness in `tests/rls/helpers/` auto-loads all migrations) |
| `tests/{integrations,ai}/**` | `integrations-ai-builder` | Webhook signature, replay idempotency & Gemini Zod/HITL Vitest suites |
| `tests/ui/**` | `ui-builder` | Vitest render tests (`react-dom/server`, node environment) for audit and pipeline views and dialogs (added in Cycle 4; extends the original ownership list) |
| `tests/e2e/**` | `ui-builder` | Playwright end-to-end institutional user journeys (Cycle 8) |

## 3. Eight-Cycle Production Roadmap

| Cycle | Milestone | Core Deliverables | Status |
| :--- | :--- | :--- | :--- |
| **Cycle 0** | **Engineering Constitution** | `AGENTS.md`, 5 subagents in `.agents/agents/`, 4 living docs in `docs/`. | **Done** |
| **Cycle 1** | **Foundation, Supabase SSR, Vitest & CI** | Next.js 15 + TS strict + Tailwind/`shadcn/ui` light-mode shell; `server-only` + Zod env/common schemas; `@supabase/ssr` client/server/middleware; Vitest (`34` tests) & GitHub Actions CI. | **Done** |
| **Cycle 2** | **Multi-Tenant Auth, Orgs, RBAC & RLS** | Sign-in/sign-up/callback flows; `organizations`, `organization_members`, `audit_logs` migrations; `(SELECT auth.uid())` RLS; `BEFORE UPDATE` role-escalation triggers; org onboarding/switcher & RLS tests. Added `organization_invitations`, sandbox demo org isolation, last-owner lock. | **Done** (audit PASS; LOW items open) |
| **Cycle 3** | **Funds & Institutional LP Directory** | `funds`, `lp_institutions`, `lp_contacts` schemas & RLS; mandate filtering, search & pagination; purely fictitious institutional seed data. | **Done** (audit PASS; migration on `closebook-dev`; some live checks pending) |
| **Cycle 4** | **Capital Formation Pipeline & Commitments** | `deals`, `deal_commitments`, `deal_stage_events`; Kanban + tabular pipeline; soft-circle, hard-circle & closed ledger; fund close analytics. Built: deal RPCs, whole-fund hard cap, idempotent closes, pipeline board/table/detail screens, audit-log UI follow-up. | **Done, merged** (`24a5222`; Owner QA reported; other roles pending; F1 NOT RUN) |
| **Cycle 5** | **Virtual Data Room (VDR) & Audit Trail** | Private bucket `vdr-documents`; `lp_portal_access`, `vdr_folders`, `vdr_documents`, `vdr_document_versions`, `vdr_permissions`, `vdr_access_logs`; `vdr-access` Edge Function (60 s signed URLs, discard); watermark metadata (not stamped into PDFs); LP portal. | **Built on `cycle-5-vdr`, pre-PR** (deployed to `closebook-dev`; two-user QA reported) |
| **Cycle 6** | **Idempotent Email & Meeting Sync** | HMAC-verified webhooks; `webhook_events` & `communications` with provider-ID `ON CONFLICT` idempotency; synced LP timeline. | Pending |
| **Cycle 7** | **Human-in-the-Loop AI Intelligence** | Gemini structured Zod extraction (`ai_suggestions` with `status = 'pending'`), verbatim quotes, Approve / Edit & Approve / Dismiss UI + audit log. | Pending |
| **Cycle 8** | **Roadshows, Executive Analytics & E2E** | `roadshows`, `roadshow_meetings`, AI pre-meeting LP briefs, GP executive fundraising dashboard, Playwright E2E suite & final security hardening. | Pending |
