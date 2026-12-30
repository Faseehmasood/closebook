# Closebook

Closebook is a multi-tenant B2B capital formation and investor relations CRM built with Next.js, TypeScript, and PostgreSQL (Supabase). It combines fund and LP relationship management, a capital commitment pipeline, and a private Virtual Data Room (VDR) with an isolated External LP Portal.

The codebase is built incrementally in vertical cycles, prioritizing database-enforced security boundaries, reproducible local RLS testing, and explicit documentation of system limitations over UI-only safeguards.

---

## Core Architectural Invariants

- **Database-enforced multi-tenancy and RBAC:** Every tenant table enforces PostgreSQL Row-Level Security (RLS) scoped via `(SELECT auth.uid())` and organization membership helpers. Role boundaries (`owner`, `admin`, `deal_lead`, `external_lp`) are enforced in RLS policies, column/table privileges, and `SECURITY DEFINER` RPCs rather than by hiding UI buttons.
- **Zero `service_role` in the Next.js application:** `src/` operates strictly with cookie-bound user sessions. Privileged storage signing and external webhook boundaries live exclusively in Supabase Edge Functions paired with narrow database RPCs.
- **No client `SELECT` on private storage:** The private `vdr-documents` bucket grants clients `INSERT`-only access to server-issued upload paths. Clients cannot list objects, download directly, or mint signed URLs from the browser SDK.
- **Append-only, PII-minimized audit trail:** Mutations record actor, action, target IDs, and field-level context without phone numbers, secrets, or signed URLs. The one exception for email addresses is invitation events, which name the invitee; only owners and admins can read those rows.
- **Honest security boundaries:** Access logs record link issuance rather than claiming proof of document views; token TTLs are documented as link lifetimes rather than hard access cutoffs.

---

## Tech Stack

| Layer | Technology | Usage |
| :--- | :--- | :--- |
| Frontend & App Layer | Next.js (App Router), React, TypeScript | Server Components, Server Actions, route-level access guards |
| Styling & Validation | Tailwind CSS, shadcn/ui, Zod | UI primitives and strict runtime schema validation |
| Database & Auth | PostgreSQL, Supabase Auth, RLS, RPCs | Tenant isolation, role authorization, optimistic locking (`row_version`) |
| Storage & Edge | Supabase Storage, Deno Edge Functions | Private PDF uploads (`vdr-documents`) and server-side link signing (`vdr-access`) |
| Testing & CI | Vitest, PGlite, GitHub Actions | Automated RLS/privilege, backend, integration, and UI tests |

---

## Project Status & Roadmap

### Shipped on `main` (Cycles 1–6)

| Cycle | Scope | Status |
| :--- | :--- | :--- |
| **Cycle 1** | Repository scaffold, Next.js App Router, Supabase SSR wiring, Vitest harness, GitHub Actions CI | Shipped |
| **Cycle 2** | Multi-tenant authentication, organizations, explicit invite onboarding, RBAC (`owner`, `admin`, `deal_lead`, `external_lp`), RLS, sandbox write guards | Shipped |
| **Cycle 3** | Funds & LP CRM (`lp_institutions`, `lp_contacts`), escaped search (`%`, `_`), currency-aware filters, safe pagination, append-only audit logs | Shipped |
| **Cycle 4** | Capital Pipeline (deals, commitments, stage workflow), optimistic concurrency (`row_version`), field-level non-PII audit history | Shipped |
| **Cycle 5** | Virtual Data Room (VDR) and isolated External LP Portal (`vdr-access` Edge Function, versioned PDFs, selective LP sharing, permanent revocation) | Shipped |
| **Cycle 6** | **Idempotent Email & Meeting Sync:** synthetic signed webhook receiver (HMAC-SHA256 over timestamp + connection + raw bytes, streamed 128 KiB cap), per-connection keys encrypted with AES-256-GCM, exact email matching to active LP contacts, strict Deal Lead visibility, atomic deduplication, tombstones on delete | Merged; live sync functions not claimed as deployed |
| **Cycle 7** | **AI Extraction & Human Review:** Gemini reads one synced communication and proposes a soft-circle amount with the verbatim sentence behind it. A person approves, edits or dismisses it; only then does the deal change | Shipped; checked on hosted dev with a live model |

