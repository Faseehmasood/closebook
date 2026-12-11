import type { PGliteSupabaseHarness } from "./pglite-supabase-harness";
import { ORG_A, USERS } from "./pipeline-fixtures";

/**
 * Cycle 5 VDR fixtures. Tenant A = Cobalt Ridge Partners (seeded by `seedPipelineWorld`):
 * priya owner, marcus admin, henrik deal_lead, claire external_lp. All entities fictitious
 * (e.g. "Pitch Deck", "Legal Memo", Beacon Endowment, QA Test Fund I).
 */

export const VDR_BUCKET = "vdr-documents";
export const MB = 1024 * 1024;

export interface DocumentJson {
  id: string;
  organization_id: string;
  fund_id: string;
  folder_id: string | null;
  title: string;
  internal_only: boolean;
  current_version_id: string | null;
  archived_at: string | null;
  discarded_at: string | null;
  row_version: number;
}

export interface VersionJson {
  id: string;
  document_id: string;
  version_number: number;
  status: string;
  uploaded_by: string;
  failure_reason: string | null;
  size_bytes: number | null;
}

export interface BeginJson {
  document: DocumentJson;
  version: VersionJson;
  upload: { bucket: string; storage_path: string; upload_expires_at: string };
}

export interface FinalizeJson {
  outcome: "available" | "failed";
  failure_reason: string | null;
  document: DocumentJson;
  version: VersionJson;
}

export interface AuthorizeJson {
  attempt_id: string;
  organization_id: string;
  document_id: string;
  version_id: string;
  bucket: string;
  storage_path: string;
  ttl_seconds: number;
  watermark: Record<string, unknown>;
}

async function one<T>(h: PGliteSupabaseHarness, user: string, sql: string, params: unknown[]): Promise<T> {
  const res = await h.queryAsUser<{ r: T }>(user, `SELECT ${sql} AS r`, params);
  return res.rows[0]!.r;
}

export const vdr = {
  begin: (
    h: PGliteSupabaseHarness,
    user: string,
    fund: string,
    options: {
      org?: string;
      folder?: string | null;
      title?: string;
      internal?: boolean | null;
      filename?: string;
      size?: number;
    } = {},
  ): Promise<BeginJson> =>
    one(h, user, "public.begin_vdr_upload($1::uuid, $2::uuid, $3::uuid, $4::text, $5::boolean, $6::text, $7::bigint)", [
      options.org ?? ORG_A,
      fund,
      options.folder ?? null,
      options.title ?? "Pitch Deck",
      options.internal === undefined ? false : options.internal,
      options.filename ?? "pitch-deck.pdf",
      options.size ?? 2 * MB,
    ]),

  replace: (
    h: PGliteSupabaseHarness,
    user: string,
    document: string,
    rowVersion: number,
    options: { org?: string; filename?: string; size?: number } = {},
  ): Promise<BeginJson> =>
    one(h, user, "public.begin_vdr_replacement($1::uuid, $2::uuid, $3::text, $4::bigint, $5::int)", [
      options.org ?? ORG_A,
      document,
      options.filename ?? "pitch-deck-v2.pdf",
      options.size ?? 3 * MB,
      rowVersion,
    ]),

  finalize: (h: PGliteSupabaseHarness, user: string, version: string, org: string = ORG_A): Promise<FinalizeJson> =>
    one(h, user, "public.finalize_vdr_upload($1::uuid, $2::uuid)", [org, version]),

  share: (h: PGliteSupabaseHarness, user: string, document: string, institution: string, org: string = ORG_A) =>
    one<{ permission: { id: string; revoked_at: string | null } }>(
      h,
      user,
      "public.share_vdr_document($1::uuid, $2::uuid, $3::uuid)",
      [org, document, institution],
    ),

  revokePermission: (h: PGliteSupabaseHarness, user: string, permission: string, org: string = ORG_A) =>
    one<{ permission: { id: string; revoke_reason: string } }>(
      h,
      user,
      "public.revoke_vdr_permission($1::uuid, $2::uuid)",
      [org, permission],
    ),

  setInternal: (
    h: PGliteSupabaseHarness,
    user: string,
    document: string,
    internal: boolean,
    rowVersion: number,
    org: string = ORG_A,
  ) =>
    one<{ document: DocumentJson; revoked_permission_count: number }>(
      h,
      user,
      "public.set_vdr_document_internal_only($1::uuid, $2::uuid, $3::boolean, $4::int)",
      [org, document, internal, rowVersion],
    ),

  archive: (h: PGliteSupabaseHarness, user: string, document: string, org: string = ORG_A) =>
    one<{ document: DocumentJson; revoked_permission_count: number }>(
      h,
      user,
      "public.archive_vdr_document($1::uuid, $2::uuid)",
      [org, document],
    ),

  link: (h: PGliteSupabaseHarness, user: string, membership: string, institution: string, org: string = ORG_A) =>
    one<{ link: { id: string; revoked_at: string | null } }>(
      h,
      user,
      "public.grant_lp_portal_access($1::uuid, $2::uuid, $3::uuid)",
      [org, membership, institution],
    ),

  unlink: (h: PGliteSupabaseHarness, user: string, link: string, org: string = ORG_A) =>
    one<{ link: { id: string; revoke_reason: string } }>(
      h,
      user,
      "public.revoke_lp_portal_access($1::uuid, $2::uuid)",
      [org, link],
    ),

  authorize: (h: PGliteSupabaseHarness, user: string, document: string, org: string = ORG_A): Promise<AuthorizeJson> =>
    one(h, user, "public.authorize_vdr_access($1::uuid, $2::uuid)", [org, document]),

  authorizeDiscard: (h: PGliteSupabaseHarness, user: string, version: string, org: string = ORG_A) =>
    one<{ version_id: string; storage_path: string; bucket: string; organization_id: string }>(
      h,
      user,
      "public.authorize_vdr_discard($1::uuid, $2::uuid)",
      [org, version],
    ),

  lpList: async (h: PGliteSupabaseHarness, user: string, org: string = ORG_A) => {
    const res = await h.queryAsUser<{ document_id: string; title: string; fund_name: string }>(
      user,
      "SELECT * FROM public.list_lp_shared_vdr_documents($1::uuid)",
      [org],
    );
    return res.rows;
  },

  recordSign: async (h: PGliteSupabaseHarness, attempt: string, outcome: string, errorCode: string | null) => {
    const res = await h.queryAsServiceRole<{ r: { log_id: string; event: string; expires_at: string | null } }>(
      "SELECT public.record_vdr_sign_result($1::uuid, $2::text, $3::text) AS r",
      [attempt, outcome, errorCode],
    );
    return res.rows[0]!.r;
  },

  finalizeDiscard: async (h: PGliteSupabaseHarness, version: string, success: boolean) => {
    const res = await h.queryAsServiceRole<{ r: { version_id: string; status: string; document_discarded: boolean } }>(
      "SELECT public.finalize_vdr_discard($1::uuid, $2::boolean) AS r",
      [version, success],
    );
    return res.rows[0]!.r;
  },
};

