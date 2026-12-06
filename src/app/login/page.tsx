import * as React from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ShieldCheck } from "lucide-react";

import { LoginFormCard } from "@/components/auth/login-form-card";
import { Badge } from "@/components/ui/badge";
import { sanitizeInternalRedirectPath } from "@/lib/schemas/auth";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import {
  getCurrentAuthUser,
  isSandboxDemoConfigured,
} from "@/lib/services/auth";

export const metadata: Metadata = {
  title: "Sign In & Sandbox Demo",
  description:
    "Authenticate to your Closebook institutional workspace or launch the 1-click multi-tenant sandbox demo.",
};

export interface LoginPageProps {
  searchParams: Promise<{
    next?: string | string[];
    error?: string | string[];
    reason?: string | string[];
  }>;
}

function firstQueryParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

export default async function LoginPage({
  searchParams,
}: LoginPageProps): Promise<React.JSX.Element> {
  const resolvedParams = await searchParams;
  const nextPath = sanitizeInternalRedirectPath(
    firstQueryParam(resolvedParams.next),
    "/app",
  );

  const currentUser = await getCurrentAuthUser();
  if (currentUser) {
    redirect(nextPath);
  }

  const envStatus = getPublicEnvStatus();
  const sandboxAvailable = envStatus.configured && isSandboxDemoConfigured();
  const callbackError =
    firstQueryParam(resolvedParams.error) === "auth_callback_failed";
  const envUnconfiguredRedirect =
    firstQueryParam(resolvedParams.reason) === "env_unconfigured";

  return (
    <div className="mx-auto max-w-xl space-y-6 px-4 py-10 sm:px-6 lg:py-14">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">Multi-Tenant Access</Badge>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
            <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
            <span>Cookie-Scoped PostgreSQL RLS</span>
          </span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Access Closebook
        </h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Launch the pre-seeded multi-tenant reviewer sandbox with one click or
          sign in with your institutional credentials.
        </p>
      </div>

      <LoginFormCard
        nextPath={nextPath}
        sandboxAvailable={sandboxAvailable}
        envConfigured={envStatus.configured}
        callbackError={callbackError}
        envUnconfiguredRedirect={envUnconfiguredRedirect}
      />
    </div>
  );
}
