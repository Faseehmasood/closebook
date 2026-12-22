# Closebook Flagship Audit Report

**Date:** 2026-12-22. **Audited commit:** `main` @ `13bd36f`. **Status:** point-in-time audit, kept as written. Sprint 1 was approved and built on `cycle-7-hitl-ai` without the optional condition quote; `docs/BACKEND.md` §13 is the current contract. Sprint 2 is not started.

**Method:** the five subagents in `.claude/agents/` each audited their own domain read-only. The Orchestrator re-checked the claims that drive decisions against the code, git, public CI results and Google's docs. Hosted Supabase was not contacted, no browser was opened, and `npm run build` was not run.

Migration shorthand (all in `supabase/migrations/`):

| Short | File |
| :--- | :--- |
| M2 | `20261203000001_init_multitenant_auth_rbac.sql` |
| M3 | `20261208000001_funds_lp_crm.sql` |
| M4 | `20261209000001_pipeline_commitments.sql` |
| M5 | `20261210000001_vdr.sql` |
| M6 | `20261211000001_communications_sync.sql` |

---

## 1. Executive Reality Check

**Verdict:** the backend is strong and the showcase is not. The security audit found no critical or high issue in the current code. But a visitor lands on "Cycle 2 Active", meets a disabled demo button, and would find an empty pipeline if the button worked.

### 1.1 Where Cycle 6 really stands

| Question | Answer | Evidence |
| :--- | :--- | :--- |
| Merged? | Yes, PR #3 | git `13bd36f` |
| CI green? | Yes, on `13bd36f`, including build and Deno check | GitHub Actions run, 2026-12-14; `.github/workflows/ci.yml` |
| Live on hosted? | **Not according to the docs, and not verified here.** Do not call it live | `docs/BACKEND.md:4`, §12.7 |
| Tests green locally? | **869 of 870.** One fails on this Windows checkout | `tests/rls/sync-communications.test.ts:489` |

The local failure is not a product bug. Git checked out M4, M5 and M6 with CRLF line endings, and the test's `[^\n]*` pattern captures the extra `\r`. There is no `.gitattributes`. Linux CI is unaffected, but Gate 3 in `AGENTS.md` §5 cannot pass on this machine until it is fixed.

### 1.2 Showcase blockers

| # | Blocker | Evidence | Fixed in |
| :--- | :--- | :--- | :--- |
| B1 | The demo button is disabled: `SANDBOX_DEMO_EMAIL` and `SANDBOX_DEMO_PASSWORD` are missing from `.env.local`. Visitors see "Set SANDBOX_DEMO_EMAIL…" | `src/app/login/page.tsx:51`, `src/components/auth/login-form-card.tsx:234,253` | Sprint 2 |
| B2 | Turning it on would show an empty product. The seed has no deals, communications or data room files | `supabase/seed.sql` (last insert is `lp_contacts`, line 559) | Sprint 2 |
| B3 | The seed must never run on a hosted project. It publishes one password shared by six users, and one of them owns Kestrel, a writable workspace | `supabase/seed.sql:9`, `:221`, `:334` | Sprint 2 |
| B4 | The sandbox is read-only in the database, so a demo visitor **cannot approve** an AI suggestion | M5 `private.vdr_authorize`, M4 `private.pipeline_authorize` | Design decision, §3.2 |
| B5 | The landing page advertises AI and "watermarked" data rooms. No AI exists, and PDFs are not stamped | `src/app/page.tsx:122-124`; `docs/BACKEND.md` §11.4 | Sprint 2 |
| B6 | Stale badges: "Cycle 2 Active", "introduced in Cycle 2", "Cycle 7", "Cycle 8" | `src/app/page.tsx:107`, `src/app/not-found.tsx:37`, `src/components/workspace/workspace-sidebar.tsx:45-48` | Sprint 2 (sidebar in Sprint 1) |

### 1.3 Code findings to fix

