"use client";

import * as React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export interface GlobalErrorBoundaryProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function RootErrorBoundary({
  error,
  reset,
}: GlobalErrorBoundaryProps): React.JSX.Element {
  return (
    <div className="mx-auto flex max-w-2xl items-center px-4 py-16 sm:px-6 lg:px-8">
      <Card role="alert" aria-live="assertive" className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-md border border-amber-300 bg-amber-50 text-amber-900"
            >
              <AlertTriangle className="h-5 w-5" />
            </span>
            <Badge variant="pending">Workspace Recovery</Badge>
          </div>
          <CardTitle as="h1" className="text-xl">
            Workspace View Temporarily Unavailable
          </CardTitle>
          <CardDescription>
            An unexpected rendering interruption occurred while preparing this
            view. Multi-tenant isolation boundaries and canonical fund records
            remain intact.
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
            <span>Retry Workspace View</span>
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
