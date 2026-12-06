"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2, Shield, Trash2 } from "lucide-react";

import {
  removeOrganizationMemberAction,
  updateOrganizationMemberRoleAction,
} from "@/actions/organizations";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { formatOrgMemberRole } from "@/components/workspace/role-badge";
import {
  type OrganizationMemberDTO,
  type OrgMemberRole,
  orgMemberRoleSchema,
} from "@/lib/schemas/organizations";

export interface MemberRowActionsProps {
  organizationId: string;
  member: OrganizationMemberDTO;
  currentUserId: string;
  callerRole: OrgMemberRole;
  canManageMembers: boolean;
  activeOwnerCount: number;
}

const OWNER_ASSIGNABLE_ROLES: readonly OrgMemberRole[] = [
  "owner",
  "admin",
  "deal_lead",
  "external_lp",
];

const ADMIN_ASSIGNABLE_ROLES: readonly OrgMemberRole[] = [
  "admin",
  "deal_lead",
  "external_lp",
];

export function MemberRowActions({
  organizationId,
  member,
  currentUserId,
  callerRole,
  canManageMembers,
  activeOwnerCount,
}: MemberRowActionsProps): React.JSX.Element | null {
  const router = useRouter();
  const selectId = React.useId();

  const [isPending, startTransition] = React.useTransition();
  const [confirmingRemove, setConfirmingRemove] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  if (!canManageMembers) {
    return null;
  }

  const isSelf = member.userId === currentUserId;
  const isTargetOwnerProtectedFromAdmin =
    callerRole === "admin" && member.role === "owner";
  const isSoleActiveOwner =
    member.role === "owner" &&
    member.status === "active" &&
    activeOwnerCount <= 1;

  if (isTargetOwnerProtectedFromAdmin) {
    return (
      <Badge variant="outline" className="gap-1 text-[11px] text-muted-foreground">
        <Shield aria-hidden="true" className="h-3 w-3 text-primary" />
        <span>Owner Protected</span>
      </Badge>
    );
  }

  const roleOptions =
    callerRole === "owner" ? OWNER_ASSIGNABLE_ROLES : ADMIN_ASSIGNABLE_ROLES;

  const canChangeRole = !isSelf && !isSoleActiveOwner;
  const canRemoveMember = !isSoleActiveOwner;

  function handleRoleSelectChange(
    event: React.ChangeEvent<HTMLSelectElement>,
  ): void {
    const parsed = orgMemberRoleSchema.safeParse(event.target.value);
    if (
      !parsed.success ||
      parsed.data === member.role ||
      !roleOptions.includes(parsed.data) ||
      isPending
    ) {
      return;
    }

    setErrorMessage(null);
    setConfirmingRemove(false);

    startTransition(async () => {
      const result = await updateOrganizationMemberRoleAction({
        organizationId,
        memberId: member.id,
        role: parsed.data,
      });

      if (!result.success) {
        setErrorMessage(result.error);
        return;
      }

      router.refresh();
    });
  }

  function handleConfirmedRemove(): void {
    if (isPending || !canRemoveMember) {
      return;
    }

    setErrorMessage(null);

    startTransition(async () => {
      const result = await removeOrganizationMemberAction({
        organizationId,
        memberId: member.id,
      });

      if (!result.success) {
        setErrorMessage(result.error);
        setConfirmingRemove(false);
        return;
      }

      setConfirmingRemove(false);
      router.refresh();
    });
  }

  const memberDisplayLabel = member.displayName ?? member.email ?? "member";

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {canChangeRole ? (
          <Select
            id={selectId}
            aria-label={`Change role for ${memberDisplayLabel}`}
            value={member.role}
            disabled={isPending}
            onChange={handleRoleSelectChange}
            wrapperClassName="w-36"
            className="h-8 text-xs"
          >
            {roleOptions.map((option) => (
              <option key={option} value={option}>
                {formatOrgMemberRole(option)}
              </option>
            ))}
          </Select>
        ) : (
          <span className="text-xs text-muted-foreground">
            {isSoleActiveOwner ? "Primary Owner" : "Current Session"}
          </span>
        )}

        {canRemoveMember ? (
          confirmingRemove ? (
            <div className="inline-flex items-center gap-1.5">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={isPending}
                onClick={handleConfirmedRemove}
              >
                {isPending ? (
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 animate-spin"
                  />
                ) : null}
                <span>Confirm</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isPending}
                onClick={() => setConfirmingRemove(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isPending}
              aria-label={`Remove ${memberDisplayLabel} from workspace`}
              onClick={() => {
                setErrorMessage(null);
                setConfirmingRemove(true);
              }}
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{isSelf ? "Leave" : "Remove"}</span>
            </Button>
          )
        ) : null}
      </div>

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
