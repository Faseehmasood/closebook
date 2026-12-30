import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateServerSupabaseClient,
  mockGetUser,
  mockSignInWithPassword,
  mockSignUp,
  mockSignOut,
  mockRpc,
  mockFrom,
  mockRevalidatePath,
} = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockSignInWithPassword: vi.fn(),
  mockSignUp: vi.fn(),
  mockSignOut: vi.fn(),
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockRevalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}));

import {
  signInSandboxAction,
  signInWithPasswordAction,
  signOutAction,
  signUpAction,
} from "@/actions/auth";
import {
  acceptOrganizationInviteAction,
  addOrganizationMemberAction,
  createOrganizationAction,
  removeOrganizationMemberAction,
  updateOrganizationAction,
  updateOrganizationMemberRoleAction,
} from "@/actions/organizations";
import {
  getCurrentAuthUser,
  isSandboxDemoConfigured,
} from "@/lib/services/auth";
import {
  getWorkspaceContextBySlug,
  listOrganizationAuditLogs,
  listOrganizationMembers,
  listPendingUserInvitations,
  listUserMemberships,
} from "@/lib/services/organizations";

const VALID_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
const VALID_PUBLISHABLE_KEY = "sb_publishable_redwood_crest_public_key_001";

const ELENA_ID = "11111111-1111-4111-8111-111111111101";
const PRIYA_ID = "11111111-1111-4111-8111-111111111103";
const NADIA_ID = "11111111-1111-4111-8111-111111111106";
const SOLSTICE_ORG_ID = "22222222-2222-4222-8222-222222222202";
const MARCUS_MEMBER_ID = "33333333-3333-4333-8333-333333333305";

describe("Cycle 2 Auth Server Actions & Auth Read Services", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    delete process.env.SANDBOX_DEMO_EMAIL;
    delete process.env.SANDBOX_DEMO_PASSWORD;

    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: {
        getUser: mockGetUser,
        signInWithPassword: mockSignInWithPassword,
        signUp: mockSignUp,
        signOut: mockSignOut,
      },
      rpc: mockRpc,
      from: mockFrom,
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("rejects invalid signIn & signUp payloads via Zod before touching Supabase", async () => {
    const badSignIn = await signInWithPasswordAction({
      email: "not-an-email",
      password: "short",
    });
    expect(badSignIn.success).toBe(false);
    if (!badSignIn.success) {
      expect(badSignIn.code).toBe("VALIDATION_ERROR");
      expect(badSignIn.fieldErrors?.["email"]).toBeDefined();
      expect(badSignIn.fieldErrors?.["password"]).toBeDefined();
    }

    const badSignUp = await signUpAction({
      fullName: "A",
      email: "invalid",
      password: "weak",
    });
    expect(badSignUp.success).toBe(false);
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("authenticates signInWithPasswordAction, sanitizes redirectTo, and masks credential failures", async () => {
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: PRIYA_ID } },
      error: null,
    });

    const ok = await signInWithPasswordAction({
      email: "Priya.Nair@SolsticeMunicipal.example",
      password: "ValidPassword123",
      next: "//evil.example/steal",
    });
    expect(ok).toEqual({
      success: true,
      data: { redirectTo: "/app" },
    });
    expect(mockSignInWithPassword).toHaveBeenCalledWith({
      email: "priya.nair@solsticemunicipal.example",
      password: "ValidPassword123",
    });

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: null },
      error: { message: "User not found in auth.users" },
    });
    const failed = await signInWithPasswordAction({
      email: "unknown@solsticemunicipal.example",
      password: "ValidPassword123",
    });
    expect(failed).toEqual({
      success: false,
      error: "Invalid email address or password.",
      code: "INVALID_CREDENTIALS",
    });
  });

  it("handles signInSandboxAction configuration checks, canonical redwood slug resolution, and local signOutAction", async () => {
    expect(isSandboxDemoConfigured()).toBe(false);
    const unconfigured = await signInSandboxAction();
    expect(unconfigured).toEqual({
      success: false,
      error:
        "Interactive sandbox demo credentials are not configured in this environment.",
      code: "SANDBOX_NOT_CONFIGURED",
    });

    process.env.SANDBOX_DEMO_EMAIL = "elena.vance@redwoodcrest.example";
    process.env.SANDBOX_DEMO_PASSWORD = "SandboxDemoPassword2026!";
    expect(isSandboxDemoConfigured()).toBe(true);

    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: ELENA_ID } },
      error: null,
    });
    mockFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: async () => ({
            data: [
              {
                organizations: {
                  slug: "solstice-municipal-partners",
                  is_sandbox: false,
                },
              },
              {
                organizations: {
                  slug: "redwood-crest-capital",
                  is_sandbox: true,
                },
              },
            ],
            error: null,
          }),
        }),
      }),
    });

    const sandboxOk = await signInSandboxAction();
    expect(sandboxOk).toEqual({
      success: true,
      data: { redirectTo: "/app/redwood-crest-capital" },
    });

    mockSignOut.mockResolvedValueOnce({ error: null });
    const signedOut = await signOutAction();
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(signedOut).toEqual({
      success: true,
      data: { redirectTo: "/login" },
    });
  });

  it("maps getCurrentAuthUser metadata including is_sandbox_demo", async () => {
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: ELENA_ID,
          email: "Elena.Vance@RedwoodCrest.example",
          user_metadata: {
            full_name: "Elena Vance",
            is_sandbox_demo: true,
          },
        },
      },
      error: null,
    });

    const user = await getCurrentAuthUser();
    expect(user).toEqual({
      id: ELENA_ID,
      email: "elena.vance@redwoodcrest.example",
      fullName: "Elena Vance",
      isSandboxDemo: true,
    });

    // Enforces admin-only app_metadata.is_sandbox_demo even when user_metadata.is_sandbox_demo is tampered to false
    mockGetUser.mockResolvedValueOnce({
      data: {
        user: {
          id: ELENA_ID,
          email: "Elena.Vance@RedwoodCrest.example",
          app_metadata: {
            provider: "email",
            is_sandbox_demo: true,
          },
          user_metadata: {
            full_name: "Elena Vance",
            is_sandbox_demo: false,
          },
        },
      },
      error: null,
    });

    const appMetaSandboxUser = await getCurrentAuthUser();
    expect(appMetaSandboxUser?.isSandboxDemo).toBe(true);
  });
});

