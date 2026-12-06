import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { sanitizeInternalRedirectPath } from "@/lib/schemas/auth";
import { getPublicEnvStatus } from "@/lib/schemas/env";

interface PendingCookieMutation {
  name: string;
  value: string;
  options: CookieOptions;
}

function isProtectedWorkspaceRoute(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

function isGuestOnlyAuthRoute(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname.startsWith("/login/") ||
    pathname === "/signup" ||
    pathname.startsWith("/signup/")
  );
}

function createRedirectWithCookies(
  targetUrl: URL,
  cookiesToApply: PendingCookieMutation[],
): NextResponse {
  const redirectResponse = NextResponse.redirect(targetUrl);
  for (const { name, value, options } of cookiesToApply) {
    redirectResponse.cookies.set(name, value, options);
  }
  return redirectResponse;
}

export async function updateSession(
  request: NextRequest,
): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  const envStatus = getPublicEnvStatus();

  if (!envStatus.configured) {
    if (isProtectedWorkspaceRoute(pathname)) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("reason", "env_unconfigured");
      return NextResponse.redirect(loginUrl);
    }

    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({ request });
  let capturedCookiesToSet: PendingCookieMutation[] = [];

  const supabase = createServerClient(
    envStatus.env.NEXT_PUBLIC_SUPABASE_URL,
    envStatus.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: PendingCookieMutation[]) {
          capturedCookiesToSet = cookiesToSet;
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => {
            supabaseResponse.cookies.set(name, value, options);
          });
        },
      },
    },
  );

  let authenticatedUser: User | null = null;

  try {
    // Always call `getUser()` rather than `getSession()` on the server so the
    // JWT is cryptographically re-validated with Supabase Auth.
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user) {
      authenticatedUser = data.user;
    }
  } catch {
    // Treat transient upstream auth failures as unauthenticated so protected
    // `/app/**` routes fail closed while public routes continue rendering cleanly.
    authenticatedUser = null;
  }

  if (isProtectedWorkspaceRoute(pathname) && !authenticatedUser) {
    const intendedTarget = sanitizeInternalRedirectPath(
      `${pathname}${search}`,
      "/app",
    );
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", intendedTarget);
    return createRedirectWithCookies(loginUrl, capturedCookiesToSet);
  }

  if (isGuestOnlyAuthRoute(pathname) && authenticatedUser) {
    const safeNext = sanitizeInternalRedirectPath(
      request.nextUrl.searchParams.get("next"),
      "/app",
    );
    const destinationUrl = new URL(safeNext, request.url);
    return createRedirectWithCookies(destinationUrl, capturedCookiesToSet);
  }

  return supabaseResponse;
}
