import { NextResponse, type NextRequest } from "next/server";
import {
  authCallbackQuerySchema,
  sanitizeInternalRedirectPath,
} from "@/lib/schemas/auth";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = request.nextUrl;

  if (!getPublicEnvStatus().configured) {
    const unconfiguredUrl = new URL("/login", request.url);
    unconfiguredUrl.searchParams.set("reason", "env_unconfigured");
    return NextResponse.redirect(unconfiguredUrl);
  }

  const parsed = authCallbackQuerySchema.safeParse({
    code: searchParams.get("code") ?? undefined,
    next: searchParams.get("next") ?? undefined,
    error: searchParams.get("error") ?? undefined,
    error_description: searchParams.get("error_description") ?? undefined,
  });

  if (!parsed.success || parsed.data.error || !parsed.data.code) {
    const failureUrl = new URL("/login", request.url);
    failureUrl.searchParams.set("error", "auth_callback_failed");
    return NextResponse.redirect(failureUrl);
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.auth.exchangeCodeForSession(
    parsed.data.code,
  );

  if (error) {
    const failureUrl = new URL("/login", request.url);
    failureUrl.searchParams.set("error", "auth_callback_failed");
    return NextResponse.redirect(failureUrl);
  }

  const safeDestination = sanitizeInternalRedirectPath(
    parsed.data.next,
    "/app",
  );
  return NextResponse.redirect(new URL(safeDestination, request.url));
}
