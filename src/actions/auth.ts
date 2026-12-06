"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  type SignInInput,
  signInSchema,
  type SignUpInput,
  signUpSchema,
} from "@/lib/schemas/auth";
import type { ActionResult } from "@/lib/schemas/common";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import {
  getRequireEmailConfirmation,
  getSandboxDemoCredentials,
} from "@/lib/schemas/env.server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const CANONICAL_SANDBOX_SLUG = "redwood-crest-capital";

interface SandboxMembershipOrgJoin {
  slug: string;
  is_sandbox?: boolean;
}

interface SandboxMembershipLookupRow {
  organizations: SandboxMembershipOrgJoin | SandboxMembershipOrgJoin[];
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

/**
 * Best-effort session revocation for the fail-closed signup guard.
 * auth-js does NOT throw on API errors (it returns `{ error }` and keeps the local session),
 * so both a returned error and a thrown/rejected call count as a failed global sign-out.
 * On failure we fall back to a local sign-out (clears the cookie session, no network).
 * Never throws and never leaks details.
 */
async function revokeImmediateSession(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
): Promise<void> {
  let globalFailed = false;
  try {
    const { error } = await supabase.auth.signOut({ scope: "global" });
    globalFailed = Boolean(error);
  } catch {
    globalFailed = true;
  }
  if (!globalFailed) {
    return;
  }
  try {
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Nothing more can be done; the generic error is still returned to the caller.
  }
}

export async function signInWithPasswordAction(
  input: SignInInput,
): Promise<ActionResult<{ redirectTo: string }>> {
  const parsed = signInSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Please check your email address and password.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const envStatus = getPublicEnvStatus();
  if (!envStatus.configured) {
    return {
      success: false,
      error: "Authentication service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error || !data.user) {
    return {
      success: false,
      error: "Invalid email address or password.",
      code: "INVALID_CREDENTIALS",
    };
  }

  safeRevalidateLayout("/");

  return {
    success: true,
    data: {
      redirectTo: parsed.data.next,
    },
  };
}

export async function signUpAction(
  input: SignUpInput,
): Promise<
  ActionResult<{ redirectTo: string; requiresEmailConfirmation: boolean }>
> {
  const parsed = signUpSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: "Please review the highlighted registration fields.",
      code: "VALIDATION_ERROR",
      fieldErrors: toFieldErrors(parsed.error),
    };
  }

  const envStatus = getPublicEnvStatus();
  if (!envStatus.configured) {
    return {
      success: false,
      error: "Authentication service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const callbackUrl = new URL(
    "/api/auth/callback",
    envStatus.env.NEXT_PUBLIC_APP_URL,
  );
  callbackUrl.searchParams.set("next", parsed.data.next);

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: callbackUrl.toString(),
      data: {
        full_name: parsed.data.fullName,
        display_name: parsed.data.fullName,
        is_sandbox_demo: false,
      },
    },
  });

  if (error || !data.user) {
    return {
      success: false,
      error:
        "Unable to complete registration. Verify your details or sign in if you already have an account.",
      code: "SIGNUP_FAILED",
    };
  }

  const hasActiveSession = Boolean(data.session);
  if (hasActiveSession && getRequireEmailConfirmation()) {
    // `signUp` handed back a session immediately: Supabase is NOT enforcing email confirmation,
    // so `email_confirmed_at` would not prove inbox ownership (invite acceptance trusts it).
    // Fail closed: revoke the session this call just created (global scope also invalidates the
    // refresh token server-side, not just the cookies) and refuse to log the user in.
    //
    // DEFENCE-IN-DEPTH ONLY. This does NOT protect against someone calling the Supabase Auth
    // API directly with the public anon key; the real control is enabling "Confirm email" on
    // the Supabase Auth project (and `enable_confirmations = true` in supabase/config.toml).
    await revokeImmediateSession(supabase);
    return {
      success: false,
      error:
        "Registration could not be completed because email confirmation is not enabled for this environment. Please contact support.",
      code: "EMAIL_CONFIRMATION_REQUIRED",
    };
  }

  if (hasActiveSession) {
    safeRevalidateLayout("/");
    return {
      success: true,
      data: {
        redirectTo: parsed.data.next,
        requiresEmailConfirmation: false,
      },
    };
  }

  return {
    success: true,
    data: {
      redirectTo: "/login",
      requiresEmailConfirmation: true,
    },
  };
}

export async function signInSandboxAction(): Promise<
  ActionResult<{ redirectTo: string }>
> {
  const envStatus = getPublicEnvStatus();
  if (!envStatus.configured) {
    return {
      success: false,
      error: "Authentication service is not configured in this environment.",
      code: "ENV_UNCONFIGURED",
    };
  }

  const sandbox = getSandboxDemoCredentials();
  if (!sandbox.configured) {
    return {
      success: false,
      error:
        "Interactive sandbox demo credentials are not configured in this environment.",
      code: "SANDBOX_NOT_CONFIGURED",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: sandbox.email,
    password: sandbox.password,
  });

  if (error || !data.user) {
    return {
      success: false,
      error:
        "Unable to launch the sandbox demo session. Verify sandbox seed users and credentials.",
      code: "SANDBOX_AUTH_FAILED",
    };
  }

  let redirectTo = "/app";

  try {
    const { data: membershipRows } = await supabase
      .from("organization_members")
      .select("organizations!inner(slug, is_sandbox)")
      .eq("user_id", data.user.id)
      .eq("status", "active");

    const slugs: { slug: string; isSandbox: boolean }[] = [];
    for (const row of (membershipRows ??
      []) as unknown as SandboxMembershipLookupRow[]) {
      const joined = Array.isArray(row.organizations)
        ? row.organizations[0]
        : row.organizations;
      if (joined && typeof joined.slug === "string" && joined.slug.length > 0) {
        slugs.push({
          slug: joined.slug,
          isSandbox: Boolean(joined.is_sandbox),
        });
      }
    }

    const canonicalMatch = slugs.find(
      (entry) => entry.slug === CANONICAL_SANDBOX_SLUG,
    );
    const firstSandbox = slugs.find((entry) => entry.isSandbox);
    const firstWorkspace = slugs[0];
    const resolvedSlug =
      canonicalMatch?.slug ?? firstSandbox?.slug ?? firstWorkspace?.slug;

    if (resolvedSlug) {
      redirectTo = `/app/${resolvedSlug}`;
    }
  } catch {
    redirectTo = "/app";
  }

  safeRevalidateLayout("/");

  return {
    success: true,
    data: {
      redirectTo,
    },
  };
}

export async function signOutAction(): Promise<
  ActionResult<{ redirectTo: string }>
> {
  const envStatus = getPublicEnvStatus();
  if (!envStatus.configured) {
    return {
      success: true,
      data: { redirectTo: "/login" },
    };
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.auth.signOut({ scope: "local" });

  if (error) {
    return {
      success: false,
      error: "Unable to sign out cleanly. Please try again.",
      code: "SIGNOUT_FAILED",
    };
  }

  safeRevalidateLayout("/");

  return {
    success: true,
    data: {
      redirectTo: "/login",
    },
  };
}
