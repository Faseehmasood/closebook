# Cycle 8 Blueprint: Fundraise Desk (three PRs)

> **Status: APPROVED by the user** (corrections C1-C4, Option A on Q1-Q4). It replaces the earlier draft of this file.
> **PR 8.1** is executed first. **8.2 and 8.3 do not start until the user says so.**
> Source: `docs/V2_MASTER_PLAN.md` section 5. Where the two differ, this file wins.

**SQL evidence.** All three migrations were applied in a scratch copy of the repo and run against the full existing suite: 979 of 979 non-RLS tests passed, and 287 of 288 RLS tests. The one failure is the expected table list in `privileges.rls.test.ts`, which 8.2 updates. That is PGlite only: no hosted run, no two-connection test.

Migration short names: M2 `20261203000001_init_multitenant_auth_rbac.sql`, M3 `20261208000001_funds_lp_crm.sql`, M4 `20261209000001_pipeline_commitments.sql`, M5 `20261210000001_vdr.sql`, M6 `20261211000001_communications_sync.sql`, M7 `20261222000001_ai_suggestions.sql`. Line numbers refer to `main` at `691f559`.

---

## 0. Approved corrections and decisions

### 0.1 Corrections to the original wording

| # | Correction | Why |
| :-- | :--- | :--- |
| C1 | Reads are `SECURITY INVOKER`. The three writes (`save_deal_plan`, `log_lp_activity`, `void_lp_activity`) are `SECURITY DEFINER` and authorize first, like `move_deal_stage` | `authenticated` has SELECT only on `audit_logs` (M2:219-220) and no EXECUTE on the guard helpers, so an INVOKER write could not audit |
| C2 | 8.1 has one small migration that replaces one `audit_logs` policy | Deal Leads could read invitee emails straight through PostgREST. A UI fix would not stop that |
| C3 | Two more INVOKER reads: `fund_totals` and `lp_last_contact` | Funds would run one query per fund, and "last contact" for an LP with no deal cannot come from `pipeline_rows` |
| C4 | The guided sandbox state must look right with no data | The seed never runs on hosted, so a hosted sandbox has no deals. The rich demo is local and CI only |

### 0.2 Decisions (Option A chosen on all four)

| # | Question | A (chosen) | B (rejected) |
| :-- | :--- | :--- | :--- |
| Q1 | Owner columns | **No foreign key**, checked when read ("No owner" unless an active internal member) | A key with `SET NULL` hits `ARCHIVED_RECORD` or `SANDBOX_LOCKED` and blocks removing a member who owns an archived LP (reproduced in a test) |
| Q2 | Dialog layer | **Shared `ModalDialog` on Radix**, same props, importers unchanged | Native `showModal()` puts Radix menus and toasts under the dialog |
| Q3 | Playwright | **Separate CI job with `supabase start`** (`@playwright/test`, 8.3) | Hosted dev: shared data and secrets in CI |
| Q4 | CSP | **Anti-framing headers only** | Script policy needs a nonce per request, so pages stop being static |

CSV export is the pipeline of **one fund**.

### 0.3 Migrations and hosted order (`supabase db push`, never the seed)

| PR | File | Order |
| :-- | :--- | :--- |
| 8.1 | `supabase/migrations/20261230000001_audit_invitee_privacy.sql` | Any order with the app |
| 8.2 | `supabase/migrations/20261231000001_fundraise_desk.sql` | **Before** the 8.2 app |
| 8.3 | `supabase/migrations/20270102000001_lp_relationships.sql` | **Before** the 8.3 app |

`integrations-ai-builder` has no work in this cycle. The Orchestrator owns `package.json`, the lockfile, `next.config.ts`, `tailwind.config.ts`, `playwright.config.ts`, `eslint.config.mjs`, `.gitignore`, CI, font files and docs. `ui-builder` owns `tests/ui/**`.

**Recorded for Cycle 9 only:** the duplicate-tab review notice. **Not covered by any PR here:** the shared demo user can still change its own password. Fix that before a public demo.

---

# PR 8.1: Truth and Foundation

## 1.A Goal and boundary
Honest text, no sideways scroll, new navigation, anti-framing headers, safe sandbox login, no invitee emails for Deal Leads. **Not here:** Home numbers, drawer, palette, any new table.

## 1.B Files

**db-backend-builder**
- Create `supabase/migrations/20261230000001_audit_invitee_privacy.sql`, `tests/rls/audit-invitee-privacy.rls.test.ts`
- Modify `src/actions/auth.ts`, `tests/backend/auth-and-org-actions.test.ts`

**ui-builder**
- Create `src/components/ui/{dialog,dropdown-menu,popover,tooltip,sonner}.tsx`; `src/app/app/[orgSlug]/settings/activity/{page,loading,error}.tsx`
- Modify `src/components/pipeline/{modal-dialog,pipeline-board}.tsx`, `src/components/workspace/{workspace-sidebar,workspace-topbar,audit-log-table}.tsx`, `src/app/app/[orgSlug]/{layout,page}.tsx`, `src/app/{layout,page,not-found}.tsx`, `src/app/globals.css`
- Tests: see 1.G.

**Orchestrator**
- `package.json` and lockfile. Installed: `@radix-ui/react-dialog` 1.3.8, `-popover` 1.5.1, `-dropdown-menu` 2.3.3, `-tooltip` 1.5.3, `cmdk` 1.1.1, `sonner` 2.0.8. All six accept React 19
- `next.config.ts`, `tailwind.config.ts`, `src/app/fonts/InterVariable.woff2` plus its OFL licence file
- Docs: `README.md:42,48,49,77-82`; `docs/ARCHITECTURE.md:4,38,64-66`; `docs/BACKEND.md:4,44-46,375,430,480`; `docs/FRONTEND.md:4,5,95,110`. Leave `README.md:80` (watermark honesty) and the historical audit report alone

**Stale app text:** `src/app/page.tsx:107` "Cycle 2 Active", `:123` "watermarked", `:374` "All future Gemini"; `src/app/not-found.tsx:37` "Cycle 2".

## 1.C and 1.D SQL and RLS

```sql
-- 20261230000001_audit_invitee_privacy.sql
-- audit rows are immutable (M2), so old rows are hidden, not rewritten.
DROP POLICY "audit_logs_select_internal_team" ON public.audit_logs;

CREATE POLICY "audit_logs_select_owner_admin" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner','admin']::public.org_member_role[])
    )
  );

CREATE POLICY "audit_logs_select_deal_lead" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND entity_type <> 'organization_invitation'
    AND NOT (metadata ? 'email')
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['deal_lead']::public.org_member_role[])
    )
  );
```

| `audit_logs` | Owner/Admin | Deal Lead | External LP, non-member | Anon | service_role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SELECT | All own-org rows | All except invitation rows and any row with an `email` key | 0 rows | Denied | Denied |
| INSERT, UPDATE, DELETE | Denied | Denied | Denied | Denied | Denied |

Sandbox workspaces follow the same rule by role. No index is needed (`idx_audit_logs_org_created_at_desc` covers it).

## 1.E Contracts

**Sandbox login guard** (`src/actions/auth.ts:251-297`). Today it accepts the canonical slug without checking `is_sandbox`, falls back to `firstWorkspace` (278), and ignores the query's `error`.
- Read `error`. Keep only `is_sandbox` rows; canonical slug first, then the first other sandbox.
- None found, query error or thrown error: sign out and return `{ success:false, code:"SANDBOX_AUTH_FAILED" }`.
- Use `signOut({ scope: "local" })`, **not** the existing `revokeImmediateSession` (56-74). That one signs out globally, so one visitor's hiccup would end every other demo visitor's session, since they share one account.

**Headers** (`next.config.ts`, all routes; today only `Referrer-Policy`):
```
Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
```

| CSP concern | Finding |
| :--- | :--- |
| `form-action 'self'` | Safe: forms are same-origin GET (`view-controls.tsx:38`, `vdr-fund-picker.tsx:50`) or submit handlers |
| PDF open | Unaffected: opens a separate tab (`open-pdf-button.tsx:11`) |
| PDF upload | Browser to Supabase Storage (`src/lib/supabase/vdr-upload.ts:71`). This is why there is no `connect-src` yet |
| `script-src`, `style-src`, `img-src`, `font-src`, `connect-src` | Not set. The dev server also needs `'unsafe-eval'` and `ws:` |

