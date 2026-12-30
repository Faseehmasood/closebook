# Closebook V2 Master Plan

> **Status:** proposal, written 2026-12-24 against `main` at `691f559` (Cycle 7 merged). Nothing here is approved. Each cycle still needs its own Step 1 blueprint and HARD STOP under `AGENTS.md` §5.
>
> **How the audit was done.** Code, migrations and docs were read. `npm test` (58 files, 1262 tests) and `npx tsc --noEmit` passed. Lint and build were not run. Nine signed-in screens and the landing page were rendered from the real components with fictitious data and viewed at 1440 px; the pipeline table was only measured, and the deal and unmatched pages were reviewed in code. The board, LP Directory and LP portal were also checked at 375 px. That is **not** a test of the running product: no real session, no hosted database, no live Gemini call.
>
> **Labels.** *Observed* = seen in a render or in code. *Vendor claim* = marketing page. *Assumption* = my judgement; test it with a real IR user.

## The plan in one page

Closebook has a bank-grade ledger behind an admin-panel front. The database can prove who moved a commitment and when. The product cannot answer the question a GP asks every morning: **"How much have we raised, what moved, and who do I need to call today?"**

V2 fixes that in this order:

| Cycle | Outcome in one sentence |
| :--- | :--- |
| **Release gate** | Cycles 6 and 7 are deployed, seen in a browser, and tried once against live Gemini. |
| **8. Fundraise Desk** | Open the app and see raised vs target, what changed, and which LPs are slipping; every deal has an owner and a next step. |
| **9. AI Intake** | New messages are read automatically; amounts, next steps, objections and questions wait for a human in one queue. |
| **10. Diligence Room** | See each LP's document activity, share in bulk, and answer LP questions inside the data room. |
| **11. Meetings & LP Updates** | One-page brief before a call; LP update drafts whose numbers come from the ledger, never from the model. |
| **12. Real Mail Capture** | Real emails arrive, first by forwarding address, then Gmail and Outlook. |
| **13. Diligence Library & Closing** | Reusable DDQ answers, side-letter terms, stamped PDFs. |

> **Cycle 8 detail has moved.** `docs/CYCLE_8_BLUEPRINT.md` (2026-12-30) corrects and trims the Cycle 8 parts below, and wins where they differ.

**What this plan rejects:** a chat widget, a "win probability", an LP "score", automatic sending, and "time spent reading" figures the system cannot measure.

---

## 1. Honest Current-State Diagnosis

### 1.1 Already institutional-grade: do not break

| Strength | Where it lives | Rule for V2 |
| :--- | :--- | :--- |
| Money is exact and append-only: BIGINT cents, disjoint soft/hard/closed buckets, void instead of delete | `deals`, `deal_commitments`, `fund_pipeline_summary` | No new writer of `deals.stage` or `open_amount_cents`. Only `move_deal_stage`, `record_deal_close`, `release_deal_open_amount`, `void_deal_commitment`. |
| Hard cap checked under a fund lock; `row_version`; idempotent closes by `client_request_id` | M4 `20261209000001_pipeline_commitments.sql` | Planning fields go in a separate table so they never touch this path (§5, Cycle 8). |
| Tenant isolation: RLS everywhere, composite foreign keys, authorize-first RPCs | M2 to M7, `tests/rls/**` | Every new table ships with RLS, indexes and isolation tests in the same migration. |
| Honest document semantics: "Access link issued", never "Viewed" | `vdr_access_logs`, `vdr-copy.ts` | New engagement screens keep this wording. |
| Strict email visibility: a Deal Lead sees a message only if it matched and has no unknown participant | `communications`, `private.ai_source_visible` | Every new read (timeline, brief, AI job) uses the same rule. |
| AI cannot write money: verbatim quote, amount re-parsed in code, human approval | `ai-extract`, `record_ai_suggestion`, `approve_ai_suggestion` | The money path stays exactly as it is. New AI kinds get their own table. |
| Screens admit incomplete data (`ledgerComplete`, truncation notices) | `src/components/pipeline`, `communications` | Keep. Finance users trust software that says "partial". |

### 1.2 The core product gap: it stores records but does not run a raise

| # | Gap | Evidence | Why a GP would not pay yet |
| :-- | :--- | :--- | :--- |
| P1 | Home screen has no fundraising number | *Observed:* `src/app/app/[orgSlug]/page.tsx` shows four "RBAC Capability Posture" cards and an "Immutable Governance Audit Ledger" with actor ID fragments | The first screen sells Postgres to an engineer |
| P2 | No owner, next step or due date on a deal | `deals` has fund, LP, stage, open amount only | Follow-up lives in someone's head or a spreadsheet |
| P3 | No expected amount before soft circle | `deals_stage_amount_chk` forbids an amount in prospect and engaged | Coverage ("do we have enough LPs in play?") cannot be computed |
| P4 | No notes or call log | No such table | A phone call, the most common LP touch, cannot be recorded |
| P5 | Decline reason is lost | Stage `declined` with no reason | The team cannot learn that six LPs passed on fee terms |
| P6 | LP Directory does not show the relationship | `lp-directory-table.tsx`: name, type, country, mandate, ticket | It reads like a phone book: no stage, amount, owner, last contact |
| P7 | No view across funds | Pipeline is per fund | An LP in Fund III and Fund IV is two unrelated rows |
| P8 | Communications has no home | No index route. The nav item opens `/communications/unmatched`, which is Owner/Admin only | Deal Leads can only find email by opening each LP |
| P9 | Matching happens once, at ingest | "Matched when received"; no re-match, no manual match | Add the contact a day late and the email stays lost |
| P10 | Data room shows activity per document, not per LP | `access-history.tsx` | "Is Borealis doing diligence?" needs opening every document |
| P11 | One-by-one upload and share | `share_vdr_document` takes one document | Opening a data room to 15 LPs is 15 × n dialogs |
| P12 | No question channel in the LP portal | `lp-portal-list.tsx` is a file table | Diligence questions go back to email |
| P13 | Only synthetic email exists | `sync_connections_provider_chk CHECK (provider = 'synthetic')` | Without real mail, "AI email intelligence" is a demo |

### 1.3 AI gaps

