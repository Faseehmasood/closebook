import type { Transaction } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPGliteSupabaseHarness,
  createSyntheticAuthUser,
  expectPostgresErrorCode,
  type PGliteSupabaseHarness,
  SEED_USERS,
} from "./helpers/pglite-supabase-harness";

const ORG = {
  id: "22222222-2222-4222-8222-222222222206",
  slug: "juniper-hollow-partners",
} as const;

const OWNER2 = {
  id: "77777777-7777-4777-8777-777777777701",
  email: "second.owner@juniperhollow.example",
} as const;

/**
 * Single-connection regression coverage for Cycle 2 Retry 2 (L-B): the member BEFORE UPDATE /
 * BEFORE DELETE triggers take the organization row lock and only THEN read the actor's role and
 * apply every authority check. PGlite is single-connection, so these tests do NOT exercise a
 * concurrent lock wait. They prove the weaker, deterministic property that the actor's authority
 * is read at trigger time (never cached from an earlier statement): an actor whose authority was
 * removed earlier in the SAME transaction/session is rejected. The real two-connection and
 * deadlock (40P01) behaviour is pending real-Supabase verification.
 */
describe("Cycle 2 Retry 2 (L-B): member triggers re-read the actor's authority", () => {
  let harness: PGliteSupabaseHarness;

  /**
   * Switches the JWT identity inside an open transaction. With `triggerOnly`, the session stays the
   * superuser (RLS bypassed) while `auth.uid()` is still the given user, so the statement reaches the
   * BEFORE UPDATE/DELETE trigger instead of being silently filtered to zero rows by RLS.
   */
  async function actAs(tx: Transaction, userId: string, triggerOnly = false): Promise<void> {
    await tx.exec("RESET ROLE;");
    if (!triggerOnly) {
      await tx.exec("SET LOCAL ROLE authenticated;");
    }
    await tx.query(
      "SELECT set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true);",
      [userId, JSON.stringify({ sub: userId, role: "authenticated", aud: "authenticated" })],
    );
  }

  async function roleOf(userId: string): Promise<string | undefined> {
    const res = await harness.queryAsAdmin<{ role: string }>(
      "SELECT role::text AS role FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, userId],
    );
    return res.rows[0]?.role;
  }

  async function resetRoles(): Promise<void> {
    // Admin (superuser) bypasses RLS but not triggers; the triggers allow it only with an authenticated actor,
    // so reseed membership rows directly instead.
    await harness.queryAsAdmin("DELETE FROM public.organizations WHERE id = $1", [ORG.id]);
    await seed();
  }

  async function seed(): Promise<void> {
    await harness.queryAsAdmin(
      `INSERT INTO public.organizations (id, name, slug, base_currency, is_sandbox, created_by)
       VALUES ($1, 'Juniper Hollow Partners', $2, 'USD', false, $3)`,
      [ORG.id, ORG.slug, SEED_USERS.priya.id],
    );
    await harness.queryAsAdmin(
      `INSERT INTO public.organization_members (organization_id, user_id, email, role, status, invited_by)
       VALUES
         ($1, $2, $6, 'owner', 'active', $2),
         ($1, $3, $7, 'admin', 'active', $2),
         ($1, $4, $8, 'deal_lead', 'active', $2),
         ($1, $5, $9, 'external_lp', 'active', $2),
         ($1, $10, $11, 'owner', 'active', $2)`,
      [
        ORG.id,
        SEED_USERS.priya.id,
        SEED_USERS.marcus.id,
        SEED_USERS.henrik.id,
        SEED_USERS.claire.id,
        SEED_USERS.priya.email,
        SEED_USERS.marcus.email,
        SEED_USERS.henrik.email,
        SEED_USERS.claire.email,
        OWNER2.id,
        OWNER2.email,
      ],
    );
  }

  beforeAll(async () => {
    harness = await createPGliteSupabaseHarness();
    await createSyntheticAuthUser(harness, { id: OWNER2.id, email: OWNER2.email });
    await seed();
  });

  afterAll(async () => {
    await harness.close();
  });

  it("an admin demoted earlier in the same transaction can no longer change another member's role (BEFORE UPDATE)", async () => {
    await resetRoles();
    await expectPostgresErrorCode(
      harness.db.transaction(async (tx) => {
        await actAs(tx, SEED_USERS.priya.id);
        await tx.query(
          "UPDATE public.organization_members SET role = 'deal_lead' WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, SEED_USERS.marcus.id],
        );
        // Marcus' admin authority was just removed in this very transaction.
        await actAs(tx, SEED_USERS.marcus.id, true);
        await tx.query(
          "UPDATE public.organization_members SET role = 'external_lp' WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, SEED_USERS.henrik.id],
        );
      }),
      "42501",
    );
    // The whole transaction rolled back: nothing changed.
    expect(await roleOf(SEED_USERS.marcus.id)).toBe("admin");
    expect(await roleOf(SEED_USERS.henrik.id)).toBe("deal_lead");
  });

  it("an owner demoted to admin earlier in the same transaction can no longer grant the owner role", async () => {
    await resetRoles();
    await expectPostgresErrorCode(
      harness.db.transaction(async (tx) => {
        await actAs(tx, SEED_USERS.priya.id);
        await tx.query(
          "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, OWNER2.id],
        );
        await actAs(tx, OWNER2.id, true);
        await tx.query(
          "UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, SEED_USERS.henrik.id],
        );
      }),
      "42501",
    );
    expect(await roleOf(OWNER2.id)).toBe("owner");
    expect(await roleOf(SEED_USERS.henrik.id)).toBe("deal_lead");
  });

  it("a member removed earlier in the same transaction can no longer remove anyone (BEFORE DELETE)", async () => {
    await resetRoles();
    await expectPostgresErrorCode(
      harness.db.transaction(async (tx) => {
        await actAs(tx, SEED_USERS.priya.id);
        await tx.query(
          "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, SEED_USERS.marcus.id],
        );
        await actAs(tx, SEED_USERS.marcus.id, true);
        await tx.query(
          "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, SEED_USERS.claire.id],
        );
      }),
      "42501",
    );
    expect(await roleOf(SEED_USERS.marcus.id)).toBe("admin");
    expect(await roleOf(SEED_USERS.claire.id)).toBe("external_lp");
  });

  it("an owner demoted earlier in the same transaction can no longer remove the other owner (admin cannot touch owners)", async () => {
    await resetRoles();
    await expectPostgresErrorCode(
      harness.db.transaction(async (tx) => {
        await actAs(tx, SEED_USERS.priya.id);
        await tx.query(
          "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, OWNER2.id],
        );
        await actAs(tx, OWNER2.id, true);
        await tx.query(
          "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
          [ORG.id, SEED_USERS.priya.id],
        );
      }),
      "42501",
    );
    expect(await roleOf(SEED_USERS.priya.id)).toBe("owner");
    expect(await roleOf(OWNER2.id)).toBe("owner");
  });

  it("the last-owner guard still holds after the lock reorder, with unchanged error codes", async () => {
    await resetRoles();
    // Two owners: one may step down.
    await harness.queryAsUser(
      OWNER2.id,
      "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
      [ORG.id, OWNER2.id],
    );
    // One owner left: neither demotion nor removal is allowed.
    await expect(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2",
        [ORG.id, SEED_USERS.priya.id],
      ),
    ).rejects.toMatchObject({ code: "42501", message: expect.stringContaining("LAST_OWNER_PROTECTED") });
    await expect(
      harness.queryAsUser(
        SEED_USERS.priya.id,
        "DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2",
        [ORG.id, SEED_USERS.priya.id],
      ),
    ).rejects.toMatchObject({ code: "42501", message: expect.stringContaining("LAST_OWNER_PROTECTED") });
    // Non-owner self-escalation still blocked.
    await expect(
      harness.queryAsUser(
        SEED_USERS.henrik.id,
        "UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2",
        [ORG.id, SEED_USERS.henrik.id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