Docs must say: this stops another site framing the Approve button. **It is not protection against script injection.**

## 1.F UI

- **Overflow:** add `relative` to the scroll box at `pipeline-board.tsx:37`; the `sr-only` text at `:61` escapes it. `components/ui/table.tsx:12` already has it.
- **`ModalDialog` on Radix:** keep `ModalDialogProps`, `DialogFooter` and `shouldBlockEscapeKey`. Delete `handleDialogCloseEvent`.
  - While `preventClose` is true, `onEscapeKeyDown`, `onPointerDownOutside` and `onInteractOutside` call `preventDefault()`. This protects a pending "Record close" and its request id.
  - Outside click never closes a money dialog, as today.
  - Focus return: the pipeline and review hosts move focus themselves. The sync host and the VDR upload buttons do not; they relied on the browser. So `onCloseAutoFocus` steps aside only when a host has already moved focus, and otherwise gives focus back to the opener.
  - Render `Overlay` and `Content` **without** `Dialog.Portal`. Checked: a portal outputs an empty string under `react-dom/server`; without it the full `role="dialog"` markup is there.
- **Layer rule:** `modal-dialog` and drawer containers must have no `transform` or `filter`, or nested `position: fixed` breaks.
- **Toasts:** success only. Errors stay beside the field.
- **Navigation:** Home; Review (count); Pipeline; LPs; Funds; Data room; Unmatched messages (Owner/Admin); Settings: Members, Email sync (Owner/Admin), Activity log. External LPs keep only their portal. Remove the "PostgreSQL RLS Isolation Active" footer (`workspace-sidebar.tsx:342`).
- **Activity log:** Server Component using `listOrganizationAuditLogs`, limit 100. Replace the printed policy name at `audit-log-table.tsx:91`. Deal Leads see "Invitation events are visible to owners and admins."
- **Home in 8.1 (temporary):** sandbox banner, `PendingInvitationsPanel`, External LP redirect, and plain links to the sections. RBAC and Postgres panels go.
- **Tokens** (`globals.css`): background `220 14% 97%`, foreground `222 40% 12%`, muted-foreground `220 9% 40%`, primary `215 58% 16%`, accent-strong `217 72% 42%`, positive `152 62% 26%` on `150 45% 94%`, warning `32 85% 30%` on `42 90% 92%`, negative `0 68% 42%` on `0 80% 96%`; money soft `214 52% 60%`, hard `215 58% 40%`, closed `215 58% 18%`. Minimum text 12px, body 13/20, radius 6/8, sidebar 224px, top bar 48px. Replace `max-w-6xl` (`layout.tsx:99`) with a 1600px cap; forms stay at 720px.
- Inter loads through `next/font/local`. It is currently named in CSS but never loaded.

## 1.G Tests and commands

**Will break:** `tests/ui/pipeline-dialogs.test.ts:20-22,151,487-536`; `tests/ui/sync-secret-state.test.ts:17,111`; `tests/ui/ai-review-queue.test.ts:313` (use `role="dialog"`), `:498,506,529` (label "Review"); `tests/ui/sync-pages.test.ts:200` ("LP Directory" label); `tests/ui/audit-log-table.test.ts:115`; `tests/ui/vdr-pages.test.ts:405` (route list 8 → 9). `sync-views.test.ts:119-131` link targets must stay unchanged.

**New**
1. A Deal Lead reads zero invitation rows and zero rows with an `email` key, including through raw SQL as that user. Owner and Admin still see them. `multitenant-rbac.rls.test.ts:270-276` should still pass, because the `organization.created` row stays visible.
2. Sandbox login: canonical slug that is not a sandbox, no sandbox, query error, thrown error. Each signs out locally.
3. Header values. `preventClose` blocks Escape and outside click.

```bash
npx vitest run tests/rls/audit-invitee-privacy.rls.test.ts tests/backend/auth-and-org-actions.test.ts
npx tsc --noEmit
npm run lint
npm test
npm run build
```

---

# PR 8.2: Fundraise Desk

## 2.A Goal and boundary
The GP opens Home and sees the total, what moved, and who to call. **Not here:** logging calls, timeline, CSV, LP pages, seed.

## 2.B Trade-offs

**2.1 Owner without a foreign key** (both `relationship_owner_id` and `deal_plans.owner_user_id`)

| | A: foreign key, cleared on removal | B: no key, checked when read (**pick**) |
| :-- | :--- | :--- |
| Member removed | Must rewrite audited LP rows; fails on archived and sandbox rows | Shows "No owner" at once |
| Suspended or made External LP | Key does nothing; still needs the read check | Same read check covers it |
| Downside | Needs changes to an audited guard | The old id stays stored and returns if the person rejoins |

Actor columns in this repo already have no key to `auth.users` (M3:59, M4:65).

**2.2 Search and export** use GET Route Handlers, not Server Actions. Client-side Server Actions run one after another, so fast typing would queue.

**2.3 "Today"** is the UTC date: simple and testable, but a few hours off for US users.

## 2.C SQL: `20261231000001_fundraise_desk.sql`

### Tables

*SQL: Appendix.*

`lp_activities` is created here because `pipeline_rows` reads it. Its write RPCs come in 8.3, so it stays empty until then.

### Guards

*SQL: Appendix.*
The existing LP audit trigger (M3:955-988) records the owner change as a field name only.

### `save_deal_plan` (DEFINER, full replace)

*SQL: Appendix.*
- An archive that commits at the same moment may let one plan edit through. No money is involved, so I accept that rather than taking fund locks that would delay a close.
- Reads return no owner for someone who left, so the next save clears the stored id.

### Shared reads (INVOKER)

The helper **must not** be called `pipeline_*`: a catalog test forbids any executable private function with that prefix (`pipeline-isolation.rls.test.ts:543-552`).

*SQL: Appendix.*
It returns one JSON value, so PostgREST's row limit cannot cut it silently, and `total` makes any truncation visible. Today's readers stop at 500 deals and 1,000 commitments (`src/lib/services/pipeline.ts:29-30`).

### `fundraise_overview`

*SQL: Appendix.*

Movement checked against all six event types:

| Event | Soft | Hard | Closed |
| :--- | :--- | :--- | :--- |
| created | 0 | 0 | 0 |
| stage_changed soft → hard | −X | +Y | 0 |
| amount_changed | difference | difference | 0 |
| close_recorded | 0 | −X | +X |
| commitment_voided | 0 | +X | −X |
| released | 0 | −X | 0 |

### `fund_totals` and `workspace_search`

*SQL: Appendix.*

- `authenticated` already has `USAGE` on schema `private` (M2:38), so the INVOKER helpers can be called. PostgREST does not expose that schema.
- Search matches plain text, so `%` and `_` need no escaping. No `pg_trgm`. Reads are limited to one workspace; add an index only if this becomes slow.
- Contact emails are never searched or returned, and messages are not searched.

## 2.D RLS and access matrix

| Object | Owner/Admin | Deal Lead | External LP, non-member | Anon | Sandbox member | service_role |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `deal_plans`, `lp_activities` SELECT | Yes | Yes | 0 rows | Denied | By role | Denied |
| Same tables, direct writes | Denied | Denied | Denied | Denied | Denied | Denied |
| `relationship_owner_id` UPDATE | Yes | Yes | 0 rows changed | Denied | 0 rows changed or `SANDBOX_LOCKED` | Denied |
| `save_deal_plan` | Yes | Yes | `FORBIDDEN` | Denied | `SANDBOX_LOCKED` | Denied |
| `pipeline_rows`, `workspace_search` | Yes | Own visibility | Empty result | Denied | By role | Denied |
| `fundraise_overview` | Yes | Own visibility | `NULL` | Denied | By role | Denied |
| `fund_totals` | Yes | Yes | 0 rows | Denied | By role | Denied |

**When people or records go away**

