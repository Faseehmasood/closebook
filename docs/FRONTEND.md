# Closebook — Frontend & App Router Guide (`docs/FRONTEND.md`)

> **Primary Owner:** `ui-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Cycle 4 status:** pipeline screens and the audit-log UI follow-up are committed on `cycle-4-capital-pipeline` (`ed0df5a`, in PR review); Owner browser QA on hosted `closebook-dev` was reported by the user (`docs/BACKEND.md` §10.8); other roles pending: see §1.3.
> **Current State:** Cycle 3 is committed on `main` and its migration is applied to `closebook-dev`, without seed data — Cycle 2 auth/workspace UI plus Funds, LP Directory and LP detail screens (§1.2). Owner and Deal Lead flows were manually checked in the browser on the Alderbrook workspace (`docs/BACKEND.md` §9.7); unobserved checks remain pending (§9.4-9.5). Routes live under `src/app/app/[orgSlug]/**` (the `(workspace)` group in §2 was a plan only).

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

### 1.1 Cycle 2 Additions

| Route / File | Boundary | Purpose |
| :--- | :--- | :--- |
| `/login`, `/signup` (`src/app/{login,signup}`) + `src/components/auth/*-form-card.tsx` | Server page + client form leaf | Calls `signInWithPasswordAction` / `signUpAction` / `signInSandboxAction`; accessible field errors. |
| `/app`, `/app/onboarding` | Server pages (+ client form `onboarding-workspace-form.tsx`) | Org picker redirect and first-workspace creation (`createOrganizationAction`). Shows incoming invitations via `pending-invitations-panel.tsx`. |
| `/app/[orgSlug]` (`layout`, `page`, `not-found`) | Server | Workspace shell (`workspace-sidebar`, `workspace-topbar`, `org-switcher`, `role-badge`), overview with audit log (`audit-log-table`). |
| `/app/[orgSlug]/settings/members` | Server page | Loads members and (when `canManageMembers`) pending invitations in one `Promise.all`; renders `add-member-form`, `org-pending-invitations-table` (server) with `revoke-invitation-button` (client leaf, calls `revokeOrganizationInvitationAction`), and `member-directory-table` with `member-row-actions`. Invite success copy is the server's uniform message and never hints whether an account exists. |
| `src/components/ui/{input,label,select,table}.tsx`, `layout/public-chrome-frame.tsx` | Primitives / layout | New shadcn primitives; hides public header/footer inside `/app`. |

**Retry 2 UI changes:** pending-invitations table shows "Expires (UTC)" and an "Expired" badge from the server-computed `isExpired` (no clock reads in render), keeps Revoke on expired rows, takes `callerRole` and shows "Owner invite, only a GP Owner can revoke" to admins instead of a Revoke button on owner-role invites; invitee panel shows "Expires <date>"; add-member copy says invitations expire after 14 days; placeholder email is `associate@kestrelheritage.example`.

**Final cleanup UI:** the pending-invitations table now reads the database-computed `status`: `Expired` (destructive badge, takes priority) when the date has passed, `Inactive` (amber badge with accessible explanation) when unexpired but the inviter lost authority, nothing extra when `active`; Revoke stays available on both. The audit log labels `member.invitation_superseded` as "Invitation Replaced".

### 1.2 Cycle 3 Additions

| Route / File | Boundary | Purpose |
| :--- | :--- | :--- |
| `/app/[orgSlug]/funds` | Server page + client form/controls | Paginated funds; owner/admin create, edit, archive, restore; `deal_lead` read-only. |
| `/app/[orgSlug]/lps` | Server page; client `lp-filter-bar` | URL-driven search and mandate filters (applied on button press), 25 per page, results in keyed `Suspense`. |
| `/app/[orgSlug]/lps/[institutionId]` | Server page + client contact/institution controls | Detail, contacts, archive/unarchive (optional new name/email), contact delete with confirm. |
| `src/components/crm/**`, `src/hooks/use-crm-action.ts` | Mixed | Forms, tables, notices, skeletons; shared Zod check, pending and error state. |

Controls follow `getCrmCapabilities` (role + sandbox); the database stays the authority. `external_lp` sees an access-restricted state. The detail `not-found` page links to `/app` (it receives no org slug). Audit labels cover all CRM actions and `member.invitation_revoked`.

### 1.3 Cycle 4 Additions (committed `ed0df5a`, in PR review; Owner browser QA reported, other roles pending)

| Route / File | Boundary | Purpose |
| :--- | :--- | :--- |
| `/app/[orgSlug]/pipeline` (+ `loading`, `error`) | Server page | Fund picker (GET form), view toggle (links), summary cards in the fund currency (soft, hard remaining, closed, % of target, hard-cap headroom), stage-column board and table. `external_lp` restricted state. |
| `/app/[orgSlug]/pipeline/deals/[dealId]` (+ `loading`, `error`, `not-found`) | Server page | Deal summary, stage event history, commitment ledger with live vs voided rows. The deal's fund is read directly with `getPipelineFund(orgId, fundId)` (never the capped picker list), so its name, status and role controls are correct beyond the first 200 funds. |
| `/app/[orgSlug]/lps/[institutionId]` | Server section in its own `Suspense` | Read-only Pipeline section: this LP's deals in each fund's currency; the LP ticket range is reference only ("Different currency, not compared"). A failed pipeline read is caught and shown as a warning inside the section; the rest of the page stays usable. Deal-list truncation and dropped rows are warned. |
| `src/components/pipeline/**`, `src/hooks/use-pipeline-action.ts`, `src/hooks/pipeline-action-runner.ts` | Client leaves + pure modules | One action host owns the active native `<dialog>` (create deal, move/update amount, record close, void, release); accessible "Move to..." menu (no drag-and-drop library); double-submit guard. Submit logic is React-free (`runPipelineSubmit`, `submitRecordClose` in `record-close-submit.ts`) so tests drive the real handler. |
| `src/components/workspace/audit-log-table.tsx` | Server | Uses `summarizeAuditEntry`: "Changed: ..." field labels and UTC date+time; no PII values. |

Controls follow `derivePipelineCapabilities` (Deal Lead through `hard_circle`; close, void, release and reopen for owner/admin only; sandbox read-only); the database stays the authority. **F4:** the close dialog creates `crypto.randomUUID()` only in submit handlers via `resolveCloseAttempt` (same id for retries of one close, fresh id for a new close); a replay of a voided commitment is shown as "already voided, nothing changed". The Cycle 3 fund/LP controls now show guidance for `HARD_CAP_BELOW_CLOSED`, `FUND_HAS_OPEN_PIPELINE` and `LP_HAS_OPEN_PIPELINE`.

**Incomplete data (review fixes):** a truncated or partly invalid ledger (fund board, deal detail, each LP deal) sets `ledgerComplete = false`: the sum is labelled "Closed, partial" / "Closed, visible rows only (partial)" and shown as "At least ...", never "Closed to date"; `getMoveTargets` then offers only moves valid whether or not an unseen live close exists (a `closed` deal gets none; `hard_circle` keeps "Edit open amount"; release/void still need a SEEN live row). Board stage counts are announced as heading text ("Hard circle, 1 deal"); the visual badge is `aria-hidden`.

**Escape while saving:** `ModalDialog` blocks Escape keydown and `cancel` while pending, and if the browser closes the `<dialog>` anyway (Chromium skips `cancel` on a repeated Escape) the `close` handler re-opens it instead of unmounting, so the pending attempt, its request id and its result survive.

**Known UI gaps (Cycle 4):** the fund picker on `/pipeline` still lists the first 200 funds only (a deal's "Capital Pipeline" back link to a later fund falls back to the default fund); the LP detail Pipeline section refreshes via `router.refresh()` only (actions revalidate `/pipeline` and `/funds`); the fund archive guard message repeats its wording (cosmetic, observed in Owner QA). Close dialog timeout: deferred (optional).

**Browser QA status (Cycle 4):** Owner walkthrough on hosted `closebook-dev` reported by the user (board/table, stage and amount changes, Planning-to-Raising close guard, close and void with persisted totals, LP detail, audit labels with UTC times, fund archive guard; details in `docs/BACKEND.md` §10.8). Still pending in a browser: Deal Lead, External LP and sandbox; repeated Escape while saving; keyboard-only dialogs and "Move to..." menu; screen-reader output (stage counts); contrast; high-volume partial totals.

**Known UI gaps (Cycle 3):** the pending table caps at 200 rows with no truncation notice (`docs/BACKEND.md` §7); `member-directory-table` keeps `invited` status labels only to satisfy `Record<OrgMemberStatus, ...>` typing; no Playwright E2E yet (Cycle 8).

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
