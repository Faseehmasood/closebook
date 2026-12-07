"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, RefreshCw } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export interface CrmRouteErrorProps {
  title: string;
  digest?: string;
  reset: () => void;
}

export function CrmRouteError({
  title,
  digest,
  reset,
}: CrmRouteErrorProps): React.JSX.Element {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();

  return (
    <Card role="alert" className="mx-auto max-w-2xl">
      <CardHeader className="space-y-3">
        <AlertTriangle aria-hidden="true" className="h-6 w-6 text-amber-800" />
        <CardTitle as="h1" className="text-xl">
          {title}
        </CardTitle>
        <CardDescription>
          The records could not be loaded. This does not mean they are missing.
          Please retry.
        </CardDescription>
      </CardHeader>
      {digest ? (
        <CardContent>
          <p className="text-xs text-muted-foreground">
            Diagnostic Reference ID:{" "}
            <code className="font-mono tabular-nums">{digest}</code>
          </p>
        </CardContent>
      ) : null}
      <CardFooter className="flex flex-wrap gap-3">
        <Button
          type="button"
          disabled={isPending}
          onClick={() =>
            startTransition(() => {
              router.refresh();
              reset();
            })
          }
        >
          <RefreshCw aria-hidden="true" />
          <span>Retry</span>
        </Button>
        <Link href="/app" className={buttonVariants({ variant: "outline" })}>
          Workspace Entry
        </Link>
      </CardFooter>
    </Card>
  );
}
