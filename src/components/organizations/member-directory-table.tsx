import * as React from "react";
import { Users } from "lucide-react";

import { MemberRowActions } from "@/components/organizations/member-row-actions";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { RoleBadge } from "@/components/workspace/role-badge";
import { formatInstitutionalUtcDate } from "@/lib/schemas/common";
import type {
  OrganizationMemberDTO,
  OrgMemberRole,
  OrgMemberStatus,
} from "@/lib/schemas/organizations";

export interface MemberDirectoryTableProps {
  organizationId: string;
  members: OrganizationMemberDTO[];
  currentUserId: string;
  callerRole: OrgMemberRole;
  canManageMembers: boolean;
}

const STATUS_LABELS: Record<OrgMemberStatus, string> = {
  active: "Active",
  invited: "Pending Invite",
  suspended: "Suspended",
};

const STATUS_VARIANTS: Record<
  OrgMemberStatus,
  NonNullable<BadgeProps["variant"]>
> = {
  active: "verified",
  invited: "pending",
  suspended: "destructive",
};

function safeFormatUtcTimestamp(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDate(isoTimestamp);
  } catch {
    return "—";
  }
}

export function MemberDirectoryTable({
  organizationId,
  members,
  currentUserId,
  callerRole,
  canManageMembers,
}: MemberDirectoryTableProps): React.JSX.Element {
  const activeOwnerCount = members.filter(
    (member) => member.role === "owner" && member.status === "active",
  ).length;

  return (
    <Card>
      <CardHeader className="space-y-2 border-b border-border pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2">
              <Users aria-hidden="true" className="h-4 w-4 text-primary" />
              <CardTitle as="h2" className="text-lg">
                Workspace Member Directory
              </CardTitle>
            </div>
            <CardDescription>
              Canonical RBAC roster enforced by PostgreSQL Row-Level Security
              and self-escalation protection triggers.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="tabular-nums">
            {members.length} {members.length === 1 ? "Member" : "Members"}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {members.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground">
            No workspace members were returned for this organization context.
          </div>
        ) : (
          <Table>
            <caption className="sr-only">
              Workspace member directory and role assignments
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead className="px-6">Member Identity</TableHead>
                <TableHead>Assigned Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead
                  className={canManageMembers ? undefined : "px-6 text-right"}
                >
                  Added (UTC)
                </TableHead>
                {canManageMembers ? (
                  <TableHead className="px-6 text-right">
                    Governance Controls
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((member) => {
                const isSelf = member.userId === currentUserId;
                const primaryName =
                  member.displayName ?? member.email ?? "Workspace Member";

                return (
                  <TableRow key={member.id}>
                    <TableCell className="px-6 align-middle">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">
                          {primaryName}
                        </span>
                        {isSelf ? (
                          <Badge variant="secondary" className="text-[11px]">
                            You
                          </Badge>
                        ) : null}
                      </div>
                      {member.email ? (
                        <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                          {member.email}
                        </div>
                      ) : null}
                    </TableCell>

                    <TableCell className="whitespace-nowrap align-middle">
                      <RoleBadge role={member.role} />
                    </TableCell>

                    <TableCell className="whitespace-nowrap align-middle">
                      <Badge variant={STATUS_VARIANTS[member.status]}>
                        {STATUS_LABELS[member.status]}
                      </Badge>
                    </TableCell>

                    <TableCell
                      className={
                        canManageMembers
                          ? "whitespace-nowrap align-middle font-mono text-xs text-muted-foreground tabular-nums"
                          : "whitespace-nowrap px-6 text-right align-middle font-mono text-xs text-muted-foreground tabular-nums"
                      }
                    >
                      {safeFormatUtcTimestamp(member.createdAt)}
                    </TableCell>

                    {canManageMembers ? (
                      <TableCell className="px-6 text-right align-middle">
                        <MemberRowActions
                          organizationId={organizationId}
                          member={member}
                          currentUserId={currentUserId}
                          callerRole={callerRole}
                          canManageMembers={canManageMembers}
                          activeOwnerCount={activeOwnerCount}
                        />
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
