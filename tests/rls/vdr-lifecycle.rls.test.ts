import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
} from "./helpers/pglite-supabase-harness";
import { ORG_A, RANDOM_ID, seedPipelineWorld, USERS, type PipelineWorld } from "./helpers/pipeline-fixtures";
import { expireVersion, MB, pgError, publishDocument, putObject, vdr } from "./helpers/vdr-fixtures";

/**
 * Cycle 5 VDR lifecycle: upload finalize (success and every failure), replacements, discard
 * eligibility and ordering, the service-role writers, append-only logs and audit hygiene.
 * All entities fictitious (Cobalt Ridge Partners, QA Test Fund I, Beacon Endowment).
 */
const msg = (prefix: string): { message: unknown } => ({ message: expect.stringMatching(new RegExp(`^${prefix}:`)) });

describe("Cycle 5 VDR: upload, replacement, discard and access-log lifecycle", () => {
  let h: PGliteSupabaseHarness;
  let w: PipelineWorld;

  beforeAll(async () => {
    h = await createPGliteSupabaseHarness();
    w = await seedPipelineWorld(h);
    const claire = await h.queryAsAdmin<{ id: string }>(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [ORG_A, USERS.externalLp],
    );
    await vdr.link(h, USERS.owner, claire.rows[0]!.id, w.lp.beacon);
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  it("begin_vdr_upload: server path, sanitized filename, 1 hour window, draft document hidden", async () => {
    const begun = await vdr.begin(h, USERS.owner, w.fundId, {
      title: "  Pitch Deck  ",
      filename: "C:\\Users\\someone\\Desktop\\pitch\u0007deck.pdf",
      size: 5 * MB,
    });
    expect(begun.upload.bucket).toBe("vdr-documents");
    expect(begun.upload.storage_path).toBe(
      `org/${ORG_A}/doc/${begun.document.id}/v/${begun.version.id}.pdf`,
    );
    expect(begun.document).toMatchObject({ title: "Pitch Deck", current_version_id: null, internal_only: false });
    expect(begun.version).toMatchObject({ version_number: 1, status: "pending", uploaded_by: USERS.owner });
    const v = await h.queryAsAdmin<{ original_filename: string; minutes: number }>(
      `SELECT original_filename, round(extract(epoch FROM upload_expires_at - created_at) / 60)::int AS minutes
       FROM public.vdr_document_versions WHERE id = $1`,
      [begun.version.id],
    );
    expect(v.rows[0]).toEqual({ original_filename: "pitchdeck.pdf", minutes: 60 });
    expect(JSON.stringify(begun)).not.toContain("Desktop");

    // Validation: oversize, empty and blank inputs.
    for (const options of [{ size: 26_214_401 }, { size: 0 }, { title: "   " }, { filename: "///" }]) {
      expect(await pgError(vdr.begin(h, USERS.owner, w.fundId, options))).toMatchObject({ code: "22023" });
    }
    // Archived fund and a folder from another fund are refused.
    expect(await pgError(vdr.begin(h, USERS.owner, w.archivedFundId))).toMatchObject(msg("ARCHIVED_RECORD"));
    const otherFolder = await h.queryAsUser<{ r: { folder: { id: string } } }>(
      USERS.owner,
      "SELECT public.create_vdr_folder($1::uuid, $2::uuid, 'Legal') AS r",
      [ORG_A, w.fund2Id],
    );
    expect(await pgError(vdr.begin(h, USERS.owner, w.fundId, { folder: otherFolder.rows[0]!.r.folder.id }))).toMatchObject({
      code: "P0002",
    });
  });

  it("finalize success: version available with Storage size, document points at it", async () => {
    const begun = await vdr.begin(h, USERS.owner, w.fundId, { title: "Pitch Deck" });
    await putObject(h, begun.upload.storage_path, { size: 1_234_567 });
    const done = await vdr.finalize(h, USERS.owner, begun.version.id);
    expect(done).toMatchObject({ outcome: "available", failure_reason: null });
    expect(done.version).toMatchObject({ status: "available", size_bytes: 1_234_567 });
    expect(done.document.current_version_id).toBe(begun.version.id);
    // Finalize again: no longer pending.
    expect(await pgError(vdr.finalize(h, USERS.owner, begun.version.id))).toMatchObject(msg("INVALID_STATE"));
  });

  it("finalize failures: missing, too large, empty, wrong mime, bad metadata, expired; failed first upload stays hidden", async () => {
    const cases: { reason: string; prepare: (path: string, version: string) => Promise<void> }[] = [
      { reason: "object_missing", prepare: async () => undefined },
      { reason: "too_large", prepare: (p) => putObject(h, p, { size: 26_214_401 }) },
      { reason: "empty", prepare: (p) => putObject(h, p, { size: 0 }) },
      { reason: "wrong_mime", prepare: (p) => putObject(h, p, { mimetype: "text/html" }) },
      { reason: "invalid_metadata", prepare: (p) => putObject(h, p, { size: "lots" }) },
      {
        reason: "expired",
        prepare: async (p, version) => {
          await putObject(h, p);
          await expireVersion(h, version);
        },
      },
    ];
    for (const c of cases) {
      const begun = await vdr.begin(h, USERS.owner, w.fundId, { title: `Legal Memo ${c.reason}` });
      await c.prepare(begun.upload.storage_path, begun.version.id);
      const done = await vdr.finalize(h, USERS.owner, begun.version.id);
      expect(done, c.reason).toMatchObject({ outcome: "failed", failure_reason: c.reason });
      expect(done.version.status).toBe("failed");
      expect(done.document.current_version_id).toBeNull();
      expect(await pgError(vdr.authorize(h, USERS.owner, begun.document.id))).toMatchObject({ code: "P0002" });
      expect(await pgError(vdr.share(h, USERS.owner, begun.document.id, w.lp.beacon))).toMatchObject(msg("NOT_PUBLISHED"));
    }
  });

  it("finalize authority: deal lead cannot finalize someone else's upload; owner can finalize a deal lead's", async () => {
    const ownerBegin = await vdr.begin(h, USERS.owner, w.fundId, { title: "Owner Upload" });
    await putObject(h, ownerBegin.upload.storage_path);
    expect(await pgError(vdr.finalize(h, USERS.dealLead, ownerBegin.version.id))).toMatchObject(msg("FORBIDDEN"));

    const dlBegin = await vdr.begin(h, USERS.dealLead, w.fundId, { title: "Deal Lead Upload" });
    await putObject(h, dlBegin.upload.storage_path);
    expect((await vdr.finalize(h, USERS.admin, dlBegin.version.id)).outcome).toBe("available");
  });

  it("replacement: failed replacement keeps the current version; a successful one switches it and keeps history", async () => {
    const v1 = await publishDocument(h, w.fundId, { title: "Pitch Deck (replaceable)" });
    const docId = v1.document.id;
    await vdr.share(h, USERS.owner, docId, w.lp.beacon);

    const failing = await vdr.replace(h, USERS.owner, docId, v1.document.row_version);
    expect(failing.version.version_number).toBe(2);
    expect(await pgError(vdr.replace(h, USERS.owner, docId, v1.document.row_version))).toMatchObject(msg("STALE_WRITE"));
    const failed = await vdr.finalize(h, USERS.owner, failing.version.id); // no object uploaded
    expect(failed.outcome).toBe("failed");
    expect(failed.document.current_version_id).toBe(v1.version.id);
    expect((await vdr.authorize(h, USERS.externalLp, docId)).version_id).toBe(v1.version.id);

    const good = await vdr.replace(h, USERS.admin, docId, failing.document.row_version);
    expect(good.version.version_number).toBe(3);
    await putObject(h, good.upload.storage_path);
    const done = await vdr.finalize(h, USERS.admin, good.version.id);
    expect(done.document.current_version_id).toBe(good.version.id);
    expect((await vdr.authorize(h, USERS.externalLp, docId)).version_id).toBe(good.version.id);

    const statuses = await h.queryAsAdmin<{ version_number: number; status: string }>(
      "SELECT version_number, status FROM public.vdr_document_versions WHERE document_id = $1 ORDER BY version_number",
      [docId],
    );
    expect(statuses.rows).toEqual([
      { version_number: 1, status: "available" },
      { version_number: 2, status: "failed" },
      { version_number: 3, status: "available" },
    ]);
  });

  it("discard eligibility: never available or current; deal lead only their own; owner any pending/failed", async () => {
    const published = await publishDocument(h, w.fundId, { title: "Published Deck" });
    expect(await pgError(vdr.authorizeDiscard(h, USERS.owner, published.version.id))).toMatchObject(msg("INVALID_STATE"));

    const ownerFailed = await vdr.begin(h, USERS.owner, w.fundId, { title: "Owner Failed" });
    await vdr.finalize(h, USERS.owner, ownerFailed.version.id); // object missing -> failed
    expect(await pgError(vdr.authorizeDiscard(h, USERS.dealLead, ownerFailed.version.id))).toMatchObject(msg("FORBIDDEN"));
    expect(await pgError(vdr.authorizeDiscard(h, USERS.externalLp, ownerFailed.version.id))).toMatchObject(msg("FORBIDDEN"));
    const auth = await vdr.authorizeDiscard(h, USERS.owner, ownerFailed.version.id);
    expect(auth).toMatchObject({ version_id: ownerFailed.version.id, bucket: "vdr-documents", organization_id: ORG_A });
    expect(auth.storage_path).toBe(ownerFailed.upload.storage_path);
    expect(await pgError(vdr.authorizeDiscard(h, USERS.owner, ownerFailed.version.id))).toMatchObject(msg("INVALID_STATE"));

    const dlPending = await vdr.begin(h, USERS.dealLead, w.fundId, { title: "Deal Lead Pending" });
    expect((await vdr.authorizeDiscard(h, USERS.dealLead, dlPending.version.id)).version_id).toBe(dlPending.version.id);

    const expired = await vdr.begin(h, USERS.owner, w.fundId, { title: "Expired Draft" });
    await expireVersion(h, expired.version.id);
    expect((await vdr.authorizeDiscard(h, USERS.admin, expired.version.id)).version_id).toBe(expired.version.id);
    expect(await pgError(vdr.authorizeDiscard(h, USERS.owner, RANDOM_ID))).toMatchObject({ code: "P0002" });
  });

  it("finalize vs discard ordering: whichever runs first wins; a published version never becomes discarding", async () => {
    const a = await vdr.begin(h, USERS.owner, w.fundId, { title: "Race A" });
    await putObject(h, a.upload.storage_path);
    await vdr.authorizeDiscard(h, USERS.owner, a.version.id);
    expect(await pgError(vdr.finalize(h, USERS.owner, a.version.id))).toMatchObject(msg("INVALID_STATE"));

    const b = await vdr.begin(h, USERS.owner, w.fundId, { title: "Race B" });
    await putObject(h, b.upload.storage_path);
    await vdr.finalize(h, USERS.owner, b.version.id);
    expect(await pgError(vdr.authorizeDiscard(h, USERS.owner, b.version.id))).toMatchObject(msg("INVALID_STATE"));
    const status = await h.queryAsAdmin<{ status: string }>("SELECT status FROM public.vdr_document_versions WHERE id = $1", [
      b.version.id,
    ]);
    expect(status.rows[0]!.status).toBe("available");
  });

  it("finalize_vdr_discard: success discards (and an empty draft document); failure returns to failed for retry", async () => {
    const draft = await vdr.begin(h, USERS.owner, w.fundId, { title: "Abandoned Draft" });
    await vdr.authorizeDiscard(h, USERS.owner, draft.version.id);
    const failed = await vdr.finalizeDiscard(h, draft.version.id, false);
    expect(failed).toMatchObject({ status: "failed", document_discarded: false });
    await vdr.authorizeDiscard(h, USERS.owner, draft.version.id);
    const ok = await vdr.finalizeDiscard(h, draft.version.id, true);
    expect(ok).toMatchObject({ status: "discarded", document_discarded: true });
    expect(await pgError(vdr.finalizeDiscard(h, draft.version.id, true))).toMatchObject(msg("INVALID_STATE"));
    const doc = await h.queryAsAdmin<{ discarded: boolean }>(
      "SELECT discarded_at IS NOT NULL AS discarded FROM public.vdr_documents WHERE id = $1",
      [draft.document.id],
    );
    expect(doc.rows[0]!.discarded).toBe(true);

    // A failed replacement of a published document: the document is NOT discarded.
    const pub = await publishDocument(h, w.fundId, { title: "Kept Deck" });
    const rep = await vdr.replace(h, USERS.owner, pub.document.id, pub.document.row_version);
    await vdr.finalize(h, USERS.owner, rep.version.id);
    await vdr.authorizeDiscard(h, USERS.owner, rep.version.id);
    expect(await vdr.finalizeDiscard(h, rep.version.id, true)).toMatchObject({ status: "discarded", document_discarded: false });
    expect((await vdr.authorize(h, USERS.owner, pub.document.id)).version_id).toBe(pub.version.id);

    // Only from `discarding`.
    expect(await pgError(vdr.finalizeDiscard(h, pub.version.id, true))).toMatchObject(msg("INVALID_STATE"));
    expect(await pgError(vdr.finalizeDiscard(h, RANDOM_ID, true))).toMatchObject({ code: "P0002" });
  });

  it("M1 stale discarding lease: fresh re-authorize is refused; after 2 minutes it is re-issued without an update", async () => {
    const draft = await vdr.begin(h, USERS.dealLead, w.fundId, { title: "Crashed Discard" });
    const first = await vdr.authorizeDiscard(h, USERS.dealLead, draft.version.id);
    // The Edge Function "crashed": finalize_vdr_discard never ran. Immediate retry is refused.
    expect(await pgError(vdr.authorizeDiscard(h, USERS.dealLead, draft.version.id))).toMatchObject(msg("INVALID_STATE"));

    await h.db.transaction(async (tx) => {
      await tx.exec("ALTER TABLE public.vdr_document_versions DISABLE TRIGGER trg_10_guard;");
      await tx.query("UPDATE public.vdr_document_versions SET updated_at = now() - interval '3 minutes' WHERE id = $1", [
        draft.version.id,
      ]);
      await tx.exec("ALTER TABLE public.vdr_document_versions ENABLE TRIGGER trg_10_guard;");
    });
    const before = await h.queryAsAdmin<{ updated_at: string }>(
      "SELECT updated_at::text FROM public.vdr_document_versions WHERE id = $1",
      [draft.version.id],
    );

    // Re-entry still authorizes the caller first (an external LP is refused); the deal-lead
    // own-only rule on re-entry is covered by the next test.
    expect(await pgError(vdr.authorizeDiscard(h, USERS.externalLp, draft.version.id))).toMatchObject(msg("FORBIDDEN"));
    const again = await vdr.authorizeDiscard(h, USERS.dealLead, draft.version.id);
    expect(again).toEqual(first);
    const after = await h.queryAsAdmin<{ status: string; updated_at: string }>(
      "SELECT status, updated_at::text FROM public.vdr_document_versions WHERE id = $1",
      [draft.version.id],
    );
    expect(after.rows[0]).toEqual({ status: "discarding", updated_at: before.rows[0]!.updated_at });

    expect(await vdr.finalizeDiscard(h, draft.version.id, true)).toMatchObject({ status: "discarded" });
  });

  it("M1 re-entry keeps the deal-lead own-only rule for a stale lease started by an owner", async () => {
    const ownerDraft = await vdr.begin(h, USERS.owner, w.fundId, { title: "Owner Crashed Discard" });
    await vdr.authorizeDiscard(h, USERS.owner, ownerDraft.version.id);
    await h.db.transaction(async (tx) => {
      await tx.exec("ALTER TABLE public.vdr_document_versions DISABLE TRIGGER trg_10_guard;");
      await tx.query("UPDATE public.vdr_document_versions SET updated_at = now() - interval '3 minutes' WHERE id = $1", [
        ownerDraft.version.id,
      ]);
      await tx.exec("ALTER TABLE public.vdr_document_versions ENABLE TRIGGER trg_10_guard;");
    });
    expect(await pgError(vdr.authorizeDiscard(h, USERS.dealLead, ownerDraft.version.id))).toMatchObject(msg("FORBIDDEN"));
    expect((await vdr.authorizeDiscard(h, USERS.admin, ownerDraft.version.id)).version_id).toBe(ownerDraft.version.id);
  });

  it("M2 live uploads: only the uploader may discard before expiry; others must wait for the window to close", async () => {
    const live = await vdr.begin(h, USERS.dealLead, w.fundId, { title: "In-flight Upload" });
    expect(await pgError(vdr.authorizeDiscard(h, USERS.owner, live.version.id))).toMatchObject(msg("INVALID_STATE"));
    expect(await pgError(vdr.authorizeDiscard(h, USERS.admin, live.version.id))).toMatchObject(msg("INVALID_STATE"));
    const still = await h.queryAsAdmin<{ status: string }>("SELECT status FROM public.vdr_document_versions WHERE id = $1", [
      live.version.id,
    ]);
    expect(still.rows[0]!.status).toBe("pending");

    await expireVersion(h, live.version.id);
    expect((await vdr.authorizeDiscard(h, USERS.owner, live.version.id)).version_id).toBe(live.version.id);

    // The uploader may cancel their own live upload.
    const own = await vdr.begin(h, USERS.owner, w.fundId, { title: "Own Live Upload" });
    expect((await vdr.authorizeDiscard(h, USERS.owner, own.version.id)).version_id).toBe(own.version.id);
  });

  it("M2 object reappeared: a reported successful removal with the object still present goes to failed, then retries", async () => {
    const draft = await vdr.begin(h, USERS.owner, w.fundId, { title: "Late Landing Upload" });
    await vdr.authorizeDiscard(h, USERS.owner, draft.version.id);
    // The in-flight PUT lands after the Edge Function removed the object.
    await putObject(h, draft.upload.storage_path);
    expect(await vdr.finalizeDiscard(h, draft.version.id, true)).toEqual({
      version_id: draft.version.id,
      status: "failed",
      document_discarded: false,
    });
    const row = await h.queryAsAdmin<{ status: string; failure_reason: string }>(
      "SELECT status, failure_reason FROM public.vdr_document_versions WHERE id = $1",
      [draft.version.id],
    );
    expect(row.rows[0]).toEqual({ status: "failed", failure_reason: "object_reappeared" });

    // Retry: authorize again, the Edge Function removes the object, then finalize succeeds.
    await vdr.authorizeDiscard(h, USERS.owner, draft.version.id);
    await h.queryAsAdmin("DELETE FROM storage.objects WHERE bucket_id = 'vdr-documents' AND name = $1", [
      draft.upload.storage_path,
    ]);
    expect(await vdr.finalizeDiscard(h, draft.version.id, true)).toMatchObject({ status: "discarded", document_discarded: true });
  });

  it("record_vdr_sign_result: exactly one terminal outcome per attempt", async () => {
    const pub = await publishDocument(h, w.fundId, { title: "Signed Deck" });
    await vdr.share(h, USERS.owner, pub.document.id, w.lp.beacon);

    const a1 = await vdr.authorize(h, USERS.externalLp, pub.document.id);
    const signed = await vdr.recordSign(h, a1.attempt_id, "signed", null);
    expect(signed.event).toBe("signed");
    const ttl = await h.queryAsAdmin<{ secs: number }>(
      "SELECT round(extract(epoch FROM expires_at - created_at))::int AS secs FROM public.vdr_access_logs WHERE id = $1",
      [signed.log_id],
    );
    expect(ttl.rows[0]!.secs).toBe(60);
    expect(await pgError(vdr.recordSign(h, a1.attempt_id, "sign_failed", "storage_error"))).toMatchObject(msg("ALREADY_RECORDED"));
    expect(await pgError(vdr.recordSign(h, a1.attempt_id, "signed", null))).toMatchObject(msg("ALREADY_RECORDED"));

    const a2 = await vdr.authorize(h, USERS.externalLp, pub.document.id);
    await vdr.recordSign(h, a2.attempt_id, "sign_failed", "storage_error");
    expect(await pgError(vdr.recordSign(h, a2.attempt_id, "signed", null))).toMatchObject(msg("ALREADY_RECORDED"));

    const rows = await h.queryAsAdmin<{ attempt_id: string; event: string; n: number }>(
      `SELECT attempt_id, event, count(*)::int AS n FROM public.vdr_access_logs
       WHERE attempt_id = ANY($1::uuid[]) GROUP BY attempt_id, event ORDER BY attempt_id, event`,
      [[a1.attempt_id, a2.attempt_id]],
    );
    expect(rows.rows.filter((r) => r.event !== "authorized").map((r) => r.n)).toEqual([1, 1]);
    const copied = await h.queryAsAdmin<{ ok: boolean }>(
      `SELECT bool_and(t.actor_user_id = a.actor_user_id AND t.document_id = a.document_id
         AND t.version_id = a.version_id AND t.lp_institution_id = a.lp_institution_id) AS ok
       FROM public.vdr_access_logs t JOIN public.vdr_access_logs a ON a.id = t.attempt_id
       WHERE t.event <> 'authorized'`,
    );
    expect(copied.rows[0]!.ok).toBe(true);

    // Validation, unknown attempts, and attempts older than 5 minutes.
    expect(await pgError(vdr.recordSign(h, a2.attempt_id, "opened", null))).toMatchObject({ code: "22023" });
    expect(await pgError(vdr.recordSign(h, RANDOM_ID, "signed", null))).toMatchObject({ code: "P0002" });
    const old = await vdr.authorize(h, USERS.owner, pub.document.id);
    expect(await pgError(vdr.recordSign(h, old.attempt_id, "sign_failed", "Has Token=abc"))).toMatchObject({ code: "22023" });
    await h.db.transaction(async (tx) => {
      await tx.exec("ALTER TABLE public.vdr_access_logs DISABLE TRIGGER trg_10_guard;");
      await tx.query("UPDATE public.vdr_access_logs SET created_at = now() - interval '6 minutes' WHERE id = $1", [old.attempt_id]);
      await tx.exec("ALTER TABLE public.vdr_access_logs ENABLE TRIGGER trg_10_guard;");
    });
    expect(await pgError(vdr.recordSign(h, old.attempt_id, "signed", null))).toMatchObject(msg("ATTEMPT_EXPIRED"));

    // A terminal row can never be forged directly, even by the table owner, if it mismatches.
    await expectPostgresErrorCode(
      h.queryAsAdmin(
        `INSERT INTO public.vdr_access_logs (organization_id, attempt_id, event, actor_user_id, document_id, version_id, ttl_seconds, error_code)
         VALUES ($1, $2, 'sign_failed', $3, $4, $5, 60, 'x')`,
        [ORG_A, a2.attempt_id, USERS.admin, pub.document.id, pub.version.id],
      ),
      "P0001",
    );
  });

  it("service-role-only writers: authenticated callers cannot execute them; service_role has EXECUTE only there", async () => {
    const fns = await h.queryAsAdmin<{
      proname: string;
      public_exec: boolean;
      anon_exec: boolean;
      auth_exec: boolean;
      service_exec: boolean;
    }>(
      `SELECT p.proname,
         EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_exec,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname IN ('record_vdr_sign_result', 'finalize_vdr_discard')
       ORDER BY p.proname`,
    );
    expect(fns.rows).toEqual([
      { proname: "finalize_vdr_discard", public_exec: false, anon_exec: false, auth_exec: false, service_exec: true },
      { proname: "record_vdr_sign_result", public_exec: false, anon_exec: false, auth_exec: false, service_exec: true },
    ]);
    await expectPostgresErrorCode(
      h.queryAsUser(USERS.owner, "SELECT public.record_vdr_sign_result($1::uuid, 'signed', NULL)", [RANDOM_ID]),
      "42501",
    );
    await expectPostgresErrorCode(
      h.queryAsUser(USERS.owner, "SELECT public.finalize_vdr_discard($1::uuid, true)", [RANDOM_ID]),
      "42501",
    );
    await expectPostgresErrorCode(h.queryAsAnon("SELECT public.finalize_vdr_discard($1::uuid, true)", [RANDOM_ID]), "42501");
    // service_role cannot call the user RPCs nor touch the tables directly.
    await expectPostgresErrorCode(
      h.queryAsServiceRole("SELECT public.authorize_vdr_access($1::uuid, $2::uuid)", [ORG_A, RANDOM_ID]),
      "42501",
    );
    await expectPostgresErrorCode(h.queryAsServiceRole("SELECT id FROM public.vdr_documents"), "42501");
  });

  it("immutability: access logs append-only; available versions frozen; revocations one-way", async () => {
    const pub = await publishDocument(h, w.fundId, { title: "Frozen Deck" });
    const grant = (await vdr.share(h, USERS.owner, pub.document.id, w.lp.beacon)).permission.id;
    const attempt = await vdr.authorize(h, USERS.owner, pub.document.id);

    expect(await pgError(h.queryAsAdmin("UPDATE public.vdr_access_logs SET ttl_seconds = 120 WHERE id = $1", [attempt.attempt_id]))).toMatchObject(
      { code: "42501", ...msg("IMMUTABLE_ROW") },
    );
    expect(await pgError(h.queryAsAdmin("DELETE FROM public.vdr_access_logs WHERE id = $1", [attempt.attempt_id]))).toMatchObject({
      code: "42501",
    });
    expect(
      await pgError(h.queryAsAdmin("UPDATE public.vdr_document_versions SET status = 'discarding' WHERE id = $1", [pub.version.id])),
    ).toMatchObject(msg("IMMUTABLE_ROW"));
    expect(
      await pgError(
        h.queryAsAdmin("UPDATE public.vdr_document_versions SET storage_path = 'org/x.pdf' WHERE id = $1", [pub.version.id]),
      ),
    ).toMatchObject(msg("IMMUTABLE_COLUMN"));
    expect(await pgError(h.queryAsAdmin("DELETE FROM public.vdr_documents WHERE id = $1", [pub.document.id]))).toMatchObject({
      code: "42501",
    });

    await vdr.revokePermission(h, USERS.owner, grant);
    expect(
      await pgError(h.queryAsAdmin("UPDATE public.vdr_permissions SET revoked_at = NULL, revoked_by = NULL, revoke_reason = NULL WHERE id = $1", [grant])),
    ).toMatchObject(msg("IMMUTABLE_ROW"));
    // The pointer can never target a non-available version.
    const pending = await vdr.replace(h, USERS.owner, pub.document.id, pub.document.row_version);
    expect(
      await pgError(
        h.queryAsAdmin("UPDATE public.vdr_documents SET current_version_id = $1 WHERE id = $2", [pending.version.id, pub.document.id]),
      ),
    ).toMatchObject(msg("IMMUTABLE_ROW"));
  });

  it("audit trail: VDR events are recorded with ids only (no emails, filenames, titles or storage paths)", async () => {
    const rows = await h.queryAsAdmin<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM public.audit_logs WHERE organization_id = $1 AND action LIKE 'vdr.%'",
      [ORG_A],
    );
    const actions = new Set(rows.rows.map((r) => r.action));
    for (const action of [
      "vdr.portal_link_granted",
      "vdr.folder_created",
      "vdr.document_created",
      "vdr.upload_begun",
      "vdr.upload_finalized",
      "vdr.upload_failed",
      "vdr.replacement_begun",
      "vdr.current_version_changed",
      "vdr.document_shared",
      "vdr.share_revoked",
      "vdr.discard_begun",
      "vdr.discard_failed",
      "vdr.discarded",
      "vdr.document_discarded",
    ]) {
      expect(actions, action).toContain(action);
    }
    const text = JSON.stringify(rows.rows.map((r) => r.metadata));
    expect(text).not.toContain("@");
    expect(text).not.toContain(".pdf");
    expect(text).not.toContain("Pitch Deck");
    expect(text).not.toContain("org/");

    const watermarks = await h.queryAsAdmin<{ w: string }>("SELECT watermark::text AS w FROM public.vdr_access_logs");
    expect(watermarks.rows.length).toBeGreaterThan(0);
    for (const row of watermarks.rows) expect(row.w).not.toContain("@");
  });

  it("organization delete cascades through all VDR rows (append-only guards allow only the cascade)", async () => {
    const org = "22222222-2222-4222-8222-222222222299";
    await h.queryAsAdmin(
      `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
       VALUES ($1, 'Alderbrook Capital Partners', 'alderbrook-capital-partners', 'USD', false, $2)`,
      [org, USERS.outsider],
    );
    await h.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES ($1, $2, 'owner', 'active')`,
      [org, USERS.outsider],
    );
    const fund = await h.queryAsAdmin<{ id: string }>(
      `INSERT INTO public.funds (organization_id, name, strategy, currency, target_size_cents, status)
       VALUES ($1, 'QA Test Fund I', 'buyout', 'USD', 10000000000, 'raising') RETURNING id`,
      [org],
    );
    const begun = await vdr.begin(h, USERS.outsider, fund.rows[0]!.id, { org });
    await putObject(h, begun.upload.storage_path);
    await vdr.finalize(h, USERS.outsider, begun.version.id, org);
    const attempt = await vdr.authorize(h, USERS.outsider, begun.document.id, org);
    await vdr.recordSign(h, attempt.attempt_id, "signed", null);

    await h.queryAsAdmin("DELETE FROM public.organizations WHERE id = $1", [org]);
    const left = await h.queryAsAdmin<{ n: number }>(
      `SELECT (SELECT count(*) FROM public.vdr_documents WHERE organization_id = $1)
            + (SELECT count(*) FROM public.vdr_document_versions WHERE organization_id = $1)
            + (SELECT count(*) FROM public.vdr_access_logs WHERE organization_id = $1) AS n`,
      [org],
    );
    expect(Number(left.rows[0]!.n)).toBe(0);
  });
});
