import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
  COBALT_ORG,
  seedCobaltRidgeOrg,
  listMigrationFiles,
} from "./helpers/pglite-supabase-harness";

describe("Cycle 2 Multi-Tenant PostgreSQL RLS, RBAC, Triggers & Consent Invites", () => {
  let harness: PGliteSupabaseHarness;

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await seedCobaltRidgeOrg(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  it("0. Enforces SQL static hygiene: zero pg_trigger_depth(), zero hardcoded emails, private schema unexposed to anon", async () => {
    const migrationPaths = listMigrationFiles();
    expect(migrationPaths.map((p) => path.basename(p))).toEqual(
      expect.arrayContaining([
        "20261203000001_init_multitenant_auth_rbac.sql",
        "20261208000001_funds_lp_crm.sql",
      ]),
    );
    for (const migrationPath of migrationPaths) {
      const migrationSql = fs.readFileSync(migrationPath, "utf8");
      expect(migrationSql).not.toContain("pg_trigger_depth");
      expect(migrationSql).not.toContain("pg_trgm");
      expect(migrationSql).not.toContain("@redwoodcrest");
      expect(migrationSql).not.toContain("@solstice");
      expect(migrationSql).not.toMatch(/@[a-z0-9-]+\.example/i);
      // Every table must enable RLS in the migration that creates it.
      for (const match of migrationSql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?public\.(\w+)/g)) {
        expect(migrationSql).toContain(`ALTER TABLE public.${match[1]} ENABLE ROW LEVEL SECURITY;`);
      }
    }

    await expectPostgresErrorCode(
      harness.queryAsAnon("SELECT id FROM public.organizations"),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsAnon(
        "SELECT private.is_active_org_member($1)",
        [SEED_ORGS.solstice.id],
      ),
      "42501",
    );
  });

  it("1. Seed verification: Elena sees Redwood Crest Capital as owner & Solstice Municipal Partners as deal_lead, and 0 rows of Kestrel Heritage Office", async () => {
    const orgsRes = await harness.queryAsUser<{
      id: string;
      slug: string;
      is_sandbox: boolean;
    }>(
      SEED_USERS.elena.id,
      "SELECT id, slug, is_sandbox FROM public.organizations ORDER BY slug ASC",
    );

    expect(orgsRes.rows).toEqual([
      {
        id: SEED_ORGS.redwoodSandbox.id,
        slug: "redwood-crest-capital",
        is_sandbox: true,
      },
      {
        id: SEED_ORGS.solstice.id,
        slug: "solstice-municipal-partners",
        is_sandbox: true,
      },
    ]);

    const membershipsRes = await harness.queryAsUser<{
      organization_id: string;
      role: string;
      status: string;
    }>(
      SEED_USERS.elena.id,
      "SELECT organization_id, role, status FROM public.organization_members WHERE user_id = $1 ORDER BY organization_id ASC",
      [SEED_USERS.elena.id],
    );

    expect(membershipsRes.rows).toEqual([
      {
        organization_id: SEED_ORGS.redwoodSandbox.id,
        role: "owner",
        status: "active",
      },
      {
        organization_id: SEED_ORGS.solstice.id,
        role: "deal_lead",
        status: "active",
      },
    ]);

    const kestrelOrgs = await harness.queryAsUser(
      SEED_USERS.elena.id,
      "SELECT id FROM public.organizations WHERE id = $1",
      [SEED_ORGS.kestrel.id],
    );
    const kestrelMembers = await harness.queryAsUser(
      SEED_USERS.elena.id,
      "SELECT id FROM public.organization_members WHERE organization_id = $1",
      [SEED_ORGS.kestrel.id],
    );
    const kestrelLogs = await harness.queryAsUser(
      SEED_USERS.elena.id,
      "SELECT id FROM public.audit_logs WHERE organization_id = $1",
      [SEED_ORGS.kestrel.id],
    );

    expect(kestrelOrgs.rows).toHaveLength(0);
    expect(kestrelMembers.rows).toHaveLength(0);
    expect(kestrelLogs.rows).toHaveLength(0);
  });

  it("2. Full Cross-Tenant Isolation across Org A (Solstice) vs Org B (Kestrel) for SELECT, INSERT, UPDATE, DELETE on all 3 tables", async () => {
    // Priya (owner of Solstice) vs Henrik's Kestrel Heritage Office
    const selectOrgs = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.organizations WHERE id = $1",
      [SEED_ORGS.kestrel.id],
    );
    const selectMembers = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.organization_members WHERE organization_id = $1",
      [SEED_ORGS.kestrel.id],
    );
    const selectAudit = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.audit_logs WHERE organization_id = $1",
      [SEED_ORGS.kestrel.id],
    );

    expect(selectOrgs.rows).toHaveLength(0);
    expect(selectMembers.rows).toHaveLength(0);
    expect(selectAudit.rows).toHaveLength(0);

    // Direct INSERT attempts across all 3 tables fail with 42501
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "INSERT INTO public.organizations (name, slug, base_currency) VALUES ('Rogue Org', 'rogue-org', 'USD')",
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES ($1, $2, 'owner', 'active')",
        [SEED_ORGS.kestrel.id, SEED_USERS.priya.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "INSERT INTO public.audit_logs (organization_id, action, entity_type) VALUES ($1, 'forged.event', 'organization')",
        [SEED_ORGS.kestrel.id],
      ),
      "42501",
    );

    // Cross-tenant RPC invite attempt fails with 42501
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "SELECT public.add_organization_member_by_email($1, $2, 'deal_lead')",
        [SEED_ORGS.kestrel.id, SEED_USERS.nadia.email],
      ),
      "42501",
    );

    // Cross-tenant UPDATE and DELETE affect 0 rows on organizations & organization_members, and 42501 on audit_logs
    const updateOrgRes = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organizations SET name = 'Hijacked Kestrel' WHERE id = $1 RETURNING id",
      [SEED_ORGS.kestrel.id],
    );
    expect(updateOrgRes.rows).toHaveLength(0);

    const deleteOrgRes = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "DELETE FROM public.organizations WHERE id = $1 RETURNING id",
      [SEED_ORGS.kestrel.id],
    );
    expect(deleteOrgRes.rows).toHaveLength(0);

    const updateMemberRes = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET role = 'external_lp' WHERE organization_id = $1 RETURNING id",
      [SEED_ORGS.kestrel.id],
    );
    expect(updateMemberRes.rows).toHaveLength(0);

    const deleteMemberRes = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "DELETE FROM public.organization_members WHERE organization_id = $1 RETURNING id",
      [SEED_ORGS.kestrel.id],
    );
    expect(deleteMemberRes.rows).toHaveLength(0);

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "UPDATE public.audit_logs SET action = 'tampered' WHERE organization_id = $1",
        [SEED_ORGS.kestrel.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "DELETE FROM public.audit_logs WHERE organization_id = $1",
        [SEED_ORGS.kestrel.id],
      ),
      "42501",
    );

    // Verify Kestrel remains completely untouched
    const verifyKestrel = await harness.queryAsUser<{ name: string }>(
      SEED_USERS.henrik.id,
      "SELECT name FROM public.organizations WHERE id = $1",
      [SEED_ORGS.kestrel.id],
    );
    expect(verifyKestrel.rows[0]?.name).toBe("Kestrel Heritage Office");
  });

  it("3. Intra-Tenant Least Privilege: external_lp (Claire) sees ONLY her own membership row and 0 audit_logs rows", async () => {
    // Claire is an active external_lp in Solstice Municipal Partners (which has 4 total members and seeded audit logs)
    const membersVisibleToLp = await harness.queryAsUser<{
      user_id: string;
      role: string;
    }>(
      SEED_USERS.claire.id,
      "SELECT user_id, role FROM public.organization_members WHERE organization_id = $1",
      [SEED_ORGS.solstice.id],
    );

    expect(membersVisibleToLp.rows).toHaveLength(1);
    expect(membersVisibleToLp.rows[0]).toEqual({
      user_id: SEED_USERS.claire.id,
      role: "external_lp",
    });

    const auditVisibleToLp = await harness.queryAsUser(
      SEED_USERS.claire.id,
      "SELECT id FROM public.audit_logs WHERE organization_id = $1",
      [SEED_ORGS.solstice.id],
    );
    expect(auditVisibleToLp.rows).toHaveLength(0);

    // Contrast: internal deal_lead (Elena) in Solstice CAN read all 4 members and audit_logs
    const membersVisibleToDealLead = await harness.queryAsUser(
      SEED_USERS.elena.id,
      "SELECT id FROM public.organization_members WHERE organization_id = $1",
      [SEED_ORGS.solstice.id],
    );
    const auditVisibleToDealLead = await harness.queryAsUser(
      SEED_USERS.elena.id,
      "SELECT id FROM public.audit_logs WHERE organization_id = $1",
      [SEED_ORGS.solstice.id],
    );
    expect(membersVisibleToDealLead.rows.length).toBe(4);
    expect(auditVisibleToDealLead.rows.length).toBeGreaterThanOrEqual(1);
  });

  it("4. Privilege Escalation & Tenant Switch Blocks: deal_lead & external_lp blocked with 42501; admin blocked from assigning/modifying/deleting owner", async () => {
    // deal_lead (Henrik in Cobalt Ridge) CAN update her own display_name, but CANNOT escalate role, change status, or switch organization_id
    const safeDisplayUpdate = await harness.queryAsUser<{ display_name: string }>(
      SEED_USERS.henrik.id,
      "UPDATE public.organization_members SET display_name = 'Henrik Lindqvist, CFA' WHERE organization_id = $1 AND user_id = $2 RETURNING display_name",
      [COBALT_ORG.id, SEED_USERS.henrik.id],
    );
    expect(safeDisplayUpdate.rows[0]?.display_name).toBe("Henrik Lindqvist, CFA");

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.henrik.id,
        "UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.henrik.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.henrik.id,
        "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.henrik.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.henrik.id,
        "UPDATE public.organization_members SET organization_id = $1 WHERE organization_id = $2 AND user_id = $3",
        [SEED_ORGS.kestrel.id, COBALT_ORG.id, SEED_USERS.henrik.id],
      ),
      "42501",
    );

    // external_lp (Claire in Cobalt Ridge) blocked with 42501 on role, status, and organization_id mutation
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.claire.id,
        "UPDATE public.organization_members SET role = 'deal_lead' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.claire.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.claire.id,
        "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.claire.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.claire.id,
        "UPDATE public.organization_members SET organization_id = $1 WHERE organization_id = $2 AND user_id = $3",
        [SEED_ORGS.kestrel.id, COBALT_ORG.id, SEED_USERS.claire.id],
      ),
      "42501",
    );

    // admin (Marcus in Cobalt Ridge) blocked with 42501 from assigning, modifying, or deleting owner (Priya)
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.marcus.id,
        "SELECT public.add_organization_member_by_email($1, $2, 'owner')",
        [COBALT_ORG.id, SEED_USERS.nadia.email],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.marcus.id,
        "UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.marcus.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.marcus.id,
        "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.priya.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.marcus.id,
        "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.priya.id],
      ),
      "42501",
    );
  });

  it("5. ON DELETE CASCADE vs Direct Delete Harmony: direct audit_logs DELETE & last-owner DELETE fail (42501), while owner deleting non-sandbox org cascades cleanly", async () => {
    // Nadia creates a brand-new non-sandbox organization via RPC
    const createdOrgRes = await harness.queryAsUser<{
      id: string;
      slug: string;
    }>(
      SEED_USERS.nadia.id,
      "SELECT id, slug FROM public.create_organization_with_owner('Meridian Infrastructure Partners', 'meridian-infra-partners', 'GBP', 'Nadia Okafor')",
    );
    const meridianOrgId = createdOrgRes.rows[0]?.id;
    expect(meridianOrgId).toBeDefined();

    // Invite Henrik so Meridian has multiple child rows + multiple audit_logs rows
    await harness.queryAsUser(
      SEED_USERS.nadia.id,
      "SELECT public.add_organization_member_by_email($1, $2, 'deal_lead')",
      [meridianOrgId, SEED_USERS.henrik.email],
    );

    // 5a. Direct DELETE on audit_logs by owner FAILS with 42501
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.nadia.id,
        "DELETE FROM public.audit_logs WHERE organization_id = $1",
        [meridianOrgId],
      ),
      "42501",
    );

    // Even database owner direct DELETE on audit_logs while parent org exists FAILS with 42501!
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "DELETE FROM public.audit_logs WHERE organization_id = $1",
        [meridianOrgId],
      ),
      "42501",
    );

    // 5b. Direct DELETE of last active owner in organization_members FAILS with 42501
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.nadia.id,
        "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
        [meridianOrgId, SEED_USERS.nadia.id],
      ),
      "42501",
    );

    // 5c. Deleting the parent non-sandbox organization as its owner SUCCEEDS and cascades all children!
    const deletedOrg = await harness.queryAsUser<{ id: string }>(
      SEED_USERS.nadia.id,
      "DELETE FROM public.organizations WHERE id = $1 RETURNING id",
      [meridianOrgId],
    );
    expect(deletedOrg.rows).toHaveLength(1);

    const remainingMembers = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1",
      [meridianOrgId],
    );
    const remainingLogs = await harness.queryAsAdmin(
      "SELECT id FROM public.audit_logs WHERE organization_id = $1",
      [meridianOrgId],
    );
    expect(remainingMembers.rows).toHaveLength(0);
    expect(remainingLogs.rows).toHaveLength(0);
  });

  it("6. auth.users ON DELETE SET NULL vs Direct Update Harmony: deleting user sets FKs to NULL cleanly while direct UPDATE while user exists fails (42501)", async () => {
    const ephemeralCreatorId = "77777777-7777-4777-8777-777777777701";
    const ephemeralCoOwnerId = "77777777-7777-4777-8777-777777777702";

    await harness.queryAsAdmin(
      `INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data)
       VALUES
         ($1, 'julian.mercer@borealiscapital.example', now(), '{"full_name":"Julian Mercer","is_sandbox_demo":false}'::jsonb),
         ($2, 'soren.lind@borealiscapital.example', now(), '{"full_name":"Soren Lind","is_sandbox_demo":false}'::jsonb)`,
      [ephemeralCreatorId, ephemeralCoOwnerId],
    );

    // Julian creates Borealis Capital -> sets organizations.created_by = Julian, audit_logs.actor_user_id = Julian
    const orgRes = await harness.queryAsUser<{ id: string }>(
      ephemeralCreatorId,
      "SELECT id FROM public.create_organization_with_owner('Borealis Capital Partners', 'borealis-capital-partners', 'USD', 'Julian Mercer')",
    );
    const borealisOrgId = orgRes.rows[0]!.id;

    // Julian invites Soren as co-owner -> sets organization_members.invited_by = Julian, audit_logs.actor_user_id = Julian
    await harness.queryAsUser(
      ephemeralCreatorId,
      "SELECT public.add_organization_member_by_email($1, 'soren.lind@borealiscapital.example', 'owner')",
      [borealisOrgId],
    );
    await harness.queryAsUser(
      ephemeralCoOwnerId,
      "SELECT id FROM public.accept_organization_invite($1)",
      [borealisOrgId],
    );

    // 6a. Direct UPDATE on organizations.created_by, organization_members.invited_by, or audit_logs while Julian exists MUST FAIL with 42501
    await expectPostgresErrorCode(
      harness.queryAsUser(
        ephemeralCoOwnerId,
        "UPDATE public.organizations SET created_by = NULL WHERE id = $1",
        [borealisOrgId],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "UPDATE public.organizations SET created_by = NULL WHERE id = $1",
        [borealisOrgId],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        ephemeralCoOwnerId,
        "UPDATE public.organization_members SET invited_by = NULL WHERE organization_id = $1 AND user_id = $2",
        [borealisOrgId, ephemeralCoOwnerId],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsUser(
        ephemeralCoOwnerId,
        "UPDATE public.audit_logs SET actor_user_id = NULL WHERE organization_id = $1",
        [borealisOrgId],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "UPDATE public.audit_logs SET action = 'tampered.action' WHERE organization_id = $1",
        [borealisOrgId],
      ),
      "42501",
    );

    const auditCountBeforeDelete = await harness.queryAsAdmin<{ count: string }>(
      "SELECT count(*)::text AS count FROM public.audit_logs WHERE organization_id = $1",
      [borealisOrgId],
    );

    // 6b. Deleting Julian from auth.users SUCCEEDS cleanly:
    //     - Julian's membership row cascades
    //     - organizations.created_by becomes NULL
    //     - Soren's organization_members.invited_by becomes NULL
    //     - Julian's audit_logs.actor_user_id becomes NULL (without spurious organization.updated logs!)
    await harness.queryAsAdmin("DELETE FROM auth.users WHERE id = $1", [
      ephemeralCreatorId,
    ]);

    const orgAfter = await harness.queryAsAdmin<{ created_by: string | null }>(
      "SELECT created_by FROM public.organizations WHERE id = $1",
      [borealisOrgId],
    );
    expect(orgAfter.rows[0]?.created_by).toBeNull();

    const sorenMemberAfter = await harness.queryAsAdmin<{
      invited_by: string | null;
    }>(
      "SELECT invited_by FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [borealisOrgId, ephemeralCoOwnerId],
    );
    expect(sorenMemberAfter.rows[0]?.invited_by).toBeNull();

    const logsAfter = await harness.queryAsAdmin<{
      action: string;
      actor_user_id: string | null;
    }>(
      "SELECT action, actor_user_id FROM public.audit_logs WHERE organization_id = $1 ORDER BY created_at ASC",
      [borealisOrgId],
    );

    // Expect: organization.created (NULL), member.invited (NULL), member.accepted (Soren), member.removed (from Julian's cascade delete), and ZERO spurious organization.updated!
    expect(
      logsAfter.rows.some((row) => row.action === "organization.updated"),
    ).toBe(false);
    expect(
      logsAfter.rows
        .filter(
          (row) =>
            row.action === "organization.created" ||
            row.action === "member.invited",
        )
        .every((row) => row.actor_user_id === null),
    ).toBe(true);
    expect(Number(auditCountBeforeDelete.rows[0]?.count)).toBe(3);
  });

  it("7. Zero Forged Audit Logs: direct INSERT into audit_logs by deal_lead AND by owner BOTH fail (42501), while RPCs & triggers record genuine logs", async () => {
    // deal_lead (Henrik in Cobalt Ridge) direct INSERT fails with 42501
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.henrik.id,
        "INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type) VALUES ($1, $2, 'deal.forged', 'organization')",
        [COBALT_ORG.id, SEED_USERS.henrik.id],
      ),
      "42501",
    );

    // owner (Priya in Cobalt Ridge) direct INSERT ALSO fails with 42501!
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type) VALUES ($1, $2, 'owner.forged', 'organization')",
        [COBALT_ORG.id, SEED_USERS.priya.id],
      ),
      "42501",
    );

    // Genuine settings update by owner triggers unforgeable 'organization.updated' audit entry
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organizations SET base_currency = 'EUR' WHERE id = $1",
      [COBALT_ORG.id],
    );

    const solsticeLogs = await harness.queryAsUser<{
      action: string;
      actor_user_id: string;
    }>(
      SEED_USERS.priya.id,
      "SELECT action, actor_user_id FROM public.audit_logs WHERE organization_id = $1 AND action = 'organization.updated'",
      [COBALT_ORG.id],
    );
    expect(solsticeLogs.rows).toContainEqual({
      action: "organization.updated",
      actor_user_id: SEED_USERS.priya.id,
    });

    // Restore base_currency to USD
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organizations SET base_currency = 'USD' WHERE id = $1",
      [COBALT_ORG.id],
    );
  });

  it("8. Membership lifecycle on a live (non-sandbox) org: invitation -> consented accept -> suspend/reactivate -> role change -> removal, all audited", async () => {
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT public.add_organization_member_by_email($1, $2, 'deal_lead')",
      [COBALT_ORG.id, "  NADIA.OKAFOR@meridianpension.example  "],
    );

    // Pending invitee is NOT a member and sees nothing in the org yet
    const nadiaOrgsBefore = await harness.queryAsUser(
      SEED_USERS.nadia.id,
      "SELECT id FROM public.organizations WHERE id = $1",
      [COBALT_ORG.id],
    );
    expect(nadiaOrgsBefore.rows).toHaveLength(0);
    const nadiaMembersBefore = await harness.queryAsUser(
      SEED_USERS.nadia.id,
      "SELECT id FROM public.organization_members WHERE organization_id = $1",
      [COBALT_ORG.id],
    );
    expect(nadiaMembersBefore.rows).toHaveLength(0);

    // Nadia cannot self-insert / force-activate a member row
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.nadia.id,
        "INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES ($1, $2, 'owner', 'active')",
        [COBALT_ORG.id, SEED_USERS.nadia.id],
      ),
      "42501",
    );

    // Accepting an invitation for an org with no invitation raises P0002 (INVITE_NOT_FOUND)
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.nadia.id,
        "SELECT id FROM public.accept_organization_invite($1)",
        [SEED_ORGS.kestrel.id],
      ),
      "P0002",
    );

    const acceptedRes = await harness.queryAsUser<{
      user_id: string;
      status: string;
      role: string;
    }>(
      SEED_USERS.nadia.id,
      "SELECT user_id, status, role FROM public.accept_organization_invite($1)",
      [COBALT_ORG.id],
    );
    expect(acceptedRes.rows[0]).toEqual({
      user_id: SEED_USERS.nadia.id,
      status: "active",
      role: "deal_lead",
    });

    // Active deal_lead now sees all 5 members and the 'member.accepted' audit log
    const nadiaMembersAfter = await harness.queryAsUser(
      SEED_USERS.nadia.id,
      "SELECT id FROM public.organization_members WHERE organization_id = $1",
      [COBALT_ORG.id],
    );
    expect(nadiaMembersAfter.rows).toHaveLength(5);

    const acceptedAudit = await harness.queryAsUser<{
      action: string;
      actor_user_id: string;
    }>(
      SEED_USERS.nadia.id,
      "SELECT action, actor_user_id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.accepted'",
      [COBALT_ORG.id],
    );
    expect(acceptedAudit.rows).toContainEqual({
      action: "member.accepted",
      actor_user_id: SEED_USERS.nadia.id,
    });

    // Accepting emits no duplicate 'member.status_updated' row
    const statusLogsRightAfterAccept = await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT id FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.status_updated'",
      [COBALT_ORG.id],
    );
    expect(statusLogsRightAfterAccept.rows).toHaveLength(0);

    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, SEED_USERS.nadia.id],
    );
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET status = 'active' WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, SEED_USERS.nadia.id],
    );

    // 'invited' can never be (re)introduced on a member row
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "UPDATE public.organization_members SET status = 'invited' WHERE organization_id = $1 AND user_id = $2",
        [COBALT_ORG.id, SEED_USERS.nadia.id],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES ($1, $2, 'external_lp', 'invited')",
        [SEED_ORGS.kestrel.id, SEED_USERS.nadia.id],
      ),
      "23514",
    );

    const statusUpdatedLogs = await harness.queryAsUser<{
      metadata: {
        target_user_id: string;
        previous_status: string;
        new_status: string;
      };
    }>(
      SEED_USERS.priya.id,
      "SELECT metadata FROM public.audit_logs WHERE organization_id = $1 AND action = 'member.status_updated' ORDER BY created_at ASC",
      [COBALT_ORG.id],
    );
    expect(statusUpdatedLogs.rows.map((r) => r.metadata)).toEqual([
      {
        target_user_id: SEED_USERS.nadia.id,
        previous_status: "active",
        new_status: "suspended",
      },
      {
        target_user_id: SEED_USERS.nadia.id,
        previous_status: "suspended",
        new_status: "active",
      },
    ]);

    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "UPDATE public.organization_members SET role = 'external_lp' WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, SEED_USERS.nadia.id],
    );
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, SEED_USERS.nadia.id],
    );

    const lifecycleLogs = await harness.queryAsUser<{ action: string }>(
      SEED_USERS.priya.id,
      "SELECT action FROM public.audit_logs WHERE organization_id = $1",
      [COBALT_ORG.id],
    );
    const actions = lifecycleLogs.rows.map((r) => r.action);
    expect(actions).toContain("member.invited");
    expect(actions).toContain("member.accepted");
    expect(actions).toContain("member.status_updated");
    expect(actions).toContain("member.role_updated");
    expect(actions).toContain("member.removed");
  });

  it("9. Sandbox Immutability: is_sandbox = true cannot be edited/deleted/invited/modified, and is_sandbox_demo user cannot call create_organization_with_owner", async () => {
    // Elena is owner of Redwood Crest Capital (is_sandbox = true) AND has raw_user_meta_data.is_sandbox_demo = true
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "UPDATE public.organizations SET name = 'Tampered Redwood' WHERE id = $1",
        [SEED_ORGS.redwoodSandbox.id],
      ),
      "42501",
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "DELETE FROM public.organizations WHERE id = $1",
        [SEED_ORGS.redwoodSandbox.id],
      ),
      "42501",
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "SELECT public.add_organization_member_by_email($1, $2, 'deal_lead')",
        [SEED_ORGS.redwoodSandbox.id, SEED_USERS.nadia.email],
      ),
      "42501",
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "UPDATE public.organization_members SET role = 'deal_lead' WHERE organization_id = $1 AND user_id = $2",
        [SEED_ORGS.redwoodSandbox.id, SEED_USERS.marcus.id],
      ),
      "42501",
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
        [SEED_ORGS.redwoodSandbox.id, SEED_USERS.claire.id],
      ),
      "42501",
    );

    // Sandbox demo user (Elena, is_sandbox_demo = true) CANNOT create new organizations
    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "SELECT id FROM public.create_organization_with_owner('Sandbox Escape Attempt', 'sandbox-escape-attempt', 'USD', 'Elena Vance')",
      ),
      "42501",
    );
  });

  it("10. Sandbox auth.users RI harmony + tamper-proof raw_app_meta_data.is_sandbox_demo & malformed metadata resilience", async () => {
    const sandboxCreatorId = "88888888-8888-4888-8888-888888888801";
    const sandboxPeerId = "88888888-8888-4888-8888-888888888802";
    const sandboxOrgId = "88888888-8888-4888-8888-888888888810";

    await harness.queryAsAdmin(
      `INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
       VALUES
         ($1, 'creator.sandbox@cascadetest.example', '{"is_sandbox_demo":true}'::jsonb, '{"full_name":"Sandbox Creator"}'::jsonb),
         ($2, 'peer.sandbox@cascadetest.example', '{"is_sandbox_demo":true}'::jsonb, '{"full_name":"Sandbox Peer"}'::jsonb)`,
      [sandboxCreatorId, sandboxPeerId],
    );

    await harness.queryAsAdmin(
      `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
       VALUES ($1, 'Synthetic Sandbox Cascade Org', 'synthetic-sandbox-cascade-org', 'USD', true, $2)`,
      [sandboxOrgId, sandboxCreatorId],
    );

    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, display_name, invited_by)
       VALUES
         ($1, $2, 'creator.sandbox@cascadetest.example', 'owner', 'active', 'Sandbox Creator', $2),
         ($1, $3, 'peer.sandbox@cascadetest.example', 'admin', 'active', 'Sandbox Peer', $2)`,
      [sandboxOrgId, sandboxCreatorId, sandboxPeerId],
    );

    await harness.queryAsAdmin(
      `INSERT INTO public.audit_logs (organization_id, actor_user_id, action, entity_type, entity_id)
       VALUES ($1, $2, 'organization.created', 'organization', $1)`,
      [sandboxOrgId, sandboxCreatorId],
    );

    // Direct UPDATE/DELETE on the sandbox org & its members while sandboxCreatorId exists MUST STILL FAIL with 42501
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "UPDATE public.organizations SET created_by = NULL WHERE id = $1",
        [sandboxOrgId],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "UPDATE public.organization_members SET invited_by = NULL WHERE organization_id = $1 AND user_id = $2",
        [sandboxOrgId, sandboxPeerId],
      ),
      "42501",
    );
    await expectPostgresErrorCode(
      harness.queryAsAdmin(
        "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
        [sandboxOrgId, sandboxCreatorId],
      ),
      "42501",
    );

    // Deleting sandboxCreatorId from auth.users SUCCEEDS cleanly across created_by, invited_by, user_id, and actor_user_id!
    await harness.queryAsAdmin("DELETE FROM auth.users WHERE id = $1", [
      sandboxCreatorId,
    ]);

    const sandboxOrgAfter = await harness.queryAsAdmin<{
      created_by: string | null;
    }>("SELECT created_by FROM public.organizations WHERE id = $1", [
      sandboxOrgId,
    ]);
    expect(sandboxOrgAfter.rows[0]?.created_by).toBeNull();

    const creatorMemberAfter = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [sandboxOrgId, sandboxCreatorId],
    );
    expect(creatorMemberAfter.rows).toHaveLength(0);

    const peerMemberAfter = await harness.queryAsAdmin<{
      invited_by: string | null;
    }>(
      "SELECT invited_by FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [sandboxOrgId, sandboxPeerId],
    );
    expect(peerMemberAfter.rows[0]?.invited_by).toBeNull();

    const createdAuditAfter = await harness.queryAsAdmin<{
      actor_user_id: string | null;
    }>(
      "SELECT actor_user_id FROM public.audit_logs WHERE organization_id = $1 AND action = 'organization.created'",
      [sandboxOrgId],
    );
    expect(createdAuditAfter.rows[0]?.actor_user_id).toBeNull();

    // Tamper-proof raw_app_meta_data.is_sandbox_demo blocks org creation even if raw_user_meta_data is false or "not-a-bool"
    const spoofedFalseUserId = "88888888-8888-4888-8888-888888888803";
    const malformedSandboxUserId = "88888888-8888-4888-8888-888888888804";
    const malformedNormalUserId = "88888888-8888-4888-8888-888888888805";

    await harness.queryAsAdmin(
      `INSERT INTO auth.users (id, email, raw_app_meta_data, raw_user_meta_data)
       VALUES
         ($1, 'spoof.false@redwoodcrest.example', '{"is_sandbox_demo":true}'::jsonb, '{"is_sandbox_demo":false,"full_name":"Spoof False"}'::jsonb),
         ($2, 'spoof.malformed@redwoodcrest.example', '{"is_sandbox_demo":true}'::jsonb, '{"is_sandbox_demo":"not-a-bool","full_name":"Spoof Malformed"}'::jsonb),
         ($3, 'normal.malformed@borealisendowment.example', '{}'::jsonb, '{"is_sandbox_demo":"not-a-bool","full_name":"Normal Principal"}'::jsonb)`,
      [spoofedFalseUserId, malformedSandboxUserId, malformedNormalUserId],
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(
        spoofedFalseUserId,
        "SELECT id FROM public.create_organization_with_owner('Spoof False Org', 'spoof-false-org', 'USD')",
      ),
      "42501",
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(
        malformedSandboxUserId,
        "SELECT id FROM public.create_organization_with_owner('Spoof Malformed Org', 'spoof-malformed-org', 'USD')",
      ),
      "42501",
    );

    const normalCreated = await harness.queryAsUser<{ slug: string }>(
      malformedNormalUserId,
      "SELECT slug FROM public.create_organization_with_owner('Aurora Heritage Capital', 'aurora-heritage-capital', 'USD')",
    );
    expect(normalCreated.rows[0]?.slug).toBe("aurora-heritage-capital");
  });

  it("11. Last-owner protection (serialised via organization row lock): sole owner cannot demote/suspend/remove self; succeeds once a second owner exists", async () => {
    const created = await harness.queryAsUser<{ id: string }>(
      SEED_USERS.henrik.id,
      "SELECT id FROM public.create_organization_with_owner('Larch Hollow Capital', 'larch-hollow-capital', 'USD', 'Henrik Lindqvist')",
    );
    const orgId = created.rows[0]!.id;

    for (const sql of [
      "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
      "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2",
      "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
    ]) {
      await expect(
        harness.queryAsUser(SEED_USERS.henrik.id, sql, [orgId, SEED_USERS.henrik.id]),
      ).rejects.toMatchObject({
        code: "42501",
        message: expect.stringContaining("LAST_OWNER_PROTECTED"),
      });
    }

    await harness.queryAsUser(
      SEED_USERS.henrik.id,
      "SELECT public.add_organization_member_by_email($1, $2, 'owner')",
      [orgId, SEED_USERS.marcus.email],
    );
    await harness.queryAsUser(
      SEED_USERS.marcus.id,
      "SELECT id FROM public.accept_organization_invite($1)",
      [orgId],
    );

    // Two active owners: Henrik may now step down...
    const demoted = await harness.queryAsUser(
      SEED_USERS.henrik.id,
      "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2 RETURNING id",
      [orgId, SEED_USERS.henrik.id],
    );
    expect(demoted.rows).toHaveLength(1);

    // ...and Marcus (now the last owner) is protected.
    await expect(
      harness.queryAsUser(
        SEED_USERS.marcus.id,
        "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
        [orgId, SEED_USERS.marcus.id],
      ),
    ).rejects.toMatchObject({
      code: "42501",
      message: expect.stringContaining("LAST_OWNER_PROTECTED"),
    });

    // Cascade delete of the whole org still works with the FOR UPDATE branch present.
    const del = await harness.queryAsUser(
      SEED_USERS.marcus.id,
      "DELETE FROM public.organizations WHERE id = $1 RETURNING id",
      [orgId],
    );
    expect(del.rows).toHaveLength(1);
  });
});
