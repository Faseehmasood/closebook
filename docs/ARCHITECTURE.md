# Closebook — System Architecture (`docs/ARCHITECTURE.md`)

> **Living Document Rule:** Keep this file **under 120 lines**. Every agent MUST read this file before scanning directories.
> **Current State:** Cycle 0 (Constitution, Subagents & Living Docs initialized; application code starts in Cycle 1).

## 1. System Overview

**Closebook** is a multi-tenant, AI-native institutional B2B SaaS platform for **Private Markets Capital Formation & Investor Relations** (GP fundraises, LP pipeline CRM, Virtual Data Rooms, AI email/meeting intelligence, and investor roadshows).

```mermaid
flowchart LR
  UI["Next.js App Router UI\n(RSC + Client Leaves)"] -->|Typed Server Actions + Zod| SA["Server Actions & API\n(@supabase/ssr User Client)"]
  SA -->|JWT + RLS (initPlan)| DB[("Supabase Postgres\n+ Private VDR Storage")]
  EXT["External Providers\n(Email / Calendar / VDR)"] -->|HMAC Verified + Idempotent| WH["Webhooks & Sync Workers\n(Scoped service_role)"]
  WH --> AI["Gemini Structured Output\n(Zod Validated)"]
  AI -->|status = 'pending' ONLY| DB
```

### Core Trust & Isolation Invariants
1. **Database-Enforced Multi-Tenancy:** Every tenant table carries `organization_id`, composite indexes, RLS policies using `(SELECT auth.uid())`, and `BEFORE UPDATE` triggers blocking self-role escalation.
2. **Zero Secret Leakage:** User-facing Server Actions and routes exclusively use the cookie-bound `@supabase/ssr` client. `SUPABASE_SERVICE_ROLE_KEY` is restricted to signature-verified webhooks and background/Edge workers.
3. **Strict Validation & Idempotency:** Zod validates every boundary (forms, actions, routes, webhooks, env vars, and Gemini JSON). Syncs/webhooks deduplicate on unique provider IDs.
4. **Human-in-the-Loop AI:** AI outputs (`sentiment`, `objections`, `indicated_commitment`, `next_steps`) are stored as `pending` suggestions and NEVER mutate live deal stages or commitment totals without an explicit user click.

## 2. Repository & Subagent Ownership Map

| Path / Glob | Owner | Purpose |
| :--- | :--- | :--- |
| `AGENTS.md`, `docs/*.md` | `Orchestrator` | Engineering constitution & living architecture/backend/frontend/interview docs |
| `.agents/agents/*.md` | `Orchestrator` | 5 specialized read-only & write-scoped subagent definitions |
| `supabase/migrations/**`, `supabase/seed.sql` | `db-backend-builder` | Versioned SQL schemas, indexes, RLS policies, triggers, synthetic seeds |
| `src/lib/supabase/**`, `src/lib/schemas/**` | `db-backend-builder` | SSR/browser/guarded-admin Supabase clients & shared Zod schemas |
| `src/lib/services/**`, `src/actions/**` | `db-backend-builder` | Domain read/write services & authenticated, Zod-validated Server Actions |
| `src/app/api/**` *(excl. `webhooks/**`)* | `db-backend-builder` | User-scoped Route Handlers (e.g., audited VDR signed URL endpoints) |
| `supabase/functions/**`, `src/lib/sync/**` | `integrations-ai-builder` | Edge Functions & idempotent external email/calendar/VDR sync workers |
| `src/lib/ai/**`, `src/app/api/webhooks/**` | `integrations-ai-builder` | Gemini structured extraction pipelines & HMAC-verified webhook receivers |
| `src/components/**`, `src/hooks/**` | `ui-builder` | Institutional `shadcn/ui` components, forms, tables, HITL review cards |
| `src/app/**/{page,layout,loading,error}.tsx` | `ui-builder` | Next.js App Router views, RSC data wiring, skeletons & error boundaries |
| `tests/{backend,rls}/**` | `db-backend-builder` | Vitest unit tests & cross-tenant RLS isolation / role-escalation suites |
| `tests/{integrations,ai}/**` | `integrations-ai-builder` | Webhook signature, replay idempotency & Gemini Zod/HITL Vitest suites |
| `tests/e2e/**` | `ui-builder` | Playwright end-to-end institutional user journeys |

## 3. Seven-Cycle Production Roadmap

| Cycle | Milestone | Core Deliverables | Status |
| :--- | :--- | :--- | :--- |
| **Cycle 0** | **Engineering Constitution** | `AGENTS.md`, 5 subagents in `.agents/agents/`, 4 living docs in `docs/`. | **Done** |
| **Cycle 1** | **Foundation, Auth & Multi-Tenant RBAC** | Next.js + TS strict + Tailwind/`shadcn/ui` + Vitest/Playwright/CI scaffold; Supabase SSR auth; `organizations` & `organization_members` with RLS + role-escalation triggers; org onboarding & switcher. | Pending |
| **Cycle 2** | **Funds & Institutional LP Directory** | `funds`, `lp_institutions`, `lp_contacts` schemas & RLS; mandate filtering, search & pagination; purely fictitious institutional seed data; cross-tenant RLS test suite. | Pending |
| **Cycle 3** | **Capital Formation Pipeline & Commitments** | `deals` & `deal_stage_events` schemas; Kanban + tabular LP pipeline; soft-circle, hard-circle & closed commitment ledger; fund close target progress analytics. | Pending |
| **Cycle 4** | **Virtual Data Room (VDR) & Audit Trail** | Private Supabase Storage bucket; `vdr_folders`, `vdr_documents`, `vdr_permissions`, `vdr_audit_logs`; short-lived signed URLs, watermark metadata & immutable view/download tracking. | Pending |
| **Cycle 5** | **Idempotent Email & Meeting Sync** | Signature-verified webhook endpoints; `webhook_events` & `communications` tables with provider-ID idempotency; timeline of synced LP threads & meeting transcripts per deal. | Pending |
| **Cycle 6** | **Human-in-the-Loop AI Intelligence** | Gemini structured Zod extraction (`ai_suggestions` with `status = 'pending'`) for sentiment, objections, indicated commitments & next steps; interactive Approve / Edit & Approve / Dismiss UI + audit log. | Pending |
| **Cycle 7** | **Roadshows, Executive Analytics & E2E** | `roadshows` & `roadshow_meetings` itineraries, AI pre-meeting LP briefings, GP executive fundraising dashboard, full Playwright E2E suite & final security hardening. | Pending |
