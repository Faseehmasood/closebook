import "server-only";

import { cache } from "react";
import { getSandboxDemoCredentials } from "@/lib/schemas/env.server";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

export interface AuthenticatedUserDTO {
  id: string;
  email: string;
  fullName: string | null;
  isSandboxDemo: boolean;
}

function extractUserFullName(
  metadata: Record<string, unknown> | undefined,
): string | null {
  if (!metadata) {
    return null;
  }

  const candidate =
    typeof metadata["display_name"] === "string"
      ? metadata["display_name"]
      : typeof metadata["full_name"] === "string"
        ? metadata["full_name"]
        : null;

  if (candidate === null) {
    return null;
  }

  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isTruthySandboxFlag(
  metadata: Record<string, unknown> | undefined,
): boolean {
  if (!metadata) {
    return false;
  }

  const raw = metadata["is_sandbox_demo"];
  return (
    raw === true ||
    (typeof raw === "string" && raw.trim().toLowerCase() === "true")
  );
}

async function loadCurrentAuthUser(): Promise<AuthenticatedUserDTO | null> {
  const verified = await getVerifiedRequestAuth();
  const user = verified?.user;
  const userEmail = user?.email;
  if (!user || !userEmail) {
    return null;
  }

  const appMetadata =
    typeof user.app_metadata === "object" &&
    user.app_metadata !== null
      ? (user.app_metadata as Record<string, unknown>)
      : undefined;

  const userMetadata =
    typeof user.user_metadata === "object" &&
    user.user_metadata !== null
      ? (user.user_metadata as Record<string, unknown>)
      : undefined;

  return {
    id: user.id,
    email: userEmail.toLowerCase(),
    fullName: extractUserFullName(userMetadata),
    isSandboxDemo:
      isTruthySandboxFlag(appMetadata) || isTruthySandboxFlag(userMetadata),
  };
}

/** Request-scoped memoisation (React.cache) so layouts/pages in one render share the single `getUser()` in `request-auth.ts`. */
export const getCurrentAuthUser: () => Promise<AuthenticatedUserDTO | null> =
  cache(loadCurrentAuthUser);

export function isSandboxDemoConfigured(): boolean {
  return getSandboxDemoCredentials().configured;
}
