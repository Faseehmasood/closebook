import * as React from "react";
import { MailPlus } from "lucide-react";

import { RevokeInvitationButton } from "@/components/organizations/revoke-invitation-button";
import { Badge } from "@/components/ui/badge";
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
  OrganizationInvitationDTO,
  OrgMemberRole,
} from "@/lib/schemas/organizations";

export interface OrgPendingInvitationsTableProps {
  organizationId: string;
  invitations: OrganizationInvitationDTO[];
  callerRole: OrgMemberRole;
}

const INACTIVE_EXPLANATION =
  "The inviter no longer has authority to grant this role; the invitee cannot accept it.";

function safeFormatUtcTimestamp(isoTimestamp: string): string {
  try {
    return formatInstitutionalUtcDate(isoTimestamp);
  } catch {
    return "—";
  }
}

export function OrgPendingInvitationsTable({
  organizationId,
  invitations,
  callerRole,
}: OrgPendingInvitationsTableProps): React.JSX.Element {
  return (
    <Card>
      <CardHeader className="space-y-2 border-b border-border pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2">
              <MailPlus aria-hidden="true" className="h-4 w-4 text-primary" />
              <CardTitle as="h2" className="text-lg">
                Pending Invitations
              </CardTitle>
            </div>
            <CardDescription>
              Invitations awaiting recipient acceptance. Revoke an invitation to
              withdraw access before it is accepted.
            </CardDescription>
          </div>
          <Badge variant="secondary" className="tabular-nums">
            {invitations.length}{" "}
            {invitations.length === 1 ? "Invitation" : "Invitations"}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {invitations.length === 0 ? (
          <div className="p-6 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
              No pending invitations
            </p>
            <p className="mt-1">
              Invitations you send above will appear here until the recipient
              accepts or you revoke them. Invitations expire after 14 days.
            </p>
          </div>
        ) : (
          <Table>
            <caption className="sr-only">
              Pending workspace invitations
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead className="px-6">Invitee Email</TableHead>
                <TableHead>Assigned Role</TableHead>
                <TableHead>Invited (UTC)</TableHead>
                <TableHead>Expires (UTC)</TableHead>
                <TableHead className="px-6 text-right">Controls</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invitations.map((invitation) => (
                <TableRow key={invitation.id}>
                  <TableCell className="px-6 align-middle font-mono text-xs text-foreground">
                    {invitation.email}
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-middle">
                    <RoleBadge role={invitation.role} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-middle font-mono text-xs text-muted-foreground tabular-nums">
                    {safeFormatUtcTimestamp(invitation.createdAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-middle font-mono text-xs tabular-nums">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-muted-foreground">
                        {safeFormatUtcTimestamp(invitation.expiresAt)}
                      </span>
                      {invitation.status === "expired" ? (
                        <Badge variant="destructive">Expired</Badge>
                      ) : null}
                      {invitation.status === "inactive" ? (
                        <Badge
                          variant="pending"
                          title={INACTIVE_EXPLANATION}
                        >
                          Inactive
                          <span className="sr-only">
                            . {INACTIVE_EXPLANATION}
                          </span>
                        </Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="px-6 text-right align-middle">
                    {callerRole === "admin" && invitation.role === "owner" ? (
                      <span className="text-xs text-muted-foreground">
                        Owner invite — only a GP Owner can revoke
                      </span>
                    ) : (
                      <RevokeInvitationButton
                        organizationId={organizationId}
                        invitationId={invitation.id}
                        inviteeEmail={invitation.email}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