| Severity | Finding | Fix |
| :--- | :--- | :--- |
| MEDIUM | `signInSandboxAction` never checks that it signed in a sandbox user, and falls back to any workspace (`src/actions/auth.ts:276-279`). If the env vars pointed at a real Owner, the public button would open a real tenant | Sprint 2, before the button is enabled |
| LOW | M2:210-220 does not revoke `service_role` on `audit_logs`, `organization_members`, `organizations` or `organization_invitations`. Later migrations do | Sprint 1 migration, because Cycle 7 adds another function holding that key |
| LOW | `next.config.ts` sets only `Referrer-Policy`; there is no framing protection | Sprint 1, before Approve buttons ship |
| LOW | Invitee emails sit in audit metadata that a Deal Lead can read through the API (M2:1378). Already logged in `docs/BACKEND.md` §7 | Deferred |

### 1.4 Stale documentation

- `docs/ARCHITECTURE.md:4,63`, `docs/BACKEND.md:4,374,406` and `docs/FRONTEND.md:4` say Cycle 6 is unmerged.
- `README.md:47` lists Cycle 6 as "Blueprint Approved / Next"; `README.md:114` says 604 tests.
- `README.md:76,116` and `docs/BACKEND.md` §11.7 say `deno check` is not in CI. It is Gate 5.
- `docs/BACKEND.md:16` says the server env schema includes `SUPABASE_SERVICE_ROLE_KEY`. The code does not.

---

## 2. Sprint 1 Blueprint: Cycle 7, HITL AI Intelligence

### 2.1 The one workflow

> An LP writes that they will commit $25M. Closebook finds the sentence, proposes the soft circle, and a human approves it. Only then does the pipeline change.

**The only effect an approval can have:** set a deal's soft circle to an amount, through the existing `move_deal_stage` (M4:868). AI never proposes a hard circle or a close.

**60-second demo**, in a normal (non-sandbox) workspace with one suggestion already extracted, so model latency cannot spoil it:

| Seconds | On screen |
| :--- | :--- |
| 0-8 | Pipeline: Beacon Endowment is at soft circle $15M |
| 8-14 | Sidebar: "Review queue (1)" |
| 14-26 | Card: the exact quote on the left, **$15M → $25M** on the right |
| 26-34 | "View source": the sentence is highlighted in the original email |
| 34-44 | "Edit & approve", confirm |
| 44-52 | Pipeline shows $25M |
| 52-60 | Activity log: who approved, when, which model |

Rehearsal data comes from `tests/integrations/tools/send-synthetic-event.mjs`, which already accepts `--body-text`.

### 2.2 Decisions for you

**Scope of extraction**

| | Option A (recommended) | Option B |
| :--- | :--- | :--- |
| What | Amount, currency, commitment quote, optional condition quote | Also sentiment, objections and next steps |
| Benefit | All displayed AI text is verbatim from the source; one table; one clear story | Matches the wider wording in `AGENTS.md` §1 and §3.4 |
| Cost | Narrower than the original Cycle 7 scope, so it needs your approval | More schema, UI and tests, with no action attached to most of it |

**Where Gemini runs**

| | Option A (recommended): Edge Function `ai-extract` | Option B: `src/lib/ai` in Next.js |
| :--- | :--- | :--- |
| Key | Edge secret, never in `src/` | Lives in the Next.js runtime, which strains `AGENTS.md` §3.2 |
| Trust | A `service_role`-only RPC records the result, so users cannot forge "AI" rows | `src/` may not hold that key (`tests/backend/env.test.ts:396`), so forgery is possible |
| Pattern | Copies `supabase/functions/vdr-access/` | New |

### 2.3 Schema and RLS (`db-backend-builder`)

New file: `supabase/migrations/20261222000001_ai_suggestions.sql`. One table.

| Column group | Detail |
| :--- | :--- |
| Identity | `id`, `organization_id` (cascade), `communication_id`, `deal_id`; composite FKs to `communications (organization_id, id)` and `deals (organization_id, id)` |
| Source version | `source_event_id`, copied from `communications.last_provider_event_id` (M6:138), which changes on every applied update |
| Proposal | `proposed_amount_cents` (1 to 2^53-1), `currency`, `evidence_quote`, `condition_quote` (nullable), `model` |
| Decision | `status` (`pending`, `approved`, `dismissed`, `superseded`), `final_amount_cents`, `requested_by`, `decided_by`, `decided_at` |
| Uniqueness | `UNIQUE (organization_id, communication_id, deal_id, source_event_id)` |
| Indexes | `(organization_id, status, created_at DESC)`, `(organization_id, deal_id)` |

