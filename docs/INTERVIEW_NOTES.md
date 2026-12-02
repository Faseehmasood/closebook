# Closebook — Engineering Trade-Offs, Audit Lessons & Interview Log (`docs/INTERVIEW_NOTES.md`)

> **Purpose:** A cumulative, cycle-by-cycle engineering journal capturing real **Option A vs Option B** architectural trade-offs, **`security-qa-reviewer` lessons ("Mistakes Caught & Why They Matter")**, end-to-end flow traces, and **interview Q&As** grounded strictly in Closebook's production code.

---

## Cycle 0 — Production Engineering Constitution & Subagent Architecture

### 1. Foundational Architecture Trade-Offs

| Decision Area | Option A | Option B | Chosen & Why |
| :--- | :--- | :--- | :--- |
| **Multi-Tenant Authorization Enforcement** | Enforce `organization_id` filtering only in TypeScript service/ORM helpers using a shared admin DB connection. | Enforce `organization_id` via PostgreSQL Row-Level Security (RLS) bound to the user's `@supabase/ssr` JWT, backed by `(SELECT auth.uid())` `initPlan` subselects and `BEFORE UPDATE` triggers. | **Option B.** In institutional private-markets SaaS (LP mandates, commitment sizes, VDR docs), a single forgotten `.eq('organization_id', ...)` in app code under Option A causes a catastrophic cross-tenant leak. RLS makes Postgres the final gatekeeper even if an application query has a bug. |
| **AI Deal Intelligence Write Path** | Let the Gemini webhook/sync pipeline auto-update LP deal stages and soft-circle commitment totals directly for "zero-click" automation. | Persist all Gemini outputs to `ai_suggestions` with `status = 'pending'` + verbatim source quotes, requiring an explicit human click (`Approve` / `Edit & Approve` / `Dismiss`) to mutate live deal state. | **Option B.** Hallucinated or misread commitment numbers (e.g., confusing a \$25M fund size mention with a \$25M LP soft-circle) corrupt fundraising KPIs and erode institutional trust. HITL gives GPs speed without sacrificing ledger accuracy. |
| **Agentic Code Generation Topology** | Single generalist agent with unrestricted write access to SQL, webhooks, AI prompts, and React UI simultaneously. | 5 role-separated subagents (`architect-researcher`, `db-backend-builder`, `integrations-ai-builder`, `ui-builder`, `security-qa-reviewer`) with mutually exclusive write globs and read-only pre/post gates. | **Option B.** Strict ownership stops UI code from importing `service_role` secrets, ensures schemas/contracts precede UI wiring, and guarantees an independent read-only auditor reviews every diff. |

### 2. Baseline Security & Performance Notes to Remember
- **Why `(SELECT auth.uid())` instead of `auth.uid()` in RLS?** Wrapping `auth.uid()` in a scalar subselect lets the PostgreSQL planner cache the result once per statement as an `initPlan` parameter instead of invoking the function on every scanned row—often a 5x–50x speedup on large tenant tables.
- **Why RLS alone is not enough on `organization_members`:** An `UPDATE` RLS policy allowing users to edit their own row (`user_id = (SELECT auth.uid())`) could accidentally allow `SET role = 'owner'` unless paired with a `BEFORE UPDATE` trigger or column-level restriction blocking unauthorized `role` and `organization_id` mutations.

---

## Template for Upcoming Cycles (Cycles 1–7)

*Copy and complete this section during **Step 6** of every cycle:*

```markdown
## Cycle <N> — <Cycle Title>

### 1. Key Technical & Tool Trade-Offs (Option A vs Option B)
- **Decision 1:** ...
- **Decision 2:** ...

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter
- **Issue / Near-Miss 1:** What happened, real-world GP/LP impact, and how it was fixed.

### 3. Plain-English End-to-End Flow Trace
- `UI Action` -> `Server Action / Route` -> `Zod Schema` -> `Supabase SSR & RLS Policy` -> `Postgres Table / Trigger` -> `UI Revalidation`

### 4. Cycle <N> Interview Questions & Deep-Dive Answers
1. **Q1:** ...
   - **Model Answer:** ...
2. **Q2:** ...
   - **Model Answer:** ...
3. **Q3:** ...
   - **Model Answer:** ...
```