| # | Gap | Evidence |
| :-- | :--- | :--- |
| A1 | A user must find a message, open it, pick a deal and wait up to 40 s | `analyze-button.tsx`. The empty Review queue tells users to go hunting |
| A2 | It extracts one thing: a soft-circle amount | `ai_suggestions_kind_chk CHECK (kind = 'soft_circle')`, amount and currency `NOT NULL` |
| A3 | "Nothing found" is not saved, so re-analysis spends quota again | No run record; quota is 20 requests per org per 24 h, counted from `audit_logs` |
| A4 | No fallback model | One default, `gemini-helium`; 2 SDK attempts, 30 s each, 40 s total |
| A5 | **Quality is unknown** | No live Gemini call has ever been made; there is no evaluation set |
| A6 | Privacy trap for real data | Google's pricing page says free-tier content is used to improve its products and paid-tier content is not. **No real LP message may be sent on a free-tier key.** |
| A7 | No cost record | Tokens and model per attempt are not stored |

### 1.4 UI and UX gaps

*Observed at 1440 × 900:*

- **Board starts at 648 px.** Six equal stat cards and a Closes card fill the screen before the first deal.
- **Board is about 1500 px wide inside a 1105 px area**, so Closed and Declined are always off-screen. Cause: six `minmax(15rem,1fr)` columns inside `max-w-6xl` (`src/app/app/[orgSlug]/layout.tsx:99`).
- **Real layout bug:** the whole page also scrolls sideways (document width 1637 px in a 1440 px window). The hidden `sr-only` labels inside `pipeline-board.tsx:37` escape its scroll box because the box is not `position: relative`. At 375 px the page is laid out 1365 px wide and becomes unreadably small. Adding `relative` in the browser removed the desktop overflow; the mobile effect of that fix was not tested.
- **Every card repeats its column.** "Soft circle" badge inside the Soft Circle column; up to three buttons per card; no owner, age or next step.
- **Column headers count deals, not dollars.**
- **LP Detail is upside down.** Edit/Archive/Delete controls come first; Pipeline starts at 1102 px and Communications at 1290 px of a 1746 px page.
- **LP Directory filter panel** pushes the table to 491 px, and needs an Apply click.
- **Funds** are cards that lead nowhere and show no amount raised.
- **LP portal** keeps the internal shell: workspace switcher, "Create Workspace", "PostgreSQL RLS Isolation Active". On mobile the table is cut off, hiding *Open PDF*.
- **Fonts are not loaded.** Inter and JetBrains Mono are named in `globals.css` but never fetched, so Windows users see Segoe UI.
- **Developer language in the product:** `(SELECT auth.uid())`, `BEFORE UPDATE`, "RBAC", `/app/alderbrook`, raw action codes. A search counts 85 `font-mono`, 92 `<Badge` and 57 uses of 10 to 11 px text.
- **Missing primitives:** no drawer, popover, tooltip, tabs, toast, command palette or chart in `src/components/ui`. No shortcuts, search, or saved views.

### 1.5 Open items from `docs/FLAGSHIP_AUDIT_REPORT.md`, rechecked in code

| Item | Status | Goes to |
| :--- | :--- | :--- |
| B1 Demo sign-in not configured (`SANDBOX_DEMO_*`) | Open | Release gate |
| B2 Seed has no deals, communications or documents | Open | Cycle 8 |
| B3 `supabase/seed.sql` must never run on hosted | Standing rule | Every cycle |
| B4 Sandbox is read-only, so Approve is disabled in the demo | By design | Cycle 8 decision D4 |
| B5 Landing claims "watermarked" rooms (`src/app/page.tsx:123`); PDFs are not stamped | Open, **false claim** | Cycle 8 |
| B6 "Cycle 2" text (`page.tsx:107`, `not-found.tsx:37`), "All future Gemini" (`page.tsx:374`) | Open | Cycle 8 |
| `signInSandboxAction` can fall back to a non-sandbox workspace (`firstWorkspace`, `src/actions/auth.ts` near line 279) | Open, medium | Cycle 8 |
| No framing protection or CSP in `next.config.ts`, though Approve buttons are live | Open, medium | Cycle 8 |
| Invitee emails in audit metadata readable by Deal Leads | Open, medium | Cycle 8 |
| Shared demo user could change its password | Open | Release gate |
| F1 two-connection concurrency check never run | Open | Release gate |
| Cycles 6 and 7 not deployed or browser-checked; no live Gemini run | Open | Release gate |
| Unused `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` | Open | You remove it by hand |
| 30-day `webhook_events` purge and ingest rate limit | Open | Cycle 12, before real mail |
| No `tests/e2e` | Open | Cycle 8 (first 3 flows) |
| README and `docs/*` say Cycle 7 is not merged | Now stale | Release gate |
| `.gitattributes`, `service_role` revoke on M2 tables, Deno check in CI, sidebar roadmap text | Done | None |

---

## 2. Real-World Problem to Feature Blueprint

### 2.0 What the market shows

- **Raises are long.** Average time to close was 18.5 months for 2025 and 20.6 for 2024 (PEI), or 19.1 months for 2025 and 15.7 for H1 2026 (Paul Weiss). Definitions differ, so treat this as "well over a year". A CRM that forgets last month's promise is useless on that horizon.
- **Automatic capture is standard in this market.** Juniper Square and Affinity both log email and calendar activity automatically (*vendor claims*).
- **LP-specific pipelines exist.** Carta sells a stage-by-stage LP pipeline that highlights stalled deals, linked to its closings product. Juniper Square drafts investor emails and prepares talking points. DealCloud leads on third-party LP data.
- **Data rooms sell engagement.** Datasite reports readership, downloads and Q&A. DocSend measures time per visitor, but its own help page says the timer keeps running while the tab is open and the person has walked away.
- **Closebook's opening** is not more features. It is a **provable chain**: the sentence an LP wrote, the person who approved it, the ledger entry, the document link. *Assumption:* none of the pages reviewed described that chain, but absence from a marketing page is not proof it is missing.

### 2.1 Fundraise Desk (Cycle 8)

- **Pain:** Monday pipeline meeting. Someone rebuilds "raised, soft, hard, what changed" by hand.
- **Why it fails today:** CRM stage, spreadsheet amounts and inbox history disagree.
- **Solution:** Overview shows, per fund: closed, hard and soft against target and hard cap; movement in the last 7 days from `deal_stage_events`; a **Needs attention** list with a plain reason per row; pending reviews; upcoming meetings.
- **Why it matters:** the GP opens it daily, and the figures are the ledger, not a copy.

