# Closebook — Backend, Database & Security Guide (`docs/BACKEND.md`)

> **Primary Owners:** `db-backend-builder` & `integrations-ai-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Current State:** Cycle 0 Initialized — Baseline standards and templates established ahead of Cycle 1 schema creation.

---

## 1. Schema Registry (Updated Per Cycle)

*No migrations applied yet (Cycle 0). As each cycle completes, document every active migration and table below.*

### Planned Domain Sections
1. **Identity & Multi-Tenancy (Cycle 1):** `organizations`, `organization_members`, `audit_logs`
2. **Funds & LP CRM (Cycle 2):** `funds`, `lp_institutions`, `lp_contacts`
3. **Pipeline & Commitments (Cycle 3):** `deals`, `deal_commitments`, `deal_stage_events`
4. **Virtual Data Room (Cycle 4):** `vdr_folders`, `vdr_documents`, `vdr_permissions`, `vdr_access_logs` + Private Storage bucket `vdr-documents`
5. **Communications & Sync (Cycle 5):** `webhook_events`, `communications`, `communication_participants`
6. **AI Deal Intelligence (Cycle 6):** `ai_suggestions` (`status IN ('pending', 'approved', 'dismissed')`)
7. **Investor Roadshows (Cycle 7):** `roadshows`, `roadshow_meetings`, `meeting_briefs`

---

## 2. PostgreSQL & RLS Engineering Standards

### 2.1 Mandatory Table Anatomy
Every tenant-scoped table in `public` MUST follow this baseline pattern in `supabase/migrations/<timestamp>_<name>.sql`:
```sql
CREATE TABLE public.<table_name> (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- domain columns...
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_<table_name>_org_id ON public.<table_name>(organization_id);

ALTER TABLE public.<table_name> ENABLE ROW LEVEL SECURITY;
```

### 2.2 `initPlan` Optimization in RLS Policies
Never call `auth.uid()` bare inside an RLS predicate (which re-evaluates per row). Always wrap it in `(SELECT auth.uid())`:
```sql
CREATE POLICY "<table_name>_select_org_member"
  ON public.<table_name>
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.organization_members om
      WHERE om.organization_id = <table_name>.organization_id
        AND om.user_id = (SELECT auth.uid())
        AND om.status = 'active'
    )
  );
```

### 2.3 Privilege-Escalation & Tenant-Immutability Triggers
- Attach a `BEFORE UPDATE` trigger on `organization_members` (and sensitive domain tables) ensuring:
  - `NEW.organization_id` CANNOT be mutated after `INSERT`.
  - A user CANNOT update their own `role` or elevate any member to a role higher than their own unless verified as an active organization `owner`/`admin`.
  - Immutable audit fields (`created_at`, `created_by`) cannot be overwritten.

---

## 3. Living RLS Policy Matrix

*Populate and maintain a row for every table and Storage bucket introduced in `supabase/migrations/`.*

| Table / Bucket | Tenant Key | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | Trigger / Extra Guard | Cycle |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| *(Template)* `organizations` | `id` | Active member (`(SELECT auth.uid())`) | Authenticated onboarding RPC | `owner`, `admin` | `owner` only | Slug & audit immutability trigger | Cycle 1 |
| *(Template)* `organization_members` | `organization_id` | Active member of same org | `owner`, `admin` | `owner`, `admin` | `owner`, `admin` | `BEFORE UPDATE` blocks self-role escalation & `organization_id` change | Cycle 1 |

---

## 4. Server Action, API, Webhook & AI Contract Standards

### 4.1 User-Facing Server Actions (`src/actions/**`)
1. **Client Type:** Always instantiate the cookie-bound `@supabase/ssr` client (`createServerClient`). **`SUPABASE_SERVICE_ROLE_KEY` is strictly forbidden.**
2. **Validation:** Parse raw inputs first with `Schema.safeParse(input)` from `src/lib/schemas/**`.
3. **Standard Return Envelope:**
   ```ts
   export type ActionResult<T> =
     | { success: true; data: T }
     | { success: false; error: string; code?: string; fieldErrors?: Record<string, string[]> };
   ```
4. **Error Hygiene:** Log internal database diagnostics server-side; never leak raw Postgres constraint names, SQL snippets, or stack traces to the client.

### 4.2 Webhooks & Sync Workers (`src/app/api/webhooks/**`, `src/lib/sync/**`, `supabase/functions/**`)
1. **Module Boundary:** Include `import "server-only"` at line 1 of every `src/lib/sync/**`, `src/lib/ai/**`, and `src/lib/supabase/admin.ts` file.
2. **Signature First:** Read raw request bytes (`await req.text()`), verify provider HMAC signature via `crypto.timingSafeEqual` BEFORE JSON/Zod parsing or admin DB access.
3. **Idempotency:** Persist or upsert with `UNIQUE (organization_id, provider, external_id)` or `webhook_events (provider, provider_event_id)` using `ON CONFLICT DO NOTHING` so webhook retries never duplicate rows or re-trigger billable Gemini calls.
4. **Explicit Tenant Scoping:** Even when using `service_role`, every query MUST include `.eq("organization_id", verifiedOrganizationId)`.

### 4.3 Gemini Structured Output & Human-in-the-Loop (HITL) Contract
1. Configure `@google/genai` with a strict JSON response schema AND re-validate the parsed response with a matching **Zod** schema.
2. Write extracted LP intelligence (`sentiment`, `objections`, `indicated_commitment_cents`, `suggested_stage`, `next_steps`, `evidence_quote`) exclusively to `ai_suggestions` with `status = 'pending'`.
3. Live tables (`deals`, `deal_commitments`) may ONLY be updated when a user invokes an authenticated approval Server Action (`approveSuggestionAction` / `editAndApproveSuggestionAction`), executing atomically alongside an `audit_logs` entry.

---

## 5. Pre-Merge Backend Security Checklist

- [ ] Every new/changed table has `organization_id`, FK/composite indexes, and `ENABLE ROW LEVEL SECURITY`.
- [ ] Every RLS policy uses `(SELECT auth.uid())` and is covered by cross-tenant Vitest tests (Org A vs Org B).
- [ ] `BEFORE UPDATE` triggers prevent `organization_id` reassignment and role privilege escalation.
- [ ] Zero `SUPABASE_SERVICE_ROLE_KEY` or `GEMINI_API_KEY` imports exist in client code, `src/actions/**`, or user-facing API routes.
- [ ] All inputs, query params, webhook payloads, env vars, and LLM outputs are validated via Zod.
- [ ] External sync/webhook handlers pass duplicate-replay idempotency tests.
- [ ] AI pipelines write `status = 'pending'` only and cannot directly mutate live deal stages or commitment totals.
- [ ] Seed and test fixtures use 100% fictitious institutional entities.
