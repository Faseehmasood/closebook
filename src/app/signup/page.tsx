import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";

import { SignupFormCard } from "@/components/auth/signup-form-card";
import { Badge } from "@/components/ui/badge";
import { sanitizeInternalRedirectPath } from "@/lib/schemas/auth";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import { getCurrentAuthUser } from "@/lib/services/auth";

export const metadata: Metadata = {
  title: "Create Institutional Account",
  description:
    "Register for Closebook to provision a multi-tenant GP workspace or accept pending organization invitations.",
};

export interface SignupPageProps {
  searchParams: Promise<{
    next?: string | string[];
  }>;
}

export default async function SignupPage({
  searchParams,
}: SignupPageProps): Promise<React.JSX.Element> {
  const resolvedParams = await searchParams;
  const rawNext = Array.isArray(resolvedParams.next)
    ? resolvedParams.next[0]
    : resolvedParams.next;
  const nextPath = sanitizeInternalRedirectPath(rawNext, "/app");

  const currentUser = await getCurrentAuthUser();
  if (currentUser) {
    redirect(nextPath);
  }

  const envStatus = getPublicEnvStatus();

  return (
    <div className="mx-auto max-w-xl space-y-6 px-4 py-10 sm:px-6 lg:py-14">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">GP &amp; LP Registration</Badge>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
            <span>Isolated Tenant Provisioning</span>
          </span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Register Your Closebook Identity
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Create your institutional profile to launch a dedicated GP capital
          formation workspace or accept team invitations.
        </p>
      </div>

      <SignupFormCard
        nextPath={nextPath}
        envConfigured={envStatus.configured}
      />
    </div>
  );
}