A guard trigger freezes identity and proposal fields, allows only `pending` → a final status, and otherwise allows only clearing the quotes.

**RLS policy matrix**

| Role | SELECT | Direct writes | Extract, approve, dismiss |
| :--- | :--- | :--- | :--- |
| `owner`, `admin` | Own org, live source | None | Yes |
| `deal_lead` | Only if they can see the source communication | None | Yes, same visibility rule |
| `external_lp`, `anon` | None | None | None |
| `service_role` | None | None | Record RPC only |

The SELECT policy uses `EXISTS` on `public.communications`, so the strict Deal Lead rule and tombstone hiding (M6:317-341) are inherited rather than copied. The migration enables RLS, wraps `(SELECT auth.uid())`, and also carries the M2 `service_role` revoke from §1.3.

**Four RPCs**, all `SECURITY DEFINER` with `search_path = ''` and explicit revokes:

1. **`authorize_ai_extraction(p_org, p_communication, p_deal)`**: calls `private.vdr_authorize`. Re-checks Deal Lead visibility explicitly, because a definer function bypasses RLS. Requires the deal's LP to be a matched participant. Enforces 20 requests per org per day by counting `ai_suggestion.requested` audit rows under an advisory lock. Returns an existing suggestion or the source text.
2. **`record_ai_suggestion(...)`**: `service_role` only. Locks the communication `FOR SHARE`, and rejects a changed source, a quote that is not in `body_text`, or a currency that differs from the fund's. `ON CONFLICT DO NOTHING`.
3. **`approve_ai_suggestion(p_org, p_suggestion, p_expected_deal_version, p_amount_cents)`**: covers approve and edit-and-approve. Repeats the visibility checks, locks the suggestion, calls `move_deal_stage`, then writes the audit row, all in one transaction.
4. **`dismiss_ai_suggestion(p_org, p_suggestion)`**.

**Traps found in the existing code**

- `move_deal_stage` allows hard circle → soft circle when there are no live closes. Approve must accept only `prospect`, `engaged` or `soft_circle`, or an AI approval could **downgrade a hard circle**.
- An unchanged amount raises `INVALID_TRANSITION: Nothing to change`. The UI should say "Already matches; dismiss".
- Do not catch the inner exception. A stale deal version must roll back everything and leave the suggestion pending.
- When a communication is edited or deleted, a trigger on `public.communications` must clear the quotes and mark pending rows `superseded` in the same transaction. Otherwise deleted text survives as a quote.

### 2.4 Gemini and Zod pipeline (`integrations-ai-builder`)

New files in `supabase/functions/ai-extract/`: `index.ts`, `handler.ts`, `schema.ts`, `prompt.ts`, `amount.ts`, `deno.json`. Only `index.ts` may import the SDK, because `tsconfig.json` type-checks everything else.

```text
Analyze button -> src/actions/ai-suggestions.ts (Zod) -> functions.invoke('ai-extract')
 -> getClaims -> authorize_ai_extraction (user's JWT) -> Gemini -> Zod
 -> quote and amount checks -> record_ai_suggestion (service_role) -> status = 'pending'
```