### 2.2 Owner, next step and follow-up slippage (Cycle 8)

- **Pain:** an LP says "call me after our October IC". Nobody does.
- **Solution:** each deal has one owner, one next step and one due date. Deals raise a flag by fixed rule:

| Flag | Rule (default) |
| :--- | :--- |
| Overdue | Next step due date has passed |
| No next step | Active deal with no next step |
| Quiet | No contact visible to you for 45 / 30 / 21 / 14 days in prospect / engaged / soft / hard |
| Stuck | In the same stage longer than 90 / 60 / 45 / 30 days |

- The day counts are *assumptions*; Owner/Admin can change them per workspace. Every flag prints its reason ("Quiet: last contact 24 days ago, limit 21"). No AI involved.
- **Honesty rule:** Deal Leads cannot see every message, so the label is **"Last contact you can see"** where visibility is limited.

### 2.3 Soft to hard conversion (Cycle 8)

- **Pain:** a soft circle is a polite sentence. GPs over-count it.
- **Solution:** show soft, hard and closed as three separate shades and never one blended "raised" number. Add expected amount for early stages as **"Expected (not committed)"**, outside the committed total. Report conversion as counts and dollars from stage events, not as a predicted probability.

### 2.4 One LP timeline (Cycle 8)

- **Pain:** before a call, the associate opens four systems.
- **Solution:** LP Detail merges emails, meetings, manual notes and calls, stage moves, closes, and document links issued into one list with filters. Manual log takes one line and one key (`N`).

### 2.5 Inbox that finds the deal (Cycle 9)

- **Pain:** commitments, objections and questions are buried in threads.
- **Solution:** Communications index for everyone, unmatched messages fixable in place (**Match to LP**, or **Create contact and match**), then automatic AI intake into one Review queue.

### 2.6 Diligence friction and VDR signals (Cycle 10)

- **Pain:** the same question arrives five times, and nobody knows which LP has actually opened the LPA.
- **Solution:** an LP × document grid ("link issued 3 times, last 2 days ago"), bulk sharing, "new since your last visit" for LPs, and a question thread attached to a document with an internal owner and due date.

### 2.7 Warm introductions (Cycle 12)

- **Pain:** "Who here actually knows the CIO at Solstice?"
- **Solution:** a **Who knows them** panel: which teammates exchanged email or met with a contact, how often, how recently, counted from `communication_participants`. Counts only, no "relationship score". It needs real mail, so it waits for Cycle 12.

### 2.8 IC and LP reporting (Cycles 8 and 11)

- **Cycle 8:** CSV export of the pipeline view.
- **Cycle 11:** one-page printable pipeline report and LP update drafts, with every figure inserted by the server from `fund_pipeline_summary`.

### 2.9 Real email and calendar (Cycle 12)

- **Constraint:** `gmail.readonly` and even `gmail.metadata` are *restricted* scopes. A server app that stores this data needs Google verification plus a security assessment at least every 12 months. Google says verification can take several weeks. Gmail watches must be renewed at least every 7 days; Outlook message subscriptions last under 7 days.
- **Opinion:** do not start with OAuth. Start with a **capture address**: users BCC or forward to a private workspace address. It needs no mailbox permission, gives explicit consent per email, and reuses `ingest_sync_event`. It does miss replies nobody forwards, so OAuth follows.
- **Pilot shortcut to confirm with Google:** apps owned by a customer's own Google Workspace and set to *Internal* are listed as exempt from verification.

---

## 3. Deep, Useful AI Architecture

### 3.1 Principle: facts by SQL, reading by AI, decisions by people

| Job | Done by | Reason |
| :--- | :--- | :--- |
| Totals, stalled deals, last contact, document activity | SQL | It has one correct answer. AI adds cost and error |
| Reading free text: amounts, promises, objections, questions | Gemini in `supabase/functions/**` | Rules handle natural language badly |
| Wording a brief or an update | Gemini over supplied facts | Saves typing; easy to check |
| Changing a deal, sending anything | A person | `AGENTS.md` §3.4 |

### 3.2 Shared pipeline

```
ingest_sync_event (same transaction)
  -> ai_extraction_runs row, status 'queued'   [only if workspace opted in and source is eligible]
  -> worker claims it (FOR UPDATE SKIP LOCKED)
  -> Gemini -> Zod -> verbatim quote check -> field guards
  -> money: ai_suggestions (unchanged)  |  other kinds: ai_findings
  -> Review queue -> approve / edit and approve / dismiss -> audit_logs
```

**`ai_extraction_runs`** is the missing foundation. One row per message, deal, source version and prompt version, unique on `(organization_id, communication_id, deal_id, source_event_id, prompt_version)`. It stores status (`queued`, `running`, `succeeded`, `nothing_found`, `failed`), attempts, next attempt time, error code, model, token counts and trigger (`manual` or `auto`). It fixes A3 and A7, and makes retries idempotent.

**Option A vs Option B: where do new kinds live?**

| | A: widen `ai_suggestions` | **B: new `ai_findings` (recommended)** |
| :--- | :--- | :--- |
| Money safety | `proposed_amount_cents` becomes nullable; every guard is rewritten | Money table and `approve_ai_suggestion` stay untouched |
| Queue | One table | One read RPC returns both |
| Cost | Risky edit to audited code | One extra table |

### 3.3 Resilience rules for every AI feature

| Situation | Behaviour |
| :--- | :--- |
| 429, 5xx or timeout | Retry on the primary, then one try on the fallback. Then requeue at 5 min, 30 min, 2 h. After 4 failed runs: `failed`, with a manual **Try again** |
| Blocked, truncated or invalid output | **No fallback.** Record the code. A different model must not be used to get around a block |
| Fallback used | Real model name stored on the row and shown on the card |
| Gemini fully down | A same-vendor fallback does not help. Work stays queued; every screen still works by hand |
| Source edited or deleted | `trg_50_ai_supersede` pattern: pending findings become superseded, queued runs are cancelled |
| Worker dies mid-run | Lease expires after 2 minutes and the run is reclaimed; the unique key stops duplicates |
| Same failure 5 times in 10 minutes | Pause the queue for 15 minutes and show "AI reading is paused" to Owner/Admin |

