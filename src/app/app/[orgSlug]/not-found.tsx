import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Mail, ShieldAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function WorkspaceOrgNotFound(): React.JSX.Element {
  return (
    <div className="mx-auto flex max-w-2xl items-center px-4 py-16 sm:px-6">
      <Card className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-md border border-border bg-secondary text-primary"
            >
              <ShieldAlert className="h-5 w-5" />
            </span>
            <Badge variant="secondary" className="tabular-nums">
              404 · Tenant Boundary
            </Badge>
          </div>
          <CardTitle as="h1" className="text-xl">
            Workspace Not Found or Access Restricted
          </CardTitle>
          <CardDescription>
            This workspace URL does not correspond to an active organization
            membership on your account. To preserve strict multi-tenant
            confidentiality, Closebook returns a uniform response regardless of
            whether another firm owns this slug.
          </CardDescription>
        </CardHeader>

        <CardContent>
          <p className="rounded-md border border-border bg-secondary/50 px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
            If you were recently invited to an organization, open{" "}
            <span className="font-medium text-foreground">
              Workspace Onboarding &amp; Invitations
            </span>{" "}
            to review and accept your pending consent invite before entering the
            workspace.
          </p>
        </CardContent>

        <CardFooter className="flex flex-wrap items-center gap-3">
          <Link href="/app" className={buttonVariants({ variant: "default" })}>
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Open Active Workspace</span>
          </Link>
          <Link
            href="/app/onboarding"
            className={buttonVariants({ variant: "outline" })}
          >
            <Mail aria-hidden="true" className="h-4 w-4" />
            <span>Pending Invitations &amp; Onboarding</span>
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