| Topic | Decision |
| :--- | :--- |
| SDK | `npm:@google/genai@3.12.0`, current on npm. It declares Node 22+; **Deno support is unverified**, so test it first |
| Model | `gemini-helium`, held in one constant. It is stable, has a free tier, and Google names it for new projects. It was released 2026-12-18, so keep `gemini-3.8-flash` (stable since 2026-09-02) as the fallback if the spike disappoints |
| Output | `responseMimeType: "application/json"` with `responseJsonSchema`, then a strict Zod parse. Stay on Zod 3.25.76 |
| Limits | 30 s timeout, 2 attempts, 16 KiB body cap with no silent truncation |
| Input | Kind, date, subject and body. Never the participant list |
| Prompt injection | Body passed as delimited data, no tools, strict output. Human approval is the real control |
| Quotes | Must be an exact substring of `body_text`; checked in the function and again in SQL |
| Amounts | The model returns the amount text as written; `amount.ts` converts it to integer cents. A range or unclear currency produces no suggestion |
| Outcomes | `created`, `existing`, `no_commitment_found`, or a safe error code. Only a normal `STOP` finish proceeds |
| Logs | IDs, outcome, model, latency and token counts. Never text, quotes, keys or raw SDK errors |

**Data use:** Google's terms allow free-tier content to be used for product improvement and human review. Synthetic data only on a free key.

Orchestrator changes: `[functions.ai-extract] verify_jwt = true` in `supabase/config.toml`, and `ai-extract` added to the hardcoded list in `.github/workflows/ci.yml`. The unused `GEMINI_API_KEY` leaves `src/lib/schemas/env.server.ts:55` and its tests, since it becomes an Edge secret.

### 2.5 App layer and Review Queue UI

**`db-backend-builder`:** `src/lib/schemas/ai-suggestions.ts`, `src/lib/services/ai-suggestions.ts`, `src/actions/ai-suggestions.ts`. Reuse the error mapping in `src/lib/services/pipeline-mutations.ts` and add `ALREADY_DECIDED` and `SOURCE_CHANGED`. Revalidate the review, communication and LP pages too, since `revalidatePipeline` covers only pipeline and funds.

**`ui-builder`:** one route, `/app/[orgSlug]/review`.

| File | Type |
| :--- | :--- |
| `src/app/app/[orgSlug]/review/{page,loading,error}.tsx` | Server page, skeleton, error boundary |
| `src/components/review/suggestion-card.tsx` | Server: quote, source link, current → proposed |
| `src/components/review/suggestion-actions.tsx` | Client: Approve, Edit & approve, Dismiss |
| `src/components/review/analyze-button.tsx` | Client: on the communication page; the user picks the deal, preselected if there is only one |

- Reuse `src/components/pipeline/modal-dialog.tsx`, `src/hooks/use-pipeline-action.ts` and `src/components/crm/notices.tsx`.
- On `src/app/app/[orgSlug]/communications/[communicationId]/page.tsx`, highlight the quote by splitting the string. Never use HTML injection.
- In `src/components/workspace/workspace-sidebar.tsx`, replace the "Cycle 7/8" roadmap group with "Review queue" and its count, on desktop and in `WorkspaceMobileNav`. Do not put it in `syncNavItems`, which Deal Leads do not see.
- States: empty, loading, error, deal changed since extraction, already decided, restricted role, and sandbox (buttons disabled with a visible reason).

### 2.6 Audit ledger

No constraint change is needed: `audit_logs.action` checks only length (M2:154). Write through `private.vdr_write_audit` (M5:887).

- New actions: `ai_suggestion.requested`, `.approved`, `.edited_and_approved`, `.dismissed`, `.superseded`.
- Metadata holds the deal ID and model only. **No quotes or amounts**, because Deal Leads can read every audit row.
- The existing deal stage or amount event still fires on approval, so the ledger shows both the decision and its effect.
- `src/lib/schemas/audit-display.ts` needs five labels and an allow-list for this prefix.

### 2.7 Tests

| File | Must prove |
| :--- | :--- |
| `tests/rls/ai-suggestions.rls.test.ts` | Tenant isolation; Deal Lead cannot see or approve a hidden source; no direct writes; users cannot call the record RPC; replay creates one row; double approve applies once; stale version rolls everything back; hard circle cannot be downgraded; sandbox blocked; delete clears quotes |
| `tests/ai/extraction.test.ts` | Bad or extra fields rejected; fabricated quote rejected; amount formats, ranges and overflow; injected "commit $500M" instructions cannot change a deal |
| `tests/integrations/ai-extract.test.ts` | No JWT means no model call; over quota means no model call; every failure state; safe logs. The model is an injected fake, so CI never calls Gemini |
| `tests/backend/ai-suggestions-actions.test.ts` | Zod runs before any RPC; error mapping |
| `tests/ui/ai-review-queue.test.ts` | Quote, before and after values, role and sandbox states |