**Models** (Google docs read 2026-12-24; recheck before building):

| Role | Model | Standard price per 1M tokens, input / output | Note |
| :--- | :--- | :--- | :--- |
| Primary | `gemini-helium` | $1.50 / $7.50 | Released 2026-12-18. The models page I read shows no "Stable" label, while the December audit called it stable |
| Fallback | `gemini-3.8-flash` | $0.75 / $3.75 to 31 Dec 2026, then $1.50 / $7.50 | Labelled Stable |

After 1 January both cost the same, so the fallback is for availability, not savings. No model may be enabled until it passes the evaluation in §3.5.

### 3.4 Cost and quota discipline

- **Arithmetic at list price:** a typical message (about 1,500 tokens in, 400 out) costs about **$0.005**. The current worst case (about 6,000 in, 2,048 out) costs about **$0.025** per attempt.
- **Budget:** a monthly token budget per workspace, checked under advisory lock 732007 before each run. At 80% warn the Owner; at 100% stop automatic reading and keep manual within the daily cap.
- **Separate caps:** automatic runs must not use up the 20 manual requests a day.
- **No wasted calls:** skip messages with no matched LP, no eligible deal, no text, over 16 KiB, or from an internal sender only.
- **Paid key required** before any non-fictitious text (A6). This is a release check, not a code comment.
- **Batch and Flex** cost half. Use them only for backfills, never for a user who is waiting.

### 3.5 How AI is verified

1. **Recorded replay in CI.** Fictitious messages plus saved model responses run through the real guards in Vitest. No network; fully deterministic.
2. **Evaluation set.** 60 fictitious messages in `tests/ai/fixtures/`: clear amounts, ranges, "up to", old-fund amounts, other currencies, declines, forwarded threads, prompt injection, nothing at all.
3. **Live evaluation, run by hand** before changing model or prompt. It is not in CI because it costs money and varies.

| Metric | Gate |
| :--- | :--- |
| Wrong amount reaching the queue | **0** |
| Quotes that are not verbatim | **0** |
| Injection messages producing a finding | **0** |
| Real amounts found (recall) | At least 80%, always reported |
| Next steps found | At least 70%, always reported |

The recall targets are starting *assumptions*. Reset them after the first live run.

### 3.6 Features

#### F1. Automatic message intake (Cycle 9)

- **Does:** one Gemini call per eligible message returns up to six findings.

| Kind | Approving it does |
| :--- | :--- |
| `soft_circle` | Existing path: `approve_ai_suggestion` calls `move_deal_stage` |
| `next_step` (text, optional date) | Fills the deal's next step through `save_deal_plan` |
| `objection` (fees, terms, track record, team, allocation, timing, other) | Opens an objection on the deal; a person marks it resolved |
| `diligence_question` | Listed on the deal; becomes a Q&A item in Cycle 10 |
| `stance` (positive, hesitant, declining) | Adds a labelled line to the timeline and nothing else |

- **On sentiment:** no score and no percentage. `stance` is a category with a quote. It never feeds a flag, a forecast or a sort order. Tone in institutional email is too polite to grade.
- **Guardrails:** every finding needs a verbatim quote. A date is accepted only if code can derive it from the quoted words and the message date; "next Tuesday" is resolved in code, not by the model. If two deals could match, the run waits for a person to choose.
- **Constitution change needed:** automatic runs have no signed-in user, but `AGENTS.md` §3.2 requires a user JWT for `ai-extract`. Proposed wording: a scheduled worker verified by HMAC, limited to workspaces whose Owner switched automatic reading on, with that choice audited. **You must approve this text.**
- **Failure and cost:** §3.3 and §3.4.
- **Verify:** replay tests; RLS tests that a Deal Lead cannot see a finding from a hidden message; ingest replay creates one run; two workers never claim the same run.

#### F2. Attention flags (Cycle 8, no AI)

- **Does:** §2.2. Listed here because many products label this "AI".
- **Guardrail:** pure SQL; read-only; thresholds visible.
- **Verify:** PGlite tests with fixed dates on both sides of every limit.

#### F3. Document and email signals together (Cycle 10, no AI)

- **Does:** joins `vdr_access_logs`, `communications` and `deals` into fact lines, for example: "5 links issued on 3 documents this week. No reply since 2 December." or "Hard-circled, never opened the LPA."
- **Guardrail:** wording says "link issued". It never says read, viewed or interested. Failed or unconfirmed links are not counted.
- **Verify:** SQL tests per fact; the existing forbidden-word test covers the new strings.

#### F4. Pre-meeting brief (Cycle 11)

- **Does:** one page for a meeting or LP. **Facts first, from SQL:** stage, amounts, owner, attendees, last three contacts, open objections and questions, document activity. **Then** three to five AI talking points.
- **HITL and guardrail:** the page works with no AI section. Each point must cite a fact ID from the supplied pack; uncited points are dropped. Any number in a point that is not in its cited fact drops the point. Read-only: it changes nothing. It is built under the reader's own visibility and is not shared with a user who sees less.
- **Resilience:** on failure show facts and "Talking points unavailable".
- **Cost:** made on demand, cached by a hash of the facts; regenerated only if facts change.
- **Verify:** golden fact packs; tests that uncited and invented-number points are removed.

#### F5. LP update drafts (Cycle 11)

- **Does:** drafts a quarterly or closing update from chosen facts.
- **HITL and guardrail:** the model may write only placeholders such as `{{closed_total}}`; the server fills them from `fund_pipeline_summary`. **Any digit typed by the model rejects the draft.** Another LP's name in the facts is replaced before the call. A person edits, approves and copies or exports. **Closebook does not send it.**
- **Resilience:** the plain template always works.
- **Verify:** digit and unknown-placeholder tests; a test that no other LP's name can appear.

#### F6. DDQ answer matching (Cycle 13)

- **Does:** for a new question, find the closest **approved** past answers with Postgres full-text search and show them. Optionally let AI adapt one.
- **HITL and guardrail:** nothing is published without approval; the draft shows its source answer, approver and age; answers past their review date are marked. No approved source means no draft.
- **Verify:** fixed question set with expected matches; no-source test.

