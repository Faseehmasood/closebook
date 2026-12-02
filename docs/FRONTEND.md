# Closebook — Frontend & App Router Guide (`docs/FRONTEND.md`)

> **Primary Owner:** `ui-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Current State:** Cycle 0 Initialized — Next.js App Router conventions, RSC boundaries, caching, and UX guardrails defined.

---

## 1. Next.js App Router Structure & Conventions

Closebook uses the Next.js App Router (`src/app/**`) with strict TypeScript, Tailwind CSS, and `shadcn/ui`.

### Planned Route Group Topology
- `src/app/(auth)/**` — Sign-in, sign-up, SSO/magic-link callback, and workspace invitation acceptance.
- `src/app/(onboarding)/**` — First-time GP organization & fund creation flow.
- `src/app/(workspace)/[orgSlug]/**` — Authenticated multi-tenant institutional workspace:
  - `overview/` — Fundraising velocity, target vs soft/hard/closed capital KPIs
  - `funds/` — Fund vehicles, closes, target sizes
  - `lps/` — Institutional LP directory & contact mandates
  - `pipeline/` — Capital formation Kanban & commitment ledger
  - `vdr/` — Virtual Data Room folders, permissions, watermarked viewer & access audit trail
  - `intelligence/` — Synced LP communications & Human-in-the-Loop AI suggestion inbox
  - `roadshows/` — Investor roadshow schedules & pre-meeting LP briefs
  - `settings/` — Team members, RBAC roles & integration settings

### Route Segment File Completeness
Every major workspace route segment MUST provide:
- `page.tsx` — Async React Server Component performing initial authenticated data load
- `loading.tsx` — Geometry-accurate `shadcn/ui` `Skeleton` layout preventing cumulative layout shift (CLS)
- `error.tsx` — `"use client"` boundary displaying a safe institutional error card with a `reset()` retry trigger

---

## 2. Server vs Client Component Boundaries

| Responsibility | Component Type | Rules |
| :--- | :--- | :--- |
| Route layouts, navigation shell data, page queries, RBAC conditional rendering | **Server Component** (Default) | Zero `"use client"`. Fetch via typed server read services (`src/lib/services/**`). Never pass secrets or raw DB objects with sensitive metadata to client props. |
| Forms, dialogs, filter bars, stage selectors, VDR viewer controls, AI Approve/Dismiss cards | **Client Component** (`"use client"`) | Keep as small leaf nodes under `src/components/**`. Receive serializable DTO props and invoke typed Server Actions (`src/actions/**`). |
| Validation schemas & pure display formatters | **Shared Pure Modules** | Import Zod schemas from `src/lib/schemas/**` and pure currency/date helpers. Zero Node/DB/secret imports. |

### Strictly Forbidden in Frontend Files
- Importing `src/lib/supabase/admin*`, `src/lib/ai/**`, `src/lib/sync/**`, or `SUPABASE_SERVICE_ROLE_KEY`
- Executing raw mutation queries from Client Components instead of calling typed Server Actions
- Duplicating server-side business rules, commitment rollups, or role permission formulas in client code

---

## 3. Caching, Dynamic Rendering & Revalidation Rules

1. **Zero Cross-Tenant Cache Pollution:** All authenticated workspace routes depend on user session cookies and active `organization_id`; they MUST render dynamically per request and MUST NEVER use unscoped static caching or shared global memoization without tenant + user keys.
2. **Deterministic Post-Mutation Refresh:** After a successful Server Action mutation (e.g., creating an LP deal, uploading a VDR file, or approving a `pending` AI suggestion), the Server Action calls `revalidatePath` (or tenant-scoped `revalidateTag`) so RSC views reflect canonical PostgreSQL state immediately.
3. **Optimistic UI Restraint for Financial Commitments:** Use `useTransition` / `useActionState` pending indicators on commitment amounts, role changes, and AI suggestion approvals so financial totals always display authoritative server-confirmed numbers.

---

## 4. Hydration Safety, Error Boundaries & Institutional UX

### 4.1 Hydration Invariants
- Never render `new Date().toLocaleDateString()` without an explicit locale and `timeZone` option (e.g., `'UTC'` or the organization's saved IANA timezone), as server vs client timezone differences trigger React hydration mismatches.
- Never branch initial JSX on `window`, `localStorage`, `navigator`, `Math.random()`, or `Date.now()`. Defer browser-only APIs to `useEffect` or dedicated client-mounted subtrees.

### 4.2 Institutional Financial Presentation
- Render all currency values, commitment percentages, and timestamps with `tabular-nums` (`font-variant-numeric: tabular-nums`) so columns align cleanly across LP tables and ledgers.
- Store monetary amounts as integer cents (or exact numeric units) in contracts and format via a single canonical currency utility.
- Provide actionable **Empty States** on every list, Kanban board, VDR folder, and AI inbox (explaining what belongs there + primary action button).

### 4.3 Human-in-the-Loop (HITL) AI Review UX
- AI suggestions MUST carry an unmistakable `Pending Review` visual treatment distinct from verified CRM records.
- Every suggestion card MUST show:
  1. Proposed field/insight (sentiment, objection, indicated commitment, suggested stage, or next step)
  2. Verbatim **source quote** and link to the originating email/meeting transcript
  3. Explicit **Approve**, **Edit & Approve**, and **Dismiss** buttons with loading lockouts preventing double-clicks.

---

## 5. Active Component & Route Inventory (Updated Per Cycle)

*Cycle 0: No UI files scaffolded yet. Populate route paths, Server/Client split, and wired Server Actions starting in Cycle 1.*