### In progress and planned

| Cycle | Scope | Status |
| :--- | :--- | :--- |
| **Cycle 8** | **Fundraise Desk:** (8.1) honest text, new navigation, Activity log, privacy and header hardening; (8.2) Home with raised, moved and at-risk numbers, next steps per deal, search; (8.3) one timeline per LP, CSV export, Playwright tests | 8.1 built, in review; 8.2 and 8.3 planned |
| **Cycles 9–13** | AI message intake, diligence Q&A, meeting briefs and LP updates, real mailbox capture, answer library and PDF stamping ([plan](docs/V2_MASTER_PLAN.md)) | Planned |

---

## Implemented Architecture Highlights

### Multi-Tenant Workspace & CRM (Cycles 2–4)
- Workspaces resolve under `/app/[orgSlug]/...` with strict tenant scoping on every query and mutation.
- Role matrix separates internal team capabilities (`owner`, `admin`, `deal_lead`) from external portal users (`external_lp`).
- Sandbox workspaces allow safe read-only exploration while rejecting write RPCs at the database layer (`SANDBOX_LOCKED`).
- Concurrent edits use explicit `expectedRowVersion` checks to prevent silent overwrites.

### Virtual Data Room & External LP Portal (Cycle 5)
- **Data Model:** 6 RLS-protected tables (`lp_portal_access`, `vdr_folders`, `vdr_documents`, `vdr_document_versions`, `vdr_permissions`, `vdr_access_logs`) with `SELECT`-only grants for authorized internal roles and all writes routed through `SECURITY DEFINER` RPCs.
- **Upload Lifecycle:** `begin -> upload -> finalize` flow against the private `vdr-documents` bucket (25 MB limit, PDF-only), plus server-side `discard` for abandoned or failed drafts.
- **Controlled Access (`vdr-access` Edge Function):** Authenticated via `verify_jwt = true` + `getClaims()`. Every read request re-verifies tenant and grant authorization live via a user-scoped RPC before minting a 60-second signed URL strictly on an explicit `POST` action (never prefetched on page load). No URL is returned unless the access-link log entry is recorded.
- **External LP Isolation:** External LPs are redirected to `/vdr` across every internal route before any internal data reader runs. Portal access is bound explicitly by an admin (never inferred from a matching email). Flipping a document to `internal_only` permanently revokes active LP grants; turning it off later does not restore previous shares.

### AI Suggestions & Human Review (Cycle 7)
- **One effect only:** an approval can set a deal's soft circle, through the same `move_deal_stage` RPC the pipeline uses. AI never proposes a hard circle or a close, and cannot downgrade one.
- **Nothing from the model is trusted:** strict Zod output, exact-substring quote check in the function and again in SQL, deterministic money parsing (ranges and unclear currencies produce no suggestion).
- **Key isolation:** `GEMINI_API_KEY` exists only as an Edge secret. Only a `service_role` RPC can record a suggestion, so users cannot forge one.
- **Deletes win:** when the source changes or is deleted, its quotes are cleared and pending suggestions are withdrawn in the same transaction.

---

## Explicit v1 Boundaries & Known Limitations

- **File inspection:** Cycle 5 validates declared MIME type and recorded file size from storage metadata at finalize. Deep content inspection (magic bytes) and async malware scanning are out of scope for v1.
- **Signed URL TTL:** 60 seconds is the signed token lifetime, verified against live storage returning `400 InvalidJWT` after expiry. It is not a hard cutoff against browser cache, CDN propagation, or locally saved copies.
- **Audit semantics:** `vdr_access_logs` records `"Access link issued"` (with link expiry timestamp), not `"Viewed"` or `"Downloaded"`, because the server cannot verify client-side behavior after a signed URL is issued.
- **Watermarking:** Watermark settings are tracked as metadata in v1 and are not yet stamped onto PDF bytes.
- **Local PGlite concurrency limits:** PGlite runs on a single connection, so true multi-connection race conditions (e.g., concurrent write lock contention and parallel duplicate webhook deliveries) cannot be proven locally and require live multi-session verification on hosted Postgres.
- **Pending follow-ups:** Running the Cycle 4 two-connection concurrency test (`F1`), live checks of the sync functions, and Deal Lead and sandbox VDR browser QA.
- **Security headers:** pages cannot be framed by other sites (`frame-ancestors 'none'`). There is no script policy yet, so this is not protection against script injection.

