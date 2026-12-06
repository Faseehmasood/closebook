import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COBALT_ORG,
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
  seedCobaltRidgeOrg,
} from "./helpers/pglite-supabase-harness";

const INVITE_SQL =
  "SELECT public.add_organization_member_by_email($1, $2, $3::public.org_member_role)::text AS result";

describe("Cycle 2 Retry 1: organization_invitations (anti-enumeration, confirmed-email consent, RLS)", () => {
  let harness: PGliteSupabaseHarness;

  const uid = (n: number): string =>
    `99999999-9999-4999-8999-9999999999${String(n).padStart(2, "0")}`;

  async function invite(
    actorId: string,
    orgId: string,
    email: string,
    role = "external_lp",
  ): Promise<string | undefined> {
    const res = await harness.queryAsUser<{ result: string }>(actorId, INVITE_SQL, [
      orgId,
      email,
      role,
    ]);
    return res.rows[0]?.result;
  }

  async function invitationRows(orgId: string): Promise<
    { id: string; email: string; role: string }[]
  > {
    const res = await harness.queryAsAdmin<{ id: string; email: string; role: string }>(
      "SELECT id, email, role FROM public.organization_invitations WHERE organization_id = $1 ORDER BY email",
      [orgId],
    );
    return res.rows;
  }

  async function countMembers(orgId: string): Promise<number> {
    const res = await harness.queryAsAdmin<{ c: string }>(
      "SELECT count(*)::text AS c FROM public.organization_members WHERE organization_id = $1",
      [orgId],
    );
    return Number(res.rows[0]?.c);
  }

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await seedCobaltRidgeOrg(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  it("(a) existing-account vs unknown address vs repeat vs already-member invites return byte-identical JSON and identical inviter-visible rows, creating no member rows", async () => {
    const membersBefore = await countMembers(COBALT_ORG.id);

    const existingUser = await invite(
      SEED_USERS.priya.id,
      COBALT_ORG.id,
      `  ${SEED_USERS.nadia.email.toUpperCase()}  `,
      "deal_lead",
    );
    const unknownEmail = await invite(
      SEED_USERS.priya.id,
      COBALT_ORG.id,
      "no.such.person@ghostfund.example",
      "deal_lead",
    );
    const repeat = await invite(
      SEED_USERS.priya.id,
      COBALT_ORG.id,
      SEED_USERS.nadia.email,
      "deal_lead",
    );
    const alreadyMember = await invite(
      SEED_USERS.priya.id,
      COBALT_ORG.id,
      SEED_USERS.marcus.email,
      "deal_lead",
    );

    expect(existingUser).toBeDefined();
    expect(unknownEmail).toBe(existingUser);
    expect(repeat).toBe(existingUser);
    expect(alreadyMember).toBe(existingUser);

    // Inviter-visible pending list: one row per address, same shape/role regardless of account existence.
    const visible = await harness.queryAsUser<{
      email: string;
      role: string;
      invited_by: string;
    }>(
      SEED_USERS.priya.id,
      "SELECT email, role, invited_by FROM public.organization_invitations WHERE organization_id = $1 ORDER BY email",
      [COBALT_ORG.id],
    );
    expect(visible.rows).toEqual([
      {
        email: SEED_USERS.nadia.email,
        role: "deal_lead",
        invited_by: SEED_USERS.priya.id,
      },
      {
        email: "no.such.person@ghostfund.example",
        role: "deal_lead",
        invited_by: SEED_USERS.priya.id,
      },
    ]);

    // Nothing created in organization_members (member count unchanged; no 'invited' rows).
    expect(await countMembers(COBALT_ORG.id)).toBe(membersBefore);

    // Audit rows: exactly one per distinct new invitation, normalized email, no user ids.
    const audit = await harness.queryAsAdmin<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invited' ORDER BY metadata->>'email'",
      [COBALT_ORG.id],
    );
    expect(audit.rows.map((r) => r.metadata)).toEqual([
      { email: SEED_USERS.nadia.email, role: "deal_lead" },
      { email: "no.such.person@ghostfund.example", role: "deal_lead" },
    ]);
  });

  it("(b) two orgs invite the same address independently; same org twice is idempotent and keeps the original role", async () => {
    const shared = "shared.invitee@alderbrook.example";
    await invite(SEED_USERS.priya.id, COBALT_ORG.id, shared, "external_lp");
    await invite(SEED_USERS.henrik.id, SEED_ORGS.kestrel.id, shared, "deal_lead");

    expect((await invitationRows(COBALT_ORG.id)).some((r) => r.email === shared)).toBe(true);
    const kestrelRows = await invitationRows(SEED_ORGS.kestrel.id);
    expect(kestrelRows.find((r) => r.email === shared)?.role).toBe("deal_lead");

    // Same org twice with a different role: no duplicate, original role retained, one audit row.
    await invite(SEED_USERS.priya.id, COBALT_ORG.id, shared, "admin");
    const cobaltShared = (await invitationRows(COBALT_ORG.id)).filter((r) => r.email === shared);
    expect(cobaltShared).toHaveLength(1);
    expect(cobaltShared[0]?.role).toBe("external_lp");

    const sharedAudits = await harness.queryAsAdmin(
      "SELECT id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invited' AND metadata->>'email' = $2",
      [COBALT_ORG.id, shared],
    );
    expect(sharedAudits.rows).toHaveLength(1);

    // Role rules preserved: admin cannot invite an owner; non-admin roles cannot invite.
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.marcus.id, INVITE_SQL, [COBALT_ORG.id, "x.owner@alderbrook.example", "owner"]),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.henrik.id, INVITE_SQL, [COBALT_ORG.id, "y.dl@alderbrook.example", "external_lp"]),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.claire.id, INVITE_SQL, [COBALT_ORG.id, "z.lp@alderbrook.example", "external_lp"]),
      "42501",
    );
    // Owner may invite an owner; invalid addresses fail validation (22023) regardless of account state.
    await invite(SEED_USERS.priya.id, COBALT_ORG.id, "co.owner@alderbrook.example", "owner");
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.priya.id, INVITE_SQL, [COBALT_ORG.id, "not-an-email", "external_lp"]),
      "22023",
    );
  });

  it("(c) accept requires a confirmed, live, non-anonymous, non-SSO, non-banned account with a matching email; succeeds exactly once and replay creates nothing", async () => {
    const cases = [
      { n: 11, email: "unconfirmed.user@alderbrook.example", opts: { confirmed: false } },
      { n: 12, email: "deleted.user@alderbrook.example", opts: { deleted: true } },
      { n: 13, email: "anonymous.user@alderbrook.example", opts: { anonymous: true } },
      { n: 14, email: "sso.user@alderbrook.example", opts: { sso: true } },
      { n: 15, email: "banned.user@alderbrook.example", opts: { banned: true } },
    ] as const;

    for (const c of cases) {
      await createSyntheticAuthUser(harness, { id: uid(c.n), email: c.email, ...c.opts });
      await invite(SEED_USERS.priya.id, COBALT_ORG.id, c.email, "external_lp");
    }

    const membersBefore = await countMembers(COBALT_ORG.id);
    const invitationsBefore = (await invitationRows(COBALT_ORG.id)).length;

    for (const c of cases) {
      await expectPostgresErrorCode(
        harness.queryAsUser(uid(c.n), "SELECT id FROM public.accept_organization_invite($1)", [
          COBALT_ORG.id,
        ]),
        "P0002",
      );
      // Ineligible callers also see an empty list through the invitee RPC.
      const mine = await harness.queryAsUser(
        uid(c.n),
        "SELECT invitation_id FROM public.list_my_pending_invitations()",
      );
      expect(mine.rows).toHaveLength(0);
    }

    // Confirmed user whose address differs from every invitation: same error, nothing changes.
    await createSyntheticAuthUser(harness, {
      id: uid(16),
      email: "different.address@alderbrook.example",
    });
    await expectPostgresErrorCode(
      harness.queryAsUser(uid(16), "SELECT id FROM public.accept_organization_invite($1)", [
        COBALT_ORG.id,
      ]),
      "P0002",
    );

    // Accept in an org where an invitation exists for someone else -> same error.
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.nadia.id, "SELECT id FROM public.accept_organization_invite($1)", [
        SEED_ORGS.kestrel.id,
      ]),
      "P0002",
    );

    expect(await countMembers(COBALT_ORG.id)).toBe(membersBefore);
    expect((await invitationRows(COBALT_ORG.id)).length).toBe(invitationsBefore);

    // Confirmed + matching + mixed-case stored address: succeeds exactly once.
    await harness.queryAsAdmin("UPDATE auth.users SET email = $2 WHERE id = $1", [
      uid(16),
      "  Matching.User@Alderbrook.example ",
    ]);
    await invite(SEED_USERS.priya.id, COBALT_ORG.id, "matching.user@alderbrook.example", "deal_lead");

    const mineBefore = await harness.queryAsUser<{ org_id: string; invited_role: string }>(
      uid(16),
      "SELECT org_id, invited_role FROM public.list_my_pending_invitations()",
    );
    expect(mineBefore.rows).toEqual([{ org_id: COBALT_ORG.id, invited_role: "deal_lead" }]);

    const accepted = await harness.queryAsUser<{
      user_id: string;
      role: string;
      status: string;
      email: string;
      display_name: string;
    }>(
      uid(16),
      "SELECT user_id, role, status, email, display_name FROM public.accept_organization_invite($1)",
      [COBALT_ORG.id],
    );
    expect(accepted.rows).toEqual([
      {
        user_id: uid(16),
        role: "deal_lead",
        status: "active",
        email: "matching.user@alderbrook.example",
        display_name: "Synthetic Invitee",
      },
    ]);

    // Replay: invitation consumed -> same non-revealing error, no duplicate rows or audit entries.
    await expectPostgresErrorCode(
      harness.queryAsUser(uid(16), "SELECT id FROM public.accept_organization_invite($1)", [
        COBALT_ORG.id,
      ]),
      "P0002",
    );
    const memberRows = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, uid(16)],
    );
    expect(memberRows.rows).toHaveLength(1);
    const acceptedAudit = await harness.queryAsAdmin(
      "SELECT actor_user_id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.accepted' AND actor_user_id = $2",
      [COBALT_ORG.id, uid(16)],
    );
    expect(acceptedAudit.rows).toHaveLength(1);
    expect(
      (await invitationRows(COBALT_ORG.id)).some((r) => r.email === "matching.user@alderbrook.example"),
    ).toBe(false);

    // Already-a-member with a stale invitation: idempotent, consumes the invitation, no duplicate member.
    await harness.queryAsAdmin(
      "INSERT INTO public.organization_invitations (organization_id, email, role, invited_by) VALUES ($1, $2, 'owner', $3)",
      [COBALT_ORG.id, SEED_USERS.henrik.email, SEED_USERS.priya.id],
    );
    const already = await harness.queryAsUser<{ role: string }>(
      SEED_USERS.henrik.id,
      "SELECT role FROM public.accept_organization_invite($1)",
      [COBALT_ORG.id],
    );
    expect(already.rows[0]?.role).toBe("deal_lead"); // existing role untouched, NOT escalated to owner
    const henrikRows = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, SEED_USERS.henrik.id],
    );
    expect(henrikRows.rows).toHaveLength(1);

    // Sandbox organizations never accept invitations (invitation planted by admin is still not honoured).
    await harness.queryAsAdmin(
      "INSERT INTO public.organization_invitations (organization_id, email, role, invited_by) VALUES ($1, $2, 'external_lp', $3)",
      [SEED_ORGS.redwoodSandbox.id, SEED_USERS.nadia.email, SEED_USERS.elena.id],
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.nadia.id, "SELECT id FROM public.accept_organization_invite($1)", [
        SEED_ORGS.redwoodSandbox.id,
      ]),
      "P0002",
    );
    const nadiaList = await harness.queryAsUser<{ org_id: string }>(
      SEED_USERS.nadia.id,
      "SELECT org_id FROM public.list_my_pending_invitations()",
    );
    expect(nadiaList.rows.map((r) => r.org_id)).not.toContain(SEED_ORGS.redwoodSandbox.id);
  });

  it("(d) visibility: only org owners/admins read invitations; invitees only via their own RPC list; no cross-tenant reads", async () => {
    // Owner & admin see Cobalt invitations; deal_lead and external_lp see none.
    const ownerView = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.organization_invitations WHERE organization_id = $1",
      [COBALT_ORG.id],
    );
    const adminView = await harness.queryAsUser(
      SEED_USERS.marcus.id,
      "SELECT id FROM public.organization_invitations WHERE organization_id = $1",
      [COBALT_ORG.id],
    );
    expect(ownerView.rows.length).toBeGreaterThan(0);
    expect(adminView.rows.length).toBe(ownerView.rows.length);

    for (const viewer of [SEED_USERS.henrik, SEED_USERS.claire]) {
      const res = await harness.queryAsUser(
        viewer.id,
        "SELECT id FROM public.organization_invitations WHERE organization_id = $1",
        [COBALT_ORG.id],
      );
      expect(res.rows).toHaveLength(0);
    }

    // Invitee (Nadia) cannot read the table at all, but sees exactly her own pending invitations via the RPC.
    const nadiaTable = await harness.queryAsUser(
      SEED_USERS.nadia.id,
      "SELECT id FROM public.organization_invitations",
    );
    expect(nadiaTable.rows).toHaveLength(0);

    const nadiaList = await harness.queryAsUser<{
      org_id: string;
      org_name: string;
      org_slug: string;
      invited_role: string;
    }>(
      SEED_USERS.nadia.id,
      "SELECT org_id, org_name, org_slug, invited_role FROM public.list_my_pending_invitations()",
    );
    expect(nadiaList.rows).toEqual([
      {
        org_id: COBALT_ORG.id,
        org_name: "Cobalt Ridge Partners",
        org_slug: COBALT_ORG.slug,
        invited_role: "deal_lead",
      },
    ]);

    // Another user (Priya's address is not invited anywhere) sees no invitations through the RPC.
    const priyaList = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT invitation_id FROM public.list_my_pending_invitations()",
    );
    expect(priyaList.rows).toHaveLength(0);

    // Cross-tenant: Priya (Cobalt owner) cannot see Kestrel's invitations; Henrik sees only Kestrel's.
    const priyaKestrel = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.organization_invitations WHERE organization_id = $1",
      [SEED_ORGS.kestrel.id],
    );
    expect(priyaKestrel.rows).toHaveLength(0);

    const henrikView = await harness.queryAsUser<{ organization_id: string; email: string }>(
      SEED_USERS.henrik.id,
      "SELECT organization_id, email FROM public.organization_invitations",
    );
    expect(henrikView.rows.every((r) => r.organization_id === SEED_ORGS.kestrel.id)).toBe(true);
    expect(henrikView.rows.map((r) => r.email)).toContain("amara.osei@borealisendowment.example");

    // Direct writes are impossible for authenticated (even Cobalt's owner) and anon.
    const writes: [string, unknown[]][] = [
      [
        "INSERT INTO public.organization_invitations (organization_id, email, role, invited_by) VALUES ($1, 'forged@alderbrook.example', 'owner', $2)",
        [COBALT_ORG.id, SEED_USERS.priya.id],
      ],
      ["UPDATE public.organization_invitations SET role = 'owner' WHERE organization_id = $1", [COBALT_ORG.id]],
      ["DELETE FROM public.organization_invitations WHERE organization_id = $1", [COBALT_ORG.id]],
    ];
    for (const [sql, params] of writes) {
      await expectPostgresErrorCode(harness.queryAsUser(SEED_USERS.priya.id, sql, params), "42501");
      await expectPostgresErrorCode(harness.queryAsAnon(sql, params), "42501");
    }
    await expectPostgresErrorCode(
      harness.queryAsAnon("SELECT id FROM public.organization_invitations"),
      "42501",
    );

    // Defence in depth: even a privileged UPDATE is blocked by the immutability trigger.
    await expectPostgresErrorCode(
      harness.queryAsAdmin("UPDATE public.organization_invitations SET role = 'owner'"),
      "42501",
    );

    // Email normalization CHECK rejects non-normalized addresses even from privileged writers.
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "INSERT INTO public.organization_invitations (organization_id, email, role, invited_by) VALUES ($1, 'Mixed.Case@alderbrook.example', 'external_lp', $2)",
        [COBALT_ORG.id, SEED_USERS.priya.id],
      ),
      "23514",
    );
  });

  it("(d2) revoke: owners/admins can cancel pending invitations (admins not owner-role ones); others and other tenants cannot; revoked invites cannot be accepted", async () => {
    await invite(SEED_USERS.priya.id, COBALT_ORG.id, "revocable.guest@alderbrook.example", "external_lp");
    await invite(SEED_USERS.priya.id, COBALT_ORG.id, "revocable.owner@alderbrook.example", "owner");
    const rows = await invitationRows(COBALT_ORG.id);
    const guest = rows.find((r) => r.email === "revocable.guest@alderbrook.example")!;
    const owner = rows.find((r) => r.email === "revocable.owner@alderbrook.example")!;
    const revokeSql = "SELECT public.revoke_organization_invitation($1, $2)";

    // deal_lead, external_lp, outsider (Kestrel owner) and anon are refused.
    for (const actor of [SEED_USERS.henrik, SEED_USERS.claire]) {
      await expectPostgresErrorCode(harness.queryAsUser(actor.id, revokeSql, [COBALT_ORG.id, guest.id]), "42501");
    }
    await expectPostgresErrorCode(harness.queryAsUser(SEED_USERS.nadia.id, revokeSql, [COBALT_ORG.id, guest.id]), "42501");
    await expectPostgresErrorCode(harness.queryAsAnon(revokeSql, [COBALT_ORG.id, guest.id]), "42501");
    // Admin cannot revoke an owner-role invitation.
    await expectPostgresErrorCode(harness.queryAsUser(SEED_USERS.marcus.id, revokeSql, [COBALT_ORG.id, owner.id]), "42501");

    // Admin revokes a non-owner invitation; owner revokes the owner invitation.
    await harness.queryAsUser(SEED_USERS.marcus.id, revokeSql, [COBALT_ORG.id, guest.id]);
    await harness.queryAsUser(SEED_USERS.priya.id, revokeSql, [COBALT_ORG.id, owner.id]);
    const remaining = (await invitationRows(COBALT_ORG.id)).map((r) => r.email);
    expect(remaining).not.toContain("revocable.guest@alderbrook.example");
    expect(remaining).not.toContain("revocable.owner@alderbrook.example");

    // Missing invitation -> P0002; cross-tenant id (Kestrel's invite via Cobalt org id) -> P0002.
    await expectPostgresErrorCode(harness.queryAsUser(SEED_USERS.priya.id, revokeSql, [COBALT_ORG.id, guest.id]), "P0002");
    const kestrelInvite = (await invitationRows(SEED_ORGS.kestrel.id))[0]!;
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.priya.id, revokeSql, [COBALT_ORG.id, kestrelInvite.id]),
      "P0002",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.priya.id, revokeSql, [SEED_ORGS.kestrel.id, kestrelInvite.id]),
      "42501",
    );

    // A revoked invitation can no longer be accepted.
    await createSyntheticAuthUser(harness, { id: uid(21), email: "revocable.guest@alderbrook.example" });
    await expectPostgresErrorCode(
      harness.queryAsUser(uid(21), "SELECT id FROM public.accept_organization_invite($1)", [COBALT_ORG.id]),
      "P0002",
    );

    const revokedAudit = await harness.queryAsAdmin<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.invitation_revoked' ORDER BY metadata->>'email'",
      [COBALT_ORG.id],
    );
    expect(revokedAudit.rows.map((r) => r.metadata.email)).toEqual([
      "revocable.guest@alderbrook.example",
      "revocable.owner@alderbrook.example",
    ]);
  });
});
