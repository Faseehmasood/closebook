import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
} from "./helpers/pglite-supabase-harness";
import {
  ORG_A,
  type PipelineWorld,
  rpc,
  seedPipelineWorld,
  USERS,
} from "./helpers/pipeline-fixtures";

const INVITE_SQL =
  "SELECT public.add_organization_member_by_email($1, $2, $3::public.org_member_role)";
const REVOKE_SQL = "SELECT public.revoke_organization_invitation($1, $2)";

const INVITED_EMAIL = "new.analyst@cobaltridge.example";
const EXPIRED_EMAIL = "lapsed.invitee@cobaltridge.example";
const REVOKED_EMAIL = "withdrawn.invitee@cobaltridge.example";
const CONTACT_EMAIL = "avery.stone@beaconendowment.example";

/** Solstice is a seeded SANDBOX workspace in which Elena is the deal_lead. */
const SANDBOX_ORG = SEED_ORGS.solstice.id;
const SANDBOX_DEAL_LEAD = SEED_USERS.elena.id;
const SANDBOX_OWNER = SEED_USERS.priya.id;

interface AuditRow {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  metadata: Record<string, unknown>;
}

const AUDIT_SELECT =
  "SELECT id, action, entity_type, entity_id, metadata FROM public.audit_logs";

describe("audit_logs: invitee email privacy", () => {
  let harness: PGliteSupabaseHarness;
  let world: PipelineWorld;
  /** The three invitation rows, read with the trusted admin session. */
  let invitationRows: AuditRow[];

  async function visible(userId: string, where: string, params: unknown[]): Promise<AuditRow[]> {
    const res = await harness.queryAsUser<AuditRow>(
      userId,
      `${AUDIT_SELECT} WHERE ${where} ORDER BY created_at, id`,
      params,
    );
    return res.rows;
  }

  async function count(userId: string, where: string, params: unknown[]): Promise<number> {
    const res = await harness.queryAsUser<{ n: number }>(
      userId,
      `SELECT count(*)::int AS n FROM public.audit_logs WHERE ${where}`,
      params,
    );
    return res.rows[0]!.n;
  }

  async function plantRow(
    org: string,
    action: string,
    entityType: string,
    metadata: Record<string, unknown>,
  ): Promise<string> {
    const res = await harness.queryAsAdmin<{ id: string }>(
      `INSERT INTO public.audit_logs (organization_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, $3, gen_random_uuid(), $4::jsonb) RETURNING id`,
      [org, action, entityType, JSON.stringify(metadata)],
    );
    return res.rows[0]!.id;
  }

  async function invitationId(email: string): Promise<string> {
    const res = await harness.queryAsAdmin<{ id: string }>(
      "SELECT id FROM public.organization_invitations WHERE organization_id = $1 AND email = $2",
      [ORG_A, email],
    );
    return res.rows[0]!.id;
  }

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    world = await seedPipelineWorld(harness);

    // member.invited
    await harness.queryAsUser(USERS.owner, INVITE_SQL, [ORG_A, INVITED_EMAIL, "deal_lead"]);

    // member.invitation_superseded: invitations are immutable, so plant an expired one.
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_invitations
         (organization_id, email, role, invited_by, created_at, updated_at, expires_at)
       VALUES ($1, $2, 'deal_lead', $3,
               now() - interval '30 days', now() - interval '30 days', now() - interval '16 days')`,
      [ORG_A, EXPIRED_EMAIL, USERS.owner],
    );
    await harness.queryAsUser(USERS.owner, INVITE_SQL, [ORG_A, EXPIRED_EMAIL, "deal_lead"]);

    // member.invitation_revoked
    await harness.queryAsUser(USERS.owner, INVITE_SQL, [ORG_A, REVOKED_EMAIL, "admin"]);
    await harness.queryAsUser(USERS.owner, REVOKE_SQL, [ORG_A, await invitationId(REVOKED_EMAIL)]);

    // Ordinary activity, including events around records that hold email addresses.
    await rpc.createDeal(harness, USERS.owner, ORG_A, world.fundId, world.lp.beacon);
    const contact = await harness.queryAsUser<{ id: string }>(
      USERS.owner,
      `INSERT INTO public.lp_contacts (organization_id, lp_institution_id, full_name, email)
       VALUES ($1, $2, 'Avery Stone', $3) RETURNING id`,
      [ORG_A, world.lp.beacon, CONTACT_EMAIL],
    );
    await harness.queryAsUser(USERS.owner, "UPDATE public.lp_contacts SET email = $2 WHERE id = $1", [
      contact.rows[0]!.id,
      `updated.${CONTACT_EMAIL}`,
    ]);
    const member = await harness.queryAsAdmin<{ id: string }>(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [ORG_A, USERS.externalLp],
    );
    await harness.queryAsUser(
      USERS.owner,
      "SELECT public.grant_lp_portal_access($1, $2, $3)",
      [ORG_A, member.rows[0]!.id, world.lp.beacon],
    );
    await harness.queryAsUser(
      USERS.owner,
      "UPDATE public.organization_members SET role = 'deal_lead' WHERE organization_id = $1 AND user_id = $2",
      [ORG_A, USERS.admin],
    );
    await harness.queryAsUser(
      USERS.owner,
      "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
      [ORG_A, USERS.admin],
    );

    invitationRows = (
      await harness.queryAsAdmin<AuditRow>(
        `${AUDIT_SELECT} WHERE organization_id = $1 AND action = ANY($2::text[]) ORDER BY created_at, id`,
        [
          ORG_A,
          ["member.invitation_superseded", "member.invitation_revoked"],
        ],
      )
    ).rows;
    const invited = await harness.queryAsAdmin<AuditRow>(
      `${AUDIT_SELECT} WHERE organization_id = $1 AND action = 'member.invited' AND metadata ->> 'email' = $2`,
      [ORG_A, INVITED_EMAIL],
    );
    invitationRows = [...invited.rows, ...invitationRows];
  });

  afterAll(async () => {
    await harness.close();
  });

  it("replaces the single internal-team SELECT policy with the two role policies", async () => {
    const res = await harness.queryAsAdmin<{ policyname: string; cmd: string }>(
      `SELECT policyname, cmd FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'audit_logs' ORDER BY policyname`,
    );
    expect(res.rows).toEqual([
      { policyname: "audit_logs_select_deal_lead", cmd: "SELECT" },
      { policyname: "audit_logs_select_owner_admin", cmd: "SELECT" },
    ]);
  });

  it("produced the three email-bearing rows through the real RPCs", () => {
    expect(invitationRows.map((r) => [r.action, r.entity_type, r.metadata["email"]])).toEqual([
      ["member.invited", "organization_invitation", INVITED_EMAIL],
      ["member.invitation_superseded", "organization_invitation", EXPIRED_EMAIL],
      ["member.invitation_revoked", "organization_invitation", REVOKED_EMAIL],
    ]);
  });

  it.each([
    ["owner", USERS.owner],
    ["admin", USERS.admin],
  ])("%s sees all three invitation rows with the email", async (_role, userId) => {
    const ids = invitationRows.map((r) => r.id);
    const rows = await visible(userId, "id = ANY($1::uuid[])", [ids]);
    expect(rows.map((r) => r.metadata["email"]).sort()).toEqual(
      [INVITED_EMAIL, EXPIRED_EMAIL, REVOKED_EMAIL].sort(),
    );
  });

  it("deal lead gets none of them by any probe", async () => {
    const probes: [string, unknown[]][] = [
      ["id = ANY($1::uuid[])", [invitationRows.map((r) => r.id)]],
      ["entity_type = 'organization_invitation'", []],
      ["action = ANY($1::text[])", [invitationRows.map((r) => r.action)]],
      ["entity_id = ANY($1::uuid[])", [invitationRows.map((r) => r.entity_id)]],
      ["metadata ->> 'email' = ANY($1::text[])", [[INVITED_EMAIL, EXPIRED_EMAIL, REVOKED_EMAIL]]],
      ["metadata ? 'email'", []],
    ];
    for (const [probe, params] of probes) {
      // Scoped to ORG_A: this user is also the OWNER of Kestrel and rightly sees its rows.
      const where = `${probe} AND organization_id = '${ORG_A}'`;
      expect(await visible(USERS.dealLead, where, params), probe).toEqual([]);
      expect(await count(USERS.dealLead, where, params), probe).toBe(0);
    }
  });

  it("deal lead still sees every ordinary row of the organization", async () => {
    const ordinary = await harness.queryAsAdmin<{ id: string; action: string }>(
      `SELECT id, action FROM public.audit_logs
       WHERE organization_id = $1 AND entity_type <> 'organization_invitation' ORDER BY created_at, id`,
      [ORG_A],
    );
    const rows = await visible(USERS.dealLead, "organization_id = $1", [ORG_A]);
    expect(rows.map((r) => r.id)).toEqual(ordinary.rows.map((r) => r.id));
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        "lp_contact.created",
        "lp_contact.updated",
        "vdr.portal_link_granted",
        "member.role_updated",
      ]),
    );
    expect(rows.some((r) => r.action.startsWith("deal."))).toBe(true);
  });

  it("each deal lead clause hides a row on its own", async () => {
    const emailOnly = await plantRow(ORG_A, "fund.updated", "fund", {
      email: "stray@cobaltridge.example",
    });
    const typeOnly = await plantRow(ORG_A, "member.invited", "organization_invitation", {
      role: "deal_lead",
    });
    const ids = [emailOnly, typeOnly];
    expect(await visible(USERS.dealLead, "id = ANY($1::uuid[])", [ids])).toEqual([]);
    expect(await count(USERS.owner, "id = ANY($1::uuid[])", [ids])).toBe(2);
    await harness.db.transaction(async (tx) => {
      // Audit rows are immutable; drop the synthetic strays so later scans see real events only.
      await tx.exec("ALTER TABLE public.audit_logs DISABLE TRIGGER USER;");
      await tx.query("DELETE FROM public.audit_logs WHERE id = ANY($1::uuid[])", [ids]);
      await tx.exec("ALTER TABLE public.audit_logs ENABLE TRIGGER USER;");
    });
  });

  it("regression: addresses appear only in invitation rows under `email`, and never to a deal lead", async () => {
    const all = await harness.queryAsAdmin<AuditRow>(AUDIT_SELECT);
    for (const row of all.rows) {
      const { email, ...rest } = row.metadata;
      expect(JSON.stringify(rest), `${row.action} ${JSON.stringify(rest)}`).not.toContain("@");
      if (email !== undefined) {
        expect(row.entity_type, row.action).toBe("organization_invitation");
      }
    }

    expect(await count(USERS.dealLead, "organization_id = $1 AND metadata::text LIKE '%@%'", [ORG_A])).toBe(0);
  });

  it("sandbox workspace deal lead follows the same rule", async () => {
    const invitation = await plantRow(SANDBOX_ORG, "member.invited", "organization_invitation", {
      email: "sandbox.invitee@solsticemunicipal.example",
      role: "deal_lead",
    });
    const ordinary = await plantRow(SANDBOX_ORG, "fund.updated", "fund", { name: "QA Sandbox Fund" });
    const ids = [invitation, ordinary];

    const lead = await visible(SANDBOX_DEAL_LEAD, "id = ANY($1::uuid[])", [ids]);
    expect(lead.map((r) => r.id)).toEqual([ordinary]);
    expect(await count(SANDBOX_OWNER, "id = ANY($1::uuid[])", [ids])).toBe(2);
  });

  it.each([
    ["external LP", USERS.externalLp],
    ["another organization's owner", USERS.sandboxOwner],
    ["a non-member", USERS.outsider],
  ])("%s sees zero rows", async (_who, userId) => {
    expect(await count(userId, "organization_id = $1", [ORG_A])).toBe(0);
  });

  it.each([
    ["deal lead", USERS.dealLead],
    ["admin", USERS.admin],
  ])("a suspended %s reads zero rows until restored", async (_role, userId) => {
    // As the owner: the membership trigger rejects updates that carry no signed-in user.
    const setStatus = async (status: "active" | "suspended"): Promise<void> => {
      const res = await harness.queryAsUser(
        USERS.owner,
        `UPDATE public.organization_members SET status = $3::public.org_member_status
         WHERE organization_id = $1 AND user_id = $2 RETURNING id`,
        [ORG_A, userId, status],
      );
      expect(res.rows).toHaveLength(1);
    };
    // A non-invitation row, so the deal lead clauses alone would allow it.
    const where = "organization_id = $1 AND action = 'deal.created'";
    const before = await count(userId, where, [ORG_A]);
    expect(before).toBeGreaterThan(0);

    await setStatus("suspended");
    try {
      expect(await count(userId, "organization_id = $1", [ORG_A])).toBe(0);
    } finally {
      await setStatus("active");
    }
    expect(await count(userId, where, [ORG_A])).toBe(before);
  });

  it.each([
    ["SELECT", "SELECT id FROM public.audit_logs"],
    [
      "INSERT",
      `INSERT INTO public.audit_logs (organization_id, action, entity_type, entity_id)
       VALUES ('${ORG_A}', 'fund.updated', 'fund', gen_random_uuid())`,
    ],
    ["UPDATE", "UPDATE public.audit_logs SET metadata = '{}'::jsonb"],
    ["DELETE", "DELETE FROM public.audit_logs"],
  ])("service_role is denied %s", async (_verb, sql) => {
    await expectPostgresErrorCode(harness.queryAsServiceRole(sql), "42501");
  });

  it("anon is denied", async () => {
    await expectPostgresErrorCode(harness.queryAsAnon(AUDIT_SELECT), "42501");
  });

  it.each([
    ["owner", USERS.owner],
    ["admin", USERS.admin],
    ["deal lead", USERS.dealLead],
    ["external LP", USERS.externalLp],
  ])("%s cannot insert, update or delete audit rows", async (_role, userId) => {
    await expectPostgresErrorCode(
      harness.queryAsUser(
        userId,
        `INSERT INTO public.audit_logs (organization_id, action, entity_type, entity_id)
         VALUES ($1, 'fund.updated', 'fund', gen_random_uuid())`,
        [ORG_A],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(userId, "UPDATE public.audit_logs SET metadata = '{}'::jsonb WHERE organization_id = $1", [
        ORG_A,
      ]),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(userId, "DELETE FROM public.audit_logs WHERE organization_id = $1", [ORG_A]),
      "42501",
    );
  });
});
