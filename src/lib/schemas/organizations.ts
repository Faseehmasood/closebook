import { z } from "zod";
import {
  orgSlugSchema,
  type SupportedCurrency,
  supportedCurrencySchema,
  uuidSchema,
} from "@/lib/schemas/common";

export const RESERVED_ORG_SLUGS = [
  "app",
  "api",
  "auth",
  "login",
  "signup",
  "logout",
  "onboarding",
  "settings",
  "admin",
  "webhooks",
  "vdr",
  "static",
  "_next",
  "public",
  "new",
  "create",
  "invite",
  "invites",
  "health",
  "status",
] as const;

const RESERVED_ORG_SLUG_SET = new Set<string>(RESERVED_ORG_SLUGS);

export const workspaceSlugSchema = z
  .string({ required_error: "Workspace URL slug is required" })
  .trim()
  .toLowerCase()
  .pipe(orgSlugSchema)
  .refine((slug) => !RESERVED_ORG_SLUG_SET.has(slug), {
    message: "This workspace URL slug is reserved",
  });

/**
 * Deterministically converts an institutional firm name into a valid,
 * non-reserved lowercase kebab-case workspace slug (`<= 48` characters).
 */
export function deriveSlugFromName(name: string): string {
  const normalized = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (normalized.length === 0) {
    return "";
  }

  const truncated = normalized.slice(0, 48).replace(/-+$/g, "");
  if (RESERVED_ORG_SLUG_SET.has(truncated)) {
    return `${truncated}-workspace`.slice(0, 48).replace(/-+$/g, "");
  }

  return truncated;
}

export const orgMemberRoleSchema = z.enum([
  "owner",
  "admin",
  "deal_lead",
  "external_lp",
]);

export type OrgMemberRole = z.infer<typeof orgMemberRoleSchema>;

export const orgMemberStatusSchema = z.enum([
  "active",
  "invited",
  "suspended",
]);

export type OrgMemberStatus = z.infer<typeof orgMemberStatusSchema>;

const emptyStringToUndefined = (value: unknown): unknown => {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
};

export const createOrganizationSchema = z.object({
  name: z
    .string({ required_error: "Organization name is required" })
    .trim()
    .min(2, "Organization name must be at least 2 characters")
    .max(120, "Organization name must be at most 120 characters"),
  slug: workspaceSlugSchema,
  baseCurrency: supportedCurrencySchema.default("USD"),
  displayName: z.preprocess(
    emptyStringToUndefined,
    z
      .string()
      .trim()
      .min(1, "Display name must not be empty")
      .max(120, "Display name must be at most 120 characters")
      .optional(),
  ),
});

export type CreateOrganizationInput = z.input<typeof createOrganizationSchema>;
export type CreateOrganizationPayload = z.output<
  typeof createOrganizationSchema
>;

export const updateOrganizationSchema = z.object({
  organizationId: uuidSchema,
  name: z
    .string({ required_error: "Organization name is required" })
    .trim()
    .min(2, "Organization name must be at least 2 characters")
    .max(120, "Organization name must be at most 120 characters"),
  baseCurrency: supportedCurrencySchema,
});

export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;

export const addOrganizationMemberSchema = z.object({
  organizationId: uuidSchema,
  email: z
    .string({ required_error: "Email address is required" })
    .trim()
    .min(1, "Email address is required")
    .max(254, "Email address must be at most 254 characters")
    .email("Enter a valid institutional email address")
    .transform((email) => email.toLowerCase()),
  role: orgMemberRoleSchema,
});

export type AddOrganizationMemberInput = z.input<
  typeof addOrganizationMemberSchema
>;
export type AddOrganizationMemberPayload = z.output<
  typeof addOrganizationMemberSchema
>;

export const acceptOrganizationInviteSchema = z.object({
  organizationId: uuidSchema,
});

export type AcceptOrganizationInviteInput = z.infer<
  typeof acceptOrganizationInviteSchema
>;

export const revokeOrganizationInvitationSchema = z.object({
  organizationId: uuidSchema,
  invitationId: uuidSchema,
});

export type RevokeOrganizationInvitationInput = z.infer<
  typeof revokeOrganizationInvitationSchema
>;

export const updateOrganizationMemberRoleSchema = z.object({
  organizationId: uuidSchema,
  memberId: uuidSchema,
  role: orgMemberRoleSchema,
});

export type UpdateOrganizationMemberRoleInput = z.infer<
  typeof updateOrganizationMemberRoleSchema
>;

