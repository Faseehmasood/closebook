import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COBALT_ORG,
  createPGliteSupabaseHarness,
  expectPostgresErrorCode,
  isBlocked,
  type PGliteSupabaseHarness,
  SEED_ORGS,
  SEED_USERS,
  seedCobaltRidgeOrg,
} from "./helpers/pglite-supabase-harness";

describe("Cycle 2 Retry 1: sandbox demo user (Elena) isolation across ALL of her organizations", () => {
  let harness: PGliteSupabaseHarness;
  const sandboxOrgs = [SEED_ORGS.redwoodSandbox, SEED_ORGS.solstice] as const;

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await seedCobaltRidgeOrg(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  it("seed invariant: every membership of every is_sandbox_demo user is inside an is_sandbox = true organization", async () => {
    const demoUsers = await harness.queryAsAdmin<{ id: string }>(
      `SELECT id FROM auth.users
       WHERE COALESCE(raw_app_meta_data ->> 'is_sandbox_demo', '') = 'true'
          OR COALESCE(raw_user_meta_data ->> 'is_sandbox_demo', '') = 'true'`,
    );
    expect(demoUsers.rows.map((r) => r.id)).toEqual([SEED_USERS.elena.id]);

    const leaks = await harness.queryAsAdmin(
      `SELECT om.organization_id
       FROM public.organization_members om
       JOIN public.organizations o ON o.id = om.organization_id
       JOIN auth.users u ON u.id = om.user_id
       WHERE (COALESCE(u.raw_app_meta_data ->> 'is_sandbox_demo', '') = 'true'
              OR COALESCE(u.raw_user_meta_data ->> 'is_sandbox_demo', '') = 'true')
         AND NOT o.is_sandbox`,
    );
    expect(leaks.rows).toHaveLength(0);

    const elenaMemberships = await harness.queryAsAdmin<{ slug: string; is_sandbox: boolean }>(
      `SELECT o.slug, o.is_sandbox FROM public.organization_members om
       JOIN public.organizations o ON o.id = om.organization_id
       WHERE om.user_id = $1 ORDER BY o.slug`,
      [SEED_USERS.elena.id],
    );
    expect(elenaMemberships.rows).toEqual([
      { slug: "redwood-crest-capital", is_sandbox: true },
      { slug: "solstice-municipal-partners", is_sandbox: true },
    ]);
  });

  it("cannot update either organization", async () => {
    for (const org of sandboxOrgs) {
      expect(
        await isBlocked(
          harness.queryAsUser(
            SEED_USERS.elena.id,
            "UPDATE public.organizations SET name = 'Tampered Name', base_currency = 'EUR' WHERE id = $1 RETURNING id",
            [org.id],
          ),
        ),
      ).toBe(true);
      expect(
        await isBlocked(
          harness.queryAsUser(
            SEED_USERS.elena.id,
            "DELETE FROM public.organizations WHERE id = $1 RETURNING id",
            [org.id],
          ),
        ),
      ).toBe(true);
    }
    const names = await harness.queryAsAdmin<{ name: string }>(
      "SELECT name FROM public.organizations WHERE id = ANY($1::uuid[]) ORDER BY name",
      [sandboxOrgs.map((o) => o.id)],
    );
    expect(names.rows.map((r) => r.name)).toEqual([
      "Redwood Crest Capital",
      "Solstice Municipal Partners",
    ]);
  });

  it("cannot insert, update (including her own display_name, role, status) or delete members in either organization", async () => {
    for (const org of sandboxOrgs) {
      await expectPostgresErrorCode(
        harness.queryAsUser(
          SEED_USERS.elena.id,
          "INSERT INTO public.organization_members (organization_id, user_id, role, status) VALUES ($1, $2, 'external_lp', 'active')",
          [org.id, SEED_USERS.nadia.id],
        ),
        "42501",
      );

      for (const sql of [
        "UPDATE public.organization_members SET display_name = 'Elena Hijack' WHERE organization_id = $1 AND user_id = $2 RETURNING id",
        "UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2 RETURNING id",
        "UPDATE public.organization_members SET status = 'suspended' WHERE organization_id = $1 AND user_id = $2 RETURNING id",
      ]) {
        expect(
          await isBlocked(harness.queryAsUser(SEED_USERS.elena.id, sql, [org.id, SEED_USERS.elena.id])),
        ).toBe(true);
      }

      // Other members (including the sandbox peers) are untouchable too.
      expect(
        await isBlocked(
          harness.queryAsUser(
            SEED_USERS.elena.id,
            "UPDATE public.organization_members SET role = 'external_lp' WHERE organization_id = $1 AND user_id <> $2 RETURNING id",
            [org.id, SEED_USERS.elena.id],
          ),
        ),
      ).toBe(true);
      expect(
        await isBlocked(
          harness.queryAsUser(
            SEED_USERS.elena.id,
            "DELETE FROM public.organization_members WHERE organization_id = $1 RETURNING id",
            [org.id],
          ),
        ),
      ).toBe(true);
    }

    const elena = await harness.queryAsAdmin<{ display_name: string; role: string; status: string }>(
      "SELECT display_name, role, status FROM public.organization_members WHERE user_id = $1 ORDER BY role",
      [SEED_USERS.elena.id],
    );
    expect(elena.rows).toEqual([
      { display_name: "Elena Vance", role: "owner", status: "active" },
      { display_name: "Elena Vance", role: "deal_lead", status: "active" },
    ]);
    const memberCount = await harness.queryAsAdmin<{ c: string }>(
      "SELECT count(*)::text AS c FROM public.organization_members WHERE organization_id = ANY($1::uuid[])",
      [sandboxOrgs.map((o) => o.id)],
    );
    expect(Number(memberCount.rows[0]?.c)).toBe(7);
  });

  it("cannot invite in either organization or create organizations; cannot read auth.users", async () => {
    for (const org of sandboxOrgs) {
      await expectPostgresErrorCode(
        harness.queryAsUser(
          SEED_USERS.elena.id,
          "SELECT public.add_organization_member_by_email($1, 'new.guest@alderbrook.example', 'external_lp')",
          [org.id],
        ),
        "42501",
      );
    }
    const stray = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_invitations WHERE email = 'new.guest@alderbrook.example'",
    );
    expect(stray.rows).toHaveLength(0);

    await expectPostgresErrorCode(
      harness.queryAsUser(
        SEED_USERS.elena.id,
        "SELECT id FROM public.create_organization_with_owner('Sandbox Escape Capital', 'sandbox-escape-capital', 'USD', 'Elena Vance')",
      ),
      "42501",
    );
    const created = await harness.queryAsAdmin(
      "SELECT id FROM public.organizations WHERE slug = 'sandbox-escape-capital'",
    );
    expect(created.rows).toHaveLength(0);

    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.elena.id, "SELECT raw_app_meta_data FROM auth.users"),
      "42501",
    );
  });

  it("cannot accept invitations (real or planted) and never lists them; no membership is created", async () => {
    // A live organization legitimately invites Elena's address.
    await harness.queryAsUser(
      SEED_USERS.priya.id,
      "SELECT public.add_organization_member_by_email($1, $2, 'deal_lead')",
      [COBALT_ORG.id, SEED_USERS.elena.email],
    );

    await expectPostgresErrorCode(
      harness.queryAsUser(SEED_USERS.elena.id, "SELECT id FROM public.accept_organization_invite($1)", [
        COBALT_ORG.id,
      ]),
      "42501",
    );

    // Planted invitations for her address in the sandbox organizations are not honoured either.
    for (const org of sandboxOrgs) {
      await harness.queryAsAdmin(
        "INSERT INTO public.organization_invitations (organization_id, email, role, invited_by) VALUES ($1, $2, 'owner', $3) ON CONFLICT DO NOTHING",
        [org.id, SEED_USERS.elena.email, SEED_USERS.priya.id],
      );
      await expect(
        harness.queryAsUser(SEED_USERS.elena.id, "SELECT id FROM public.accept_organization_invite($1)", [
          org.id,
        ]),
      ).rejects.toMatchObject({ code: expect.stringMatching(/^(42501|P0002)$/) });
    }

    const list = await harness.queryAsUser(
      SEED_USERS.elena.id,
      "SELECT invitation_id FROM public.list_my_pending_invitations()",
    );
    expect(list.rows).toHaveLength(0);

    const membership = await harness.queryAsAdmin(
      "SELECT id FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [COBALT_ORG.id, SEED_USERS.elena.id],
    );
    expect(membership.rows).toHaveLength(0);
    const leaks = await harness.queryAsAdmin(
      `SELECT om.id FROM public.organization_members om JOIN public.organizations o ON o.id = om.organization_id
       WHERE om.user_id = $1 AND NOT o.is_sandbox`,
      [SEED_USERS.elena.id],
    );
    expect(leaks.rows).toHaveLength(0);
  });
});