| Event | Result |
| :--- | :--- |
| Workspace deleted | All new rows cascade (same pattern as M4:43-47) |
| Direct delete of a deal, fund or LP | Blocked by the keys and guards |
| Member removed, suspended, made External LP, or auth user deleted | Id stays stored; screens show "No owner" |

## 2.E Contracts

**db-backend-builder files**
- Create `supabase/migrations/20261231000001_fundraise_desk.sql`; `src/lib/schemas/{deal-plan,fundraise-desk,search}.ts`; `src/lib/services/{fundraise-desk,deal-plans,search}.ts`; `src/actions/deal-plans.ts`; `src/app/api/search/route.ts`; `tests/rls/{fundraise-desk,deal-plans}.rls.test.ts`; `tests/backend/{deal-plan-actions,fundraise-desk-services,search-route}.test.ts`
- Modify `src/lib/schemas/{crm,pipeline,audit-display}.ts`, `src/lib/services/{crm-mutations,pipeline-mutations}.ts`, `src/actions/lp-crm.ts`

| Contract | Shape |
| :--- | :--- |
| `saveDealPlanSchema` → `saveDealPlanAction` | `{organizationId, dealId, expectedRowVersion ≥ 0, ownerUserId?, expectedAmountCents?, nextStep? ≤ 280, nextStepDueOn?, declineReason?}` → `ActionResult<{plan, changed}>` |
| `setLpRelationshipOwnerSchema` → `setLpRelationshipOwnerAction` | `{organizationId, institutionId, expectedRowVersion, ownerUserId or null}` → `ActionResult<{institution}>` |
| `pipelineRowsResultSchema`, `fundraiseOverviewSchema`, `fundTotalsSchema`, `searchResultSchema` | Parse every RPC result; cents must be safe integers |
| `GET /api/search?org=<uuid>&q=` | 200, 400 validation, 401 signed out. `Cache-Control: private, no-store`. Does its own auth check, because the middleware login redirect covers only `/app/**` |

Failures are `{ success:false, error, code, fieldErrors? }`. Codes: `VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN`, `SANDBOX_LOCKED`, `ARCHIVED_RECORD`, `STALE_WRITE`, `INVALID_OWNER`, `INVALID_STATE`, `OPERATION_FAILED`. Add the two new codes to `PipelineErrorCode`, `PIPELINE_ERROR_MESSAGES` and the prefix rules, and `INVALID_OWNER` to the CRM mapper (`crm-mutations.ts:102-107`).

**Refreshing Home.** AI approval already refreshes it (`ai-suggestions.ts:143-153`). The gap is `revalidatePipeline` (`pipeline-mutations.ts:134-141`) and `revalidateCrm` (`crm-mutations.ts:176-182`): add `revalidatePath("/app/[orgSlug]", "page")` and `/lps`. The plan action refreshes Home, Pipeline and LPs.

**Audit labels** live in `src/lib/schemas/audit-display.ts` (labels 16-56, field names 65-96, allow-lists 207-221). Add `deal_plan.updated`, "Relationship owner" and the five plan field names. The database has no action list to change.

**AI:** no change. No AI path writes to `deal_plans`.

## 2.F UI

**ui-builder files**
- Create `src/components/desk/{fund-hero,raised-bar,movement-list,attention-list,meetings-list,demo-guide,desk-skeletons}.tsx`; `src/components/pipeline/{deal-drawer,deal-plan-form,declined-list,flag-reason}.tsx`; `src/components/workspace/command-palette.tsx`; `src/hooks/use-workspace-search.ts`
- Modify Home, pipeline and funds pages with their `loading.tsx`; `pipeline-board`, `pipeline-table`, `pipeline-rows`, `pipeline-query`, `move-menu`, `view-controls`, `stage-badge`, `move-deal-dialog`, `deal-detail-view`, `src/components/crm/fund-list.tsx`, `workspace-topbar`

| Server Components | Client Components |
| :--- | :--- |
| Pages, hero, bar, movement, attention, meetings, Funds table, drawer content | Drawer shell, plan form, `⋯` menu, dialogs, palette |

- **Home:** one fund at a time (`?fund=`). Hero is hard + closed against target and cap. The bar is plain SVG with a table alternative. Wording: "$25.0M moved soft → hard", never "+$25.0M". Review count stays Owner/Admin/Deal Lead as today.
- **Flag reasons in words**, for example "No contact recorded. Deal added 32 days ago, limit 30."
- **No leak:** a Deal Lead **always** sees "Last contact you can see", never only when something is hidden. No hidden counts. Results are never cached across users.
- **Board:** Prospect, Engaged, Soft, Hard, Closed, plus a "Declined (n)" chip that opens a list. Headers show count and dollars: expected for the first two, marked "not committed"; the other three from `fund_pipeline_summary`. The Closed figure includes closed money from deals still in Hard circle, so say that in a note. Reopening a closed deal stays Owner/Admin (M4:945).
- **Drawer:** `?deal=<uuid>` in its own Suspense, 560px, full screen under 768px. A bad or foreign id shows "This deal is not available". Changing fund clears `deal`. The full page stays.
- **Decline:** move first, then save the reason. If the second step fails, show "Add reason".
- **Stale plan:** keep what the user typed and show the current values beside it.
- Owner and money are never optimistic.
- **Palette:** `Ctrl/⌘ K`, off while a dialog is open. Shows results, pages and "New deal". Typing cancels the previous request. States: under 2 characters, loading, none found, error.
- **Read-only demo:** a "What to try" strip; disabled actions say "Sandbox is read-only". With no deals it explains what would appear.
- **Day one:** every existing deal will show "No next step". That is correct, but tell users.

## 2.G Tests and commands

**Will break:** `privileges.rls.test.ts:104-126` (add two tables); `audit-display.test.ts:31` (36 → 37); `pipeline-views.test.ts:189-204` (six sections) and `:595-625` (query shape now has `dealId`); LP fixtures in `pipeline-views`, `pipeline-pages`, `crm-schemas`, `crm-actions-and-services` need `relationshipOwnerId`; refresh and error-code checks in `pipeline-actions.test.ts`.

**New**
1. Each table and RPC: Org A against Org B, External LP, anon, sandbox, service_role; direct writes denied; foreign id and random id give the same error.
2. `save_deal_plan`: stale, no-op writes no audit row, bad owner, wrong stage, archived. **`deals.row_version` never changes.**
3. Owner removed, suspended, demoted, restored; removing a member who owns an archived LP succeeds.
4. Each flag one day either side of its limit; UTC midnight; notes and future meetings ignored.
5. **Leak test:** adding a hidden message changes nothing in any Deal Lead read, apart from `as_of`.
6. One movement test per event type, plus: the sum of all movement equals `fund_pipeline_summary`.
7. `fund_totals` equals `fund_pipeline_summary` in two currencies. 501 deals return in full; a limit of 10 reports the true total.
8. Search: `%`, `_`, quotes, 1 and 81 characters, no email in the output.
9. Audit metadata never contains step text, amounts or names. Workspace delete cascades.

```bash
npx vitest run tests/rls/fundraise-desk.rls.test.ts tests/rls/deal-plans.rls.test.ts
npx tsc --noEmit
npm run lint
npm test
npm run build
```

---

# PR 8.3: LP Relationships and E2E

## 3.A Goal and boundary
Log a call in one line, see one timeline per LP, export the pipeline, prove three flows in a real browser. **Not here:** editing notes, attachments, inbox, LP Directory export.

## 3.C SQL: `20270102000001_lp_relationships.sql`

*SQL: Appendix.*
Pass the timeline cursor back as the exact string received. A JavaScript `Date` drops microseconds and would repeat or skip rows.

## 3.D Access matrix (no new policies)

| Function | Owner/Admin | Deal Lead | External LP, non-member | Anon | Sandbox |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `log_lp_activity` | Yes | Yes | `FORBIDDEN` | Denied | `SANDBOX_LOCKED` |
| `void_lp_activity` | Any | Own only | `FORBIDDEN` | Denied | `SANDBOX_LOCKED` |
| `lp_timeline`, `lp_last_contact` | Yes | Own visibility | 0 rows | Denied | By role |

