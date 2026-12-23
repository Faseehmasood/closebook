# Closebook — Frontend & App Router Guide (`docs/FRONTEND.md`)

> **Primary Owner:** `ui-builder` (Updated by Orchestrator in Step 6 of every cycle).
> **Cycle 7 status:** the Review queue and Analyze control are built on `cycle-7-hitl-ai`; **not merged, not deployed, not browser-checked**: see §1.6.
> **Cycle 6 status:** sync screens are merged to `main` (`13bd36f`); **not deployed, not browser-checked**: see §1.5.
> **Cycle 5 status:** VDR screens, LP portal and external-LP route isolation are merged to `main` (`5f90f2b`); two-user browser QA (Owner + External LP) on hosted `closebook-dev` was reported by the user (`docs/BACKEND.md` §11.6): see §1.4.
> **Cycle 4 status:** pipeline screens and the audit-log UI follow-up are merged to `main` (`24a5222`); Owner browser QA on hosted `closebook-dev` was reported by the user (`docs/BACKEND.md` §10.8); other roles pending: see §1.3.
> **Routing note:** workspace routes live under `src/app/app/[orgSlug]/**`; the `(workspace)` group in §2 was an early plan only.
> **Cycle 3 status:** merged; Owner and Deal Lead flows were checked on the Alderbrook workspace (`docs/BACKEND.md` §9.7); unobserved checks remain pending (§9.4-9.5).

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

### 1.3 Cycle 4 Additions (committed `ed0df5a`, merged in `24a5222`; Owner browser QA reported, other roles pending)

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

### 1.4 Cycle 5 Additions (merged in `5f90f2b`; two-user browser QA reported)

| Route / File | Boundary | Purpose |
| :--- | :--- | :--- |
| `/app/[orgSlug]/vdr` (+ `loading`, `error`) | Server page | Internal roles: "Data Room" with fund picker, flat folder panel, document list (share counts from a fund-scoped embed, truncation flagged), draft/failed versions with discard, upload dialog. `external_lp`: the LP portal ("Shared documents") listing only granted documents via `list_lp_shared_vdr_documents`. |
| `/app/[orgSlug]/vdr/documents/[documentId]` (+ `loading`, `error`, `not-found`) | Server page | Document detail: version list, Owner/Admin controls (share, revoke, `internal_only`, replace, archive), access history. |
| `/app/[orgSlug]/lps/[institutionId]` | Server section | "Portal access": Owner/Admin link or revoke an external LP user for this institution (one active link per user per org; the picker guards it). |
| Overview, funds, LPs, LP detail, pipeline, deal detail, members and VDR document detail pages | Server | `externalLpRedirectTarget` redirects `external_lp` to `/vdr` BEFORE any internal reader runs (8 routes; `tests/ui/vdr-pages.test.ts` asserts none of 23 internal readers is called). |
| `src/components/workspace/workspace-sidebar.tsx` | Server | Internal roles see "Data Room"; `external_lp` sees only "Shared Documents" (desktop and mobile nav). |
| `src/components/vdr/**` | Mixed (client leaves + pure modules) | Upload dialog (PDF-only, 25 MB client check `checkVdrFile`, begin -> upload -> finalize), `open-pdf-button`, folder/document/draft controls, portal access controls, honest copy (`vdr-copy.ts`), runners and feedback helpers tested in `tests/ui/vdr-handlers.test.ts`. |

