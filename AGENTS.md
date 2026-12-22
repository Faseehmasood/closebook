# Closebook — Production Engineering Constitution (`AGENTS.md`)

This constitution governs all architecture, code generation, security reviews, and documentation in the **Closebook** repository. Every orchestrator and subagent operating in this workspace MUST follow these rules without exception.

---

## 1. Product Vision & Domain Rules

- **Product:** **Closebook** — a multi-tenant, AI-native institutional B2B SaaS platform for **Private Markets Capital Formation & Investor Relations**.
- **Core Capabilities:**
  1. Multi-fund workspace & team role-based access control (GP Admins, Deal Partners, IR Associates, Read-Only Analysts).
  2. Institutional LP Pipeline CRM, mandate matching, commitment tracking (soft-circle, hard-circle, closed), and capital formation analytics.
  3. Secure Virtual Data Rooms (VDR) backed by private storage, granular folder/document permissions, signed short-lived URLs, watermarking metadata, and immutable access audit logs.
  4. AI-native Email & Meeting Intelligence that ingests synced communications and extracts structured LP sentiment, objections, indicated commitments, and follow-up actions under strict human-in-the-loop review.
  5. Investor Roadshows, meeting scheduling briefs, and LP update workflows.
- **Role Mapping (product name -> database `org_member_role`):** The database has exactly four roles; do not add roles without an approved blueprint.

  | Product role | DB role | CRM access (Cycle 3) |
  | :--- | :--- | :--- |
  | GP Owner / GP Admins | `owner`, `admin` | Manage funds, LP institutions and contacts, including archive/unarchive |
  | Deal Partners, IR Associates (UI label "Deal Lead") | `deal_lead` | Funds read-only; create and edit LP institutions and contacts (no archive, no delete) |
  | Read-Only Analysts | *not implemented* | None |
  | External LP | `external_lp` | None (LP-facing access is a later cycle) |
- **Synthetic Data Mandate:** Every seed script, test fixture, preview state, and E2E scenario MUST use **purely fictitious institutional entities** (e.g., *Redwood Crest Capital*, *Borealis University Endowment*, *Solstice Municipal Pension*, *Kestrel Heritage Office*). Never use real firms, real LP contacts, or real PII.

---

## 2. Canonical Tech Stack

| Layer | Technology & Standard |
| :--- | :--- |
| **Framework & Language** | Next.js (App Router), React Server Components, TypeScript (`strict: true`, zero `any`, explicit return types at module boundaries) |
| **Styling & UI** | Tailwind CSS, `shadcn/ui` primitives, accessible Radix patterns, semantic design tokens |
| **Schema & Validation** | Zod — mandatory runtime validation for forms, Server Actions, Route Handlers, webhooks, env vars, and LLM outputs |
| **Database & Auth** | Supabase PostgreSQL, Supabase Auth (`@supabase/ssr`), Row-Level Security (RLS) on every public table |
| **Storage & Compute** | Supabase Private Storage Buckets (VDR documents via signed URLs only), Supabase Edge Functions |
| **AI Intelligence** | Google Gemini API (`@google/genai`) using strict structured output schemas validated by Zod. Runs **only** inside Supabase Edge Functions (`supabase/functions/ai-extract/`); never in `src/` |
| **Testing & CI** | Vitest (unit tests + multi-tenant RLS isolation tests), Playwright (critical E2E flows), GitHub Actions CI |

---

## 3. Hard Production Guardrails (Non-Negotiable)