describe("signInSandboxAction fails closed outside sandbox workspaces", () => {
  const savedEnv = { ...process.env };

  const FAILURE = {
    success: false,
    error:
      "Unable to launch the sandbox demo session. Verify sandbox seed users and credentials.",
    code: "SANDBOX_AUTH_FAILED",
  };

  interface LookupResult {
    data: unknown;
    error: { message: string } | null;
  }

  function mockLookup(run: () => Promise<LookupResult>): void {
    mockFrom.mockReturnValueOnce({
      select: () => ({ eq: () => ({ eq: run }) }),
    });
  }

  function membership(
    slug: string,
    isSandbox: boolean,
  ): { organizations: { slug: string; is_sandbox: boolean } } {
    return { organizations: { slug, is_sandbox: isSandbox } };
  }

  function expectOnlyLocalSignOut(): void {
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mockSignOut).not.toHaveBeenCalledWith({ scope: "global" });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    process.env.SANDBOX_DEMO_EMAIL = "elena.vance@redwoodcrest.example";
    process.env.SANDBOX_DEMO_PASSWORD = "SandboxDemoPassword2026!";

    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: {
        signInWithPassword: mockSignInWithPassword,
        signOut: mockSignOut,
      },
      from: mockFrom,
    });
    mockSignInWithPassword.mockResolvedValue({
      data: { user: { id: ELENA_ID } },
      error: null,
    });
    mockSignOut.mockResolvedValue({ error: null });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("uses another sandbox when the canonical slug is not a sandbox, without signing out", async () => {
    mockLookup(async () => ({
      data: [
        membership("redwood-crest-capital", false),
        membership("solstice-municipal-partners", true),
      ],
      error: null,
    }));

    expect(await signInSandboxAction()).toEqual({
      success: true,
      data: { redirectTo: "/app/solstice-municipal-partners" },
    });
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<LookupResult>]>([
    [
      "only non-sandbox workspaces (including the canonical slug)",
      async () => ({
        data: [
          membership("redwood-crest-capital", false),
          membership("kestrel-heritage-office", false),
        ],
        error: null,
      }),
    ],
    ["no memberships", async () => ({ data: [], error: null })],
    ["null rows", async () => ({ data: null, error: null })],
    [
      "a query error, even alongside a sandbox row",
      async () => ({
        data: [membership("redwood-crest-capital", true)],
        error: { message: "permission denied" },
      }),
    ],
    [
      "a malformed row",
      async () => ({
        data: [{ organizations: { slug: "redwood-crest-capital" } }],
        error: null,
      }),
    ],
    [
      "a thrown lookup error",
      async () => {
        throw new Error("network down");
      },
    ],
  ])("fails with a local sign-out on %s", async (_label, run) => {
    mockLookup(run);

    expect(await signInSandboxAction()).toEqual(FAILURE);
    expectOnlyLocalSignOut();
  });

  it.each<[string, () => Promise<{ error: { message: string } | null }>]>([
    ["returns an error", async () => ({ error: { message: "boom" } })],
    [
      "throws",
      async () => {
        throw new Error("boom");
      },
    ],
  ])("still returns SANDBOX_AUTH_FAILED when sign-out %s", async (_label, signOut) => {
    mockLookup(async () => ({ data: [], error: null }));
    mockSignOut.mockImplementation(signOut);

    expect(await signInSandboxAction()).toEqual(FAILURE);
    expectOnlyLocalSignOut();
  });
});

