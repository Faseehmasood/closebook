import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
} from "./helpers/pglite-supabase-harness";
import {
  insertFund,
  insertLp,
  KESTREL_FUND,
  KESTREL_INSTITUTION,
  KESTREL_ORG,
  ORG_A,
  RANDOM_ID,
  SANDBOX_FUND,
  SANDBOX_ORG,
  seedPipelineWorld,
  USERS,
  type PipelineWorld,
} from "./helpers/pipeline-fixtures";
import {
  expireVersion,
  membershipId,
  pgError,
  publishDocument,
  putObject,
  vdr,
  VDR_BUCKET,
} from "./helpers/vdr-fixtures";
import { groupVdrAccessAttempts, VDR_ACCESS_LOG_COLUMNS } from "@/lib/schemas/vdr";

/**
 * Cycle 5 VDR: role matrix, LP visibility, live access re-checks, tenant isolation, sandbox
 * lock and the single storage INSERT policy. Tenant A = Cobalt Ridge Partners (priya owner,
 * marcus admin, henrik deal_lead, claire external_lp linked to Beacon Endowment).
 */
const LP_ROWAN = "99999999-9999-4999-8999-999999990501"; // linked to Harbor Pension Trust
const LP_IMOGEN = "99999999-9999-4999-8999-999999990502"; // linked to an institution archived later
const LP_TOBIAS = "99999999-9999-4999-8999-999999990503"; // suspended / removed / reinvited

const TABLES = [
  "lp_portal_access",
  "vdr_folders",
  "vdr_documents",
  "vdr_document_versions",
  "vdr_permissions",
  "vdr_access_logs",
] as const;

const NOT_FOUND = { code: "P0002", message: "NOT_FOUND: Record not found or not accessible" };

async function addLpMember(h: PGliteSupabaseHarness, id: string, email: string): Promise<string> {
  await createSyntheticAuthUser(h, { id, email });
  const res = await h.queryAsAdmin<{ id: string }>(
    `INSERT INTO public.organization_members (organization_id, user_id, role, status)
     VALUES ($1, $2, 'external_lp', 'active') RETURNING id`,
    [ORG_A, id],
  );
  return res.rows[0]!.id;
}

