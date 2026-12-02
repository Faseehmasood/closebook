# Closebook — Backend, Database & Security Guide (`docs/BACKEND.md`)

> **Primary Owners:** `db-backend-builder` & `integrations-ai-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Current State:** Cycle 1 Complete — `@supabase/ssr` 3-client pipeline, `server-only` boundaries, Zod env/common contracts, and `34` Vitest unit tests active. SQL migrations begin in Cycle 2.

---

## 1. Active Backend Modules (Cycle 1)

### 1.1 Environment & Shared Domain Schemas (`src/lib/schemas/**`)
- `src/lib/schemas/env.ts` *(Client-Safe Public Contract)*:
  - `httpUrlSchema`: Restricts URLs strictly to `http:` and `https:` protocols (blocking `javascript:`, `data:`, `ftp:`).
  - `isServiceRoleOrSecretKey(key)`: Rejects `sb_secret_*` (case-insensitive) and 3-segment Base64 / Base64URL JWTs carrying `"role": "service_role"`.
  - `publicEnvSchema`, `parsePublicEnv`, `getPublicEnv`, `getPublicEnvStatus`: Static `process.env.NEXT_PUBLIC_*` reads for Next.js client bundling plus non-throwing readiness checks.
- `src/lib/schemas/env.server.ts` *(Guarded by `import "server-only"` on line 1)*:
  - `serverEnvSchema`, `parseServerEnv`, `getServerEnv`: Extends `publicEnvSchema` with `NODE_ENV`, optional Cycle 6/7 `SUPABASE_SERVICE_ROLE_KEY` & `GEMINI_API_KEY`, `.superRefine` preventing `SUPABASE_SERVICE_ROLE_KEY === NEXT_PUBLIC_SUPABASE_ANON_KEY`, and defense-in-depth `typeof window !== "undefined"` runtime throw.
- `src/lib/schemas/common.ts` *(Pure Shared Contracts & Deterministic Formatters)*:
  - `ActionResult<T>` discriminated union, `uuidSchema`, `orgSlugSchema` (`3..48` lowercase kebab-case), `centsSchema` (safe non-negative integers explicitly rejecting IEEE-754 `-0` via `!Object.is(val, -0)`), `supportedCurrencySchema` (`"USD" | "EUR" | "GBP"`).
  - `formatCompactCurrencyFromCents` & `formatExactCurrencyFromCents`: Integer-cents formatters rejecting `-0`, floats, negatives, and unsafe integers.
  - `formatInstitutionalUtcDate`: Accepts strict `YYYY-MM-DD` or explicit-timezone ISO/PostgreSQL `TIMESTAMPTZ` strings (`Z`, `[+-]HH`, `[+-]HH:MM`), computing UTC epoch milliseconds deterministically via `setUTCFullYear`/`setUTCHours` (rejecting ambiguous timezone-less date-time strings).

### 1.2 Supabase SSR 3-Client Pipeline (`src/lib/supabase/**` + `src/middleware.ts`)
- `src/lib/supabase/client.ts`: `createBrowserSupabaseClient()` using `createBrowserClient` + `getPublicEnv()`.
- `src/lib/supabase/server.ts` *(Guarded by `import "server-only"` on line 1)*: `createServerSupabaseClient()` using `await cookies()` + safe `try / catch` inside `setAll` for read-only RSC renders vs cookie-writing Server Actions.
- `src/lib/supabase/middleware.ts` (+ `src/middleware.ts` delegator): `updateSession(request)` checks `getPublicEnvStatus()` (passing through gracefully when unconfigured), invokes `await supabase.auth.getUser()` (never `getSession()`), syncs refreshed cookies onto both `request.cookies` and `NextResponse`, and passes unauthenticated traffic through until Cycle 2 auth routes arrive.

---

## 2. Schema Registry (Updated Per Cycle)

*Zero SQL migrations in Cycle 1 by explicit scope split. Planned domain progression across Cycles 2–8:*

1. **Identity & Multi-Tenancy (Cycle 2):** `organizations`, `organization_members`, `audit_logs`
2. **Funds & LP CRM (Cycle 3):** `funds`, `lp_institutions`, `lp_contacts`
3. **Pipeline & Commitments (Cycle 4):** `deals`, `deal_commitments`, `deal_stage_events`
4. **Virtual Data Room (Cycle 5):** `vdr_folders`, `vdr_documents`, `vdr_permissions`, `vdr_access_logs` + Private Storage bucket `vdr-documents`
5. **Communications & Sync (Cycle 6):** `webhook_events`, `communications`, `communication_participants`
6. **AI Deal Intelligence (Cycle 7):** `ai_suggestions` (`status IN ('pending', 'approved', 'dismissed')`)
7. **Investor Roadshows (Cycle 8):** `roadshows`, `roadshow_meetings`, `meeting_briefs`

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

*No database tables created yet in Cycle 1. Populate starting in Cycle 2:*

| Table / Bucket | Tenant Key | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | Trigger / Extra Guard | Cycle |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| *(Template)* `organizations` | `id` | Active member (`(SELECT auth.uid())`) | Authenticated onboarding RPC | `owner`, `admin` | `owner` only | Slug & audit immutability trigger | Cycle 2 |
| *(Template)* `organization_members` | `organization_id` | Active member of same org | `owner`, `admin` | `owner`, `admin` | `owner`, `admin` | `BEFORE UPDATE` blocks self-role escalation & `organization_id` change | Cycle 2 |

---

## 5. Server Action, Webhook & HITL AI Contract Standards

1. **User-Facing Server Actions (`src/actions/**`):** Cookie-bound `createServerSupabaseClient()` ONLY (never `service_role`), Zod `safeParse` validation first, returning `ActionResult<T>` without leaking SQL/stack traces.
2. **Webhooks & Sync (`src/app/api/webhooks/**`, `src/lib/sync/**`, `supabase/functions/**`):** `import "server-only"`, constant-time raw-body HMAC verification before admin DB access, provider-ID `ON CONFLICT` idempotency, and explicit `.eq("organization_id", verifiedOrganizationId)` scoping.
3. **Gemini HITL Pipeline (`src/lib/ai/**`):** `@google/genai` structured JSON schema + Zod re-validation, writing strictly to `ai_suggestions` with `status = 'pending'` and verbatim source quotes. Live deal/commitment mutations require an explicit authenticated user approval action + `audit_logs` record.

---

## 6. Pre-Merge Backend Security Checklist

- [x] `import "server-only"` guards server-only Supabase & env modules; `.gitignore` blocks `.env*` (`!.env.example`).
- [x] `publicEnvSchema` enforces `http:`/`https:` URLs and blocks `sb_secret_*` / `service_role` JWTs.
- [x] `centsSchema` rejects IEEE-754 `-0`/floats; `formatInstitutionalUtcDate` rejects timezone-less date-time strings.
- [ ] *(Cycle 2+)* Every table has `organization_id`, indexes, `ENABLE ROW LEVEL SECURITY`, `(SELECT auth.uid())`, `BEFORE UPDATE` triggers, and cross-tenant Vitest RLS tests.
