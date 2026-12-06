import "server-only";

import { cache } from "react";
import {
  type SupportedCurrency,
  supportedCurrencySchema,
  uuidSchema,
} from "@/lib/schemas/common";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import {
  type AuditLogDTO,
  type OrganizationDTO,
  type InvitationStatus,
  type OrganizationInvitationDTO,
  type OrganizationMemberDTO,
  type OrgInvitationRpcRow,
  orgInvitationRpcRowSchema,
  explicitTimezoneTimestampSchema,
  type OrgMemberRole,
  orgMemberRoleSchema,
  type OrgMemberStatus,
  orgMemberStatusSchema,
  type PendingWorkspaceInvitationDTO,
  type WorkspaceContextDTO,
  type WorkspaceMembershipSummaryDTO,
  workspaceSlugSchema,
} from "@/lib/schemas/organizations";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  base_currency: string;
  is_sandbox: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface JoinedOrganizationSummaryRow {
  id: string;
  name: string;
  slug: string;
  base_currency: string;
  is_sandbox?: boolean;
}

interface ActiveMembershipJoinRow {
  id: string;
  organization_id: string;
  user_id: string;
  email: string | null;
  role: string;
  status: string;
  display_name: string | null;
  created_at: string;
  organizations: JoinedOrganizationSummaryRow | JoinedOrganizationSummaryRow[];
}

/** Row shape returned by the `list_my_pending_invitations()` RPC. */
interface PendingInviteRpcRow {
  invitation_id: string;
  org_id: string;
  org_name: string;
  org_slug: string;
  org_base_currency: string;
  invited_role: string;
  invited_at: string;
  invitation_expires_at: string;
}

interface OrganizationMemberRow {
  id: string;
  organization_id: string;
  user_id: string;
  email: string | null;
  display_name: string | null;
  role: string;
  status: string;
  invited_by: string | null;
  created_at: string;
  updated_at: string;
}

interface AuditLogRow {
  id: string;
  organization_id: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: unknown;
  created_at: string;
}

function unwrapJoinedOrg(
  joined: JoinedOrganizationSummaryRow | JoinedOrganizationSummaryRow[],
): JoinedOrganizationSummaryRow | null {
  if (Array.isArray(joined)) {
    return joined[0] ?? null;
  }
  return joined ?? null;
}

function toSafeCurrency(raw: string): SupportedCurrency {
  const parsed = supportedCurrencySchema.safeParse(raw);
  return parsed.success ? parsed.data : "USD";
}

