# Closebook — Frontend & App Router Guide (`docs/FRONTEND.md`)

> **Primary Owner:** `ui-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Current State:** Cycle 1 Complete — Light-mode institutional design tokens, base `shadcn/ui` primitives, RSC layout shell, readiness/preview landing view, geometry-matched `loading.tsx`, and `"use client"` `error.tsx` active.

---

## 1. Active Component & Route Inventory (Cycle 1)

| File Path | Boundary | Purpose & Wired Contracts |
| :--- | :--- | :--- |
| `src/app/globals.css` | CSS Tokens | Light-mode HSL palette (Porcelain `#F8FAFC`, White cards, Oxford Navy primary), offline-safe font stacks (`--font-sans`, `--font-mono`), `.tabular-nums` utility. |
| `src/app/layout.tsx` | **Server Component** | Root HTML shell (`lang="en"`), skip-to-content accessibility link (`#main-content`), `Metadata`, `InstitutionalHeader` + `InstitutionalFooter`. |
| `src/app/page.tsx` | **Server Component** | Closebook Landing & Architecture Readiness View (`getPublicEnvStatus()`) + Synthetic Capital Formation Preview (*Redwood Crest Capital — Flagship Fund IV*, formatted via `common.ts`). |
| `src/app/loading.tsx` | **Server Component** | Geometry-matched `Skeleton` state (`role="status"`, `aria-live="polite"`) mirroring `page.tsx` with zero CLS. |
| `src/app/error.tsx` | **Client Component** (`"use client"`) | Sole Client Component in Cycle 1. Safe institutional recovery card (`role="alert"`), `reset()` retry `Button`, optional opaque `error.digest` badge, zero `error.message`/stack-trace leakage. |
| `src/app/not-found.tsx` | **Server Component** | Institutional `404` state with accessible `<Link href="/">` return CTA. |
| `src/components/layout/institutional-header.tsx` | **Server Component** | Sticky institutional brand bar, section anchors, `Cycle 1 Foundation` badge, Cycle 2 auth/org posture pill. |
| `src/components/layout/institutional-footer.tsx` | **Server Component** | Trust invariants summary & synthetic-entity compliance notice (zero dynamic `new Date()` calls). |
| `src/components/ui/utils.ts` | Pure Utility | `cn(...inputs)` (`clsx` + `tailwind-merge`), mapped via `components.json` (`@/components/ui/utils`) to keep ownership cleanly inside `ui-builder`. |
| `src/components/ui/{button,card,badge,skeleton,separator}.tsx` | Primitives | Accessible `shadcn/ui` primitives (`CardTitle` supports semantic `as="h2" \| "h3"`, `Badge` includes `verified` emerald & `pending` amber variants). |

---

## 2. Planned Route Group Topology (Cycles 2–8)

- `src/app/(auth)/**` *(Cycle 2)* — Sign-in, sign-up, auth callback, and workspace invitation acceptance.
- `src/app/(onboarding)/**` *(Cycle 2)* — First-time GP organization creation flow.
- `src/app/(workspace)/[orgSlug]/**` *(Cycles 2–8)* — Authenticated multi-tenant workspace:
  - `overview/` · `funds/` · `lps/` · `pipeline/` · `vdr/` · `intelligence/` · `roadshows/` · `settings/`

---

## 3. Server vs Client Component Boundaries

| Responsibility | Component Type | Rules |
| :--- | :--- | :--- |
| Route layouts, navigation shell, page queries, RBAC conditional rendering | **Server Component** (Default) | Zero `"use client"`. Fetch via typed server read services (`src/lib/services/**`). Never pass secrets or raw internal DB metadata to client props. |
| Error boundaries, forms, dialogs, filter bars, stage selectors, VDR controls, HITL review cards | **Client Component** (`"use client"`) | Keep as small leaf nodes. Receive serializable DTO props and invoke typed Server Actions (`src/actions/**`). |
| Validation schemas & pure display formatters | **Shared Pure Modules** | Import Zod schemas and currency/UTC helpers from `src/lib/schemas/**`. Never import `env.server.ts`, `supabase/server.ts`, `ai/**`, or `sync/**`. |

---

## 4. Caching, Hydration Safety & Institutional UX Rules

1. **Zero Cross-Tenant Cache Pollution:** Authenticated workspace routes (Cycle 2+) depend on user cookies and active `organization_id` and MUST render dynamically per request, using `revalidatePath` / tenant-scoped `revalidateTag` after mutations.
2. **Strict Hydration Invariants:**
   - Never call `new Date()`, `Date.now()`, `Math.random()`, or access `window`/`localStorage` during initial render.
   - Format all dates through `formatInstitutionalUtcDate` (which requires explicit timezone offsets on date-time inputs and renders deterministically in `UTC`).
3. **Institutional Financial Presentation:**
   - Apply `tabular-nums` on every monetary value, percentage, reference digest, and timestamp.
   - Store and pass monetary figures strictly as non-negative integer cents (`centsSchema`).
4. **Human-in-the-Loop (HITL) AI Review UX:**
   - Distinguish AI insights with the `pending` amber badge + verbatim source quote, requiring explicit **Approve**, **Edit & Approve**, or **Dismiss** user actions before live CRM state changes.