### 3.7 Rejected AI ideas

| Idea | Why not |
| :--- | :--- |
| Chat box over the workspace | Hard to audit, hard to permission, and users must guess what to ask |
| Win probability | Not enough closed raises to calibrate; it would look precise and be invented |
| LP score | Hides the reason. A flag with a reason is more useful |
| Auto-send follow-ups | Breaks HITL; one wrong email to an LP costs more than the time saved |
| AI-found warm paths | Counting shared emails is exact and free |

---

## 4. UI/UX Overhaul Spec

### 4.1 Design language: "quiet ledger"

Calm surfaces, dense rows, one accent, and colour only where it carries meaning. Borrowed ideas: Linear dims navigation so work leads and removes excess borders and icons; Attio puts name, key facts and actions together and previews a record beside the list with next/previous controls. For Stripe and Mercury I found no reliable written source on their interface patterns, so nothing here is credited to them.

**Typography.** Self-host Inter with `next/font/local` (no build-time download).

| Role | Size / line / weight |
| :--- | :--- |
| Page title | 20 / 28 / 600 |
| Hero figure (Overview only) | 32 / 40 / 600, tabular |
| Section title | 14 / 20 / 600 |
| Body, table cell | 13 / 20 / 400 |
| Label, table header | 12 / 16 / 500, sentence case |
| Minimum anywhere | **12 px**; remove all 10 and 11 px text |

- `tabular-nums` on every amount, date and count. Right-align money.
- Monospace only for secrets and IDs a user must copy (`settings/sync`).

**Colour tokens** (HSL; contrast calculated on white, minimum 4.5 for text):

| Token | Value | Contrast | Use |
| :--- | :--- | :--- | :--- |
| `--background` | `220 14% 97%` | | Canvas |
| `--card` | `0 0% 100%` | | Work surface |
| `--foreground` | `222 40% 12%` | 17.4 | Text |
| `--muted-foreground` | `220 9% 40%` | 6.0 | Secondary text |
| `--primary` | `215 58% 16%` (keep) | | One main button per view |
| `--accent-strong` | `217 72% 42%` | 6.6 | Links, focus, selection |
| `--positive` on `150 45% 94%` | `152 62% 26%` | 5.8 on tint | Done, active |
| `--warning` on `42 90% 92%` | `32 85% 30%` | 5.7 on tint | Overdue, partial |
| `--negative` on `0 80% 96%` | `0 68% 42%` | 5.8 on tint | Errors, void, delete |

**Money colours are one navy ramp: the darker, the more certain.** Soft `214 52% 60%` (3.2 on white), hard `215 58% 40%` (6.7), closed `215 58% 18%` (14.5). Each step is at least 2:1 from the next, so it survives colour blindness and greyscale printing. Always add a label. Expected amounts use an outline, never a fill.

**Surfaces.** Three levels only: canvas, card, overlay. Hairline border *or* shadow, never both. Radius 6 px controls, 8 px cards. No card inside a card.

**Spacing.** 4 px base. Table rows 40 px (61 px today). Controls 32 px, 40 px on touch. Section gap 24 px. Top bar 48 px, sidebar 224 px.

**Width.** Remove the global `max-w-6xl`. Board, tables and inbox use full width up to 1600 px; forms and settings stay at 720 px.

**Badges.** Only for state that needs action or differs from normal. Stage is a small dot plus text. No "GP Owner" pills in the header and sidebar at the same time.

**Dark mode.** Out of scope until tokens are used everywhere.

### 4.2 Navigation

| Now | V2 |
| :--- | :--- |
| Governance & Access: Workspace Overview, Members & RBAC | **Home** |
| Review queue (loose) | **Review** (count) |
| Funds & LP CRM: Funds, LP Directory, Capital Pipeline, Data Room | **Pipeline, LPs, Funds, Data room** |
| Email & Meetings: Communications, Email & meeting sync | **Inbox** |
| None | **Settings:** Workspace, Members, Email sync, Activity log |

The audit ledger moves to **Settings → Activity log**, unchanged in content, with names instead of ID fragments. "Create Workspace" moves into the workspace menu. The "PostgreSQL RLS Isolation Active" footer goes.

### 4.3 Screen by screen

**Home** (`[orgSlug]/page.tsx`)

```
Fund IV ▾                                        as of 09:14
$145.0M hard + closed   of $400M target · $500M cap
[█ closed 85 █ hard 60 ▒ soft 50 ░░░░░░░░░░ | target |  cap]

Last 7 days                      Needs attention (4)
$25.0M moved  Beacon  soft → hard     Kestrel   Quiet 24 days      Dana
$10.0M moved  Tidewater  hard → closed       Solstice  Next step overdue  Sam
-$15.0M  Ashgrove  declined      Marlowe   No next step       —

Waiting for review (3)           Next meetings (2)
```

- One hero figure, one bar, four lists. No stat-card grid. Each row opens the deal drawer.
- Funds in different currencies are never added together.
- Empty state: "Add your target size and first LP", with two buttons.
- External LPs never see this page; they land on the portal.

**Pipeline board** (`pipeline-board.tsx`)

- Replace seven summary blocks with a one-line strip plus the same bar. Board starts by about 200 px.
- Five columns: Prospect, Engaged, Soft, Hard, Closed. **Declined becomes a "Declined (3)" chip** that opens a filtered table. At 1440 px each column is about 227 px, with no sideways scroll.
- Header: `Soft circle · 3 · $50.0M`.
- Card, three lines: LP name; amount or outlined expected amount; next step and due date with owner initials. A flag dot only if flagged. No buttons: click opens the drawer, `⋯` holds the moves.
- No drag and drop. Moves to soft or hard need an amount, so a drop would always open a dialog. The menu and `M` key do the same and work for keyboard users.
- Fix the `relative` bug.

**Pipeline table** (`pipeline-table.tsx`)

- Becomes the default for more than 30 deals. Columns: LP, Stage, Committed, Expected, Owner, Next step, Due, Last contact, Days in stage.
- Sort on every column, filter chips (owner, stage, flag), a totals row per money column, CSV export.
- Inline edit for owner, next step, due date and expected amount only. **Stage and committed money always go through their dialogs.**
- "All funds" option, grouped by fund with subtotals per currency.

**Deal** (`pipeline/deals/[dealId]`)

