"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Loader2, Mail } from "lucide-react";

import { acceptOrganizationInviteAction } from "@/actions/organizations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { RoleBadge } from "@/components/workspace/role-badge";
import { formatInstitutionalUtcDate } from "@/lib/schemas/common";
import type { PendingWorkspaceInvitationDTO } from "@/lib/schemas/organizations";

export interface PendingInvitationsPanelProps {
  invitations: PendingWorkspaceInvitationDTO[];
}

function safeFormatUtcTimestamp(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDate(isoTimestamp);
  } catch {
    return "—";
  }
}

export function PendingInvitationsPanel({
  invitations,
}: PendingInvitationsPanelProps): React.JSX.Element | null {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [activeOrgId, setActiveOrgId] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  if (invitations.length === 0) {
    return null;
  }

  function handleAcceptInvitation(organizationId: string): void {
    if (isPending) {
      return;
    }

    setErrorMessage(null);
    setActiveOrgId(organizationId);

    startTransition(async () => {
      const result = await acceptOrganizationInviteAction({ organizationId });
      if (!result.success) {
        setErrorMessage(result.error);
        setActiveOrgId(null);
        return;
      }

      router.push(result.data.redirectTo);
      router.refresh();
    });
  }

  return (
    <Card className="border-amber-300 bg-card shadow-sm">
      <CardHeader className="space-y-2 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-amber-300 bg-amber-50 text-amber-900"
            >
              <Mail className="h-4 w-4" />
            </span>
            <CardTitle as="h2" className="text-base sm:text-lg">
              Pending Workspace Invitations
            </CardTitle>
          </div>
          <Badge variant="pending" className="tabular-nums">
            {invitations.length} Awaiting Consent
          </Badge>
        </div>
        <CardDescription>
          Closebook enforces explicit consent before activating workspace
          membership. Review your invited role and accept below to unlock tenant
          access.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-3 pt-0">
        {errorMessage ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive"
          >
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span>{errorMessage}</span>
          </div>
        ) : null}

        <div className="divide-y divide-border rounded-md border border-border bg-background">
          {invitations.map((invite) => {
            const isAcceptingThis =
              isPending && activeOrgId === invite.organizationId;

            return (
              <div
                key={invite.invitationId}
                className="flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {invite.organizationName}
                    </span>
                    <RoleBadge role={invite.role} />
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {invite.baseCurrency}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="font-mono">/app/{invite.organizationSlug}</span>
                    <span aria-hidden="true">•</span>
                    <span className="font-mono tabular-nums">
                      Invited {safeFormatUtcTimestamp(invite.invitedAt)}
                    </span>
                    <span aria-hidden="true">•</span>
                    <span className="font-mono tabular-nums">
                      Expires {safeFormatUtcTimestamp(invite.expiresAt)}
                    </span>
                  </div>
                </div>

                <Button
                  type="button"
                  size="sm"
                  disabled={isPending}
                  onClick={() => handleAcceptInvitation(invite.organizationId)}
                  className="self-start sm:self-center"
                >
                  {isAcceptingThis ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="h-3.5 w-3.5 animate-spin"
                      />
                      <span>Activating Access...</span>
                    </>
                  ) : (
                    <>
                      <Check aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Accept Invitation</span>
                    </>
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