export const removeOrganizationMemberSchema = z.object({
  organizationId: uuidSchema,
  memberId: uuidSchema,
});

export type RemoveOrganizationMemberInput = z.infer<
  typeof removeOrganizationMemberSchema
>;

/**
 * Timestamp string from PostgREST/PostgreSQL that carries an explicit timezone designator
 * (`Z`, `+00`, `+00:00`, `+0000`). Timezone-less values are rejected so no ambiguous
 * local-time interpretation can leak into the DTOs. Parsed output is normalised to UTC ISO-8601.
 */
export const explicitTimezoneTimestampSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/i,
    "Timestamp must include an explicit timezone",
  )
  .transform((value, ctx) => {
    // Normalise `+00` / `+0000` offsets to `+00:00` so `Date` parsing is unambiguous.
    const normalised = value
      .replace(" ", "T")
      .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
      .replace(/([+-]\d{2})$/, "$1:00");
    const parsed = new Date(normalised);
    if (Number.isNaN(parsed.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid timestamp" });
      return z.NEVER;
    }
    return parsed.toISOString();
  });

export interface OrganizationDTO {
  id: string;
  name: string;
  slug: string;
  baseCurrency: SupportedCurrency;
  isSandbox: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMembershipSummaryDTO {
  memberId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  baseCurrency: SupportedCurrency;
  isSandbox: boolean;
  role: OrgMemberRole;
  status: OrgMemberStatus;
  displayName: string | null;
  joinedAt: string;
}

/** Invitee's own pending invitation (from `list_my_pending_invitations()`). */
export interface PendingWorkspaceInvitationDTO {
  invitationId: string;
  /** @deprecated Alias of `invitationId` kept for UI backward compatibility (no member row exists yet). */
  memberId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  baseCurrency: SupportedCurrency;
  role: OrgMemberRole;
  invitedAt: string;
  /** ISO-8601 UTC timestamp (explicit `Z`); invitations are only acceptable before this instant. */
  expiresAt: string;
}

/**
 * Owner/admin view of an invitation's state, computed by the database
 * (`list_org_invitations()` using the shared `private.invitation_is_acceptable` predicate):
 * - `expired`: `expires_at` has passed (takes priority over `inactive`)
 * - `inactive`: not expired, but the inviter no longer has authority to grant the role
 * - `active`: acceptable by the invitee
 */
export const invitationStatusSchema = z.enum(["active", "expired", "inactive"]);
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;

/** Row returned by the `list_org_invitations(p_organization_id)` RPC. */
export const orgInvitationRpcRowSchema = z.object({
  id: uuidSchema,
  organization_id: uuidSchema,
  email: z.string(),
  role: orgMemberRoleSchema,
  invited_by: uuidSchema,
  created_at: z.string(),
  expires_at: explicitTimezoneTimestampSchema,
  is_expired: z.boolean(),
  is_acceptable: z.boolean(),
});
export type OrgInvitationRpcRow = z.infer<typeof orgInvitationRpcRowSchema>;

/** Pending invitation as seen by org owners/admins (identical for existing and unknown accounts). */
export interface OrganizationInvitationDTO {
  id: string;
  organizationId: string;
  email: string;
  role: OrgMemberRole;
  invitedBy: string;
  createdAt: string;
  /** ISO-8601 UTC timestamp (explicit `Z`) after which the invitation can no longer be accepted. */
  expiresAt: string;
  /** DB-computed state. UI should read this (plus `expiresAt`); stale rows stay listed so they can be revoked. */
  status: InvitationStatus;
  /** Kept for compatibility: `status === "expired"`. */
  isExpired: boolean;
}

export interface OrganizationMemberDTO {
  id: string;
  organizationId: string;
  userId: string;
  email: string | null;
  displayName: string | null;
  role: OrgMemberRole;
  status: OrgMemberStatus;
  invitedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogDTO {
  id: string;
  organizationId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WorkspaceCurrentMembershipDTO {
  memberId: string;
  userId: string;
  email: string | null;
  displayName: string | null;
  role: OrgMemberRole;
  status: "active";
  canManageSettings: boolean;
  canManageMembers: boolean;
  canDeleteOrganization: boolean;
  canViewAuditLogs: boolean;
}

export interface WorkspaceContextDTO {
  organization: OrganizationDTO;
  currentMembership: WorkspaceCurrentMembershipDTO;
  memberships: WorkspaceMembershipSummaryDTO[];
  pendingInvitations: PendingWorkspaceInvitationDTO[];
}
