"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/schemas/common";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import {
  type AcceptOrganizationInviteInput,
  acceptOrganizationInviteSchema,
  type AddOrganizationMemberInput,
  addOrganizationMemberSchema,
  type CreateOrganizationInput,
  createOrganizationSchema,
  type OrganizationDTO,
  type OrganizationMemberDTO,
  type RemoveOrganizationMemberInput,
  removeOrganizationMemberSchema,
  type RevokeOrganizationInvitationInput,
  revokeOrganizationInvitationSchema,
  type UpdateOrganizationInput,
  type UpdateOrganizationMemberRoleInput,
  updateOrganizationMemberRoleSchema,
  updateOrganizationSchema,
} from "@/lib/schemas/organizations";
import {
  mapOrganizationMemberRowToDTO,
  mapOrganizationRowToDTO,
} from "@/lib/services/organizations";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** Byte-identical to the message returned by `add_organization_member_by_email` in every case. */
const UNIFORM_INVITE_MESSAGE =
  "Invitation recorded. It becomes available once the recipient signs in with this confirmed email address.";

interface PostgrestErrorShape {
  code?: string;
  message?: string;
}

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const flattened = error.flatten().fieldErrors;
  const result: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(flattened)) {
    if (Array.isArray(messages) && messages.length > 0) {
      result[key] = messages;
    }
  }
  return result;
}

function safeRevalidateLayout(path: string): void {
  try {
    revalidatePath(path, "layout");
  } catch {
    // Safe no-op when invoked outside Next.js request context (e.g., isolated Vitest runs)
  }
}

function mapPgPermissionFailure(
  pgError: PostgrestErrorShape | null,
  defaultMessage: string,
): { error: string; code: string } {
  const rawMessage = pgError?.message?.toLowerCase() ?? "";
  if (rawMessage.includes("sandbox")) {
    return {
      error: "Sandbox workspaces are read-only and cannot be modified.",
      code: "SANDBOX_LOCKED",
    };
  }
  if (rawMessage.includes("last active owner")) {
    return {
      error:
        "Every workspace must retain at least one active owner.",
      code: "LAST_OWNER_PROTECTED",
    };
  }
  if (pgError?.code === "42501") {
    return {
      error: defaultMessage,
      code: "FORBIDDEN",
    };
  }
  return {
    error: defaultMessage,
    code: "OPERATION_FAILED",
  };
}

export async function createOrganizationAction(
  input: CreateOrganizationInput,
): Promise<ActionResult<{ organization: OrganizationDTO; redirectTo: string }>> {
  const parsed = createOrganizationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Please review the highlighted workspace details.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to create an institutional workspace.",
      code: "UNAUTHENTICATED",
    };
  }

  const { data, error } = await supabase.rpc("create_organization_with_owner", {
    p_name: parsed.data.name,
    p_slug: parsed.data.slug,
    p_base_currency: parsed.data.baseCurrency,
    p_display_name: parsed.data.displayName ?? null,
  });

  if (error || !data) {
    if (error?.code === "23505") {
      return {
        success: false,
        error: "A workspace with this URL slug already exists.",
        code: "SLUG_TAKEN",
        fieldErrors: {
          slug: ["This workspace URL slug is already in use."],
        },
      };
    }

    const mapped = mapPgPermissionFailure(
      error,
      "Unable to create workspace with the current account permissions.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    return {
      success: false,
      error: "Unable to create workspace.",
      code: "OPERATION_FAILED",
    };
  }

  const organization = mapOrganizationRowToDTO(row);
  safeRevalidateLayout("/app");

  return {
    success: true,
    data: {
      organization,
      redirectTo: `/app/${organization.slug}`,
    },
  };
}

export async function updateOrganizationAction(
  input: UpdateOrganizationInput,
): Promise<ActionResult<{ organization: OrganizationDTO }>> {
  const parsed = updateOrganizationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Please review the highlighted workspace settings.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to update workspace settings.",
      code: "UNAUTHENTICATED",
    };
  }

  const { data, error } = await supabase
    .from("organizations")
    .update({
      name: parsed.data.name,
      base_currency: parsed.data.baseCurrency,
    })
    .eq("id", parsed.data.organizationId)
    .select(
      "id, name, slug, base_currency, is_sandbox, created_by, created_at, updated_at",
    )
    .maybeSingle();

  if (error) {
    const mapped = mapPgPermissionFailure(
      error,
      "You do not have permission to update this workspace.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  if (!data) {
    return {
      success: false,
      error: "You do not have permission to update this workspace.",
      code: "FORBIDDEN",
    };
  }

  const organization = mapOrganizationRowToDTO(data);
  safeRevalidateLayout("/app");
  safeRevalidateLayout(`/app/${organization.slug}`);

  return {
    success: true,
    data: { organization },
  };
}

