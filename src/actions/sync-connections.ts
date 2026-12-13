"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/schemas/common";
import {
  createSyncConnectionResponseSchema,
  type CreateSyncConnectionInput,
  createSyncConnectionSchema,
  type DisableSyncConnectionInput,
  disableSyncConnectionRpcSchema,
  disableSyncConnectionSchema,
  rotateSyncConnectionKeyResponseSchema,
  type RotateSyncConnectionKeyInput,
  rotateSyncConnectionKeySchema,
} from "@/lib/schemas/communications";
import { crmValidationFailure, requireCrmSession } from "@/lib/services/crm-mutations";
import { invokeSyncConnections, mapSyncError, syncFailure } from "@/lib/services/sync-connections";

/**
 * Cycle 6 sync-connection Server Actions. Cookie-bound client ONLY. Zod first. Create and
 * rotate run in the `sync-connections` Edge Function (which holds the encryption key);
 * disable is a direct RPC. The signing secret is returned once, in the success result of
 * create / rotate, and is never logged, cached, put in a URL or included in an error.
 */

function revalidateSync(): void {
  try {
    revalidatePath("/app/[orgSlug]/settings/sync", "page");
  } catch {
    // Safe no-op when invoked outside a Next.js request context (isolated Vitest runs)
  }
}

export async function createSyncConnectionAction(
  input: CreateSyncConnectionInput,
): Promise<ActionResult<{ connectionId: string; keyVersion: number; signingSecret: string }>> {
  const parsed = createSyncConnectionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const result = await invokeSyncConnections(session.auth.supabase, {
    action: "create",
    organizationId: parsed.data.organizationId,
    label: parsed.data.label,
  });
  if (!result.ok) return syncFailure(result.code);

  const body = createSyncConnectionResponseSchema.safeParse(result.data);
  if (!body.success) return syncFailure("OPERATION_FAILED");
  revalidateSync();
  const { connectionId, keyVersion, signingSecret } = body.data;
  return { success: true, data: { connectionId, keyVersion, signingSecret } };
}

export async function rotateSyncConnectionKeyAction(
  input: RotateSyncConnectionKeyInput,
): Promise<
  ActionResult<{
    connectionId: string;
    keyVersion: number;
    signingSecret: string;
    previousKeyExpiresAt: string | null;
  }>
> {
  const parsed = rotateSyncConnectionKeySchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const result = await invokeSyncConnections(session.auth.supabase, {
    action: "rotate",
    organizationId: parsed.data.organizationId,
    connectionId: parsed.data.connectionId,
    expectedKeyVersion: parsed.data.expectedKeyVersion,
    grace: parsed.data.grace,
  });
  if (!result.ok) return syncFailure(result.code);

  const body = rotateSyncConnectionKeyResponseSchema.safeParse(result.data);
  if (!body.success) return syncFailure("OPERATION_FAILED");
  revalidateSync();
  return { success: true, data: body.data };
}

export async function disableSyncConnectionAction(
  input: DisableSyncConnectionInput,
): Promise<ActionResult<{ alreadyDisabled: boolean }>> {
  const parsed = disableSyncConnectionSchema.safeParse(input);
  if (!parsed.success) return crmValidationFailure(parsed.error);
  const session = await requireCrmSession();
  if (!session.ok) return session.failure;

  const { data, error } = await session.auth.supabase.rpc("disable_sync_connection", {
    p_org: parsed.data.organizationId,
    p_connection: parsed.data.connectionId,
  });
  if (error) return syncFailure(mapSyncError(error));

  const body = disableSyncConnectionRpcSchema.safeParse(data);
  if (!body.success) return syncFailure("OPERATION_FAILED");
  revalidateSync();
  return { success: true, data: { alreadyDisabled: body.data.already_disabled } };
}