**Existing tests that will fail and need updating:** the table list in `tests/rls/privileges.rls.test.ts:104` and the label count of 31 in `tests/backend/audit-display.test.ts:31`. `tests/ui/sync-pages.test.ts` will probably need a new mock.

**Definition of done:** all gates green on this machine and in CI, security audit PASS, and the §2.1 demo completed once on hosted `closebook-dev`.

---

## 3. Sprint 2 Blueprint: Institutional UI Polish and 1-Click Sandbox Demo

### 3.1 UI polish

The interface looks generated mainly because it **describes its own architecture instead of showing fundraising data**. Counts across `src/app` and `src/components`: 90 badges, 86 monospace uses, 58 uses of 10-11px text, and 30 lines mentioning PostgreSQL or RLS. There are no gradients to remove.

| # | Change | Files |
| :--- | :--- | :--- |
| 1 | Cut the landing page to a hero, one button and one product preview. Remove environment panels, guardrail cards, cycle badges and false claims | `src/app/page.tsx`, `src/app/loading.tsx`, `src/components/layout/institutional-header.tsx`, `institutional-footer.tsx` |
| 2 | Make the dashboard about money: target, closed, hard and soft circle, pending reviews. Remove the "RBAC Capability Posture" section | `src/app/app/[orgSlug]/page.tsx:171-311`, reusing `src/components/pipeline/summary-cards.tsx` |
| 3 | Plain language in the activity log: person and action, not policy names and ID fragments | `src/components/workspace/audit-log-table.tsx`, `src/app/app/[orgSlug]/settings/members/page.tsx:107-121` |
| 4 | Simplify login and sign-up; remove env var names | `src/components/auth/login-form-card.tsx`, `signup-form-card.tsx`, `src/app/login/page.tsx:61-64` |
| 5 | Remove leftover developer copy | `src/app/not-found.tsx`, `src/app/app/[orgSlug]/not-found.tsx`, `src/components/organizations/onboarding-workspace-form.tsx:164-171`, `workspace-sidebar.tsx:327` |
| 6 | Load Inter with `next/font`; it is declared but never loaded. Respect reduced motion | `src/app/layout.tsx`, `src/app/globals.css` |

No tests were found asserting the stale cycle copy. "Read-only sandbox" wording **is** asserted in `tests/ui/vdr-pages.test.ts` and `tests/ui/sync-pages.test.ts:227`, so keep it.

### 3.2 What the sandbox visitor sees

| | Option A (recommended) | Option B |
| :--- | :--- | :--- |
| What | Read-only sandbox with seeded deals, communications, one pending and one approved suggestion. The visitor opens the real review card; Approve is disabled with a plain reason | A private, writable workspace per visitor |
| Benefit | Keeps the database lock; small | Visitors can really approve |
| Cost | Live approval is shown only in a recorded demo | User lifecycle, cleanup and abuse control: a project of its own |

Do not relax `private.crm_assert_org_writable` (M3:445), and do not fake a successful approval.

### 3.3 Making the button work

1. **Harden the action** (`src/actions/auth.ts`): require `app_metadata.is_sandbox_demo` and sandbox-only memberships. Otherwise sign out locally and return an error. Remove the `firstWorkspace` fallback.
2. **One click:** new `src/components/auth/sandbox-launch-button.tsx`, used on the landing page and login. Hide it when the demo is not configured.
3. **Local seed:** extend `supabase/seed.sql` with deals, communications and suggestions for Redwood. Suggestions must be labelled as sample data, not live AI output.
4. **Hosted seed:** a separate script with sandbox orgs only, one user able to sign in, and a random password kept in server env. Its path has no owner in `AGENTS.md` §4 yet, so assign one.

### 3.4 Gate before the link goes public