A voided note's text is hidden in the timeline but stays in the table, where the internal team can still query it. Audit rows hold ids and kind only.

## 3.E Contracts and seed

**db-backend-builder files**
- Create the migration; `src/lib/schemas/lp-activity.ts`; `src/lib/services/{lp-activities,lp-timeline,pipeline-csv}.ts`; `src/actions/lp-activities.ts`; `src/app/api/export/pipeline/route.ts`; `tests/rls/lp-activities.rls.test.ts`; `tests/backend/{lp-activity-actions,pipeline-csv}.test.ts`
- Modify `supabase/seed.sql`, `src/lib/services/lp-directory.ts`, `src/lib/schemas/audit-display.ts` (two actions), error maps (`ALREADY_VOIDED` and `IDEMPOTENCY_CONFLICT` for activities)

| Contract | Shape |
| :--- | :--- |
| `logLpActivityAction` | `{organizationId, institutionId, dealId?, kind, body, occurredAt, clientRequestId}` → `{activity, replayed}` |
| `voidLpActivityAction` | `{organizationId, activityId, reason}` → `{activity}` |
| `GET /api/export/pipeline?org=&fund=` | `text/csv` attachment, `private, no-store`, own auth check |

**CSV rules:** ask for 5,000 rows; if `total` is higher, return an error, **never a partial file**. Quote every cell, CRLF, UTF-8 BOM. Prefix `'` when the first non-space character is `=`, `+`, `-`, `@`, or the cell starts with tab, CR or LF. Generated number columns are exempt. Include the currency, and title the contact column "Last contact visible to exporter".

**Seed (local and CI only)**
- No new users: `seed-credentials.test.ts` requires exactly six. No new LPs: `crm-integrity.rls.test.ts:141-147` counts them.
- **Redwood** (sandbox, USD): about 12 deals across every stage in Fund IV, not using LP `…101`, which fixtures use. Closes go only through `private.seed_record_deal_close` (M4:1176); a direct insert is rejected (M4:384).
- **Kestrel** (writable, EUR): four or five deals on LPs `…302` to `…306` in fund `…301`, one in hard circle for the E2E close. **No closes, and never LP `…301`**: `pipeline-isolation.rls.test.ts:93,368,381` depends on that.
- Fixed ids, `ON CONFLICT DO NOTHING`, relative dates, matching stage events. The seed must stay repeatable with an unchanged audit count (`crm-integrity.rls.test.ts:149-157`).
- Seeded closes are stamped "now", so they appear in "Last 7 days". Fine for a demo.
- No seeded emails: they need sync keys and flags (M6:382-420).

## 3.F UI

**ui-builder files**
- Create `src/components/lps/{timeline,timeline-item,quick-log,void-activity-dialog,relationship-owner-select,lp-facts}.tsx`; `tests/e2e/{sign-in-home,edit-next-step,record-close,responsive}.spec.ts`
- Modify `src/components/crm/{lp-directory-table,lp-filter-bar}.tsx`, both LP pages and their `loading.tsx`, `pipeline-table.tsx` (export link)
- **LP Directory:** LP, type, active deals (stage and amount per fund), relationship owner, last contact, next step, ticket. One `pipeline_rows` and one `lp_last_contact` call per page of LPs.
- **LP Detail:** left 300px sticky facts and contacts; right deals strip, quick log, timeline. Filters: Email, Meetings, Notes, Calls, Deal, Documents. One column under 768px.
- **Quick log:** `N` focuses it, except while typing in a field or with a dialog or the palette open. Enter saves, Shift+Enter adds a line. The request id is kept until success, so a retry never logs twice. Text stays on error.
- Say "Link issued", never "opened": the log only proves a link was created.

**Orchestrator:** `playwright.config.ts`, `@playwright/test` (latest seen 1.66.1), `.gitignore` and ESLint ignores for `playwright-report/` and `test-results/`, and the CI job. Files must end `.spec.ts`, because Vitest picks up every `*.test.ts`.

## 3.G Tests and commands

**Will break:** `pipeline-isolation.rls.test.ts:367` (use "contains dealB, not dealA"); `pipeline-pages.test.ts:184-232`; `sync-pages.test.ts`; `audit-display.test.ts` (37 → 39).

**New:** log replay, conflict, archived LP, another LP's deal, future date; void by author, other Deal Lead, admin, twice; timeline paging with equal timestamps; hidden message absent for a Deal Lead; CSV injection and over-limit; seeded movement equals the summary.

**Playwright** signs in through the login form as Henrik, the Kestrel owner:
1. Sign in, land on Home, see fund totals.
2. Open a deal, change the next step, reload, still there.
3. Record a close from the drawer; Home and board change by the same amount.
4. At 375, 768 and 1440, Home, Pipeline, LPs, LP Detail and Funds satisfy `scrollWidth <= clientWidth`.

**CI job `e2e`**, separate from the existing five gates: `supabase/setup-cli@v1` with a pinned version, `supabase start` (migrations plus seed), read the local URL and anon key from `supabase status -o env`, then:

```bash
npx tsc --noEmit
npm run lint
npm test
npm run build
npx playwright install --with-deps chromium
npx playwright test
```
The last two run in CI only. The seeded password is in `supabase/seed.sql` and must never be used on hosted.

---

# What the tests here cannot prove
- **PGlite has one connection:** real lock waits, the first-insert race and the replay race are untested.
- **Seeded sign-in through real Supabase Auth has never been tried** (`seed.sql:17-18`). The first E2E run is that test.
- Real focus order and layout at three widths until Playwright runs.
- Hosted behaviour and PostgREST limits. Each hosted push needs a short browser check.

---

# Appendix: tested SQL for 8.2 and 8.3

These are drafts to start from, not applied migrations. They move to `supabase/migrations/` only in their own PR.

## A. `20261231000001_fundraise_desk.sql`