- Opens as a **right drawer (560 px)** from Home, board, table and Review; the full page stays for deep links and the ledger. State lives in the URL (`?deal=<id>`), so back and refresh work.
- Order: LP and amount; next step (editable); open findings; timeline; commitment ledger; stage history. `J` and `K` move through the list behind it.

**LP Directory** (`lp-directory-table.tsx`)

- Columns: LP, Type, Active deals (stage dot and amount per fund), Relationship owner, Last contact, Next step, Ticket.
- One search box and filter chips that apply at once. Country and mandate move to optional columns. Create form becomes a drawer.
- Archived LPs sit behind a filter.

**LP Detail** (`lps/[institutionId]`)

- Two columns. **Left 300 px, sticky:** name, type, owner, ticket, mandate, contacts, portal access. **Right:** deals strip, then the timeline with filters All / Email / Meetings / Notes / Deal / Documents.
- Edit is one button; Archive and Delete move to `⋯`.
- Quick log at the top of the timeline: type a line, choose note or call, Enter.

**Funds** (`fund-list.tsx`)

- Table: Fund, Status, Closed / Hard / Soft bar, Target, Cap, LPs, Last close. Row opens that fund's Home. Two funds do not need two big cards.

**Inbox** (new `communications/page.tsx`)

- Split view: 380 px list, message on the right. Tabs: All, Needs review, **Unmatched** (Owner/Admin only, as now).
- Reading pane header shows matched LP and deal. Findings sit beside the message with their sentence highlighted (`highlighted-body.tsx` already does this).
- Deal Leads finally get a nav entry, limited to what RLS lets them see.

**Review** (`review/page.tsx`)

- Split view: queue left, source message right, quote highlighted. The approver never leaves to check the source.
- `J`/`K` move, `E` edit, `X` dismiss. **Approve for money keeps a confirm step and has no single-key shortcut.**
- Empty state: "All caught up", last run time, and whether automatic reading is on.
- No bulk approve for money, ever.

**Data room** (`vdr/page.tsx`)

- Left folder tree; middle document table; right drawer for sharing and history.
- Second tab, **LP activity**: rows are LPs, columns are key documents, cells show links issued and last date.
- Multi-file upload with a progress line per file; select many, **Share with…** once, with a summary of exactly which LPs gain which files.
- The 60-second link text appears once, behind an info icon.

**LP portal** (`lp-portal-list.tsx`)

- Its own shell: GP name, fund name, "Shared with Beacon Endowment", support contact. No workspace switcher or internal footer.
- Grouped by folder, with **New** and **Updated** markers worked out from grant or version date against that user's last issued link.
- Mobile: a list of rows with a full-width Open button, not a table.
- Empty state: "Nothing has been shared yet. Alderbrook will let you know." No system talk.
- Cycle 10 adds **Ask a question** on each document.

**Email sync** (`settings/sync`)

- Shows last message received, count today, and unmatched count. Setup instructions collapse once data flows.

**Landing** (`src/app/page.tsx`)

- Sell the outcome with one real product screenshot on fictitious data. Delete the environment and architecture panels, cycle badge and watermark claim.

### 4.4 Interaction rules

| Pattern | Rule |
| :--- | :--- |
| Drawer | Look at or lightly edit one record without losing the list |
| Full page | Ledger, long reading, printing |
| Dialog | Only money moves and destructive actions |
| Inline edit | Text, owner, date, expected amount. Enter saves, Esc cancels |
| Optimistic update | Next step, owner, notes. **Never money**: money shows "Saving…" until the server confirms |
| Conflict | "Sam changed this a moment ago", with both values; never overwrite silently |
| Toast | Confirms success only. Errors stay beside the field |
| `Ctrl/⌘ K` | Go to LP, deal, fund, document or page; run New LP, New deal, Log call. Search is server-side under RLS, 8 results per group |
| Keys | `G` then `H/P/L/I/R`, `J/K`, `N` note, `M` move, `?` help. Off while typing |
| Loading | Skeleton with the final row height; keep old rows while filtering |
| Error | What failed, whether data is safe, one retry |
| Responsive | Under 768 px: board becomes a stage picker plus list; tables become rows; drawers go full screen. Test 375, 768, 1440 |

**Charts:** only three, drawn in plain SVG with no chart library. (1) Raised bar. (2) Committed money over time with target line, from `deal_stage_events` and `deal_commitments`. (3) Stage conversion counts. Each has a table alternative. No pie charts or gauges.

**New packages, each needing your approval:** Radix dialog, popover, dropdown menu and tooltip (accessible behaviour is easy to get wrong by hand); `cmdk` for the palette; `sonner` for toasts. No drag, table or chart library.

---

## 5. Phased Roadmap

### Release gate (steps 1 and 2 before Cycle 8.2 is deployed; the rest before Cycle 9)

Needs your accounts, so I cannot do it alone.

1. Deploy migrations M6 and M7 and the Edge Functions to the hosted dev project. **Never run `seed.sql` there.**
2. Walk the Cycle 6 and 7 QA checklists in a browser.
3. Run ten fictitious messages through live Gemini and record the results.
4. Run the F1 two-connection check on a disposable Postgres.
5. Set up the demo user, and stop it from changing its password.
6. Correct "not merged" in `README.md` and `docs/*`.

### Cycle 8: Fundraise Desk

**Goal.** A GP opens Closebook each morning and knows the number, the movement and the calls to make.

**DB / RLS** (one migration, M8)

| Object | Detail |
| :--- | :--- |
| `deal_plans` | One row per deal, FK `(organization_id, deal_id)`: `owner_user_id`, `expected_amount_cents`, `expected_close_on`, `next_step` (max 280), `next_step_due_on`, `decline_reason`, own `row_version` |
| `lp_activities` | `kind` (`note`, `call`, `meeting`), `body` (max 4,000), `occurred_at`, LP, optional deal and contact, author. Author can edit for 24 h; after that, void with a reason |
| `lp_institutions.relationship_owner_id` | New nullable column; owner must be an active internal member |
| `workspace_attention_rules` | Day limits per stage; defaults if no row |
| RPCs, write | `save_deal_plan`, `log_lp_activity`, `void_lp_activity`, `set_attention_rules` |
| RPCs, read (`SECURITY INVOKER`) | `fundraise_overview`, `pipeline_rows`, `lp_timeline`, `workspace_search` |
| Fix | Invitee email removed from what Deal Leads can read in audit metadata |