---

## Repository Structure

```text
.
├── docs/
│   ├── ARCHITECTURE.md       # System boundaries, invariants, and cycle roadmap
│   ├── BACKEND.md            # Schema, RLS matrix, RPC contracts, and QA records
│   ├── FRONTEND.md           # Route architecture, portal guards, and UI copy rules
│   └── INTERVIEW_NOTES.md    # Key design trade-offs and request flow traces
├── src/
│   ├── actions/              # Next.js Server Actions (Zod-validated, cookie-bound)
│   ├── app/                  # App Router pages under /app/[orgSlug]/...
│   ├── components/           # Feature-scoped Server and Client components
│   └── lib/                  # Zod schemas, read/mutation services, Supabase helpers
├── supabase/
│   ├── config.toml           # Local & Edge Function JWT configuration
│   ├── functions/
│   │   ├── vdr-access/       # Signed PDF access & discard
│   │   ├── sync-ingest/      # HMAC-verified email/meeting ingest
│   │   ├── sync-connections/ # Create & rotate sync signing keys
│   │   └── ai-extract/       # Gemini extraction (the only code that holds the AI key)
│   └── migrations/           # Forward-only SQL migrations (RLS, triggers, RPCs)
└── tests/
    ├── ai/                   # Prompt, model-output schema and money parsing tests
    ├── backend/              # Schema, mapper, and Server Action unit tests
    ├── integrations/         # Edge Function handler and security boundary tests
    ├── rls/                  # PGlite PostgreSQL RLS, privilege, and lifecycle tests
    └── ui/                   # Component render and external-LP redirect guard tests
```

---

## Verification & Quality Gates

All pull requests targeting `main` run through GitHub Actions CI (`Typecheck, Lint, Test & Build`):

- **Typecheck:** `npx tsc --noEmit`
- **Lint:** `npm run lint`
- **Automated Tests:** `npm test` — **1,328 tests across 62 files** (PGlite RLS & privilege tests, backend/action suites, Edge Function handler tests, UI render and route-guard tests)
- **Production Build:** `npm run build`
- **Deno Verification:** `deno check` on all four Edge Functions (Gate 5 in CI)

Cycle 5 was additionally verified on a hosted Supabase dev environment with a 9/9 backend storage/signing smoke suite, two-session Owner + External LP browser QA, and a live `vdr-access` function log audit confirming zero leaked URLs, paths, or tokens.

---

## Local Development

### Prerequisites
- Node.js 20+ (Node 22 recommended)
- npm
- Deno (for running `deno check` on Supabase Edge Functions)
- Supabase CLI (for pushing migrations and deploying Edge Functions)

### Setup

1. Clone the repository and install dependencies:
   ```bash
   git clone [https://github.com/Faseehmasood/closebook.git](https://github.com/Faseehmasood/closebook.git)
   cd closebook
   npm install
   ```

2. Configure environment variables:
   ```bash
   cp .env.example .env.local
   ```
   Fill in your Supabase project credentials in `.env.local`.

3. Start the local development server:
   ```bash
   npm run dev
   ```

4. Run the verification suite:
   ```bash
   npx tsc --noEmit
   npm run lint
   npx vitest run
   npm run build
   ```

---

## Documentation

Detailed technical documentation is maintained alongside the codebase in `docs/`:

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System overview, security invariants, and roadmap.
- [`docs/BACKEND.md`](docs/BACKEND.md) — Table schemas, RLS privilege matrices, RPC lifecycles, and hosted QA logs.
- [`docs/FRONTEND.md`](docs/FRONTEND.md) — App Router structure, External LP redirect enforcement, and UI states.
- [`docs/INTERVIEW_NOTES.md`](docs/INTERVIEW_NOTES.md) — Architectural trade-offs, failure modes, and end-to-end request traces.