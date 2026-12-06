import * as React from "react";

import { Badge, type BadgeProps } from "@/components/ui/badge";
import type { OrgMemberRole } from "@/lib/schemas/organizations";

const ROLE_LABELS: Record<OrgMemberRole, string> = {
  owner: "GP Owner",
  admin: "GP Admin",
  deal_lead: "Deal Lead",
  external_lp: "External LP",
};

const ROLE_VARIANTS: Record<OrgMemberRole, NonNullable<BadgeProps["variant"]>> =
  {
    owner: "default",
    admin: "verified",
    deal_lead: "secondary",
    external_lp: "outline",
  };

export function formatOrgMemberRole(role: OrgMemberRole): string {
  return ROLE_LABELS[role];
}

export interface RoleBadgeProps {
  role: OrgMemberRole;
  className?: string;
}

export function RoleBadge({
  role,
  className,
}: RoleBadgeProps): React.JSX.Element {
  return (
    <Badge variant={ROLE_VARIANTS[role]} className={className}>
      {ROLE_LABELS[role]}
    </Badge>
  );
}
