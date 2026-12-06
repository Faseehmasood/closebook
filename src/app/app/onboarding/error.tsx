"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export interface OnboardingErrorBoundaryProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function OnboardingErrorBoundary({
  error,
  reset,
}: OnboardingErrorBoundaryProps): React.JSX.Element {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex min-h-screen w-full max-w-xl items-center px-4 py-16 focus:outline-none sm:px-6"
    >
      <Card role="alert" aria-live="assertive" className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-md border border-amber-300 bg-amber-50 text-amber-900"
            >
              <AlertTriangle className="h-5 w-5" />
            </span>
            <Badge variant="pending">Onboarding Recovery</Badge>
          </div>
          <CardTitle as="h1" className="text-xl">
            Workspace Onboarding Temporarily Unavailable
          </CardTitle>
          <CardDescription>
            An unexpected rendering interruption occurred while preparing
            workspace onboarding. Retry below or return to your active
            workspace.
          </CardDescription>
        </CardHeader>

        {typeof error.digest === "string" && error.digest.trim().length > 0 ? (
          <CardContent>
            <div className="rounded-md border border-border bg-secondary/70 px-3.5 py-2.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                Diagnostic Reference ID:{" "}
              </span>
              <code className="font-mono text-foreground tabular-nums">
                {error.digest}
              </code>
            </div>
          </CardContent>
        ) : null}

        <CardFooter className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => reset()}>
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>Retry Onboarding View</span>
          </Button>
          <Link href="/app" className={buttonVariants({ variant: "outline" })}>
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Workspace Entry</span>
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