describe("Cycle 2 Organization Server Actions & Read Services", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";

    mockGetUser.mockResolvedValue({
      data: {
        user: {
          id: PRIYA_ID,
          email: "priya.nair@solsticemunicipal.example",
        },
      },
      error: null,
    });

    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: {
        getUser: mockGetUser,
      },
      rpc: mockRpc,
      from: mockFrom,
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("blocks invalid organization action payloads via Zod before calling Supabase", async () => {
    const badCreate = await createOrganizationAction({
      name: "X",
      slug: "admin",
      baseCurrency: "USD",
    });
    expect(badCreate.success).toBe(false);

    const badInvite = await addOrganizationMemberAction({
      organizationId: "bad-uuid",
      email: "bad-email",
      role: "deal_lead",
    });
    expect(badInvite.success).toBe(false);

    const badAccept = await acceptOrganizationInviteAction({
      organizationId: "not-a-uuid",
    });
    expect(badAccept.success).toBe(false);

    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });

  it("creates organizations via RPC and maps duplicate-slug (23505) & sandbox errors", async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        id: SOLSTICE_ORG_ID,
        name: "Borealis Capital Partners",
        slug: "borealis-capital-partners",
        base_currency: "USD",
        is_sandbox: false,
        created_by: PRIYA_ID,
        created_at: "2026-02-01T10:00:00Z",
        updated_at: "2026-02-01T10:00:00Z",
      },
      error: null,
    });

    const created = await createOrganizationAction({
      name: "Borealis Capital Partners",
      slug: "borealis-capital-partners",
      baseCurrency: "USD",
    });
    expect(created.success).toBe(true);
    if (created.success) {
      expect(created.data.redirectTo).toBe("/app/borealis-capital-partners");
    }

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });
    const duplicate = await createOrganizationAction({
      name: "Borealis Capital Partners",
      slug: "borealis-capital-partners",
      baseCurrency: "USD",
    });
    expect(duplicate).toEqual({
      success: false,
      error: "A workspace with this URL slug already exists.",
      code: "SLUG_TAKEN",
      fieldErrors: { slug: ["This workspace URL slug is already in use."] },
    });
  });

  it("enforces uniform anti-enumeration response in addOrganizationMemberAction and handles acceptOrganizationInviteAction", async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        accepted: true,
        message:
          "Invitation recorded. It becomes available once the recipient signs in with this confirmed email address.",
      },
      error: null,
    });

    const invited = await addOrganizationMemberAction({
      organizationId: SOLSTICE_ORG_ID,
      email: "ghost.contact@nonexistent.example",
      role: "external_lp",
    });
    expect(invited).toEqual({
      success: true,
      data: {
        message:
          "Invitation recorded. It becomes available once the recipient signs in with this confirmed email address.",
      },
    });

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "INVITE_NOT_FOUND" },
    });
    const missingInvite = await acceptOrganizationInviteAction({
      organizationId: SOLSTICE_ORG_ID,
    });
    expect(missingInvite).toEqual({
      success: false,
      error: "No pending workspace invitation was found.",
      code: "INVITE_NOT_FOUND",
    });

    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: NADIA_ID, email: "nadia.okafor@meridianpension.example" } },
      error: null,
    });
    mockRpc.mockResolvedValueOnce({
      data: {
        id: "33333333-3333-4333-8333-333333333399",
        organization_id: SOLSTICE_ORG_ID,
        user_id: NADIA_ID,
        email: "nadia.okafor@meridianpension.example",
        display_name: "Nadia Okafor",
        role: "deal_lead",
        status: "active",
        invited_by: PRIYA_ID,
        created_at: "2026-02-01T10:00:00Z",
        updated_at: "2026-02-01T10:05:00Z",
      },
      error: null,
    });
    mockFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { slug: "solstice-municipal-partners" },
            error: null,
          }),
        }),
      }),
    });

    const accepted = await acceptOrganizationInviteAction({
      organizationId: SOLSTICE_ORG_ID,
    });
    expect(accepted.success).toBe(true);
    if (accepted.success) {
      expect(accepted.data.member.status).toBe("active");
      expect(accepted.data.redirectTo).toBe("/app/solstice-municipal-partners");
    }
  });

  it("maps last-active-owner, sandbox lock, and 0-row RLS blocks in update/role/remove actions", async () => {
    mockFrom.mockReturnValueOnce({
      update: () => ({
        eq: () => ({
          select: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    });
    const forbiddenOrgUpdate = await updateOrganizationAction({
      organizationId: SOLSTICE_ORG_ID,
      name: "Unauthorized Rename",
      baseCurrency: "EUR",
    });
    expect(forbiddenOrgUpdate.success).toBe(false);
    if (!forbiddenOrgUpdate.success) {
      expect(forbiddenOrgUpdate.code).toBe("FORBIDDEN");
    }

    mockFrom.mockReturnValueOnce({
      update: () => ({
        eq: () => ({
          eq: () => ({
            select: () => ({
              maybeSingle: async () => ({
                data: null,
                error: {
                  code: "42501",
                  message:
                    "LAST_OWNER_PROTECTED: Cannot demote or suspend the last active owner",
                },
              }),
            }),
          }),
        }),
      }),
    });
    const lastOwnerRoleRes = await updateOrganizationMemberRoleAction({
      organizationId: SOLSTICE_ORG_ID,
      memberId: MARCUS_MEMBER_ID,
      role: "admin",
    });
    expect(lastOwnerRoleRes).toEqual({
      success: false,
      error: "Every workspace must retain at least one active owner.",
      code: "LAST_OWNER_PROTECTED",
    });

    mockFrom.mockReturnValueOnce({
      delete: () => ({
        eq: () => ({
          eq: () => ({
            select: () => ({
              maybeSingle: async () => ({
                data: null,
                error: {
                  code: "42501",
                  message:
                    "SANDBOX_LOCKED: Sandbox organization memberships cannot be removed",
                },
              }),
            }),
          }),
        }),
      }),
    });
    const sandboxRemoveRes = await removeOrganizationMemberAction({
      organizationId: SOLSTICE_ORG_ID,
      memberId: MARCUS_MEMBER_ID,
    });
    expect(sandboxRemoveRes).toEqual({
      success: false,
      error: "Sandbox workspaces are read-only and cannot be modified.",
      code: "SANDBOX_LOCKED",
    });
  });

  it("resolves workspace context, pending invitations, members, and audit logs cleanly via services", async () => {
    // 1. Pending-only user gets null from getWorkspaceContextBySlug
    mockFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: SOLSTICE_ORG_ID,
                name: "Solstice Municipal Partners",
                slug: "solstice-municipal-partners",
                base_currency: "USD",
                is_sandbox: false,
                created_by: PRIYA_ID,
                created_at: "2026-01-12T10:00:00Z",
                updated_at: "2026-01-12T10:00:00Z",
              },
              error: null,
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            eq: () => ({
              order: async () => ({ data: [], error: null }),
            }),
          }),
        }),
      })