function toSafeRole(raw: string): OrgMemberRole | null {
  const parsed = orgMemberRoleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function toSafeStatus(raw: string): OrgMemberStatus | null {
  const parsed = orgMemberStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function mapOrganizationRowToDTO(row: OrganizationRow): OrganizationDTO {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    baseCurrency: toSafeCurrency(row.base_currency),
    isSandbox: Boolean(row.is_sandbox),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapOrganizationMemberRowToDTO(
  row: OrganizationMemberRow,
): OrganizationMemberDTO | null {
  const role = toSafeRole(row.role);
  const status = toSafeStatus(row.status);
  if (!role || !status) {
    return null;
  }

  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role,
    status,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapActiveMembershipRow(
  row: ActiveMembershipJoinRow,
): WorkspaceMembershipSummaryDTO | null {
  const org = unwrapJoinedOrg(row.organizations);
  const role = toSafeRole(row.role);
  const status = toSafeStatus(row.status);
  if (!org || !role || !status) {
    return null;
  }

  return {
    memberId: row.id,
    organizationId: row.organization_id,
    organizationName: org.name,
    organizationSlug: org.slug,
    baseCurrency: toSafeCurrency(org.base_currency),
    isSandbox: Boolean(org.is_sandbox),
    role,
    status,
    displayName: row.display_name,
    joinedAt: row.created_at,
  };
}

function mapPendingInviteRow(
  row: PendingInviteRpcRow,
): PendingWorkspaceInvitationDTO | null {
  const role = toSafeRole(row.invited_role);
  const expiresAt = explicitTimezoneTimestampSchema.safeParse(
    row.invitation_expires_at,
  );
  if (!role || !expiresAt.success) {
    return null;
  }

  return {
    invitationId: row.invitation_id,
    memberId: row.invitation_id,
    organizationId: row.org_id,
    organizationName: row.org_name,
    organizationSlug: row.org_slug,
    baseCurrency: toSafeCurrency(row.org_base_currency),
    role,
    invitedAt: row.invited_at,
    expiresAt: expiresAt.data,
  };
}

/**
 * Maps a validated `list_org_invitations()` row. The status comes ONLY from the database flags
 * (`is_expired`, and `is_acceptable` from the shared SQL predicate); no rule is re-implemented here.
 * `expired` wins over `inactive` when both apply.
 */
export function mapOrganizationInvitationRowToDTO(
  row: OrgInvitationRpcRow,
): OrganizationInvitationDTO {
  const status: InvitationStatus = row.is_expired
    ? "expired"
    : row.is_acceptable
      ? "active"
      : "inactive";

  return {
    id: row.id,
    organizationId: row.organization_id,
    email: row.email,
    role: row.role,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    status,
    isExpired: status === "expired",
  };
}

export async function listUserMemberships(): Promise<
  WorkspaceMembershipSummaryDTO[]
> {
  if (!getPublicEnvStatus().configured) {
    return [];
  }

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return [];
  }
  const { supabase, user } = verified;

  const { data, error } = await supabase
    .from("organization_members")
    .select(
      "id, organization_id, user_id, email, role, status, display_name, created_at, organizations!inner(id, name, slug, base_currency, is_sandbox)",
    )
    .eq("user_id", user.id)
    .eq("status", "active")
    .order("created_at", { ascending: true });

  if (error || !data) {
    return [];
  }

  const summaries: WorkspaceMembershipSummaryDTO[] = [];
  for (const row of data as unknown as ActiveMembershipJoinRow[]) {
    const mapped = mapActiveMembershipRow(row);
    if (mapped) {
      summaries.push(mapped);
    }
  }

  return summaries;
}

export async function listPendingUserInvitations(): Promise<
  PendingWorkspaceInvitationDTO[]
> {
  if (!getPublicEnvStatus().configured) {
    return [];
  }

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return [];
  }
  const { supabase } = verified;

  // Invitees can only read their own invitations through this SECURITY DEFINER RPC (never the table).
  const { data, error } = await supabase.rpc("list_my_pending_invitations");

  if (error || !data) {
    return [];
  }

  const invitations: PendingWorkspaceInvitationDTO[] = [];
  for (const row of data as unknown as PendingInviteRpcRow[]) {
    const mapped = mapPendingInviteRow(row);
    if (mapped) {
      invitations.push(mapped);
    }
  }

  return invitations;
}

async function loadWorkspaceContextBySlug(
  slug: string,
): Promise<WorkspaceContextDTO | null> {
  if (!getPublicEnvStatus().configured) {
    return null;
  }

  const parsedSlug = workspaceSlugSchema.safeParse(slug);
  if (!parsedSlug.success) {
    return null;
  }

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return null;
  }
  const { supabase, user } = verified;

  const [orgResult, membershipsResult, pendingInvitesResult] =
    await Promise.all([
      supabase
        .from("organizations")
        .select(
          "id, name, slug, base_currency, is_sandbox, created_by, created_at, updated_at",
        )
        .eq("slug", parsedSlug.data)
        .maybeSingle(),
      supabase
        .from("organization_members")
        .select(
          "id, organization_id, user_id, email, role, status, display_name, created_at, organizations!inner(id, name, slug, base_currency, is_sandbox)",
        )
        .eq("user_id", user.id)
        .eq("status", "active")
        .order("created_at", { ascending: true }),
      supabase.rpc("list_my_pending_invitations"),
    ]);

  if (orgResult.error || !orgResult.data || membershipsResult.error) {
    return null;
  }

  const orgRow = orgResult.data as OrganizationRow;
  const activeJoinRows = (membershipsResult.data ??
    []) as unknown as ActiveMembershipJoinRow[];

  const currentMemberRow = activeJoinRows.find(
    (row) => row.organization_id === orgRow.id && row.status === "active",
  );

  // Enforce active membership (pending-only invitees cannot enter the workspace before accepting)
  if (!currentMemberRow) {
    return null;
  }

  const activeRole = toSafeRole(currentMemberRow.role);
  if (!activeRole) {
    return null;
  }

  const organization = mapOrganizationRowToDTO(orgRow);
  const isOwnerOrAdmin = activeRole === "owner" || activeRole === "admin";
  const isInternalTeam =
    activeRole === "owner" ||
    activeRole === "admin" ||
    activeRole === "deal_lead";

  const memberships: WorkspaceMembershipSummaryDTO[] = [];
  for (const row of activeJoinRows) {
    const mapped = mapActiveMembershipRow(row);
    if (mapped) {
      memberships.push(mapped);
    }
  }

  const pendingInvitations: PendingWorkspaceInvitationDTO[] = [];
  const rawInvites = (pendingInvitesResult.data ??
    []) as unknown as PendingInviteRpcRow[];
  for (const row of rawInvites) {
    const mapped = mapPendingInviteRow(row);
    if (mapped) {
      pendingInvitations.push(mapped);
    }
  }

  return {
    organization,
    currentMembership: {
      memberId: currentMemberRow.id,
      userId: currentMemberRow.user_id,
      email: currentMemberRow.email ?? user.email ?? null,
      displayName: currentMemberRow.display_name,
      role: activeRole,
      status: "active",
      canManageSettings: !organization.isSandbox && isOwnerOrAdmin,
      canManageMembers: !organization.isSandbox && isOwnerOrAdmin,
      canDeleteOrganization: !organization.isSandbox && activeRole === "owner",
      canViewAuditLogs: isInternalTeam,
    },
    memberships,
    pendingInvitations,
  };
}

/** Request-scoped memoisation (React.cache) so layout + page in one render share the same context fetch. */
export const getWorkspaceContextBySlug: (
  slug: string,
) => Promise<WorkspaceContextDTO | null> = cache(loadWorkspaceContextBySlug);

/**
 * Pending invitations for one organization, visible to active owners/admins only (RLS).
 * Identical shape and content whether or not an invited address has an account.
 */
export async function listPendingInvitationsForOrg(
  organizationId: string,
): Promise<OrganizationInvitationDTO[]> {
  if (!getPublicEnvStatus().configured) {
    return [];
  }

  const validOrgId = uuidSchema.safeParse(organizationId);
  if (!validOrgId.success) {
    return [];
  }

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return [];
  }
  const { supabase } = verified;

  // SECURITY DEFINER RPC: verifies the caller is an active owner/admin of this org itself and
  // computes `is_expired` / `is_acceptable` with the shared SQL predicate (newest first, max 200).
  const { data, error } = await supabase.rpc("list_org_invitations", {
    p_organization_id: validOrgId.data,
  });

  if (error || !Array.isArray(data)) {
    return [];
  }

  const invitations: OrganizationInvitationDTO[] = [];
  for (const row of data as unknown[]) {
    const parsed = orgInvitationRpcRowSchema.safeParse(row);
    if (parsed.success) {
      invitations.push(mapOrganizationInvitationRowToDTO(parsed.data));
    }
  }

  return invitations;
}

