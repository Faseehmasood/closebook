import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  Clock,
  Cookie,
  Database,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  formatCompactCurrencyFromCents,
  formatExactCurrencyFromCents,
  formatInstitutionalUtcDate,
} from "@/lib/schemas/common";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import { getCurrentAuthUser } from "@/lib/services/auth";

interface SyntheticLpRow {
  id: string;
  institutionName: string;
  mandateProfile: string;
  stageLabel: string;
  stageVariant: NonNullable<BadgeProps["variant"]>;
  commitmentCents: number;
  aiGovernanceState: "pending_review" | "canonical_verified";
  aiGovernanceNote: string;
  lastActivityIsoUtc: string;
}

const FUND_TARGET_CENTS = 50_000_000_000; // $500.0M
const HARD_CIRCLE_COMMITMENTS_CENTS = 21_500_000_000; // $215.0M
const SOFT_CIRCLE_PIPELINE_CENTS = 11_000_000_000; // $110.0M

const SYNTHETIC_LP_PIPELINE: readonly SyntheticLpRow[] = [
  {
    id: "lp-borealis",
    institutionName: "Borealis University Endowment",
    mandateProfile: "University Endowment · Core North America Buyout",
    stageLabel: "Closed",
    stageVariant: "verified",
    commitmentCents: 7_500_000_000,
    aiGovernanceState: "canonical_verified",
    aiGovernanceNote: "Subscription agreement countersigned in canonical ledger",
    lastActivityIsoUtc: "2026-11-18T16:40:00.000Z",
  },
  {
    id: "lp-solstice",
    institutionName: "Solstice Municipal Pension",
    mandateProfile: "Public Pension · Institutional Flagship Mandate",
    stageLabel: "Hard Circle",
    stageVariant: "verified",
    commitmentCents: 14_000_000_000,
    aiGovernanceState: "canonical_verified",
    aiGovernanceNote: "Investment Committee allocation approved · Side letter final",
    lastActivityIsoUtc: "2026-11-17T14:15:00.000Z",
  },
  {
    id: "lp-kestrel",
    institutionName: "Kestrel Heritage Office",
    mandateProfile: "Multi-Family Office · Flagship & Co-Investment",
    stageLabel: "Soft Circle",
    stageVariant: "outline",
    commitmentCents: 6_500_000_000,
    aiGovernanceState: "pending_review",
    aiGovernanceNote:
      'Quote: "Prepared to upsize soft-circle to $75M subject to Q3 attribution pack" — held until GP review',
    lastActivityIsoUtc: "2026-11-16T09:30:00.000Z",
  },
  {
    id: "lp-alderbrook",
    institutionName: "Alderbrook Foundation",
    mandateProfile: "Charitable Foundation · Long-Duration Private Equity",
    stageLabel: "Active Diligence",
    stageVariant: "secondary",
    commitmentCents: 4_500_000_000,
    aiGovernanceState: "canonical_verified",
    aiGovernanceNote: "VDR Tier-2 operational due diligence pack under review",
    lastActivityIsoUtc: "2026-11-14T19:05:00.000Z",
  },
];

