# Closebook — System Architecture (`docs/ARCHITECTURE.md`)

> **Living Document Rule:** Keep this file **under 120 lines**. Every agent MUST read this file before scanning directories.
> **Current State:** Cycle 1 Complete (Next.js 15 App Router, `@supabase/ssr` 3-client pipeline, `server-only` + Zod env/common contracts, Vitest & GitHub Actions CI active; SQL schema & Auth begin in Cycle 2).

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
1. **Database-Enforced Multi-Tenancy:** Every tenant table (starting Cycle 2) carries `organization_id`, composite indexes, RLS policies using `(SELECT auth.uid())`, and `BEFORE UPDATE` triggers blocking self-role escalation.
2. **Zero Secret Leakage:** `src/lib/supabase/server.ts` and `src/lib/schemas/env.server.ts` enforce compile-time `import "server-only"`, while `publicEnvSchema` blocks `sb_secret_*` and `service_role` JWTs from `NEXT_PUBLIC_*` vars.
3. **Strict Validation & Idempotency:** Zod validates every boundary (`http:`/`https:` URLs, non-`-0` integer cents, explicit-TZ timestamps, forms, actions, webhooks, and Gemini JSON). Syncs deduplicate on unique provider IDs.
4. **Human-in-the-Loop AI:** AI extractions are stored as `pending` suggestions and NEVER mutate live deal stages or commitment totals without an explicit user click.

## 2. Repository & Subagent Ownership Map

| Path / Glob | Owner | Purpose |
| :--- | :--- | :--- |
| `AGENTS.md`, `docs/*.md`, root toolchain & `src/middleware.ts` | `Orchestrator` | Constitution, living docs, build/lint/test/CI configs (`playwright` deferred to Cycle 8) & middleware entry |
| `.agents/agents/*.md` | `Orchestrator` | 5 specialized read-only & write-scoped subagent definitions |
| `supabase/migrations/**`, `supabase/seed.sql` | `db-backend-builder` | Versioned SQL schemas, indexes, RLS policies, triggers, synthetic seeds (starts Cycle 2) |
| `src/lib/supabase/**`, `src/lib/schemas/**` | `db-backend-builder` | `@supabase/ssr` client/server/middleware helpers & shared Zod/env/currency/UTC contracts |
| `src/lib/services/**`, `src/actions/**` | `db-backend-builder` | Domain read/write services & authenticated, Zod-validated Server Actions |
| `src/app/api/**` *(excl. `webhooks/**`)* | `db-backend-builder` | User-scoped Route Handlers (e.g., audited VDR signed URL endpoints) |
| `supabase/functions/**`, `src/lib/sync/**` | `integrations-ai-builder` | Edge Functions & idempotent external email/calendar/VDR sync workers |
| `src/lib/ai/**`, `src/app/api/webhooks/**` | `integrations-ai-builder` | Gemini structured extraction pipelines & HMAC-verified webhook receivers |
| `src/components/**` (incl. `ui/utils.ts`), `src/hooks/**` | `ui-builder` | Institutional light-mode `shadcn/ui` primitives, layouts, forms & HITL review cards |
| `src/app/**/{page,layout,loading,error,not-found}.tsx`, `globals.css` | `ui-builder` | Next.js App Router RSC views, design tokens (`tabular-nums`), skeletons & error boundaries |
| `tests/{backend,rls}/**` | `db-backend-builder` | Vitest unit tests (`34` passing in Cycle 1) & cross-tenant RLS isolation suites |
| `tests/{integrations,ai}/**` | `integrations-ai-builder` | Webhook signature, replay idempotency & Gemini Zod/HITL Vitest suites |
| `tests/e2e/**` | `ui-builder` | Playwright end-to-end institutional user journeys (Cycle 8) |

## 3. Eight-Cycle Production Roadmap

| Cycle | Milestone | Core Deliverables | Status |
| :--- | :--- | :--- | :--- |
| **Cycle 0** | **Engineering Constitution** | `AGENTS.md`, 5 subagents in `.agents/agents/`, 4 living docs in `docs/`. | **Done** |
| **Cycle 1** | **Foundation, Supabase SSR, Vitest & CI** | Next.js 15 + TS strict + Tailwind/`shadcn/ui` light-mode shell; `server-only` + Zod env/common schemas; `@supabase/ssr` client/server/middleware; Vitest (`34` tests) & GitHub Actions CI. | **Done** |
| **Cycle 2** | **Multi-Tenant Auth, Orgs, RBAC & RLS** | Sign-in/sign-up/callback flows; `organizations`, `organization_members`, `audit_logs` migrations; `(SELECT auth.uid())` RLS; `BEFORE UPDATE` role-escalation triggers; org onboarding/switcher & RLS tests. | **Next** |
| **Cycle 3** | **Funds & Institutional LP Directory** | `funds`, `lp_institutions`, `lp_contacts` schemas & RLS; mandate filtering, search & pagination; purely fictitious institutional seed data. | Pending |
| **Cycle 4** | **Capital Formation Pipeline & Commitments** | `deals`, `deal_commitments`, `deal_stage_events`; Kanban + tabular pipeline; soft-circle, hard-circle & closed ledger; fund close analytics. | Pending |
| **Cycle 5** | **Virtual Data Room (VDR) & Audit Trail** | Private Storage bucket `vdr-documents`; `vdr_folders`, `vdr_documents`, `vdr_permissions`, `vdr_access_logs`; signed URLs & watermark metadata. | Pending |
| **Cycle 6** | **Idempotent Email & Meeting Sync** | HMAC-verified webhooks; `webhook_events` & `communications` with provider-ID `ON CONFLICT` idempotency; synced LP timeline. | Pending |
| **Cycle 7** | **Human-in-the-Loop AI Intelligence** | Gemini structured Zod extraction (`ai_suggestions` with `status = 'pending'`), verbatim quotes, Approve / Edit & Approve / Dismiss UI + audit log. | Pending |
| **Cycle 8** | **Roadshows, Executive Analytics & E2E** | `roadshows`, `roadshow_meetings`, AI pre-meeting LP briefs, GP executive fundraising dashboard, Playwright E2E suite & final security hardening. | Pending |