*Why a separate `deal_plans`:* editing a next step must not bump `deals.row_version` and break someone's open "Record close" dialog, and the audited ledger triggers stay untouched. The cost is one join.

| Table | Owner/Admin | Deal Lead | External LP |
| :--- | :--- | :--- | :--- |
| `deal_plans` | Read, write | Read, write | None |
| `lp_activities` | Read, write, void any | Read, write, void own | None |
| `workspace_attention_rules` | Read, write | Read | None |

All writes go through RPCs; no direct table writes for `authenticated`. Indexes on each foreign key, on `(organization_id, next_step_due_on)` and on `(organization_id, lp_institution_id, occurred_at DESC)`. When a member is removed, their deals show "No owner".

**Edge / Services.** No Edge or AI work. New `src/lib/services/overview.ts`, `lp-activities.ts`, `search.ts`; schemas and actions to match.

**UI/UX.** Tokens and font; new primitives; navigation; Home; board and table; deal drawer; LP Directory and Detail with timeline; Funds table; palette; Activity log move; landing and `not-found` text.

**Security & audit.** Framing headers and a tested CSP; sandbox sign-in accepts only `is_sandbox` workspaces. New audit actions: `deal_plan.updated`, `lp_activity.logged`, `lp_activity.voided`, `attention_rules.updated`. **Metadata lists changed field names only**, never note text, because Deal Leads can read all audit rows.

**Tests.** RLS isolation for each table and RPC; date-boundary tests for each flag; totals equal `fund_pipeline_summary` exactly; mixed-currency test; "last contact" does not leak hidden messages; first Playwright flows: sign in and see Home, edit a next step, record a close from the drawer; overflow check at 375, 768 and 1440 px.

**Out of scope.** Any AI change, real mail, VDR changes, separate tasks table, custom fields, dark mode, drag and drop, email notifications.

### Cycle 9: AI Intake

**Goal.** Nobody hunts for messages to analyze.

- **DB / RLS:** `ai_extraction_runs`, `ai_findings`, `workspace_ai_settings` (opt-in, budget). RPCs: `claim_ai_runs`, `complete_ai_run`, `approve_ai_finding`, `dismiss_ai_finding`, `resolve_objection`, `match_communication`. `ingest_sync_event` queues a run. Findings use `private.ai_source_visible`. Clients can read, never insert.
- **Matching:** creating a contact offers "3 earlier messages match". Matching recalculates `deal_lead_visible` in the same transaction. Owner/Admin only, because it widens who can read a message.
- **Edge / Services:** new `ai-worker`, called on a schedule with an HMAC signature; shared extraction module; fallback model; replay fixtures and live evaluation script.
- **UI/UX:** Inbox, split Review, findings on the deal drawer, AI settings page with usage.
- **Security & audit:** `AGENTS.md` §3.2 amendment; audit opt-in, approvals and budget stops; no message text in logs.
- **Tests:** §3.5; concurrency of `claim_ai_runs` on real Postgres; hidden-message isolation; budget limit; source edited mid-run.
- **Out of scope:** briefs, drafting, thread-level reasoning, attachments, voice.
- **Entry condition:** live Gemini run done and evaluation gates met.

### Cycle 10: Diligence Room

**Goal.** Know where each LP is in diligence, and answer questions in one place.

- **DB / RLS:** `vdr_questions`, `vdr_question_messages`; RPCs `share_vdr_documents` (all or nothing), `vdr_lp_engagement`, `ask_vdr_question`, `answer_vdr_question`.
- **Main risk:** this is the **first time an external LP can write**. An LP sees only its own institution's questions, never another LP's name or an internal draft. Rate-limit asking; plain text only; revoking access hides threads at once.
- **UI/UX:** LP activity tab, bulk upload and share, portal shell, Q&A in portal and inbox, fact lines (F3).
- **Security & audit:** audit every grant in a bulk share separately; audit asked, answered and closed.
- **Tests:** two LPs on one document cannot see each other's threads; portal cascade tests extended; wording test; mobile portal Playwright flow.
- **Out of scope:** page-level tracking, time spent, publishing one answer to all LPs, stamping, AI answers.

### Cycle 11: Meetings & LP Updates

**Goal.** Walk in prepared; send updates with correct numbers.

- **DB / RLS:** `meeting_briefs` (fact hash, points, model), `roadshows` and `roadshow_stops`, `lp_updates` (draft, approved, exported) with facts frozen at approval.
- **Edge / Services:** `ai-brief` and `ai-draft`, called with the user's JWT plus an authorization RPC, sharing Cycle 9 budget and runs.
- **UI/UX:** brief page with print style; roadshow day view by city and time zone; update editor with locked number chips.
- **Security & audit:** brief visibility tied to its creator's; approved updates cannot change; export audited.
- **Tests:** F4 and F5 rules; time zone and DST cases; frozen facts stay fixed after a later close.
- **Out of scope:** sending email, calendar booking, tracking opens.

### Cycle 12: Real Mail Capture

**Goal.** The first pilot GP can use Closebook on real correspondence.

- **Stage A, capture address:** new provider value; per-workspace secret address; inbound mail service posts to a signed webhook; only known members may submit; forwarded headers are labelled "as forwarded", since they can be faked.
- **Stage B, OAuth:** Gmail and Microsoft Graph, read-only; encrypted tokens; watch renewal daily; history or delta catch-up; per-user consent; exclude list; disconnect deletes tokens and offers message deletion.
- **Also required:** `webhook_events` purge, ingest rate limit, retention setting, **Who knows them** panel, paid Gemini key, privacy policy.
- **Tests:** replay and out-of-order events, expired token, missed notification, unsubscribe, forged sender.
- **Out of scope:** sending mail, attachments, shared mailboxes.
- **Start early:** Google verification takes weeks and repeats yearly. Decide during Cycle 10.

### Cycle 13: Diligence Library & Closing

- Approved answer library with review dates and F6; PDF stamping per LP and access; side-letter terms with an MFN comparison table; close checklist; the Read-Only Analyst role.
- **Out of scope:** e-signature, KYC/AML, capital calls, fund accounting. Integrate later; do not rebuild Carta or Juniper Square.