export default async function HomePage(): Promise<React.JSX.Element> {
  const envStatus = getPublicEnvStatus();
  const currentUser = await getCurrentAuthUser();

  return (
    <div className="mx-auto max-w-7xl space-y-10 px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
      {/* Hero & Workspace Posture Section */}
      <section aria-labelledby="hero-heading" className="space-y-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <Badge variant="default">Cycle 2 Active</Badge>
          <Badge variant="outline" className="text-muted-foreground">
            Multi-Tenant Auth, Organizations, RBAC &amp; PostgreSQL RLS
          </Badge>
        </div>

        <div className="max-w-3xl space-y-3">
          <h1
            id="hero-heading"
            className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl"
          >
            Institutional Private Markets Capital Formation &amp; Investor
            Relations
          </h1>
          <p className="text-base leading-relaxed text-muted-foreground sm:text-lg">
            Closebook unifies GP fundraise pipelines, commitment ledgers,
            watermarked Virtual Data Rooms, and human-in-the-loop AI deal
            intelligence on a database-isolated multi-tenant foundation.
          </p>
        </div>

        {/* Primary Workspace & Sandbox CTAs */}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {currentUser ? (
            <>
              <Link
                href="/app"
                className={buttonVariants({ variant: "default", size: "lg" })}
              >
                <span>Open Institutional Workspace</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
              {!currentUser.isSandboxDemo ? (
                <Link
                  href="/app/onboarding"
                  className={buttonVariants({ variant: "outline", size: "lg" })}
                >
                  <span>Create New Workspace</span>
                </Link>
              ) : null}
            </>
          ) : (
            <>
              <Link
                href="/login"
                className={buttonVariants({ variant: "default", size: "lg" })}
              >
                <Sparkles aria-hidden="true" className="h-4 w-4" />
                <span>Explore 1-Click Sandbox Demo</span>
              </Link>
              <Link
                href="/signup"
                className={buttonVariants({ variant: "outline", size: "lg" })}
              >
                <span>Create GP Workspace</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
              <Link
                href="/login"
                className={buttonVariants({ variant: "ghost", size: "default" })}
              >
                Sign In with Credentials
              </Link>
            </>
          )}
        </div>

        {!envStatus.configured ? (
          <div
            role="status"
            aria-label="Local environment setup required"
            className="rounded-lg border border-amber-300 bg-amber-50/90 p-5 text-amber-950 shadow-sm"
          >
            <div className="flex items-start gap-3.5">
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
              />
              <div className="space-y-2.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-amber-950">
                    Local Environment Setup Required
                  </p>
                  <Badge variant="pending">Graceful Bootstrap Mode</Badge>
                </div>
                <p className="leading-relaxed text-amber-900">
                  Public Supabase credentials are not yet configured in this
                  environment. Copy{" "}
                  <code className="rounded border border-amber-300 bg-white/80 px-1.5 py-0.5 font-mono text-xs text-amber-950">
                    .env.example
                  </code>{" "}
                  to{" "}
                  <code className="rounded border border-amber-300 bg-white/80 px-1.5 py-0.5 font-mono text-xs text-amber-950">
                    .env.local
                  </code>{" "}
                  and supply your project URL and publishable anonymous key to
                  activate SSR cookie refresh.
                </p>
                <ul
                  aria-label="Environment validation issues"
                  className="list-disc space-y-1 pl-5 font-mono text-xs text-amber-900"
                >
                  {envStatus.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <div
            role="status"
            aria-label="Public SSR environment verified"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950"
          >
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-emerald-800"
              />
              <span>
                Public Supabase SSR runtime validated with zero privileged key
                exposure.
              </span>
            </div>
            <span className="font-mono text-emerald-900">
              App Origin: {envStatus.env.NEXT_PUBLIC_APP_URL}
            </span>
          </div>
        )}
      </section>

      <Separator />

      {/* 4-Card Architecture & Guardrail Readiness Grid */}
      <section
        id="architecture-posture"
        aria-labelledby="architecture-heading"
        className="space-y-4"
      >
        <div className="space-y-1">
          <h2
            id="architecture-heading"
            className="text-lg font-semibold tracking-tight text-foreground"
          >
            Architecture &amp; Security Guardrail Posture
          </h2>
          <p className="text-sm text-muted-foreground">
            Production invariants enforced across schemas, SSR boundaries, and
            PostgreSQL tenant tables.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* Card 1 */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <Database className="h-4 w-4" />
                </span>
                <Badge variant="verified">Enforced</Badge>
              </div>
              <CardTitle>Multi-Tenant RLS Posture</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Every tenant table mandates{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  organization_id
                </code>{" "}
                foreign keys, composite B-tree indexes, and Row-Level Security
                using{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  (SELECT auth.uid())
                </code>{" "}
                <span className="font-medium text-foreground">initPlan</span>{" "}
                subselects.
              </p>
            </CardContent>
          </Card>

          {/* Card 2 */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <Cookie className="h-4 w-4" />
                </span>
                {envStatus.configured ? (
                  <Badge variant="verified">Configured</Badge>
                ) : (
                  <Badge variant="pending">Action Required</Badge>
                )}
              </div>
              <CardTitle>@supabase/ssr Cookie Pipeline</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Cookie-bound user SSR client and request middleware keep
                PostgreSQL RLS authoritative across Server Components and Server
                Actions.
              </p>
              {envStatus.configured ? (
                <p className="truncate rounded border border-border bg-secondary/70 px-2 py-1 font-mono text-[11px] text-foreground">
                  {envStatus.env.NEXT_PUBLIC_APP_URL}
                </p>
              ) : (
                <p className="rounded border border-amber-200 bg-amber-50/70 px-2 py-1 font-mono text-[11px] text-amber-900">
                  Awaiting .env.local configuration
                </p>
              )}
            </CardContent>
          </Card>

          {/* Card 3 */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <ShieldCheck className="h-4 w-4" />
                </span>
                <Badge variant="verified">Enforced</Badge>
              </div>
              <CardTitle>Zero Key Leakage</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                Compile-time{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  server-only
                </code>{" "}
                boundaries isolate server secrets while runtime Zod JWT
                inspection blocks{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  service_role
                </code>{" "}
                keys in public env vars.
              </p>
            </CardContent>
          </Card>

          {/* Card 4 */}
          <Card className="flex flex-col justify-between">
            <CardHeader className="space-y-3 pb-3">
              <div className="flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary text-primary"
                >
                  <Bot className="h-4 w-4" />
                </span>
                <Badge variant="verified">HITL Gated</Badge>
              </div>
              <CardTitle>Human-in-the-Loop AI</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
              <p>
                All future Gemini LP extractions persist strictly with{" "}
                <code className="rounded bg-secondary px-1 py-0.5 font-mono text-foreground">
                  status = &apos;pending&apos;
                </code>{" "}
                and source quotes—never mutating live commitments without
                explicit GP approval.
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Synthetic Capital Formation Preview Card */}
      <section id="fund-preview" aria-labelledby="fund-preview-heading">
        <Card>
          <CardHeader className="space-y-4 border-b border-border pb-6">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Building2
                    aria-hidden="true"
                    className="h-4 w-4 text-primary"
                  />
                  <CardTitle
                    as="h2"
                    id="fund-preview-heading"
                    className="text-lg sm:text-xl"
                  >
                    Redwood Crest Capital — Flagship Fund IV
                  </CardTitle>
                </div>
                <CardDescription>
                  North America Middle-Market Buyout · Institutional Commitment
                  Ledger &amp; AI Review Governance Preview
                </CardDescription>
              </div>
              <Badge variant="secondary" className="self-start sm:self-center">
                Synthetic Sandbox Preview
              </Badge>
            </div>

            {/* Summary Metrics */}
            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-3">
              <div className="rounded-md border border-border bg-background px-4 py-3.5">
                <p className="text-xs font-medium text-muted-foreground">
                  Target Size
                </p>
                <p className="mt-1 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                  {formatCompactCurrencyFromCents(FUND_TARGET_CENTS, "USD")}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                  {formatExactCurrencyFromCents(FUND_TARGET_CENTS, "USD")} hard
                  cap target
                </p>
              </div>

              <div className="rounded-md border border-border bg-background px-4 py-3.5">
                <p className="text-xs font-medium text-muted-foreground">
                  Hard-Circle Commitments
                </p>
                <p className="mt-1 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                  {formatCompactCurrencyFromCents(
                    HARD_CIRCLE_COMMITMENTS_CENTS,
                    "USD",
                  )}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                  {formatExactCurrencyFromCents(
                    HARD_CIRCLE_COMMITMENTS_CENTS,
                    "USD",
                  )}{" "}
                  (43.0% of target)
                </p>
              </div>

              <div className="rounded-md border border-border bg-background px-4 py-3.5">
                <p className="text-xs font-medium text-muted-foreground">
                  Soft-Circle Pipeline
                </p>
                <p className="mt-1 text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                  {formatCompactCurrencyFromCents(
                    SOFT_CIRCLE_PIPELINE_CENTS,
                    "USD",
                  )}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                  {formatExactCurrencyFromCents(
                    SOFT_CIRCLE_PIPELINE_CENTS,
                    "USD",
                  )}{" "}
                  active diligence &amp; IC
                </p>
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">
                  Synthetic institutional LP commitment pipeline for Redwood
                  Crest Capital Flagship Fund IV
                </caption>
                <thead>
                  <tr className="border-b border-border bg-secondary/50 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    <th scope="col" className="px-6 py-3.5">
                      Institutional LP
                    </th>
                    <th scope="col" className="px-4 py-3.5">
                      Pipeline Stage
                    </th>
                    <th scope="col" className="px-4 py-3.5 text-right">
                      Canonical Commitment
                    </th>
                    <th scope="col" className="px-4 py-3.5">
                      Governance &amp; AI Review Posture
                    </th>
                    <th scope="col" className="px-6 py-3.5 text-right">
                      Last Activity (UTC)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {SYNTHETIC_LP_PIPELINE.map((lp) => (
                    <tr
                      key={lp.id}
                      className="transition-colors hover:bg-secondary/35"
                    >
                      <td className="px-6 py-4 align-top">
                        <div className="font-medium text-foreground">
                          {lp.institutionName}
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {lp.mandateProfile}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 align-top">
                        <Badge variant={lp.stageVariant}>{lp.stageLabel}</Badge>
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-right align-top tabular-nums">
                        <div className="font-semibold text-foreground">
                          {formatCompactCurrencyFromCents(
                            lp.commitmentCents,
                            "USD",
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          {formatExactCurrencyFromCents(
                            lp.commitmentCents,
                            "USD",
                          )}
                        </div>
                      </td>
                      <td className="max-w-sm px-4 py-4 align-top">
                        {lp.aiGovernanceState === "pending_review" ? (
                          <div className="space-y-1.5">
                            <Badge variant="pending">
                              <Clock
                                aria-hidden="true"
                                className="h-3 w-3 shrink-0"
                              />
                              <span>Pending AI Review</span>
                            </Badge>
                            <p className="text-xs leading-relaxed text-muted-foreground">
                              {lp.aiGovernanceNote}
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                              <CheckCircle2
                                aria-hidden="true"
                                className="h-3.5 w-3.5 text-emerald-700"
                              />
                              <span>Canonical CRM Record</span>
                            </span>
                            <p className="text-xs text-muted-foreground">
                              {lp.aiGovernanceNote}
                            </p>
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-right align-top font-mono text-xs text-muted-foreground tabular-nums">
                        {formatInstitutionalUtcDate(lp.lastActivityIsoUtc)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col justify-between gap-2 border-t border-border bg-background/60 px-6 py-3.5 text-xs text-muted-foreground sm:flex-row sm:items-center">
              <span>
                All currency amounts are stored as exact integer cents and
                formatted deterministically in UTC.
              </span>
              <Link
                href="/login"
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                Launch 1-Click Sandbox Workspace →
              </Link>
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
