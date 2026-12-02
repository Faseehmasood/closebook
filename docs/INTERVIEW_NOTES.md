# Closebook — Engineering Trade-Offs, Audit Lessons & Interview Log (`docs/INTERVIEW_NOTES.md`)

> **Purpose:** Cumulative, cycle-by-cycle engineering journal capturing real **Option A vs Option B** architectural trade-offs, **`security-qa-reviewer` lessons ("Mistakes Caught & Why They Matter")**, end-to-end flow traces, and **interview Q&As** grounded strictly in Closebook's code.

---

## Cycle 0 — Production Engineering Constitution & Subagent Architecture

- **Core Decisions:** PostgreSQL RLS with `(SELECT auth.uid())` `initPlan` subselects + `BEFORE UPDATE` privilege-escalation triggers over app-only tenant filtering; Human-in-the-Loop `status = 'pending'` AI suggestions over autonomous CRM writes; 5 role-isolated subagents over a single unrestricted agent.

---

## Cycle 1 — Foundation, Supabase SSR Wiring, Vitest & CI

### 1. Key Technical & Tool Trade-Offs (Option A vs Option B)

- **`@supabase/ssr` Cookie Pipeline:** Chose the **3-client `@supabase/ssr` architecture** (`client.ts`, `server.ts`, `middleware.ts` calling `supabase.auth.getUser()`) over component-only cookies or `getSession()`. Server Components cannot set `Set-Cookie` headers once streaming starts, and `getSession()` does not cryptographically re-verify tokens with Supabase Auth—so middleware refreshes tokens first and writes updated cookies to both `request.cookies` and `NextResponse`.
- **Vitest vs Jest:** Chose **Vitest** (`34` tests running in `~1.3s`) over Jest + `ts-jest` for native TypeScript/ESM compatibility, clean `@/*` alias resolution, and readiness for Cycle 2+ live PostgreSQL RLS isolation tests.
- **Layered Ownership vs Feature Colocation:** Chose horizontal trust-boundary folders (`src/lib/{supabase,schemas}`, `src/components`, `src/app`) and mapped `shadcn/ui` `utils` to `@/components/ui/utils` (`src/components/ui/utils.ts`) so `ui-builder` and `db-backend-builder` never share write paths. Deferred `@playwright/test` to Cycle 8 to keep `npm ci` lean and added compile-time `import "server-only"` to `src/lib/supabase/server.ts` and `src/lib/schemas/env.server.ts`.

### 2. Reviewer Lessons — Mistakes Caught & Why They Matter

