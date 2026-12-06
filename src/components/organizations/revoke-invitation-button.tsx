"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2, XCircle } from "lucide-react";

import { revokeOrganizationInvitationAction } from "@/actions/organizations";
import { Button } from "@/components/ui/button";

export interface RevokeInvitationButtonProps {
  organizationId: string;
  invitationId: string;
  inviteeEmail: string;
}

export function RevokeInvitationButton({
  organizationId,
  invitationId,
  inviteeEmail,
}: RevokeInvitationButtonProps): React.JSX.Element {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  function handleRevoke(): void {
    if (isPending) {
      return;
    }

    setErrorMessage(null);

    startTransition(async () => {
      const result = await revokeOrganizationInvitationAction({
        organizationId,
        invitationId,
      });

      if (!result.success) {
        setErrorMessage(result.error);
        return;
      }

      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isPending}
        aria-label={`Revoke pending invitation for ${inviteeEmail}`}
        onClick={handleRevoke}
      >
        {isPending ? (
          <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
        )}
        <span>{isPending ? "Revoking..." : "Revoke"}</span>
      </Button>

      {errorMessage ? (
        <div
          role="alert"
          className="inline-flex items-center gap-1 text-right text-xs font-medium text-destructive"
        >
          <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      ) : null}
    </div>
  );
}