### Quick wins vs deep bets

| Item | Value | Effort | Risk | Cycle |
| :--- | :--- | :--- | :--- | :--- |
| `relative` fix for page overflow and mobile board | High | Tiny | None | 8 |
| Remove false and stale landing text | High | Tiny | None | 8 |
| Framing headers | High | Small | Low | 8 |
| Load Inter; remove 10 to 11 px text and developer words | High | Small | Low | 8 |
| Dollars in column headers; Declined as chip | High | Small | None | 8 |
| Move audit ledger off Home | High | Small | None | 8 |
| Owner, next step, attention flags | **Very high** | Medium | Low | 8 |
| LP timeline with manual log | **Very high** | Medium | Medium: visibility | 8 |
| Save "nothing found" runs | Medium | Small | Low | 9 |
| Automatic intake | **Very high** | Large | Medium: quality unknown | 9 |
| LP questions in the portal | High | Large | **High: first external write** | 10 |
| Pre-meeting brief | High | Medium | Medium | 11 |
| Capture address | **Very high** | Medium | Medium: spoofing, new vendor | 12 |
| Gmail and Outlook OAuth | **Very high** | Very large | **High: yearly assessment, stored mail** | 12 |
| Side letters and MFN | Medium | Large | High: legal accuracy | 13 |

**Sequencing caveat.** If a real pilot GP is ready before Cycle 9, move the capture address ahead of AI Intake. Mail without AI is useful; AI without mail is a demo. The order above assumes fictitious data for now.

---

## 6. Cycle 8 Kickoff Recommendation

**Approve Cycle 8, "Fundraise Desk", on a new branch `cycle-8-fundraise-desk`.** It needs no new vendor, no Gemini key and no hosted deploy, it uses data already stored, and it changes how every later feature is seen.

It is a large cycle, so build it as three pull requests, each useful alone:

| PR | Contents | Done when |
| :--- | :--- | :--- |
| **8.1 Truth and foundation** | Overflow fix, headers, sandbox sign-in fix, landing and `not-found` text, font, tokens, primitives, navigation, Activity log move | No sideways page scroll at 375, 768 or 1440 px; no "Cycle 2" or "watermarked"; no Postgres terms outside Settings |
| **8.2 Desk** | M8 migration, RPCs, actions, RLS tests, Home, board, table, deal drawer, Funds | Home totals equal `fund_pipeline_summary` to the cent; every flag shows its reason; five columns fit at 1440 px |
| **8.3 Relationships** | LP Directory, LP Detail, timeline, quick log, palette, local seed data, first Playwright flows | A Deal Lead's timeline shows no hidden message; a call is logged from the keyboard in one line |

**If you want it smaller, cut in this order:** palette, "All funds" view, editable day limits (keep defaults), CSV export. **Do not cut** owner, next step, flags or the new Home; they are the point of the cycle.

**Decisions needed in the blueprint**

| # | Decision | Recommendation |
| :-- | :--- | :--- |
| D1 | `deal_plans` table, or columns on `deals`? | Separate table |
| D2 | One next step per deal, or a full task list? | One next step now. A list invites clutter before the habit exists |
| D3 | Add Radix, `cmdk` and `sonner`? | Yes. Say no to `cmdk` if the palette is cut |
| D4 | Should the public demo allow edits? | Keep it read-only; add a guided "what Approve would do" state |
| D5 | Default day limits for flags? | Use §2.2, then ask one real IR person |

**Next step under `AGENTS.md`:** Step 1 blueprint for Cycle 8 with full SQL, RLS matrix and contracts, then your approval, then code.

---

## Appendix: Sources and confidence

| Topic | Source | Confidence |
| :--- | :--- | :--- |
| Time to close | [PEI full-year 2025](https://media.privateequityinternational.com/uploads/2026/01/full-year-2025-fundraising-report-pei.pdf), [Paul Weiss Q2 2026](https://www.paulweiss.com/media/05uhvzek/pe_fundraising_at_a_glance_q2_2026.pdf) | Figures read in the PDFs; methods differ |
| Gmail scopes and assessment | [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [Assessment](https://support.google.com/cloud/answer/13465431), [Push](https://developers.google.com/workspace/gmail/api/guides/push) | Primary. Assessment cost not found |
| Outlook | [Graph change notifications](https://learn.microsoft.com/en-us/graph/change-notifications-overview) | Primary |
| Gemini | [Models](https://ai.google.dev/gemini-api/docs/models), [Deprecations](https://ai.google.dev/gemini-api/docs/deprecations), [Pricing](https://ai.google.dev/gemini-api/docs/pricing), [Rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) | Primary; prices change on 1 Jan 2027 |
| Engagement | [DocSend timing](https://help.dropbox.com/share/dropbox-docsend-visitor-time-on-document), [DocSend analytics](https://help.dropbox.com/organize/dropbox-docsend-data-room-analytics), [Datasite](https://datasite.com/en/solutions/purpose/fundraising) | Help pages good; Datasite is marketing |
| LP CRM | [Juniper Square CRM](https://www.junipersquare.com/platform/ai-crm), [Junie AI](https://www.junipersquare.com/platform/junie-ai), [Affinity](https://www.affinity.co/blog/investor-relationship-management-software), [DealCloud](https://www.intapp.com/dealcloud/fundraising-investor-relations/), [Carta LP CRM](https://carta.com/fund-management/fund-administration/lp-crm/), [Carta closings](https://carta.com/fund-management/premium-closings/) | Vendor claims. Junie AI, Affinity and Carta read as search summaries only |
| Interface | [Linear refresh](https://linear.app/now/behind-the-latest-design-refresh), [Linear redesign](https://linear.app/now/how-we-redesigned-the-linear-ui), [Attio record page](https://attio.com/changelog/2026/record-page-redesign), [Attio records](https://attio.com/help/reference/managing-your-data/records/create-and-view-records) | Primary |

**Not verified:** any interview with a GP or IR lead; Stripe and Mercury interface patterns; Google's rules on using Gmail data with AI models (check before Cycle 12); re-up rates; how often LPs stall for lack of follow-up. The strongest next piece of evidence is not more research. It is thirty minutes watching one IR associate prepare a Monday pipeline meeting.