describe("Cycle 5 VDR: roles, LP access, live re-checks, isolation and storage", () => {
  let h: PGliteSupabaseHarness;
  let w: PipelineWorld;
  let claireMember = "";
  let pitchDeck = "";
  let legalMemo = "";
  let harborDoc = "";
  let pitchDeckGrant = "";

  beforeAll(async () => {
    h = await createPGliteSupabaseHarness();
    w = await seedPipelineWorld(h);
    claireMember = await membershipId(h, ORG_A, USERS.externalLp);
    await vdr.link(h, USERS.owner, claireMember, w.lp.beacon);

    const rowanMember = await addLpMember(h, LP_ROWAN, "rowan.ellery@harborpension.example");
    await vdr.link(h, USERS.admin, rowanMember, w.lp.harbor);

    await h.queryAsUser(USERS.owner, "SELECT public.create_vdr_folder($1::uuid, $2::uuid, 'Marketing')", [ORG_A, w.fundId]);
    pitchDeck = (await publishDocument(h, w.fundId, { title: "Pitch Deck", internal: false })).document.id;
    legalMemo = (await publishDocument(h, w.fundId, { title: "Legal Memo", internal: true })).document.id;
    harborDoc = (await publishDocument(h, w.fundId, { title: "Side Letter Summary", internal: false })).document.id;
    pitchDeckGrant = (await vdr.share(h, USERS.owner, pitchDeck, w.lp.beacon)).permission.id;
    await vdr.share(h, USERS.owner, harborDoc, w.lp.harbor);
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  it("role matrix: internal team reads every VDR table; external LP, outsiders read nothing; anon is denied", async () => {
    await vdr.authorize(h, USERS.owner, pitchDeck);
    for (const table of TABLES) {
      for (const user of [USERS.owner, USERS.admin, USERS.dealLead]) {
        const rows = await h.queryAsUser(user, `SELECT id FROM public.${table} WHERE organization_id = $1`, [ORG_A]);
        expect(rows.rows.length, `${table} for internal ${user}`).toBeGreaterThan(0);
      }
      for (const user of [USERS.externalLp, LP_ROWAN, USERS.outsider]) {
        const rows = await h.queryAsUser(user, `SELECT id FROM public.${table}`);
        expect(rows.rows, `${table} for ${user}`).toEqual([]);
      }
      await expectPostgresErrorCode(h.queryAsAnon(`SELECT id FROM public.${table}`), "42501");
    }
  });

  it("no direct DML: every write must go through an RPC (no INSERT/UPDATE/DELETE grant)", async () => {
    for (const table of TABLES) {
      await expectPostgresErrorCode(
        h.queryAsUser(USERS.owner, `UPDATE public.${table} SET updated_at = now() WHERE organization_id = $1`, [ORG_A]),
        "42501",
      );
      await expectPostgresErrorCode(
        h.queryAsUser(USERS.owner, `DELETE FROM public.${table} WHERE organization_id = $1`, [ORG_A]),
        "42501",
      );
    }
    await expectPostgresErrorCode(
      h.queryAsUser(
        USERS.owner,
        "INSERT INTO public.vdr_permissions (organization_id, document_id, lp_institution_id) VALUES ($1, $2, $3)",
        [ORG_A, legalMemo, w.lp.beacon],
      ),
      "42501",
    );
  });

  it("Beacon LP sees Pitch Deck only: not the internal Legal Memo, not another institution's grant", async () => {
    const list = await vdr.lpList(h, USERS.externalLp);
    expect(list.map((r) => r.title)).toEqual(["Pitch Deck"]);
    expect(Object.keys(list[0]!).sort()).toEqual(
      ["document_id", "finalized_at", "fund_id", "fund_name", "size_bytes", "title", "version_number"].sort(),
    );
    expect(list[0]!.fund_name).toBe("QA Test Fund I");

    const ok = await vdr.authorize(h, USERS.externalLp, pitchDeck);
    expect(ok).toMatchObject({ bucket: VDR_BUCKET, ttl_seconds: 60, organization_id: ORG_A, document_id: pitchDeck });
    expect(ok.storage_path).toMatch(new RegExp(`^org/${ORG_A}/doc/${pitchDeck}/v/[0-9a-f-]{36}\\.pdf$`));
    expect(ok.watermark).toMatchObject({ lp_institution_id: w.lp.beacon, lp_institution_name: "Beacon Endowment" });
    expect(JSON.stringify(ok.watermark)).not.toContain("@");

    const logRow = await h.queryAsAdmin<{ event: string; lp_institution_id: string; id: string; attempt_id: string }>(
      "SELECT event, lp_institution_id, id, attempt_id FROM public.vdr_access_logs WHERE id = $1",
      [ok.attempt_id],
    );
    expect(logRow.rows[0]).toMatchObject({ event: "authorized", lp_institution_id: w.lp.beacon, attempt_id: ok.attempt_id });

    // Uniform NOT_FOUND for internal, foreign-grant and random ids.
    for (const doc of [legalMemo, harborDoc, RANDOM_ID]) {
      expect(await pgError(vdr.authorize(h, USERS.externalLp, doc))).toEqual(NOT_FOUND);
    }
    // Rowan (Harbor) sees only the Harbor document.
    expect((await vdr.lpList(h, LP_ROWAN)).map((r) => r.title)).toEqual(["Side Letter Summary"]);
    expect(await pgError(vdr.authorize(h, LP_ROWAN, pitchDeck))).toEqual(NOT_FOUND);
  });

  it("access history: external LP cannot read even its own attempt rows; internal team can and they group", async () => {
    const ok = await vdr.authorize(h, USERS.externalLp, pitchDeck);
    await vdr.recordSign(h, ok.attempt_id, "signed", null);

    // The LP's own attempt (actor = LP) is still invisible to the LP, by id, attempt or document.
    for (const [where, param] of [
      ["id = $1", ok.attempt_id],
      ["attempt_id = $1", ok.attempt_id],
      ["document_id = $1", pitchDeck],
    ] as const) {
      const rows = await h.queryAsUser(USERS.externalLp, `SELECT id FROM public.vdr_access_logs WHERE ${where}`, [param]);
      expect(rows.rows, where).toEqual([]);
    }

    // The internal team reads both rows; real PostgreSQL output validates and groups as `signed`.
    for (const user of [USERS.owner, USERS.admin, USERS.dealLead]) {
      const res = await h.queryAsUser(
        user,
        `SELECT ${VDR_ACCESS_LOG_COLUMNS.replace("expires_at", "expires_at::text AS expires_at").replace(
          "created_at",
          "created_at::text AS created_at",
        )}
         FROM public.vdr_access_logs WHERE organization_id = $1 AND attempt_id = $2
         ORDER BY created_at DESC, id`,
        [ORG_A, ok.attempt_id],
      );
      expect(res.rows).toHaveLength(2);
      const grouped = groupVdrAccessAttempts(res.rows);
      expect(grouped.malformedRowCount).toBe(0);
      expect(grouped.attempts).toEqual([
        expect.objectContaining({
          attemptId: ok.attempt_id,
          documentId: pitchDeck,
          actorUserId: USERS.externalLp,
          lpInstitutionId: w.lp.beacon,
          outcome: "signed",
          errorCode: null,
        }),
      ]);
      expect(grouped.attempts[0]!.expiresAt).not.toBeNull();
    }
  });

  it("internal roles open internal documents; their access rows carry no institution", async () => {
    for (const user of [USERS.owner, USERS.admin, USERS.dealLead]) {
      const ok = await vdr.authorize(h, user, legalMemo);
      expect(ok.document_id).toBe(legalMemo);
      expect(ok.watermark).not.toHaveProperty("lp_institution_id");
    }
    // The internal team never uses the LP list.
    expect(await vdr.lpList(h, USERS.owner)).toEqual([]);
  });

  it("deal lead: upload is forced internal; cannot share, replace, change visibility, archive, manage folders or links", async () => {
    const begun = await vdr.begin(h, USERS.dealLead, w.fundId, { title: "Deal Lead Notes", internal: false });
    expect(begun.document.internal_only).toBe(true);
    await putObject(h, begun.upload.storage_path);
    const done = await vdr.finalize(h, USERS.dealLead, begun.version.id);
    expect(done.outcome).toBe("available");
    const doc = done.document;

    const forbidden = { code: "42501", message: expect.stringMatching(/^FORBIDDEN:/) };
    expect(await pgError(vdr.share(h, USERS.dealLead, pitchDeck, w.lp.beacon))).toMatchObject(forbidden);
    expect(await pgError(vdr.replace(h, USERS.dealLead, doc.id, doc.row_version))).toMatchObject(forbidden);
    expect(await pgError(vdr.setInternal(h, USERS.dealLead, doc.id, false, doc.row_version))).toMatchObject(forbidden);
    expect(await pgError(vdr.archive(h, USERS.dealLead, doc.id))).toMatchObject(forbidden);
    expect(await pgError(vdr.revokePermission(h, USERS.dealLead, pitchDeckGrant))).toMatchObject(forbidden);
    expect(await pgError(vdr.link(h, USERS.dealLead, claireMember, w.lp.harbor))).toMatchObject(forbidden);
    expect(
      await pgError(
        h.queryAsUser(USERS.dealLead, "SELECT public.create_vdr_folder($1::uuid, $2::uuid, 'Diligence')", [ORG_A, w.fundId]),
      ),
    ).toMatchObject(forbidden);
    // External LPs cannot use any write RPC either.
    expect(await pgError(vdr.begin(h, USERS.externalLp, w.fundId))).toMatchObject(forbidden);
  });

  it("live re-check: revoking the grant denies access even with a prior authorized row", async () => {
    const doc = (await publishDocument(h, w.fundId, { title: "Quarterly Letter" })).document.id;
    const grant = (await vdr.share(h, USERS.owner, doc, w.lp.beacon)).permission.id;
    await vdr.authorize(h, USERS.externalLp, doc);
    await vdr.revokePermission(h, USERS.owner, grant);
    expect(await pgError(vdr.authorize(h, USERS.externalLp, doc))).toEqual(NOT_FOUND);
    expect((await vdr.lpList(h, USERS.externalLp)).map((r) => r.document_id)).not.toContain(doc);
    expect(await pgError(vdr.revokePermission(h, USERS.owner, grant))).toMatchObject({ message: expect.stringMatching(/^ALREADY_REVOKED:/) });

    // Re-sharing creates a NEW grant row (revocation is one-way).
    const again = (await vdr.share(h, USERS.owner, doc, w.lp.beacon)).permission.id;
    expect(again).not.toBe(grant);
    await vdr.authorize(h, USERS.externalLp, doc);
  });

  it("live re-check: making a document internal revokes grants; making it shareable again restores nothing", async () => {
    const pub = await publishDocument(h, w.fundId, { title: "Track Record" });
    await vdr.share(h, USERS.owner, pub.document.id, w.lp.beacon);
    await vdr.authorize(h, USERS.externalLp, pub.document.id);

    const internal = await vdr.setInternal(h, USERS.owner, pub.document.id, true, pub.document.row_version);
    expect(internal.revoked_permission_count).toBe(1);
    expect(await pgError(vdr.authorize(h, USERS.externalLp, pub.document.id))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.share(h, USERS.owner, pub.document.id, w.lp.beacon))).toMatchObject({
      message: expect.stringMatching(/^INTERNAL_ONLY:/),
    });

    const shareable = await vdr.setInternal(h, USERS.owner, pub.document.id, false, internal.document.row_version);
    expect(shareable.revoked_permission_count).toBe(0);
    expect(await pgError(vdr.authorize(h, USERS.externalLp, pub.document.id))).toEqual(NOT_FOUND);
    const active = await h.queryAsAdmin<{ n: number; reason: string }>(
      `SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS n, max(revoke_reason) AS reason
       FROM public.vdr_permissions WHERE document_id = $1`,
      [pub.document.id],
    );
    expect(active.rows[0]).toEqual({ n: 0, reason: "made_internal" });

    // Stale row version is rejected.
    expect(await pgError(vdr.setInternal(h, USERS.owner, pub.document.id, true, 1))).toMatchObject({
      message: expect.stringMatching(/^STALE_WRITE:/),
    });
  });

  it("live re-check: archiving the document or its fund denies access and revokes grants", async () => {
    const archivedDoc = (await publishDocument(h, w.fundId, { title: "Old Pitch Deck" })).document.id;
    await vdr.share(h, USERS.owner, archivedDoc, w.lp.beacon);
    await vdr.authorize(h, USERS.externalLp, archivedDoc);
    const archived = await vdr.archive(h, USERS.owner, archivedDoc);
    expect(archived.revoked_permission_count).toBe(1);
    expect(await pgError(vdr.authorize(h, USERS.externalLp, archivedDoc))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.authorize(h, USERS.owner, archivedDoc))).toEqual(NOT_FOUND);

    const fund = await insertFund(h, { name: "QA Test Fund VI", status: "raising" });
    const fundDoc = (await publishDocument(h, fund, { title: "Fund VI Deck" })).document.id;
    await vdr.share(h, USERS.owner, fundDoc, w.lp.beacon);
    await vdr.authorize(h, USERS.externalLp, fundDoc);
    await h.queryAsUser(USERS.owner, "UPDATE public.funds SET status = 'archived' WHERE id = $1", [fund]);
    expect(await pgError(vdr.authorize(h, USERS.externalLp, fundDoc))).toEqual(NOT_FOUND);
    const reason = await h.queryAsAdmin<{ revoke_reason: string }>(
      "SELECT revoke_reason FROM public.vdr_permissions WHERE document_id = $1",
      [fundDoc],
    );
    expect(reason.rows).toEqual([{ revoke_reason: "fund_archived" }]);
    // Restoring the fund restores nothing.
    await h.queryAsUser(USERS.owner, "UPDATE public.funds SET status = 'raising' WHERE id = $1", [fund]);
    expect(await pgError(vdr.authorize(h, USERS.externalLp, fundDoc))).toEqual(NOT_FOUND);
  });

  it("live re-check: archiving the institution revokes its links and grants; unarchive restores nothing", async () => {
    const institution = await insertLp(h, { name: "Ashgrove Teachers Fund" });
    const imogen = await addLpMember(h, LP_IMOGEN, "imogen.hale@ashgrove.example");
    await vdr.link(h, USERS.owner, imogen, institution);
    const doc = (await publishDocument(h, w.fundId, { title: "Ashgrove Memo" })).document.id;
    await vdr.share(h, USERS.owner, doc, institution);
    await vdr.authorize(h, LP_IMOGEN, doc);

    await h.queryAsUser(USERS.owner, "UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [institution]);
    expect(await pgError(vdr.authorize(h, LP_IMOGEN, doc))).toEqual(NOT_FOUND);
    const reasons = await h.queryAsAdmin<{ t: string; reason: string }>(
      `SELECT 'link' AS t, revoke_reason AS reason FROM public.lp_portal_access WHERE lp_institution_id = $1
       UNION ALL SELECT 'grant', revoke_reason FROM public.vdr_permissions WHERE lp_institution_id = $1 ORDER BY 1`,
      [institution],
    );
    expect(reasons.rows).toEqual([
      { t: "grant", reason: "institution_archived" },
      { t: "link", reason: "institution_archived" },
    ]);
    await h.queryAsUser(USERS.owner, "UPDATE public.lp_institutions SET archived_at = NULL WHERE id = $1", [institution]);
    expect(await pgError(vdr.authorize(h, LP_IMOGEN, doc))).toEqual(NOT_FOUND);
    // Archived institutions cannot be linked or shared with.
    await h.queryAsUser(USERS.owner, "UPDATE public.lp_institutions SET archived_at = now() WHERE id = $1", [institution]);
    expect(await pgError(vdr.share(h, USERS.owner, doc, institution))).toMatchObject({
      message: expect.stringMatching(/^ARCHIVED_RECORD:/),
    });
  });

  it("live re-check: suspend, reactivate, remove and reinvite never restore access until re-linked", async () => {
    const tobias = await addLpMember(h, LP_TOBIAS, "tobias.wren@lanternfoundation.example");
    const link = (await vdr.link(h, USERS.owner, tobias, w.lp.lantern)).link.id;
    const doc = (await publishDocument(h, w.fundId, { title: "Lantern Deck" })).document.id;
    await vdr.share(h, USERS.owner, doc, w.lp.lantern);
    await vdr.authorize(h, LP_TOBIAS, doc);

    await h.queryAsUser(USERS.owner, "UPDATE public.organization_members SET status = 'suspended' WHERE id = $1", [tobias]);
    expect(await pgError(vdr.authorize(h, LP_TOBIAS, doc))).toEqual(NOT_FOUND);
    await h.queryAsUser(USERS.owner, "UPDATE public.organization_members SET status = 'active' WHERE id = $1", [tobias]);
    expect(await pgError(vdr.authorize(h, LP_TOBIAS, doc))).toEqual(NOT_FOUND);
    const suspended = await h.queryAsAdmin<{ revoke_reason: string }>(
      "SELECT revoke_reason FROM public.lp_portal_access WHERE id = $1",
      [link],
    );
    expect(suspended.rows[0]!.revoke_reason).toBe("member_suspended");

    // Re-link, then remove the member and reinvite them (new membership id).
    const link2 = (await vdr.link(h, USERS.owner, tobias, w.lp.lantern)).link.id;
    await vdr.authorize(h, LP_TOBIAS, doc);
    await h.queryAsUser(USERS.owner, "DELETE FROM public.organization_members WHERE id = $1", [tobias]);
    const removed = await h.queryAsAdmin<{ revoke_reason: string }>(
      "SELECT revoke_reason FROM public.lp_portal_access WHERE id = $1",
      [link2],
    );
    expect(removed.rows[0]!.revoke_reason).toBe("member_removed");

    const reinvited = await h.queryAsAdmin<{ id: string }>(
      `INSERT INTO public.organization_members (organization_id, user_id, role, status)
       VALUES ($1, $2, 'external_lp', 'active') RETURNING id`,
      [ORG_A, LP_TOBIAS],
    );
    expect(reinvited.rows[0]!.id).not.toBe(tobias);
    expect(await pgError(vdr.authorize(h, LP_TOBIAS, doc))).toEqual(NOT_FOUND);
    expect(await vdr.lpList(h, LP_TOBIAS)).toEqual([]);

    await vdr.link(h, USERS.owner, reinvited.rows[0]!.id, w.lp.lantern);
    expect((await vdr.authorize(h, LP_TOBIAS, doc)).document_id).toBe(doc);
  });

  it("portal links: only active external_lp members; one active link per user; role change revokes", async () => {
    const dealLeadMember = await membershipId(h, ORG_A, USERS.dealLead);
    expect(await pgError(vdr.link(h, USERS.owner, dealLeadMember, w.lp.harbor))).toMatchObject({
      message: expect.stringMatching(/^INVALID_MEMBER:/),
    });
    expect(await pgError(vdr.link(h, USERS.owner, claireMember, w.lp.harbor))).toMatchObject({
      message: expect.stringMatching(/^ALREADY_LINKED:/),
    });
    // A membership of another tenant is NOT_FOUND here.
    const kestrelOwnerMember = await membershipId(h, KESTREL_ORG, USERS.kestrelOwner);
    expect(await pgError(vdr.link(h, USERS.owner, kestrelOwnerMember, w.lp.harbor))).toEqual(NOT_FOUND);

    const rowanMember = await membershipId(h, ORG_A, LP_ROWAN);
    await h.queryAsUser(USERS.owner, "UPDATE public.organization_members SET role = 'deal_lead' WHERE id = $1", [rowanMember]);
    const rows = await h.queryAsAdmin<{ revoke_reason: string }>(
      "SELECT revoke_reason FROM public.lp_portal_access WHERE membership_id = $1",
      [rowanMember],
    );
    expect(rows.rows).toEqual([{ revoke_reason: "role_changed" }]);
  });

  it("cross-tenant isolation: no reads, writes or access across organizations, uniform errors", async () => {
    // Kestrel owner (henrik) publishes in Kestrel.
    const kestrelBegin = await vdr.begin(h, USERS.kestrelOwner, KESTREL_FUND, { org: KESTREL_ORG, title: "Kestrel Memo" });
    await putObject(h, kestrelBegin.upload.storage_path);
    const kestrelDoc = (await vdr.finalize(h, USERS.kestrelOwner, kestrelBegin.version.id, KESTREL_ORG)).document.id;

    // Cobalt owner cannot see, open, upload into or share across tenants.
    const seen = await h.queryAsUser(USERS.owner, "SELECT id FROM public.vdr_documents WHERE id = $1", [kestrelDoc]);
    expect(seen.rows).toEqual([]);
    expect(await pgError(vdr.authorize(h, USERS.owner, kestrelDoc, KESTREL_ORG))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.authorize(h, USERS.owner, kestrelDoc, ORG_A))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.begin(h, USERS.owner, KESTREL_FUND, { org: KESTREL_ORG }))).toMatchObject({
      code: "42501",
      message: expect.stringMatching(/^FORBIDDEN:/),
    });
    expect(await pgError(vdr.begin(h, USERS.owner, KESTREL_FUND))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.share(h, USERS.owner, pitchDeck, KESTREL_INSTITUTION))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.share(h, USERS.owner, kestrelDoc, w.lp.beacon))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.finalize(h, USERS.owner, kestrelBegin.version.id))).toEqual(NOT_FOUND);
    expect(await pgError(vdr.authorizeDiscard(h, USERS.owner, kestrelBegin.version.id))).toEqual(NOT_FOUND);

    // Non-members get the same FORBIDDEN for a real and a random organization.
    const real = await pgError(vdr.begin(h, USERS.outsider, w.fundId));
    const random = await pgError(vdr.begin(h, USERS.outsider, w.fundId, { org: RANDOM_ID }));
    expect(real).toEqual(random);
    expect(await pgError(vdr.authorize(h, USERS.outsider, pitchDeck))).toEqual(NOT_FOUND);
    expect(await vdr.lpList(h, USERS.outsider)).toEqual([]);
    // Claire is not a Kestrel member.
    expect(await vdr.lpList(h, USERS.externalLp, KESTREL_ORG)).toEqual([]);
  });

  it("sandbox organizations: every VDR write and access authorization is rejected", async () => {
    const locked = { code: "42501", message: expect.stringMatching(/^SANDBOX_LOCKED:/) };
    expect(await pgError(vdr.begin(h, USERS.sandboxOwner, SANDBOX_FUND, { org: SANDBOX_ORG }))).toMatchObject(locked);
    expect(await pgError(vdr.authorize(h, USERS.sandboxOwner, RANDOM_ID, SANDBOX_ORG))).toMatchObject(locked);
    expect(
      await pgError(
        h.queryAsUser(USERS.sandboxOwner, "SELECT public.create_vdr_folder($1::uuid, $2::uuid, 'Sandbox')", [
          SANDBOX_ORG,
          SANDBOX_FUND,
        ]),
      ),
    ).toMatchObject(locked);
    expect(await vdr.lpList(h, USERS.sandboxOwner, SANDBOX_ORG)).toEqual([]);
  });

  it("storage: exactly one user policy (INSERT); only the caller's own pending unexpired path is insertable", async () => {
    const policies = await h.queryAsAdmin<{ policyname: string; cmd: string; roles: string; with_check: string }>(
      "SELECT policyname, cmd, roles::text AS roles, with_check FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'",
    );
    expect(policies.rows).toHaveLength(1);
    expect(policies.rows[0]).toMatchObject({ cmd: "INSERT", roles: "{authenticated}" });
    expect(policies.rows[0]!.with_check).toContain("vdr_can_insert_object");
    const forbiddenCmds = await h.queryAsAdmin<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'storage' AND cmd IN ('SELECT', 'UPDATE', 'DELETE', 'ALL')",
    );
    expect(forbiddenCmds.rows[0]!.n).toBe(0);

    const insert = (user: string, path: string) =>
      h.queryAsUser(
        user,
        `INSERT INTO storage.objects (bucket_id, name, metadata)
         VALUES ($1, $2, '{"size": 1024, "mimetype": "application/pdf"}'::jsonb)`,
        [VDR_BUCKET, path],
      );

    const ownerBegin = await vdr.begin(h, USERS.owner, w.fundId, { title: "Storage Probe" });
    // Another internal user cannot write to the owner's pending path.
    await expectPostgresErrorCode(insert(USERS.admin, ownerBegin.upload.storage_path), "42501");
    // A made-up path in the bucket is rejected even for an owner.
    await expectPostgresErrorCode(insert(USERS.owner, `org/${ORG_A}/doc/${RANDOM_ID}/v/${RANDOM_ID}.pdf`), "42501");
    // LPs and outsiders cannot write anywhere.
    await expectPostgresErrorCode(insert(USERS.externalLp, ownerBegin.upload.storage_path), "42501");
    // The uploader can.
    await insert(USERS.owner, ownerBegin.upload.storage_path);

    // Deal lead: own pending path is allowed.
    const dlBegin = await vdr.begin(h, USERS.dealLead, w.fundId, { title: "Deal Lead Storage Probe" });
    await insert(USERS.dealLead, dlBegin.upload.storage_path);

    // Expired pending path is rejected.
    const expiring = await vdr.begin(h, USERS.owner, w.fundId, { title: "Expired Probe" });
    await expireVersion(h, expiring.version.id);
    await expectPostgresErrorCode(insert(USERS.owner, expiring.upload.storage_path), "42501");

    // Nobody can read, overwrite or remove VDR objects as an ordinary user.
    for (const user of [USERS.owner, USERS.externalLp, USERS.dealLead]) {
      const read = await h.queryAsUser(user, "SELECT name FROM storage.objects WHERE bucket_id = $1", [VDR_BUCKET]);
      expect(read.rows).toEqual([]);
      const upd = await h.queryAsUser(user, "UPDATE storage.objects SET metadata = '{}'::jsonb WHERE bucket_id = $1", [VDR_BUCKET]);
      expect(upd.affectedRows ?? 0).toBe(0);
      const del = await h.queryAsUser(user, "DELETE FROM storage.objects WHERE bucket_id = $1", [VDR_BUCKET]);
      expect(del.affectedRows ?? 0).toBe(0);
    }
    const stillThere = await h.queryAsAdmin<{ n: number }>(
      "SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = $1 AND metadata <> '{}'::jsonb",
      [VDR_BUCKET],
    );
    expect(stillThere.rows[0]!.n).toBeGreaterThan(0);

    const bucket = await h.queryAsAdmin<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
      "SELECT public, file_size_limit::text, allowed_mime_types FROM storage.buckets WHERE id = $1",
      [VDR_BUCKET],
    );
    expect(bucket.rows[0]).toEqual({ public: false, file_size_limit: "26214400", allowed_mime_types: ["application/pdf"] });
  });
});
