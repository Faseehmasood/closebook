import fs from "node:fs";
import path from "node:path";
import { PGlite, type Results } from "@electric-sql/pglite";

export const SEED_USERS = {
  elena: {
    id: "11111111-1111-4111-8111-111111111101",
    email: "elena.vance@redwoodcrest.example",
  },
  marcus: {
    id: "11111111-1111-4111-8111-111111111102",
    email: "marcus.thorne@redwoodcrest.example",
  },
  priya: {
    id: "11111111-1111-4111-8111-111111111103",
    email: "priya.nair@solsticemunicipal.example",
  },
  claire: {
    id: "11111111-1111-4111-8111-111111111104",
    email: "claire.beaumont@borealisendowment.example",
  },
  henrik: {
    id: "11111111-1111-4111-8111-111111111105",
    email: "henrik.lindqvist@kestrelheritage.example",
  },
  nadia: {
    id: "11111111-1111-4111-8111-111111111106",
    email: "nadia.okafor@meridianpension.example",
  },
} as const;

export const SEED_ORGS = {
  redwoodSandbox: {
    id: "22222222-2222-4222-8222-222222222201",
    slug: "redwood-crest-capital",
  },
  solstice: {
    id: "22222222-2222-4222-8222-222222222202",
    slug: "solstice-municipal-partners",
  },
  kestrel: {
    id: "22222222-2222-4222-8222-222222222203",
    slug: "kestrel-heritage-office",
  },
} as const;

const SUPABASE_AUTH_BOOTSTRAP_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- Emulate Supabase default privileges: every object later created in public schema by this role is
-- automatically granted to anon/authenticated/service_role, so a forgotten REVOKE in a migration
-- shows up as a failing privilege test instead of being hidden by PGlite's stricter defaults.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS auth.users (
  instance_id UUID DEFAULT '00000000-0000-0000-0000-000000000000',
  id UUID PRIMARY KEY,
  aud VARCHAR(255) DEFAULT 'authenticated',
  role VARCHAR(255) DEFAULT 'authenticated',
  email VARCHAR(255) UNIQUE,
  encrypted_password VARCHAR(255) DEFAULT '',
  email_confirmed_at TIMESTAMPTZ,
  raw_app_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  raw_user_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmation_token VARCHAR(255) DEFAULT '',
  email_change VARCHAR(255) DEFAULT '',
  email_change_token_new VARCHAR(255) DEFAULT '',
  recovery_token VARCHAR(255) DEFAULT '',
  -- Real Supabase auth.users columns consulted by invitation eligibility checks (nullable in stub).
  deleted_at TIMESTAMPTZ,
  is_anonymous BOOLEAN DEFAULT false,
  is_sso_user BOOLEAN DEFAULT false,
  banned_until TIMESTAMPTZ
);

REVOKE ALL ON TABLE auth.users FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid;
$$;

GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION auth.role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
    current_user::text
  );
$$;

GRANT EXECUTE ON FUNCTION auth.role() TO PUBLIC, anon, authenticated, service_role;
`;

/**
 * Minimal stub of Supabase Storage's `storage` schema, created BEFORE the migrations load.
 * Mirrors the parts the VDR migration and tests touch: `buckets`, `objects` (with Storage's
 * metadata JSON shape), RLS ENABLED on both by the platform (here: by the harness, never by a
 * migration), and broad table grants to the API roles like Supabase's. Policies decide access.
 */
const SUPABASE_STORAGE_STUB_SQL = `
CREATE SCHEMA IF NOT EXISTS storage;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS storage.buckets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner UUID,
  public BOOLEAN DEFAULT false,
  file_size_limit BIGINT,
  allowed_mime_types TEXT[],
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id TEXT REFERENCES storage.buckets (id),
  name TEXT,
  owner UUID,
  owner_id TEXT,
  -- Shape: {eTag, size, mimetype, cacheControl, lastModified, contentLength, httpStatusCode}
  metadata JSONB,
  version TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  last_accessed_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT objects_bucket_id_name_unique UNIQUE (bucket_id, name)
);

ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