```sql
CREATE TABLE public.deal_plans (
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL,
  owner_user_id UUID,                  -- no FK on purpose; validity checked at read time
  expected_amount_cents BIGINT,        -- in the fund's currency
  next_step TEXT,
  next_step_due_on DATE,
  decline_reason TEXT,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_by UUID,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT deal_plans_pkey PRIMARY KEY (organization_id, deal_id),
  CONSTRAINT deal_plans_deal_fk FOREIGN KEY (organization_id, deal_id)
    REFERENCES public.deals (organization_id, id) ON DELETE NO ACTION,
  CONSTRAINT deal_plans_expected_chk CHECK (
    expected_amount_cents IS NULL OR expected_amount_cents BETWEEN 1 AND 9007199254740991),
  CONSTRAINT deal_plans_next_step_chk CHECK (
    next_step IS NULL OR (next_step = btrim(next_step)
      AND char_length(next_step) BETWEEN 1 AND 280 AND next_step !~ '[[:cntrl:]]')),
  CONSTRAINT deal_plans_due_chk CHECK (
    next_step_due_on IS NULL OR (next_step IS NOT NULL
      AND next_step_due_on BETWEEN DATE '2000-01-01' AND DATE '2100-12-31')),
  CONSTRAINT deal_plans_decline_chk CHECK (
    decline_reason IS NULL OR decline_reason IN
      ('fees','terms','track_record','team','allocation','timing','other'))
);
CREATE INDEX idx_deal_plans_org_owner ON public.deal_plans (organization_id, owner_user_id);
CREATE INDEX idx_deal_plans_org_due ON public.deal_plans (organization_id, next_step_due_on)
  WHERE next_step_due_on IS NOT NULL;

CREATE TABLE public.lp_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  lp_institution_id UUID NOT NULL,
  deal_id UUID,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  client_request_id UUID NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ,
  voided_by UUID,
  void_reason TEXT,
  CONSTRAINT lp_activities_org_id_unique UNIQUE (organization_id, id),
  CONSTRAINT lp_activities_request_unique UNIQUE (organization_id, created_by, client_request_id),
  CONSTRAINT lp_activities_lp_fk FOREIGN KEY (organization_id, lp_institution_id)
    REFERENCES public.lp_institutions (organization_id, id) ON DELETE NO ACTION,
  CONSTRAINT lp_activities_deal_fk FOREIGN KEY (organization_id, deal_id)
    REFERENCES public.deals (organization_id, id) ON DELETE NO ACTION,
  CONSTRAINT lp_activities_kind_chk CHECK (kind IN ('note','call','meeting')),
  CONSTRAINT lp_activities_body_chk CHECK (
    body = btrim(body) AND char_length(body) BETWEEN 1 AND 4000
    AND regexp_replace(body, '[\n\r\t]', '', 'g') !~ '[[:cntrl:]]'),
  CONSTRAINT lp_activities_void_chk CHECK (
    (voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
    OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL
        AND char_length(btrim(void_reason)) BETWEEN 3 AND 300))
);
CREATE INDEX idx_lp_activities_org_lp_time
  ON public.lp_activities (organization_id, lp_institution_id, occurred_at DESC, id DESC);
CREATE INDEX idx_lp_activities_org_deal
  ON public.lp_activities (organization_id, deal_id);

ALTER TABLE public.lp_institutions ADD COLUMN relationship_owner_id UUID;
CREATE INDEX idx_lp_institutions_org_relationship_owner
  ON public.lp_institutions (organization_id, relationship_owner_id);
-- UPDATE only. Existing RLS policies and row_version apply. No INSERT grant.
GRANT UPDATE (relationship_owner_id) ON public.lp_institutions TO authenticated;

CREATE INDEX idx_deal_stage_events_org_created
  ON public.deal_stage_events (organization_id, created_at DESC);

ALTER TABLE public.deal_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lp_activities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.deal_plans, public.lp_activities
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.deal_plans, public.lp_activities TO authenticated;

CREATE POLICY "deal_plans_select_internal_team" ON public.deal_plans
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner','admin','deal_lead']::public.org_member_role[])
    )
  );
CREATE POLICY "lp_activities_select_internal_team" ON public.lp_activities
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND organization_id IN (
      SELECT private.current_user_org_ids(ARRAY['owner','admin','deal_lead']::public.org_member_role[])
    )
  );

CREATE FUNCTION private.trg_deal_plans_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_trusted BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Deal plans cannot be deleted' USING ERRCODE = '42501';
  END IF;
  v_trusted := private.is_trusted_seed_session();
  IF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(NEW.organization_id);
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.updated_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.updated_at := now();
      NEW.row_version := 1;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'IMMUTABLE_COLUMN: Deal plan identity cannot be modified' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by := (SELECT auth.uid());
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.trg_lp_activities_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_trusted BOOLEAN;
  v_void TEXT[] := ARRAY['voided_at','voided_by','void_reason']::text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT private.vdr_org_exists(OLD.organization_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'IMMUTABLE_ROW: Activities cannot be deleted; void them instead' USING ERRCODE = '42501';
  END IF;
  v_trusted := private.is_trusted_seed_session();
  IF NOT v_trusted THEN
    PERFORM private.crm_assert_org_writable(NEW.organization_id);
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT v_trusted THEN
      NEW.created_by := (SELECT auth.uid());
      NEW.created_at := now();
      NEW.voided_at := NULL; NEW.voided_by := NULL; NEW.void_reason := NULL;
    END IF;
    IF NEW.occurred_at > now() + interval '5 minutes' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: An activity cannot be in the future' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - v_void) IS DISTINCT FROM (to_jsonb(OLD) - v_void) THEN
    RAISE EXCEPTION 'IMMUTABLE_ROW: Only a one-way void is permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT v_trusted THEN
    NEW.voided_at := now();
    NEW.voided_by := (SELECT auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.trg_lp_relationship_owner() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.relationship_owner_id IS NOT DISTINCT FROM OLD.relationship_owner_id THEN
    RETURN NEW;
  END IF;
  IF OLD.archived_at IS NOT NULL THEN   -- also blocks changing it while restoring
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived institutions are read-only until restored' USING ERRCODE = '42501';
  END IF;
  IF NEW.relationship_owner_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.organization_members m
    WHERE m.organization_id = NEW.organization_id AND m.user_id = NEW.relationship_owner_id
      AND m.status = 'active' AND m.role IN ('owner','admin','deal_lead')
  ) THEN
    RAISE EXCEPTION 'INVALID_OWNER: The owner must be an active team member' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.trg_deal_plans_guard(), private.trg_lp_activities_guard(),
  private.trg_lp_relationship_owner() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_10_guard BEFORE INSERT OR UPDATE OR DELETE ON public.deal_plans
  FOR EACH ROW EXECUTE FUNCTION private.trg_deal_plans_guard();
CREATE TRIGGER trg_10_guard BEFORE INSERT OR UPDATE OR DELETE ON public.lp_activities
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_activities_guard();
-- Sorts after trg_10_guard (sandbox, identity) and before trg_40_audit.
CREATE TRIGGER trg_15_relationship_owner BEFORE UPDATE OF relationship_owner_id ON public.lp_institutions
  FOR EACH ROW EXECUTE FUNCTION private.trg_lp_relationship_owner();

CREATE FUNCTION public.save_deal_plan(
  p_org UUID, p_deal UUID, p_expected_version INTEGER,   -- 0 = no plan yet
  p_owner UUID, p_expected_amount_cents BIGINT, p_next_step TEXT,
  p_next_step_due_on DATE, p_decline_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_step TEXT := NULLIF(btrim(p_next_step), '');
  v_stage public.deal_stage;
  v_fund UUID;
  v_fund_status public.fund_status;
  v_lp_archived TIMESTAMPTZ;
  v_old public.deal_plans;
  v_new public.deal_plans;
  v_exists BOOLEAN;
  v_changed TEXT[];
BEGIN
  PERFORM private.pipeline_authorize(p_org, false);

  IF p_deal IS NULL OR p_expected_version IS NULL OR p_expected_version < 0
     OR (p_expected_amount_cents IS NOT NULL
         AND p_expected_amount_cents NOT BETWEEN 1 AND 9007199254740991)
     OR (v_step IS NOT NULL AND (char_length(v_step) > 280 OR v_step ~ '[[:cntrl:]]'))
     OR (p_next_step_due_on IS NOT NULL AND (v_step IS NULL
         OR p_next_step_due_on NOT BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'))
     OR (p_decline_reason IS NOT NULL AND p_decline_reason NOT IN
         ('fees','terms','track_record','team','allocation','timing','other'))
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid plan values' USING ERRCODE = '22023';
  END IF;

  -- Unlocked on purpose: this never writes deals, funds or institutions.
  SELECT d.stage, d.fund_id, f.status, i.archived_at
  INTO v_stage, v_fund, v_fund_status, v_lp_archived
  FROM public.deals d
  JOIN public.funds f ON f.organization_id = d.organization_id AND f.id = d.fund_id
  JOIN public.lp_institutions i ON i.organization_id = d.organization_id AND i.id = d.lp_institution_id
  WHERE d.organization_id = p_org AND d.id = p_deal;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;
  IF v_fund_status = 'archived' OR v_lp_archived IS NOT NULL THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_old FROM public.deal_plans p
  WHERE p.organization_id = p_org AND p.deal_id = p_deal
  FOR UPDATE;
  v_exists := FOUND;
  IF p_expected_version <> (CASE WHEN v_exists THEN v_old.row_version ELSE 0 END) THEN
    RAISE EXCEPTION 'STALE_WRITE: The plan was changed by someone else' USING ERRCODE = 'P0001';
  END IF;

  v_changed := array_remove(ARRAY[
    CASE WHEN v_old.owner_user_id IS DISTINCT FROM p_owner THEN 'owner_user_id' END,
    CASE WHEN v_old.expected_amount_cents IS DISTINCT FROM p_expected_amount_cents THEN 'expected_amount_cents' END,
    CASE WHEN v_old.next_step IS DISTINCT FROM v_step THEN 'next_step' END,
    CASE WHEN v_old.next_step_due_on IS DISTINCT FROM p_next_step_due_on THEN 'next_step_due_on' END,
    CASE WHEN v_old.decline_reason IS DISTINCT FROM p_decline_reason THEN 'decline_reason' END
  ]::text[], NULL);

  IF cardinality(v_changed) = 0 THEN
    RETURN jsonb_build_object(
      'plan', CASE WHEN v_exists THEN to_jsonb(v_old) END, 'changed', false);
  END IF;

  IF 'owner_user_id' = ANY (v_changed) AND p_owner IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.organization_members m
    WHERE m.organization_id = p_org AND m.user_id = p_owner
      AND m.status = 'active' AND m.role IN ('owner','admin','deal_lead')
  ) THEN
    RAISE EXCEPTION 'INVALID_OWNER: The owner must be an active team member' USING ERRCODE = 'P0001';
  END IF;
  IF ('expected_amount_cents' = ANY (v_changed) AND p_expected_amount_cents IS NOT NULL
      AND v_stage NOT IN ('prospect','engaged'))
     OR ('decline_reason' = ANY (v_changed) AND p_decline_reason IS NOT NULL
      AND v_stage <> 'declined')
  THEN
    RAISE EXCEPTION 'INVALID_STATE: This value does not apply to the current stage' USING ERRCODE = 'P0001';
  END IF;

  IF v_exists THEN
    UPDATE public.deal_plans SET
      owner_user_id = p_owner, expected_amount_cents = p_expected_amount_cents,
      next_step = v_step, next_step_due_on = p_next_step_due_on, decline_reason = p_decline_reason
    WHERE organization_id = p_org AND deal_id = p_deal
    RETURNING * INTO v_new;
  ELSE
    INSERT INTO public.deal_plans (organization_id, deal_id, owner_user_id, expected_amount_cents,
      next_step, next_step_due_on, decline_reason)
    VALUES (p_org, p_deal, p_owner, p_expected_amount_cents, v_step, p_next_step_due_on, p_decline_reason)
    ON CONFLICT ON CONSTRAINT deal_plans_pkey DO NOTHING
    RETURNING * INTO v_new;
    IF NOT FOUND THEN   -- lost the first-insert race
      RAISE EXCEPTION 'STALE_WRITE: The plan was changed by someone else' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM private.vdr_write_audit(p_org, 'deal_plan.updated', 'deal_plan', p_deal,
    jsonb_build_object('deal_id', p_deal, 'fund_id', v_fund, 'changed_fields', to_jsonb(v_changed)));
  RETURN jsonb_build_object('plan', to_jsonb(v_new), 'changed', true);
END;
$$;

CREATE FUNCTION public.fund_totals(p_org UUID, p_fund_ids UUID[])
RETURNS TABLE (fund_id UUID, soft_total_cents BIGINT, hard_total_cents BIGINT,
  closed_total_cents BIGINT, active_deals INTEGER, last_closed_on DATE)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT f.id, COALESCE(o.soft, 0)::bigint, COALESCE(o.hard, 0)::bigint,
    COALESCE(c.closed, 0)::bigint, COALESCE(o.active, 0)::int, c.last_on
  FROM public.funds f
  LEFT JOIN (
    SELECT d.fund_id AS f_id,
      SUM(d.open_amount_cents) FILTER (WHERE d.stage = 'soft_circle') AS soft,
      SUM(d.open_amount_cents) FILTER (WHERE d.stage = 'hard_circle') AS hard,
      count(*) FILTER (WHERE d.stage NOT IN ('declined','closed')) AS active
    FROM public.deals d WHERE d.organization_id = p_org AND d.fund_id = ANY (p_fund_ids)
    GROUP BY d.fund_id
  ) o ON o.f_id = f.id
  LEFT JOIN (
    SELECT k.fund_id AS f_id, SUM(k.amount_cents) AS closed, MAX(k.closed_on) AS last_on
    FROM public.deal_commitments k
    WHERE k.organization_id = p_org AND k.fund_id = ANY (p_fund_ids) AND k.voided_at IS NULL
    GROUP BY k.fund_id
  ) c ON c.f_id = f.id
  WHERE f.organization_id = p_org AND f.id = ANY (p_fund_ids);
$$;


-- 6. Read RPCs
CREATE FUNCTION public.lp_last_contact(p_org UUID, p_lp_ids UUID[])
RETURNS TABLE (lp_institution_id UUID, occurred_at TIMESTAMPTZ, kind TEXT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT DISTINCT ON (x.lp) x.lp, x.at, x.kind FROM (
    SELECT p.lp_institution_id AS lp, c.occurred_at AS at, c.kind
    FROM public.communication_participants p
    JOIN public.communications c
      ON c.organization_id = p.organization_id AND c.id = p.communication_id
    WHERE p.organization_id = p_org AND p.lp_institution_id = ANY (p_lp_ids)
      AND c.deleted_at IS NULL AND c.occurred_at <= now()
    UNION ALL
    SELECT a.lp_institution_id, a.occurred_at, a.kind
    FROM public.lp_activities a
    WHERE a.organization_id = p_org AND a.lp_institution_id = ANY (p_lp_ids)
      AND a.voided_at IS NULL AND a.kind IN ('call','meeting') AND a.occurred_at <= now()
  ) x ORDER BY x.lp, x.at DESC, x.kind;
$$;

CREATE FUNCTION public.pipeline_rows(
  p_org UUID, p_fund UUID DEFAULT NULL, p_lp_ids UUID[] DEFAULT NULL, p_limit INTEGER DEFAULT 500)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH base AS (
    SELECT d.*, f.name AS fund_name, f.currency, f.status AS fund_status,
           i.name AS lp_name, i.archived_at AS lp_archived_at,
           count(*) OVER () AS total
    FROM public.deals d
    JOIN public.funds f ON f.organization_id = d.organization_id AND f.id = d.fund_id
    JOIN public.lp_institutions i ON i.organization_id = d.organization_id AND i.id = d.lp_institution_id
    WHERE d.organization_id = p_org
      AND (p_fund IS NULL OR d.fund_id = p_fund)
      AND (p_lp_ids IS NULL OR d.lp_institution_id = ANY (p_lp_ids))
      AND (p_fund IS NOT NULL OR p_lp_ids IS NOT NULL)
    ORDER BY i.name_key, d.id
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 500), 5000))
  ), contact AS (
    SELECT * FROM public.lp_last_contact(p_org, ARRAY(SELECT DISTINCT b.lp_institution_id FROM base b))
  ), closed AS (
    SELECT c.deal_id, SUM(c.amount_cents)::bigint AS cents
    FROM public.deal_commitments c
    WHERE c.organization_id = p_org AND c.voided_at IS NULL AND c.deal_id IN (SELECT b.id FROM base b)
    GROUP BY c.deal_id
  ), entered AS (
    SELECT e.deal_id, max(e.created_at) AS at
    FROM public.deal_stage_events e
    WHERE e.organization_id = p_org AND e.from_stage IS DISTINCT FROM e.to_stage
      AND e.deal_id IN (SELECT b.id FROM base b)
    GROUP BY e.deal_id
  )
  SELECT jsonb_build_object(
    'as_of', now(),
    'total', COALESCE(max(b.total), 0),
    'rows', COALESCE(jsonb_agg(jsonb_build_object(
      'deal_id', b.id, 'deal_row_version', b.row_version, 'fund_id', b.fund_id, 'fund_name', b.fund_name,
      'fund_status', b.fund_status, 'currency', b.currency,
      'lp_institution_id', b.lp_institution_id, 'lp_name', b.lp_name, 'lp_archived', b.lp_archived_at IS NOT NULL,
      'stage', b.stage, 'open_amount_cents', b.open_amount_cents, 'closed_amount_cents', COALESCE(c.cents, 0),
      'created_at', b.created_at, 'stage_entered_at', COALESCE(e.at, b.created_at),
      'plan_row_version', COALESCE(p.row_version, 0),
      'owner_user_id', m.user_id, 'owner_name', m.display_name,
      'stored_owner_user_id', p.owner_user_id,
      'expected_amount_cents', p.expected_amount_cents, 'next_step', p.next_step,
      'next_step_due_on', p.next_step_due_on, 'decline_reason', p.decline_reason,
      'last_contact_at', k.occurred_at, 'last_contact_kind', k.kind
    ) ORDER BY b.lp_name, b.id), '[]'::jsonb))
  FROM base b
  LEFT JOIN public.deal_plans p ON p.organization_id = b.organization_id AND p.deal_id = b.id
  LEFT JOIN public.organization_members m ON m.organization_id = p.organization_id AND m.user_id = p.owner_user_id
    AND m.status = 'active' AND m.role IN ('owner','admin','deal_lead')
  LEFT JOIN contact k ON k.lp_institution_id = b.lp_institution_id
  LEFT JOIN closed c ON c.deal_id = b.id
  LEFT JOIN entered e ON e.deal_id = b.id;
$$;

CREATE FUNCTION public.fundraise_overview(p_org UUID, p_fund UUID, p_days INTEGER DEFAULT 7)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH win AS (
    SELECT now() - make_interval(days => GREATEST(1, LEAST(COALESCE(p_days, 7), 90))) AS since
  ), ev AS (
    SELECT e.deal_id, e.created_at, e.id, e.from_stage,
      (CASE WHEN e.to_stage = 'soft_circle' THEN COALESCE(e.to_open_cents,0) ELSE 0 END
       - CASE WHEN e.from_stage = 'soft_circle' THEN COALESCE(e.from_open_cents,0) ELSE 0 END)::numeric AS soft,
      (CASE WHEN e.to_stage = 'hard_circle' THEN COALESCE(e.to_open_cents,0) ELSE 0 END
       - CASE WHEN e.from_stage = 'hard_circle' THEN COALESCE(e.from_open_cents,0) ELSE 0 END)::numeric AS hard,
      (CASE e.event_type WHEN 'close_recorded' THEN c.amount_cents
        WHEN 'commitment_voided' THEN -c.amount_cents ELSE 0 END)::numeric AS closed
    FROM public.deal_stage_events e
    JOIN public.deals d ON d.organization_id = e.organization_id AND d.id = e.deal_id
    LEFT JOIN public.deal_commitments c
      ON c.organization_id = e.organization_id AND c.deal_id = e.deal_id AND c.id = e.commitment_id
    WHERE e.organization_id = p_org AND d.fund_id = p_fund AND e.created_at >= (SELECT since FROM win)
  ), per_deal AS (
    SELECT ev.deal_id, max(ev.created_at) AS last_at,
      (array_agg(ev.from_stage ORDER BY ev.created_at, ev.id))[1] AS from_stage,
      SUM(ev.soft) AS soft, SUM(ev.hard) AS hard, SUM(ev.closed) AS closed
    FROM ev GROUP BY ev.deal_id
  ), moved AS (
    SELECT pd.*, d.stage AS to_stage, d.lp_institution_id, i.name AS lp_name
    FROM per_deal pd
    JOIN public.deals d ON d.organization_id = p_org AND d.id = pd.deal_id
    JOIN public.lp_institutions i ON i.organization_id = p_org AND i.id = d.lp_institution_id
    WHERE pd.from_stage IS DISTINCT FROM d.stage OR pd.soft <> 0 OR pd.hard <> 0 OR pd.closed <> 0
  )
  SELECT CASE WHEN s.summary IS NULL THEN NULL ELSE jsonb_build_object(
    'as_of', now(), 'since', (SELECT since FROM win), 'summary', s.summary,
    'movement', jsonb_build_object(
      'soft_delta_cents', (SELECT COALESCE(SUM(soft),0)::bigint FROM moved),
      'hard_delta_cents', (SELECT COALESCE(SUM(hard),0)::bigint FROM moved),
      'closed_delta_cents', (SELECT COALESCE(SUM(closed),0)::bigint FROM moved),
      'deal_count', (SELECT count(*) FROM moved),
      'rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'deal_id', t.deal_id, 'lp_name', t.lp_name, 'from_stage', t.from_stage, 'to_stage', t.to_stage,
          'soft_delta_cents', t.soft::bigint, 'hard_delta_cents', t.hard::bigint,
          'closed_delta_cents', t.closed::bigint, 'last_at', t.last_at) ORDER BY t.last_at DESC, t.deal_id), '[]'::jsonb)
        FROM (SELECT * FROM moved ORDER BY last_at DESC, deal_id LIMIT 10) t)),
    'upcoming_meetings', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'communication_id', u.id, 'subject', u.subject, 'occurred_at', u.occurred_at) ORDER BY u.occurred_at, u.id), '[]'::jsonb)
        FROM (SELECT c.id, c.subject, c.occurred_at FROM public.communications c
              WHERE c.organization_id = p_org AND c.deleted_at IS NULL AND c.kind = 'meeting'
                AND c.match_state = 'matched' AND c.occurred_at > now()
              ORDER BY c.occurred_at, c.id LIMIT 5) u)
  ) END
  FROM (SELECT public.fund_pipeline_summary(p_org, p_fund) AS summary) s;
$$;

CREATE FUNCTION public.workspace_search(p_org UUID, p_query TEXT)
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH q AS (
    SELECT k FROM (SELECT lower(regexp_replace(btrim(normalize(COALESCE(p_query, ''), NFKC)), '\s+', ' ', 'g')) AS k) n
    WHERE char_length(k) BETWEEN 2 AND 80
  )
  SELECT jsonb_build_object(
    'lps', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.pos, x.name_key), '[]'::jsonb)
      FROM (SELECT i.id, i.name, i.name_key, strpos(i.name_key, q.k) AS pos FROM public.lp_institutions i, q
        WHERE i.organization_id = p_org AND i.archived_at IS NULL AND strpos(i.name_key, q.k) > 0
        ORDER BY 4, 3, 1 LIMIT 8) x),
    'funds', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.pos, x.name_key), '[]'::jsonb)
      FROM (SELECT f.id, f.name, f.name_key, strpos(f.name_key, q.k) AS pos FROM public.funds f, q
        WHERE f.organization_id = p_org AND f.status <> 'archived' AND strpos(f.name_key, q.k) > 0
        ORDER BY 4, 3, 1 LIMIT 8) x),
    'deals', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'lp_name', x.lp_name, 'fund_name', x.fund_name, 'fund_id', x.fund_id, 'stage', x.stage) ORDER BY x.pos, x.name_key, x.fund_name), '[]'::jsonb)
      FROM (SELECT d.id, i.name AS lp_name, i.name_key, f.name AS fund_name, f.id AS fund_id, d.stage, strpos(i.name_key, q.k) AS pos
        FROM q, public.deals d
        JOIN public.lp_institutions i ON i.organization_id = d.organization_id AND i.id = d.lp_institution_id
        JOIN public.funds f ON f.organization_id = d.organization_id AND f.id = d.fund_id
        WHERE d.organization_id = p_org AND i.archived_at IS NULL AND f.status <> 'archived' AND strpos(i.name_key, q.k) > 0
        ORDER BY 7, 3, 4 LIMIT 8) x),
    'documents', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title) ORDER BY x.title, x.id), '[]'::jsonb)
      FROM (SELECT v.id, v.title FROM public.vdr_documents v, q
        WHERE v.organization_id = p_org AND v.archived_at IS NULL AND v.discarded_at IS NULL
          AND v.current_version_id IS NOT NULL AND strpos(lower(v.title), q.k) > 0
        ORDER BY 2, 1 LIMIT 8) x));
$$;

REVOKE ALL ON FUNCTION public.save_deal_plan(UUID,UUID,INTEGER,UUID,BIGINT,TEXT,DATE,TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.lp_last_contact(UUID,UUID[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pipeline_rows(UUID,UUID,UUID[],INTEGER) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fundraise_overview(UUID,UUID,INTEGER) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.workspace_search(UUID,TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_deal_plan(UUID,UUID,INTEGER,UUID,BIGINT,TEXT,DATE,TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.lp_last_contact(UUID,UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pipeline_rows(UUID,UUID,UUID[],INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fundraise_overview(UUID,UUID,INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.workspace_search(UUID,TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.fund_totals(UUID,UUID[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fund_totals(UUID,UUID[]) TO authenticated;
```

