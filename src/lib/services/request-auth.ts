import "server-only";

import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cache } from "react";
import { getPublicEnvStatus } from "@/lib/schemas/env";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** Cookie-bound Supabase client plus the user GoTrue verified for THIS request. */
export interface VerifiedRequestAuth {
  supabase: SupabaseClient;
  user: User;
}

async function loadVerifiedRequestAuth(): Promise<VerifiedRequestAuth | null> {
  if (!getPublicEnvStatus().configured) {
    return null;
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return null;
  }

  return { supabase, user: data.user };
}

/**
 * The ONLY place the service layer calls `supabase.auth.getUser()` (one GoTrue round trip).
 *
 * Wrapped in `React.cache()`, so every service reader in a single server render/request shares
 * one verified user and one cookie-bound client. The user is always the one GoTrue verified from
 * the request cookies, never a client-supplied id, and the returned client is still the
 * user-scoped one, so PostgreSQL RLS remains the authority for every read.
 *
 * Note: `React.cache` is a passthrough outside a React server render (e.g. in Vitest), so unit
 * tests verify that all readers route through this helper rather than counting deduplicated calls.
 */
export const getVerifiedRequestAuth: () => Promise<VerifiedRequestAuth | null> =
  cache(loadVerifiedRequestAuth);