;
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          invitation_id: "invite-1",
          org_id: SOLSTICE_ORG_ID,
          org_name: "Solstice Municipal Partners",
          org_slug: "solstice-municipal-partners",
          org_base_currency: "USD",
          invited_role: "deal_lead",
          invited_at: "2026-02-01T00:00:00Z",
          invitation_expires_at: "2026-02-15T00:00:00+00:00",
        },
      ],
      error: null,
    });

    const pendingOnlyCtx = await getWorkspaceContextBySlug(
      "solstice-municipal-partners",
    );
    expect(pendingOnlyCtx).toBeNull();

    // 2. Active owner on sandbox org has canManageSettings=false & canDeleteOrganization=false
    mockFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: SOLSTICE_ORG_ID,
                name: "Solstice Municipal Partners",
                slug: "solstice-municipal-partners",
                base_currency: "USD",
                is_sandbox: true,
                created_by: PRIYA_ID,
                created_at: "2026-01-12T10:00:00Z",
                updated_at: "2026-01-12T10:00:00Z",
              },
              error: null,
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            eq: () => ({
              order: async () => ({
                data: [
                  {
                    id: MARCUS_MEMBER_ID,
                    organization_id: SOLSTICE_ORG_ID,
                    user_id: PRIYA_ID,
                    email: "priya.nair@solsticemunicipal.example",
                    role: "owner",
                    status: "active",
                    display_name: "Priya Nair",
                    created_at: "2026-01-12T10:00:00Z",
                    organizations: {
                      id: SOLSTICE_ORG_ID,
                      name: "Solstice Municipal Partners",
                      slug: "solstice-municipal-partners",
                      base_currency: "USD",
                      is_sandbox: true,
                    },
                  },
                ],
                error: null,
              }),
            }),
          }),
        }),
      })