export async function listOrganizationMembers(
  organizationId: string,
): Promise<OrganizationMemberDTO[]> {
  if (!getPublicEnvStatus().configured) {
    return [];
  }

  const validOrgId = uuidSchema.safeParse(organizationId);
  if (!validOrgId.success) {
    return [];
  }

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return [];
  }
  const { supabase } = verified;

  const { data, error } = await supabase
    .from("organization_members")
    .select(
      "id, organization_id, user_id, email, display_name, role, status, invited_by, created_at, updated_at",
    )
    .eq("organization_id", validOrgId.data)
    .order("created_at", { ascending: true });

  if (error || !data) {
    return [];
  }

  const members: OrganizationMemberDTO[] = [];
  for (const row of data as OrganizationMemberRow[]) {
    const mapped = mapOrganizationMemberRowToDTO(row);
    if (mapped) {
      members.push(mapped);
    }
  }

  return members;
}

export async function listOrganizationAuditLogs(
  organizationId: string,
  limit = 50,
): Promise<AuditLogDTO[]> {
  if (!getPublicEnvStatus().configured) {
    return [];
  }

  const validOrgId = uuidSchema.safeParse(organizationId);
  if (!validOrgId.success) {
    return [];
  }

  const boundedLimit = Number.isFinite(limit)
    ? Math.min(Math.max(Math.trunc(limit), 1), 200)
    : 50;

  const verified = await getVerifiedRequestAuth();
  if (!verified) {
    return [];
  }
  const { supabase } = verified;

  const { data, error } = await supabase
    .from("audit_logs")
    .select(
      "id, organization_id, actor_user_id, action, entity_type, entity_id, metadata, created_at",
    )
    .eq("organization_id", validOrgId.data)
    .order("created_at", { ascending: false })
    .limit(boundedLimit);

  if (error || !data) {
    return [];
  }

  return (data as AuditLogRow[]).map((row) => ({
    id: row.id,
    organizationId: row.organization_id,
    actorUserId: row.actor_user_id,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    metadata:
      typeof row.metadata === "object" &&
      row.metadata !== null &&
      !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: row.created_at,
  }));
}