- [ ] The demo user cannot change the shared password, email or profile metadata. Today they can (`docs/BACKEND.md:147`), so one visitor could end the demo for everyone. Proposed: a guard trigger on `auth.users`, **proven on hosted first**. Fallback: a scheduled password reset.
- [ ] §3.3 steps 1 and 4 are done, and `supabase/seed.sql` was never run on hosted.
- [ ] The button has a basic throttle.
- [ ] `ai-extract` refuses sandbox orgs, so the public cannot spend Gemini quota.
- [ ] One manual hosted check: landing page, one click, populated pipeline, review card, sign out.

**Hosting is an open item:** the repo names no deployed app URL or hosting provider.

---

## 4. Explicit Scope Cuts and Deferred Items

| Item | Decision |
| :--- | :--- |
| **Cycle 8:** roadshows, meeting briefs, executive analytics | **Deferred in full** |
| Sentiment, objections, next steps, confidence scores | Cut from Sprint 1; revisit after the first workflow ships |
| Extraction on ingest, queues, cron | Cut. A manual button controls cost |
| `src/lib/ai/**`, provider abstraction, model fallback chains, Zod 4 | Cut. One caller does not need them |
| Prompt, run and evidence tables; embeddings; second-model checker; live evals in CI | Cut |
| AI-proposed hard circles or closes; bulk approve | Cut for safety |
| Per-visitor writable sandboxes | Deferred (§3.2 Option B) |
| Playwright | Deferred with Cycle 8. One sandbox smoke test is the best first case, since nothing automated covers real sign-in |
| Gmail/Outlook OAuth, PDF stamping, malware scanning, master-key rotation | Deferred |
| Dark mode, rebrand, animation, new chart library | Cut |
| Cycle 4 F1 two-connection check (`tests/rls/concurrency/`) | Still not run. Do it by hand alongside a double-approve check |

---

## 5. Pre-Execution Checklist

**Branch:** `cycle-7-hitl-ai`, from `main` @ `13bd36f`.

**Your decisions**
- [ ] Extraction scope: Option A (§2.2)
- [ ] Gemini in an Edge Function: Option A (§2.2)
- [ ] Read-only sandbox: Option A (§3.2)
- [ ] `@google/genai` as an Edge-only dependency

**Your setup**
- [ ] Create a Gemini API key and store it with `supabase secrets set GEMINI_API_KEY`. Never put it in `src/` or a `NEXT_PUBLIC_` variable
- [ ] Deploy and check Cycle 6 on `closebook-dev` using `docs/BACKEND.md` §12.8. Live extraction depends on it
- [ ] `.env.local` contains `SUPABASE_SERVICE_ROLE_KEY`, which nothing in `src/` uses. Consider removing it

**First step after approval**

1. Create the branch:
   ```powershell
   git switch -c cycle-7-hitl-ai main
   ```
2. Add `.gitattributes` with `*.sql text eol=lf`, re-check out the SQL files, and confirm `npm test` passes **870 of 870**.
3. Correct the stale docs in §1.4.
4. Run the Deno spike: `deno check`, plus one synthetic structured-output call with `@google/genai`. If it fails, use the REST API through `fetch`, which needs your approval as a stack exception.
5. Only then start the migration. Order: `db-backend-builder` → `integrations-ai-builder` → `ui-builder` → gates → `security-qa-reviewer`.

**HARD STOP (`AGENTS.md` §5, Step 1):** no code until you approve this blueprint.

---

### Not verified

- Hosted state: migrations, functions, Auth settings and sign-in with the seeded password.
- `@google/genai` on Deno; Gemini output quality; free-tier rate limits, which Google shows only in its dashboard.
- Nested RPC locking under real concurrency. PGlite uses a single connection.
- UI findings come from reading code, not from a browser.

**Sources for Gemini facts** (read 2026-12-22): [npm registry](https://registry.npmjs.org/@google/genai/latest), [models](https://ai.google.dev/gemini-api/docs/models), [deprecations](https://ai.google.dev/gemini-api/docs/deprecations), [terms](https://aistudio.google.com/docs/terms), [structured output](https://aistudio.google.com/docs/structured-output).
