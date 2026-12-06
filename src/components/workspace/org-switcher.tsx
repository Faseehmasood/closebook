"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, Loader2, Plus } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { formatOrgMemberRole } from "@/components/workspace/role-badge";
import type { WorkspaceMembershipSummaryDTO } from "@/lib/schemas/organizations";

export interface OrgSwitcherProps {
  currentOrgSlug: string;
  memberships: WorkspaceMembershipSummaryDTO[];
  isSandboxDemo: boolean;
}

export function OrgSwitcher({
  currentOrgSlug,
  memberships,
  isSandboxDemo,
}: OrgSwitcherProps): React.JSX.Element {
  const router = useRouter();
  const selectId = React.useId();
  const [isPending, startTransition] = React.useTransition();

  function handleWorkspaceChange(
    event: React.ChangeEvent<HTMLSelectElement>,
  ): void {
    const nextSlug = event.target.value;
    if (!nextSlug || nextSlug === currentOrgSlug) {
      return;
    }

    startTransition(() => {
      router.push(`/app/${nextSlug}`);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        <Label htmlFor={selectId} className="sr-only">
          Switch active organization workspace
        </Label>
        <Select
          id={selectId}
          aria-label="Switch active organization workspace"
          value={currentOrgSlug}
          disabled={isPending || memberships.length === 0}
          onChange={handleWorkspaceChange}
          wrapperClassName="w-56 sm:w-72"
          className="h-8 text-xs font-medium"
        >
          {memberships.map((membership) => (
            <option
              key={membership.organizationId}
              value={membership.organizationSlug}
            >
              {membership.organizationName} ·{" "}
              {formatOrgMemberRole(membership.role)} ({membership.baseCurrency})
            </option>
          ))}
        </Select>
        {isPending ? (
          <Loader2
            aria-label="Switching workspace"
            className="h-3.5 w-3.5 animate-spin text-muted-foreground"
          />
        ) : null}
      </div>

      {!isSandboxDemo ? (
        <Link
          href="/app/onboarding"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Create Workspace</span>
          <span className="sm:hidden">New</span>
        </Link>
      ) : memberships.length > 1 ? (
        <Badge
          variant="secondary"
          className="hidden gap-1 text-[11px] tabular-nums xl:inline-flex"
        >
          <ArrowLeftRight aria-hidden="true" className="h-3 w-3 text-primary" />
          <span>{memberships.length} Sandbox Orgs</span>
        </Badge>
      ) : null}
    </div>
  );
}
