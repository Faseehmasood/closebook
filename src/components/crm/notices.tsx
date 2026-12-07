import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Lock, ShieldAlert } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function SandboxReadOnlyBanner(): React.JSX.Element {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50/90 p-4 text-xs leading-relaxed text-amber-950"
    >
      <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        <span className="font-semibold">Read-only sandbox.</span> You can browse,
        search and filter this synthetic data. Creating, editing, archiving and
        deleting are locked in the database.
      </p>
    </div>
  );
}

export function DataWarning({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-md border border-amber-300 bg-amber-50/90 px-3.5 py-2.5 text-xs text-amber-950"
    >
      <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
      <p className="tabular-nums">{children}</p>
    </div>
  );
}

export function CrmAccessRestricted({
  orgSlug,
}: {
  orgSlug: string;
}): React.JSX.Element {
  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader className="space-y-3">
        <ShieldAlert aria-hidden="true" className="h-6 w-6 text-primary" />
        <CardTitle as="h2" className="text-xl">
          Access Restricted
        </CardTitle>
        <CardDescription>
          Funds and the LP directory are internal to the GP team. External LP
          accounts cannot view these records.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Link
          href={`/app/${orgSlug}`}
          className={buttonVariants({ variant: "outline" })}
        >
          Back to Overview
        </Link>
      </CardContent>
    </Card>
  );
}

export function EmptyState({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-card p-8">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">
        {description}
      </p>
      {children}
    </div>
  );
}