- **Open PDF:** the button calls `requestVdrDocumentUrlAction`, which invokes the `vdr-access` Edge Function; the signed URL is opened in a new tab and never stored or logged. A new link is requested on every click (each is a new audited attempt).
- **Honest copy:** access history labels are only "Access link issued", "Authorized (signing outcome unknown)" and "Link signing failed" (never "Viewed"/"Downloaded"); `VDR_LINK_TTL_COPY` states that the 60-second token is not a hard cutoff (browser cache, CDN, downloaded copies). Upload copy says checks are on declared type and size.
- **LP portal:** neutral "Shared documents" heading; the empty state says it cannot tell whether the account is not linked yet or is linked with nothing shared (the LP cannot read their link or institution name in v1). No folder names or internal-only documents are shown.
- **`internal_only` toggle:** turning it on revokes all LP grants; turning it off does not restore them (the UI copy says so).
- **Discard result:** a discard that returns `status: 'failed'` (object still present) is shown as failed, not as discarded.
- **Known UI gaps (Cycle 5):** L2, the Safari pop-up behaviour after the async sign call, is untested outside Chrome; after a folder rename the earlier "folder created" banner can remain visible (cosmetic); Deal Lead and sandbox VDR flows were not browser-checked.

**Known UI gaps (Cycle 3):** the pending table caps at 200 rows with no truncation notice (`docs/BACKEND.md` §7); `member-directory-table` keeps `invited` status labels only to satisfy `Record<OrgMemberStatus, ...>` typing; no Playwright E2E yet (Cycle 8).

---

### 1.5 Cycle 6 Additions (communications sync; no browser check yet)
Routes live under `src/app/app/[orgSlug]/`:

| Route | Access | Notes |
| :--- | :--- | :--- |
| `settings/sync` | `owner`, `admin`; `deal_lead` gets a restricted card with no reader calls | Connections, ingest URL, create/rotate/disable dialogs, recent deliveries (`?connection=`); sandbox is read-only |
| `communications/unmatched` | `owner`, `admin` | Keyset `?before=` |
| `communications/[communicationId]` | Internal; RLS decides (withheld = not-found) | Body is plain text in `<pre>`, never HTML |
| `lps/[institutionId]` | Internal | "Communications" section in its own `Suspense`, `?commBefore=` |

- External LPs are redirected from all three new routes before any reader runs. Sidebar links show for `owner`/`admin` only.
- **Secret reveal:** dialog state only (`src/hooks/sync-secret-state.ts`), shown once, cleared on close/unmount, never stored, logged or put in a URL. The dialog host sits above page content so revalidation does not unmount it; Escape is blocked and reload asks for confirmation. Known limit (L1): in-app Back is not guarded and discards the secret; rotate to recover.
- **Honest states:** "Matched when received"; new items appear on reload; failed or partial reads show a warning, never an empty state; no hidden-participant counts (a Deal Lead sees a whole item or nothing).
- Needs a real browser: secret survives revalidation, clipboard, focus and screen reader, Back/reload behaviour, mobile layout.

### 1.6 Cycle 7 Additions (AI suggestions; no browser check yet)

| Route | Access | Notes |
| :--- | :--- | :--- |
| `review` | `owner`, `admin`, `deal_lead`; external LP redirected before any reader | `?status=pending\|resolved`, keyset `?cursor=` |
| `communications/[communicationId]` | As in §1.5 | Analyze control, this message's suggestions, quote highlighted in the body |

- **Components:** `src/components/review/`. Cards are Server Components; `review-actions-host.tsx` (client) owns the dialogs and result messages above the cards, because a decided card leaves the list on refresh.
- **Decisions:** Approve, Edit & approve and Dismiss each need a confirmation. They use the deal version the card was rendered with. After `STALE_WRITE`, `ALREADY_DECIDED` or `SOURCE_CHANGED` the page reloads and the user must confirm again; nothing retries by itself.
- **Quotes:** plain text nodes and `<mark>`, never HTML. A quote is the whole enclosing sentence and can span lines. The card tells the reviewer to check the full message, because a neighbouring sentence can change the meaning.
- **Navigation:** the "Cycle 7/8" roadmap group is gone. "Review queue" shows a pending count for internal roles; an unknown count shows no number.
- **Sandbox:** everything is visible, decisions and Analyze are disabled with a reason.
- Needs a real browser: focus after a decision, two-tab stale flow, a 40 s analysis, CRLF highlighting, mobile layout, screen reader.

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
