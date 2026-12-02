import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getPublicEnvStatus } from "@/lib/schemas/env";

export async function updateSession(
  request: NextRequest,
): Promise<NextResponse> {
  const envStatus = getPublicEnvStatus();
  if (!envStatus.configured) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    envStatus.env.NEXT_PUBLIC_SUPABASE_URL,
    envStatus.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(
          cookiesToSet: {
            name: string;
            value: string;
            options: CookieOptions;
          }[],
        ) {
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

  try {
    // Always call `getUser()` rather than `getSession()` on the server so the
    // JWT is cryptographically re-validated with Supabase Auth.
    // Auth route redirects are intentionally deferred to Cycle 2.
    await supabase.auth.getUser();
  } catch {
    // Gracefully degrade if Supabase Auth is temporarily unreachable so public
    // and unconfigured local previews continue rendering cleanly.
  }

  return supabaseResponse;
}