## B. `20270102000001_lp_relationships.sql`

```sql
CREATE FUNCTION public.log_lp_activity(
  p_org UUID, p_lp UUID, p_deal UUID, p_kind TEXT, p_body TEXT,
  p_occurred_at TIMESTAMPTZ, p_client_request_id UUID
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_body TEXT := btrim(p_body);
  v_row public.lp_activities;
  v_archived TIMESTAMPTZ;
BEGIN
  PERFORM private.pipeline_authorize(p_org, false);
  IF p_lp IS NULL OR p_occurred_at IS NULL OR p_client_request_id IS NULL
     OR p_kind IS NULL OR p_kind NOT IN ('note','call','meeting')
     OR v_body IS NULL OR char_length(v_body) NOT BETWEEN 1 AND 4000
     OR regexp_replace(v_body, '[\n\r\t]', '', 'g') ~ '[[:cntrl:]]'
     OR p_occurred_at > now() + interval '5 minutes'
  THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid activity' USING ERRCODE = '22023';
  END IF;

  FOR v_try IN 1..2 LOOP     -- the second pass answers a lost insert race
    SELECT a.* INTO v_row FROM public.lp_activities a
    WHERE a.organization_id = p_org AND a.created_by = (SELECT auth.uid())
      AND a.client_request_id = p_client_request_id;
    IF FOUND THEN
      IF v_row.lp_institution_id <> p_lp OR v_row.deal_id IS DISTINCT FROM p_deal
         OR v_row.kind <> p_kind OR v_row.body <> v_body OR v_row.occurred_at <> p_occurred_at THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: This request id was used with different values' USING ERRCODE = 'P0001';
      END IF;
      RETURN jsonb_build_object('activity', to_jsonb(v_row), 'replayed', true);
    END IF;

    SELECT i.archived_at INTO v_archived FROM public.lp_institutions i
    WHERE i.organization_id = p_org AND i.id = p_lp FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
    END IF;
    IF p_deal IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.deals d
      WHERE d.organization_id = p_org AND d.id = p_deal AND d.lp_institution_id = p_lp) THEN
      RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
    END IF;
    IF v_archived IS NOT NULL THEN
      RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.lp_activities (organization_id, lp_institution_id, deal_id, kind, body,
      occurred_at, client_request_id, created_by)
    VALUES (p_org, p_lp, p_deal, p_kind, v_body, p_occurred_at, p_client_request_id, (SELECT auth.uid()))
    ON CONFLICT ON CONSTRAINT lp_activities_request_unique DO NOTHING
    RETURNING * INTO v_row;
    IF FOUND THEN
      PERFORM private.vdr_write_audit(p_org, 'lp_activity.logged', 'lp_activity', v_row.id,
        jsonb_build_object('lp_activity_id', v_row.id, 'lp_institution_id', p_lp,
          'deal_id', p_deal, 'kind', p_kind));
      RETURN jsonb_build_object('activity', to_jsonb(v_row), 'replayed', false);
    END IF;
  END LOOP;
  RAISE EXCEPTION 'STALE_WRITE: Please try again' USING ERRCODE = 'P0001';
END;
$$;

CREATE FUNCTION public.void_lp_activity(p_org UUID, p_activity UUID, p_reason TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_role public.org_member_role;
  v_row public.lp_activities;
BEGIN
  v_role := private.pipeline_authorize(p_org, false);
  IF p_activity IS NULL OR p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A reason of 3 to 300 characters is required' USING ERRCODE = '22023';
  END IF;
  SELECT a.* INTO v_row FROM public.lp_activities a
  WHERE a.organization_id = p_org AND a.id = p_activity FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Record not found or not accessible' USING ERRCODE = 'P0002';
  END IF;
  IF v_role NOT IN ('owner','admin') AND v_row.created_by <> (SELECT auth.uid()) THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the author or an admin may void this' USING ERRCODE = '42501';
  END IF;
  IF v_row.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'ALREADY_VOIDED: This activity is already voided' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.lp_institutions i WHERE i.organization_id = p_org
             AND i.id = v_row.lp_institution_id AND i.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ARCHIVED_RECORD: Archived records are read-only' USING ERRCODE = '42501';
  END IF;
  UPDATE public.lp_activities
  SET voided_at = now(), voided_by = (SELECT auth.uid()), void_reason = btrim(p_reason)
  WHERE organization_id = p_org AND id = p_activity RETURNING * INTO v_row;
  PERFORM private.vdr_write_audit(p_org, 'lp_activity.voided', 'lp_activity', v_row.id,
    jsonb_build_object('lp_activity_id', v_row.id, 'lp_institution_id', v_row.lp_institution_id, 'kind', v_row.kind));
  RETURN jsonb_build_object('activity', to_jsonb(v_row) - 'body');
END;
$$;

CREATE FUNCTION public.lp_timeline(
  p_org UUID, p_lp UUID, p_sources TEXT[] DEFAULT NULL,
  p_before_occurred_at TIMESTAMPTZ DEFAULT NULL, p_before_id UUID DEFAULT NULL, p_limit INTEGER DEFAULT 26
) RETURNS TABLE (item_id UUID, source TEXT, occurred_at TIMESTAMPTZ, payload JSONB)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT t.item_id, t.source, t.at_time, t.payload
  FROM (
    SELECT c.id AS item_id, c.kind AS source, c.occurred_at AS at_time,
      jsonb_build_object('origin', 'synced', 'subject', c.subject, 'snippet', c.snippet, 'ends_at', c.ends_at) AS payload
    FROM public.communications c
    WHERE c.organization_id = p_org AND c.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM public.communication_participants p
      WHERE p.organization_id = c.organization_id AND p.communication_id = c.id AND p.lp_institution_id = p_lp)
    UNION ALL
    SELECT a.id, a.kind, a.occurred_at,
      jsonb_build_object('origin', 'logged', 'body', CASE WHEN a.voided_at IS NULL THEN a.body END,
        'voided', a.voided_at IS NOT NULL, 'deal_id', a.deal_id, 'created_by', a.created_by)
    FROM public.lp_activities a
    WHERE a.organization_id = p_org AND a.lp_institution_id = p_lp
    UNION ALL
    SELECT e.id, 'deal', e.created_at,
      jsonb_build_object('deal_id', d.id, 'fund_name', f.name, 'currency', f.currency, 'event_type', e.event_type,
        'from_stage', e.from_stage, 'to_stage', e.to_stage, 'to_open_cents', e.to_open_cents, 'actor', e.actor_user_id)
    FROM public.deal_stage_events e
    JOIN public.deals d ON d.organization_id = e.organization_id AND d.id = e.deal_id
    JOIN public.funds f ON f.organization_id = d.organization_id AND f.id = d.fund_id
    WHERE e.organization_id = p_org AND d.lp_institution_id = p_lp
    UNION ALL
    SELECT l.id, 'document', l.created_at, jsonb_build_object('document_id', v.id, 'title', v.title)
    FROM public.vdr_access_logs l
    JOIN public.vdr_documents v ON v.organization_id = l.organization_id AND v.id = l.document_id
    WHERE l.organization_id = p_org AND l.lp_institution_id = p_lp AND l.event = 'signed'
  ) t
  WHERE (p_sources IS NULL OR t.source = ANY (p_sources))
    AND (p_before_occurred_at IS NULL OR p_before_id IS NULL
      OR (t.at_time, t.item_id) < (p_before_occurred_at, p_before_id))
  ORDER BY t.at_time DESC, t.item_id DESC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 26), 51));
$$;

REVOKE ALL ON FUNCTION
  public.log_lp_activity(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, UUID),
  public.void_lp_activity(UUID, UUID, TEXT),
  public.lp_timeline(UUID, UUID, TEXT[], TIMESTAMPTZ, UUID, INTEGER) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.log_lp_activity(UUID, UUID, UUID, TEXT, TEXT, TIMESTAMPTZ, UUID),
  public.void_lp_activity(UUID, UUID, TEXT),
  public.lp_timeline(UUID, UUID, TEXT[], TIMESTAMPTZ, UUID, INTEGER) TO authenticated;
```