### 3.1 Multi-Tenant Isolation & Privilege Protection
- Every tenant-scoped PostgreSQL table MUST include `organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`.
- Every `organization_id`, foreign key, and RLS predicate column MUST be backed by explicit B-tree or composite indexes defined in versioned SQL migrations under `supabase/migrations/`.
- Every table in `public` MUST enable Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`) in the exact migration that creates the table.
- Every RLS policy MUST wrap Supabase auth helpers in a scalar subselect (`initPlan` optimization) — e.g., `(SELECT auth.uid())` — so PostgreSQL evaluates the function once per query rather than once per row.
- Membership, role, and sensitive tenant tables MUST enforce `BEFORE UPDATE` triggers (or strict non-updatable guards) preventing authenticated users from escalating their own `role`, reassigning `organization_id`, or tampering with audit timestamps/actors.

### 3.2 Zero Key Leakage
- `SUPABASE_SERVICE_ROLE_KEY` and `GEMINI_API_KEY` MUST NEVER be prefixed with `NEXT_PUBLIC_` and MUST NEVER be imported into Client Components, shared client utilities, user-facing Server Actions (`src/actions/**`), or user-facing API routes.
- `GEMINI_API_KEY` and `GEMINI_MODEL` are Edge Function secrets (`supabase secrets set`). No file under `src/` may reference them or import `@google/genai` (static test).
- All user-initiated reads and mutations MUST use the cookie-bound user-scoped Supabase SSR client so PostgreSQL RLS remains the ultimate authority.
- Admin (`service_role`) Supabase clients are permitted **exclusively** inside server-only webhook receivers (`src/app/api/webhooks/**`) and background/Edge workers (`supabase/functions/**`, `src/lib/sync/**`) **only after** cryptographic verification of the caller and explicit `organization_id` scoping. Verification is HMAC over the raw body for external senders (`sync-ingest`), or a verified user JWT (`getClaims()`) **plus** a user-scoped authorization RPC for user-called functions (`vdr-access`, `ai-extract`).

### 3.3 End-to-End Validation & Idempotency
- Every form submission, Server Action input, Route Handler request, webhook body, environment variable module, and Gemini structured response MUST be parsed with Zod before execution or persistence.
- Every external webhook handler and sync pipeline (email threads, calendar events, VDR tracking events) MUST be strictly idempotent using unique provider event/message keys (`UNIQUE (organization_id, provider, external_id)` or `provider_event_id`) with safe `ON CONFLICT` handling. Replaying the same payload twice MUST produce zero duplicate records or double-counted metrics.

### 3.4 Human-in-the-Loop (HITL) AI Safety
- AI extractions (LP sentiment, objections, indicated commitment amounts, stage change suggestions, and next steps) MUST be written to dedicated suggestion records with `status = 'pending'`, model metadata, and source evidence quotes.
- AI pipelines MUST NEVER autonomously mutate live deal stages, soft/hard commitment amounts, or canonical CRM fields. Live deal/commitment state may only change when an authenticated, authorized user triggers an explicit approval action (`approve`, `edit_and_approve`, or `dismiss`), recorded in an immutable audit log.

### 3.5 Context & Quota Discipline
- **Read Living Docs First:** Before listing directories or scanning source files, every agent MUST read `docs/ARCHITECTURE.md` plus the relevant domain guide (`docs/BACKEND.md` and/or `docs/FRONTEND.md`).
- **Strict Cycle Scope:** Keep all code, migrations, and tests strictly confined to the active cycle's approved blueprint. Do not introduce speculative features, unrequested dependencies, or out-of-scope refactors.

---

## 4. Subagent Roster & Strict Ownership Boundaries

All specialized subagents live in `.agents/agents/`. File ownership is mutually exclusive across write-capable builders:

| Subagent | Mode | Strictly Owned Paths | Forbidden Actions |
| :--- | :--- | :--- | :--- |
| `architect-researcher` | **READ-ONLY** | None (Pre-Build Advisor) | Cannot create, edit, or delete any file. |
| `db-backend-builder` | **WRITE** | `supabase/migrations/**`, `supabase/seed.sql`, `src/lib/supabase/**`, `src/lib/schemas/**`, `src/lib/services/**`, `src/actions/**`, `src/app/api/**` *(excluding `webhooks/**`)*, `tests/backend/**`, `tests/rls/**` | Cannot touch `src/components/**`, App Router UI pages/layouts, `supabase/functions/**`, `src/lib/ai/**`, `src/lib/sync/**`, or `src/app/api/webhooks/**`. |
| `integrations-ai-builder` | **WRITE** | `supabase/functions/**`, `src/lib/ai/**`, `src/lib/sync/**`, `src/app/api/webhooks/**`, `tests/integrations/**`, `tests/ai/**` | Cannot touch UI files (`src/components/**`, `src/app/**/page.tsx`, etc.) or unrelated core schema migrations. |
| `ui-builder` | **WRITE** | `src/components/**`, `src/hooks/**`, `src/app/**/page.tsx`, `src/app/**/layout.tsx`, `src/app/**/loading.tsx`, `src/app/**/error.tsx`, `src/app/**/not-found.tsx`, `src/app/globals.css`, `tests/e2e/**` | Cannot import `service_role` clients, write SQL migrations, or duplicate server-side business/validation logic. Calls typed Server Actions/hooks only. |
| `security-qa-reviewer` | **READ-ONLY** | None (Post-Build Auditor) | Cannot create, edit, or delete any file. Audits `git diff` only. |

> **Bootstrap & CI Config Rule:** Root workspace scaffolding in Cycle 1 (`package.json`, `tsconfig.json`, `next.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`, `src/middleware.ts`) is coordinated explicitly by the Orchestrator only after the Cycle 1 Blueprint is approved by the user.

---

## 5. Mandatory 6-Step Cycle Execution Loop

Every development cycle MUST execute these 6 steps in exact sequence:

### Step 1: Research & Blueprint (`architect-researcher`)
1. Delegate to `architect-researcher` to inspect the living docs and design the cycle.
2. Present the **Cycle Blueprint** to the user, including:
   - Plain-English **Option A vs Option B** technical/tool trade-off comparisons with clear recommendations.
   - Proposed PostgreSQL tables, indexes, triggers, and full **RLS Policy Matrix**.
   - Zod schemas and typed Server Action / API Route / Webhook contracts.
   - Next.js Server Component vs Client Component boundaries and state flows.
3. **HARD STOP:** Wait for explicit user approval before scaffolding or writing any code.

### Step 2: Backend & Integrations (`db-backend-builder` -> `integrations-ai-builder`)
1. Delegate sequentially to `db-backend-builder` and/or `integrations-ai-builder` (invoking only the builders required by the approved Cycle Blueprint).
2. Ensure SQL migrations, RLS policies, Zod schemas, typed services, Server Actions, webhooks/AI modules, and Vitest backend/RLS/AI tests are complete before UI wiring begins.

### Step 3: Frontend Wiring (`ui-builder`)
1. Delegate to `ui-builder` to build institutional-grade UI components and App Router routes wired strictly to the typed Server Actions and read contracts from Step 2.
2. Every route/view MUST include deterministic loading skeletons (`loading.tsx` / `Suspense`), informative empty states, accessible form validation feedback, and error boundaries (`error.tsx`).

### Step 4: Deterministic Quality Gates (Orchestrator)
Run all four verification commands sequentially from the workspace root:
```bash
npx tsc --noEmit
npm run lint
npm test
npm run build
```
Every command MUST pass with exit code `0`. If any gate fails, delegate the fix strictly to the subagent that owns the failing file(s) and re-run all four gates.

### Step 5: Security & QA Audit (`security-qa-reviewer`)
1. Delegate to `security-qa-reviewer` to audit the cycle's full `git diff` against all guardrails (RLS coverage, cross-tenant leakage, `service_role` misuse, Zod validation gaps, non-idempotent sync/webhook logic, hydration mismatches, N+1 queries, and missing tests).
2. The audit MUST include a **"Mistakes Caught & Why They Matter"** section.
3. **Fail Routing Rule:** If the verdict is `FAIL`, route fixes strictly to the owning builder(s) and re-execute **Step 4** and **Step 5** (**max 2 retries**). If issues persist after 2 retries, halt and escalate to the user with full audit output.

### Step 6: Living Docs Update + Learning Summary (Orchestrator)
1. Update all 4 living documentation files (`docs/ARCHITECTURE.md`, `docs/BACKEND.md`, `docs/FRONTEND.md`, `docs/INTERVIEW_NOTES.md`) to reflect the completed cycle while keeping `docs/ARCHITECTURE.md` strictly under 120 lines.
2. **HARD STOP** and present the **Cycle Summary** to the user with these exact 6 sections:
   - **Files & Migrations Changed** (grouped by owning subagent)
   - **Deterministic Gates & Security Audit Verdict**
   - **Mistakes Caught & Fixed** (summarized from `security-qa-reviewer`, explaining why each mattered)
   - **Plain-English End-to-End Flow Trace** (1 concrete user action traced step-by-step: `UI Click -> Server Action/API -> Zod -> Supabase Client & RLS -> Postgres DB -> UI Revalidation`)
   - **Manual QA Checklist** (exact step-by-step checks in the browser and DevTools)
   - **3 Interview Questions** (strictly grounded in the code written in this cycle)