1. **Timezone-less ISO Date-Time Strings (`"2026-03-15T01:30:00"`) & Hydration Drift (`HIGH`):**
   - *Lesson:* In JavaScript, `new Date("2026-09-30")` parses as UTC, whereas `new Date("2026-03-15T01:30:00")` (date-time without `Z` or `±HH:MM`) parses in the **host local timezone**—shifting `"Mar 15, 2026 UTC"` on a UTC server to `"Mar 14, 2026 UTC"` on a `UTC+5` client browser (React Hydration Error #418 + 1-day ledger drift). Fixed by requiring explicit timezone designators whenever time is present (including Postgres `+00` format) and computing UTC epoch ms directly via `setUTCFullYear`/`setUTCHours`.
2. **IEEE-754 Negative Zero (`-0`) Emitting `"-$0"` (`MEDIUM`):**
   - *Lesson:* `Number.isInteger(-0)` and `-0 >= 0` both evaluate to `true` in JS, letting `-0` pass naive Zod `.int().nonnegative()` checks while `Intl.NumberFormat` outputs `"-$0"`. Fixed with `!Object.is(val, -0)` in `centsSchema` and formatter guards.
3. **Permissive Zod `.url()` Schemes & Standard Base64 Secret Variants (`MEDIUM`):**
   - *Lesson:* `z.string().url()` accepts `javascript:` and `data:` schemes; restricting `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_SUPABASE_URL` to `http:`/`https:` blocks protocol-injection XSS, while decoding both Base64 (`+`, `/`) and Base64URL (`-`, `_`) catches non-standard `service_role` JWTs in `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

### 3. Plain-English End-to-End Flow Trace (Cycle 1)
- `Browser GET /` -> `src/middleware.ts` -> `updateSession()` (`src/lib/supabase/middleware.ts`) checks `getPublicEnvStatus()` (Zod-validated via `src/lib/schemas/env.ts`) -> if configured, creates `@supabase/ssr` server client, calls `supabase.auth.getUser()`, syncs any refreshed cookies to `request` & `NextResponse`, and passes through -> `src/app/page.tsx` (RSC) calls `getPublicEnvStatus()` + `formatCompactCurrencyFromCents()` / `formatInstitutionalUtcDate()` (`src/lib/schemas/common.ts`) -> streams deterministic HTML with zero client JS on the page itself (`src/app/error.tsx` remains the sole `"use client"` boundary).

### 4. Cycle 1 Interview Questions & Model Answers

1. **Q1: Why does `src/lib/supabase/middleware.ts` call `supabase.auth.getUser()` and write cookies to *both* `request.cookies` and `supabaseResponse.cookies`, while `src/lib/supabase/server.ts` wraps `cookieStore.set` in a `try / catch`?**
   - **Model Answer:** Next.js Server Components stream HTML and cannot mutate HTTP response headers (`Set-Cookie`) during render—so calling `cookieStore.set` inside an RSC throws (hence the `try / catch` in `server.ts`, which still succeeds when called from a Server Action or Route Handler). Middleware runs *before* RSC rendering: calling `auth.getUser()` (unlike `getSession()`, which only reads unverified cookie state) cryptographically validates and refreshes expired access tokens with Supabase Auth, mutating `request.cookies` so downstream RSCs in the *same* request see the fresh JWT and mutating `supabaseResponse.cookies` so the browser persists the rotated cookie.
2. **Q2: How did we design Defense-in-Depth against leaking `SUPABASE_SERVICE_ROLE_KEY` into the Next.js client bundle in Cycle 1?**
   - **Model Answer:** Three independent layers: (1) **Compile-time boundary:** `src/lib/schemas/env.server.ts` and `src/lib/supabase/server.ts` start with `import "server-only"`, failing `next build` if any `"use client"` module imports them; (2) **Static public env lookup:** `src/lib/schemas/env.ts` only reads explicit `process.env.NEXT_PUBLIC_*` properties and never touches server secret keys; (3) **Runtime Zod secret-inspection:** `publicEnvSchema` inspects `NEXT_PUBLIC_SUPABASE_ANON_KEY` via `isServiceRoleOrSecretKey()`, rejecting `sb_secret_*` prefixes and Base64/Base64URL JWT payloads where `"role" === "service_role"` in case a developer pastes the wrong key into `.env.local`.
3. **Q3: Why did `formatInstitutionalUtcDate` reject `"2026-03-15T01:30:00"` even though `Intl.DateTimeFormat` already specified `timeZone: "UTC"`?**
   - **Model Answer:** `Intl.DateTimeFormat(..., { timeZone: "UTC" })` only controls *display*; the bug happens earlier during *parsing*. Per the ECMAScript specification, date-only strings (`"2026-03-15"`) parse as UTC midnight, whereas ISO date-time strings lacking `Z` or `±HH:MM` parse in the host OS's local timezone. A UTC server and a `UTC+5` browser therefore parse `"2026-03-15T01:30:00"` to two different epoch timestamps (`5` hours apart, crossing midnight into March 14), causing React SSR hydration errors and misreporting institutional dates. Requiring an explicit offset on date-time strings and computing epoch ms via `setUTCFullYear`/`setUTCHours` guarantees timezone-invariant output everywhere.