GRANT ALL ON storage.buckets, storage.objects TO anon, authenticated, service_role;
`;

export interface PGliteSupabaseHarness {
  db: PGlite;
  queryAsUser: <TRow = Record<string, unknown>>(
    userId: string,
    sql: string,
    params?: unknown[],
  ) => Promise<Results<TRow>>;
  queryAsAnon: <TRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<Results<TRow>>;
  queryAsAdmin: <TRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<Results<TRow>>;
  /** `service_role` session with NO user (`auth.uid()` is NULL), like an Edge Function admin client. */
  queryAsServiceRole: <TRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ) => Promise<Results<TRow>>;
  close: () => Promise<void>;
}

const MIGRATION_FILE_PATTERN = /^\d{14}_[a-z0-9_]+\.sql$/;

/**
 * Every `*.sql` migration in apply (timestamp) order. A badly named file throws instead of
 * being silently skipped, so a migration can never go untested.
 */
export function listMigrationFiles(
  migrationsDir: string = path.join(process.cwd(), "supabase/migrations"),
): string[] {
  const names = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.toLowerCase().endsWith(".sql"))
    .sort();

  for (const name of names) {
    if (!MIGRATION_FILE_PATTERN.test(name)) {
      throw new Error(
        `Invalid migration filename "${name}": expected <14-digit timestamp>_<lower_snake_case>.sql`,
      );
    }
  }

  return names.map((name) => path.join(migrationsDir, name));
}

export async function createPGliteSupabaseHarness(): Promise<PGliteSupabaseHarness> {
  const db = new PGlite();
  const seedPath = path.join(process.cwd(), "supabase/seed.sql");
  const seedSql = fs.readFileSync(seedPath, "utf8");

  const version = await db.query<{ server_version_num: string }>("SHOW server_version_num");
  if (Number(version.rows[0]?.server_version_num) < 150000) {
    throw new Error("The RLS harness requires PostgreSQL 15 or newer.");
  }

  await db.exec(SUPABASE_AUTH_BOOTSTRAP_SQL);
  await db.exec(SUPABASE_STORAGE_STUB_SQL);
  for (const migrationPath of listMigrationFiles()) {
    await db.exec(fs.readFileSync(migrationPath, "utf8"));
  }
  await db.exec(seedSql);

  return {
    db,
    async queryAsUser<TRow = Record<string, unknown>>(
      userId: string,
      sql: string,
      params: unknown[] = [],
    ): Promise<Results<TRow>> {
      return db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE authenticated;");
        await tx.query(
          "SELECT set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true);",
          [
            userId,
            JSON.stringify({ sub: userId, role: "authenticated", aud: "authenticated" }),
          ],
        );
        return tx.query<TRow>(sql, params);
      });
    },
    async queryAsAnon<TRow = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<Results<TRow>> {
      return db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE anon;");
        await tx.exec(
          "SELECT set_config('request.jwt.claim.role', 'anon', true), set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '{\"role\":\"anon\"}', true);",
        );
        return tx.query<TRow>(sql, params);
      });
    },
    async queryAsAdmin<TRow = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<Results<TRow>> {
      return db.transaction(async (tx) => {
        await tx.exec("RESET ROLE;");
        await tx.exec(
          "SELECT set_config('request.jwt.claim.role', 'postgres', true), set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);",
        );
        return tx.query<TRow>(sql, params);
      });
    },
    async queryAsServiceRole<TRow = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<Results<TRow>> {
      return db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE service_role;");
        await tx.exec(
          "SELECT set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true);",
        );
        return tx.query<TRow>(sql, params);
      });
    },
    async close(): Promise<void> {
      await db.close();
    },
  };
}

export async function expectPostgresErrorCode(
  operation: Promise<unknown>,
  expectedCode: string,
): Promise<void> {
  let caughtError: unknown = null;
  try {
    await operation;
  } catch (err) {
    caughtError = err;
  }

  if (!caughtError || typeof caughtError !== "object") {
    throw new Error(
      `Expected PostgreSQL error with code "${expectedCode}", but query succeeded without throwing.`,
    );
  }

  const actualCode = (caughtError as { code?: unknown }).code;
  if (actualCode !== expectedCode) {
    const actualMessage = (caughtError as { message?: unknown }).message;
    throw new Error(
      `Expected PostgreSQL error code "${expectedCode}", but received code "${String(actualCode)}" (${String(actualMessage)}).`,
    );
  }
}

/** Fictitious non-sandbox organization used by RBAC tests (the seeded orgs are sandbox/single-owner). */
export const COBALT_ORG = {
  id: "22222222-2222-4222-8222-222222222204",
  slug: "cobalt-ridge-partners",
} as const;

/**
 * Seeds a NON-sandbox "Cobalt Ridge Partners" workspace:
 * Priya (owner), Marcus (admin), Henrik (deal_lead), Claire (external_lp).
 * The sandbox demo user (Elena) is deliberately NOT a member.
 */
export async function seedCobaltRidgeOrg(
  harness: PGliteSupabaseHarness,
): Promise<void> {
  await harness.queryAsAdmin(
    `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
     VALUES ($1, 'Cobalt Ridge Partners', $2, 'USD', false, $3)`,
    [COBALT_ORG.id, COBALT_ORG.slug, SEED_USERS.priya.id],
  );
  await harness.queryAsAdmin(
    `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
     VALUES
       ($1, $2, $6, 'owner', 'active', 'Priya Nair', $2),
       ($1, $3, $7, 'admin', 'active', 'Marcus Thorne', $2),
       ($1, $4, $8, 'deal_lead', 'active', 'Henrik Lindqvist', $2),
       ($1, $5, $9, 'external_lp', 'active', 'Claire Beaumont', $2)`,
    [
      COBALT_ORG.id,
      SEED_USERS.priya.id,
      SEED_USERS.marcus.id,
      SEED_USERS.henrik.id,
      SEED_USERS.claire.id,
      SEED_USERS.priya.email,
      SEED_USERS.marcus.email,
      SEED_USERS.henrik.email,
      SEED_USERS.claire.email,
    ],
  );
}

/** Resolves true when the statement was blocked (42501 error or zero affected/returned rows). */
export async function isBlocked(operation: Promise<Results<unknown>>): Promise<boolean> {
  try {
    const result = await operation;
    return result.rows.length === 0 && (result.affectedRows ?? 0) === 0;
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    return code === "42501";
  }
}

export interface SyntheticAuthUserOptions {
  id: string;
  email: string;
  /** Defaults to a confirmed account (`email_confirmed_at = now()`). */
  confirmed?: boolean;
  deleted?: boolean;
  anonymous?: boolean;
  sso?: boolean;
  banned?: boolean;
  fullName?: string;
  sandboxDemo?: boolean;
}

/** Inserts a fictitious `auth.users` row (admin context) with explicit eligibility flags. */
export async function createSyntheticAuthUser(
  harness: PGliteSupabaseHarness,
  options: SyntheticAuthUserOptions,
): Promise<void> {
  const confirmed = options.confirmed ?? true;
  await harness.queryAsAdmin(
    `INSERT INTO auth.users (
       id, email, email_confirmed_at, deleted_at, is_anonymous, is_sso_user, banned_until,
       raw_app_meta_data, raw_user_meta_data
     ) VALUES (
       $1, $2,
       CASE WHEN $3::boolean THEN now() ELSE NULL END,
       CASE WHEN $4::boolean THEN now() ELSE NULL END,
       $5::boolean,
       $6::boolean,
       CASE WHEN $7::boolean THEN now() + interval '1 day' ELSE NULL END,
       $8::jsonb,
       $9::jsonb
     )`,
    [
      options.id,
      options.email,
      confirmed,
      options.deleted ?? false,
      options.anonymous ?? false,
      options.sso ?? false,
      options.banned ?? false,
      JSON.stringify(options.sandboxDemo ? { is_sandbox_demo: true } : {}),
      JSON.stringify({
        full_name: options.fullName ?? "Synthetic Invitee",
        is_sandbox_demo: false,
      }),
    ],
  );
}