export async function addOrganizationMemberAction(
  input: AddOrganizationMemberInput,
): Promise<ActionResult<{ message: string }>> {
  const parsed = addOrganizationMemberSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Please provide a valid institutional email address and role.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to invite workspace members.",
      code: "UNAUTHENTICATED",
    };
  }

  const { error } = await supabase.rpc("add_organization_member_by_email", {
    p_organization_id: parsed.data.organizationId,
    p_email: parsed.data.email,
    p_role: parsed.data.role,
  });

  if (error) {
    const mapped = mapPgPermissionFailure(
      error,
      "You do not have permission to invite members with the selected role.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  safeRevalidateLayout("/app");

  return {
    success: true,
    data: {
      message: UNIFORM_INVITE_MESSAGE,
    },
  };
}

export async function acceptOrganizationInviteAction(
  input: AcceptOrganizationInviteInput,
): Promise<ActionResult<{ member: OrganizationMemberDTO; redirectTo: string }>> {
  const parsed = acceptOrganizationInviteSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Invalid workspace invitation identifier.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to accept a workspace invitation.",
      code: "UNAUTHENTICATED",
    };
  }

  const { data, error } = await supabase.rpc("accept_organization_invite", {
    p_organization_id: parsed.data.organizationId,
  });

  if (error || !data) {
    if (error?.code === "P0002") {
      return {
        success: false,
        error: "No pending workspace invitation was found.",
        code: "INVITE_NOT_FOUND",
      };
    }

    const mapped = mapPgPermissionFailure(
      error,
      "Unable to accept this workspace invitation.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  const rawMember = Array.isArray(data) ? data[0] : data;
  const member = rawMember ? mapOrganizationMemberRowToDTO(rawMember) : null;

  if (!member) {
    return {
      success: false,
      error: "Unable to activate workspace membership.",
      code: "OPERATION_FAILED",
    };
  }

  let redirectTo = "/app";
  const { data: orgData } = await supabase
    .from("organizations")
    .select("slug")
    .eq("id", parsed.data.organizationId)
    .maybeSingle();

  if (orgData && typeof orgData.slug === "string" && orgData.slug.length > 0) {
    redirectTo = `/app/${orgData.slug}`;
  }

  safeRevalidateLayout("/app");

  return {
    success: true,
    data: {
      member,
      redirectTo,
    },
  };
}

export async function revokeOrganizationInvitationAction(
  input: RevokeOrganizationInvitationInput,
): Promise<ActionResult<{ revokedInvitationId: string }>> {
  const parsed = revokeOrganizationInvitationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Invalid invitation revocation request.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to manage workspace invitations.",
      code: "UNAUTHENTICATED",
    };
  }

  const { error } = await supabase.rpc("revoke_organization_invitation", {
    p_organization_id: parsed.data.organizationId,
    p_invitation_id: parsed.data.invitationId,
  });

  if (error) {
    if (error.code === "P0002") {
      return {
        success: false,
        error: "This invitation no longer exists.",
        code: "INVITE_NOT_FOUND",
      };
    }

    const mapped = mapPgPermissionFailure(
      error,
      "You do not have permission to revoke this invitation.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  safeRevalidateLayout("/app");

  return {
    success: true,
    data: { revokedInvitationId: parsed.data.invitationId },
  };
}

export async function updateOrganizationMemberRoleAction(
  input: UpdateOrganizationMemberRoleInput,
): Promise<ActionResult<{ member: OrganizationMemberDTO }>> {
  const parsed = updateOrganizationMemberRoleSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Invalid member role update request.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to manage workspace roles.",
      code: "UNAUTHENTICATED",
    };
  }

  const { data, error } = await supabase
    .from("organization_members")
    .update({ role: parsed.data.role })
    .eq("id", parsed.data.memberId)
    .eq("organization_id", parsed.data.organizationId)
    .select(
      "id, organization_id, user_id, email, display_name, role, status, invited_by, created_at, updated_at",
    )
    .maybeSingle();

  if (error) {
    const mapped = mapPgPermissionFailure(
      error,
      "You do not have permission to update this member's role.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  const member = data ? mapOrganizationMemberRowToDTO(data) : null;
  if (!member) {
    return {
      success: false,
      error: "You do not have permission to update this member's role.",
      code: "FORBIDDEN",
    };
  }

  safeRevalidateLayout("/app");

  return {
    success: true,
    data: { member },
  };
}

export async function removeOrganizationMemberAction(
  input: RemoveOrganizationMemberInput,
): Promise<ActionResult<{ removedMemberId: string }>> {
  const parsed = removeOrganizationMemberSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Invalid member removal request.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  if (!getPublicEnvStatus().configured) {
    return {
      success: false,
      error: "Workspace service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return {
      success: false,
      error: "Please sign in to remove workspace members.",
      code: "UNAUTHENTICATED",
    };
  }

  const { data, error } = await supabase
    .from("organization_members")
    .delete()
    .eq("id", parsed.data.memberId)
    .eq("organization_id", parsed.data.organizationId)
    .select("id")
    .maybeSingle();

  if (error) {
    const mapped = mapPgPermissionFailure(
      error,
      "You do not have permission to remove this workspace member.",
    );
    return {
      success: false,
      error: mapped.error,
      code: mapped.code,
    };
  }

  if (!data || typeof data.id !== "string") {
    return {
      success: false,
      error: "Member not found or you do not have permission to remove them.",
      code: "FORBIDDEN",
    };
  }

  safeRevalidateLayout("/app");

  return {
    success: true,
    data: {
      removedMemberId: data.id,
    },
  };
}