/** Simulates Storage writing an object row (trusted admin insert, like the Storage API would). */
export async function putObject(
  h: PGliteSupabaseHarness,
  path: string,
  options: { size?: number | string; mimetype?: string; bucket?: string } = {},
): Promise<void> {
  const size = options.size ?? 2 * MB;
  await h.queryAsAdmin(
    `INSERT INTO storage.objects (bucket_id, name, metadata)
     VALUES ($1, $2, jsonb_build_object(
       'eTag', '"fictitious-etag"', 'size', $3::jsonb, 'mimetype', $4::text,
       'cacheControl', 'max-age=0', 'lastModified', '2026-12-10T10:00:00.000Z',
       'contentLength', $3::jsonb, 'httpStatusCode', 200))`,
    [options.bucket ?? VDR_BUCKET, path, JSON.stringify(size), options.mimetype ?? "application/pdf"],
  );
}

/** Owner-published document: begin -> object -> finalize. Returns the finalized result. */
export async function publishDocument(
  h: PGliteSupabaseHarness,
  fund: string,
  options: { title?: string; internal?: boolean; user?: string; folder?: string | null } = {},
): Promise<FinalizeJson> {
  const user = options.user ?? USERS.owner;
  const begun = await vdr.begin(h, user, fund, {
    title: options.title ?? "Pitch Deck",
    internal: options.internal ?? false,
    folder: options.folder ?? null,
  });
  await putObject(h, begun.upload.storage_path);
  return vdr.finalize(h, user, begun.version.id);
}

/** Moves a pending version's upload window into the past (guard trigger disabled for this test-only edit). */
export async function expireVersion(h: PGliteSupabaseHarness, version: string): Promise<void> {
  await h.db.transaction(async (tx) => {
    await tx.exec("ALTER TABLE public.vdr_document_versions DISABLE TRIGGER trg_10_guard;");
    await tx.query(
      `UPDATE public.vdr_document_versions
       SET created_at = now() - interval '2 hours', upload_expires_at = now() - interval '1 hour'
       WHERE id = $1`,
      [version],
    );
    await tx.exec("ALTER TABLE public.vdr_document_versions ENABLE TRIGGER trg_10_guard;");
  });
}

export async function membershipId(h: PGliteSupabaseHarness, org: string, user: string): Promise<string> {
  const res = await h.queryAsAdmin<{ id: string }>(
    "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
    [org, user],
  );
  return res.rows[0]!.id;
}

/** Captures a PostgreSQL error (code + message), failing if the call succeeded. */
export async function pgError(operation: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await operation;
  } catch (err) {
    const e = err as { code?: unknown; message?: unknown };
    return { code: String(e.code), message: String(e.message) };
  }
  throw new Error("expected the call to fail but it succeeded");
}