;
    mockRpc.mockResolvedValueOnce({ data: [], error: null });

    const sandboxOwnerCtx = await getWorkspaceContextBySlug(
      "solstice-municipal-partners",
    );
    expect(sandboxOwnerCtx?.currentMembership.canManageSettings).toBe(false);
    expect(sandboxOwnerCtx?.currentMembership.canDeleteOrganization).toBe(false);
    expect(sandboxOwnerCtx?.currentMembership.canViewAuditLogs).toBe(true);

    // 3. listUserMemberships, listPendingUserInvitations, listOrganizationMembers, listOrganizationAuditLogs
    mockFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: async () => ({
              data: [
                {
                  id: MARCUS_MEMBER_ID,
                  organization_id: SOLSTICE_ORG_ID,
                  user_id: PRIYA_ID,
                  email: "priya.nair@solsticemunicipal.example",
                  role: "owner",
                  status: "active",
                  display_name: "Priya Nair",
                  created_at: "2026-01-12T10:00:00Z",
                  organizations: [
                    {
                      id: SOLSTICE_ORG_ID,
                      name: "Solstice Municipal Partners",
                      slug: "solstice-municipal-partners",
                      base_currency: "USD",
                      is_sandbox: false,
                    },
                  ],
                },
              ],
              error: null,
            }),
          }),
        }),
      }),
    });
    const memberships = await listUserMemberships();
    expect(memberships).toHaveLength(1);
    expect(memberships[0]?.organizationSlug).toBe(
      "solstice-municipal-partners",
    );

    mockRpc.mockResolvedValueOnce({
      data: [
        {
          invitation_id: MARCUS_MEMBER_ID,
          org_id: SOLSTICE_ORG_ID,
          org_name: "Solstice Municipal Partners",
          org_slug: "solstice-municipal-partners",
          org_base_currency: "USD",
          invited_role: "deal_lead",
          invited_at: "2026-02-01T00:00:00Z",
          invitation_expires_at: "2026-02-15T00:00:00+00:00",
        },
      ],
      error: null,
    });
    const invites = await listPendingUserInvitations();
    expect(mockRpc).toHaveBeenLastCalledWith("list_my_pending_invitations");
    expect(invites).toHaveLength(1);
    expect(invites[0]?.role).toBe("deal_lead");
    expect(invites[0]?.invitationId).toBe(MARCUS_MEMBER_ID);
    expect(invites[0]?.memberId).toBe(MARCUS_MEMBER_ID);
    expect(invites[0]?.expiresAt).toBe("2026-02-15T00:00:00.000Z");

    expect(await listOrganizationMembers("not-a-uuid")).toEqual([]);
    expect(await listOrganizationAuditLogs("not-a-uuid")).toEqual([]);
  });
});
