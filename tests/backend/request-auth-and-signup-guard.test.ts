import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateServerSupabaseClient,
  mockGetUser,
  mockSignUp,
  mockSignOut,
  mockRpc,
  mockFrom,
  mockGetVerifiedRequestAuth,
} = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockSignUp: vi.fn(),
  mockSignOut: vi.fn(),
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockGetVerifiedRequestAuth: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}));

import { signUpAction } from "@/actions/auth";
import {
  getRequireEmailConfirmation,
  parseServerEnv,
} from "@/lib/schemas/env.server";
import { getVerifiedRequestAuth } from "@/lib/services/request-auth";

const VALID_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
const VALID_PUBLISHABLE_KEY = "sb_publishable_redwood_crest_public_key_001";
const PRIYA_ID = "11111111-1111-4111-8111-111111111103";
const ORG_ID = "22222222-2222-4222-8222-222222222204";

const VALID_SIGNUP = {
  fullName: "Nadia Okafor",
  email: "nadia.okafor@meridianpension.example",
  password: "ValidPassword123!",
};

function setEnv(): void {
  process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
}

describe("Cycle 2 Retry 2 (M-A): signUpAction fails closed when a session is returned immediately", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    setEnv();
    delete process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION;
    mockSignOut.mockResolvedValue({ error: null });
    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: { signUp: mockSignUp, signOut: mockSignOut, getUser: mockGetUser },
    });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("default (flag unset): session returned -> signed out globally, generic error, no login", async () => {
    mockSignUp.mockResolvedValueOnce({
      data: { user: { id: PRIYA_ID }, session: { access_token: "synthetic" } },
      error: null,
    });

    const result = await signUpAction(VALID_SIGNUP);

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "global" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.code).toBe("EMAIL_CONFIRMATION_REQUIRED");
      expect(result.error).toMatch(/contact support/i);
      // generic: no internal detail such as env var names or SQL
      expect(result.error).not.toMatch(/AUTH_REQUIRE|autoconfirm|supabase/i);
    }
  });

  it("flag explicitly true behaves like the default", async () => {
    process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION = "true";
    mockSignUp.mockResolvedValueOnce({
      data: { user: { id: PRIYA_ID }, session: { access_token: "synthetic" } },
      error: null,
    });
    const result = await signUpAction(VALID_SIGNUP);
    expect(result.success).toBe(false);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  describe("session cleanup fallback (mocked client; real auth-js/GoTrue not exercised)", () => {
    function sessionSignUp(): void {
      mockSignUp.mockResolvedValueOnce({
        data: { user: { id: PRIYA_ID }, session: { access_token: "synthetic" } },
        error: null,
      });
    }

    function expectGenericConfirmationError(
      result: Awaited<ReturnType<typeof signUpAction>>,
    ): void {
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.code).toBe("EMAIL_CONFIRMATION_REQUIRED");
        expect(result.error).toMatch(/contact support/i);
        expect(result.error).not.toMatch(/500|network|boom|auth_require|supabase/i);
      }
    }

    it("global returns { error } -> local fallback called once, after global, generic result", async () => {
      mockSignOut.mockResolvedValueOnce({ error: { status: 500 } });
      mockSignOut.mockResolvedValueOnce({ error: null });
      sessionSignUp();

      const result = await signUpAction(VALID_SIGNUP);

      expect(mockSignOut).toHaveBeenCalledTimes(2);
      expect(mockSignOut).toHaveBeenNthCalledWith(1, { scope: "global" });
      expect(mockSignOut).toHaveBeenNthCalledWith(2, { scope: "local" });
      expectGenericConfirmationError(result);
    });

    it("global rejects -> local fallback called once, same generic result", async () => {
      mockSignOut.mockRejectedValueOnce(new Error("network down"));
      mockSignOut.mockResolvedValueOnce({ error: null });
      sessionSignUp();

      const result = await signUpAction(VALID_SIGNUP);

      expect(mockSignOut).toHaveBeenCalledTimes(2);
      expect(mockSignOut).toHaveBeenNthCalledWith(1, { scope: "global" });
      expect(mockSignOut).toHaveBeenNthCalledWith(2, { scope: "local" });
      expectGenericConfirmationError(result);
    });

    it("global succeeds -> local fallback is never called", async () => {
      mockSignOut.mockResolvedValueOnce({ error: null });
      sessionSignUp();

      const result = await signUpAction(VALID_SIGNUP);

      expect(mockSignOut).toHaveBeenCalledTimes(1);
      expect(mockSignOut).not.toHaveBeenCalledWith({ scope: "local" });
      expectGenericConfirmationError(result);
    });

    it("local fallback returns { error } -> still the generic result, no throw", async () => {
      mockSignOut.mockResolvedValueOnce({ error: { status: 500 } });
      mockSignOut.mockResolvedValueOnce({ error: { status: 500 } });
      sessionSignUp();

      const result = await signUpAction(VALID_SIGNUP);

      expect(mockSignOut).toHaveBeenCalledTimes(2);
      expectGenericConfirmationError(result);
    });

    it("both global and local reject -> still the generic result, no throw", async () => {
      mockSignOut.mockRejectedValueOnce(new Error("boom"));
      mockSignOut.mockRejectedValueOnce(new Error("boom"));
      sessionSignUp();

      await expect(signUpAction(VALID_SIGNUP)).resolves.toMatchObject({
        success: false,
        code: "EMAIL_CONFIRMATION_REQUIRED",
      });
      expect(mockSignOut).toHaveBeenCalledTimes(2);
    });
  });

  it("explicit opt-out (AUTH_REQUIRE_EMAIL_CONFIRMATION=false): existing immediate-session behaviour", async () => {
    process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION = "false";
    mockSignUp.mockResolvedValueOnce({
      data: { user: { id: PRIYA_ID }, session: { access_token: "synthetic" } },
      error: null,
    });

    const result = await signUpAction(VALID_SIGNUP);

    expect(mockSignOut).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      data: { redirectTo: "/app", requiresEmailConfirmation: false },
    });
  });

  it("no session (confirmation enforced): existing 'check your email' behaviour, no sign-out", async () => {
    mockSignUp.mockResolvedValueOnce({
      data: { user: { id: PRIYA_ID }, session: null },
      error: null,
    });

    const result = await signUpAction(VALID_SIGNUP);

    expect(mockSignOut).not.toHaveBeenCalled();
    expect(result).toEqual({
      success: true,
      data: { redirectTo: "/login", requiresEmailConfirmation: true },
    });
  });

  it("env flag parsing: default true, accepts false/0/no, invalid values fail closed (true)", () => {
    expect(getRequireEmailConfirmation({})).toBe(true);
    expect(getRequireEmailConfirmation({ AUTH_REQUIRE_EMAIL_CONFIRMATION: "" })).toBe(true);
    expect(getRequireEmailConfirmation({ AUTH_REQUIRE_EMAIL_CONFIRMATION: "FALSE" })).toBe(false);
    expect(getRequireEmailConfirmation({ AUTH_REQUIRE_EMAIL_CONFIRMATION: "0" })).toBe(false);
    expect(getRequireEmailConfirmation({ AUTH_REQUIRE_EMAIL_CONFIRMATION: "no" })).toBe(false);
    expect(getRequireEmailConfirmation({ AUTH_REQUIRE_EMAIL_CONFIRMATION: "banana" })).toBe(true);

    const env = parseServerEnv({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_PUBLISHABLE_KEY,
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });
    expect(env.AUTH_REQUIRE_EMAIL_CONFIRMATION).toBe(true);
    expect(() =>
      parseServerEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_PUBLISHABLE_KEY,
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        AUTH_REQUIRE_EMAIL_CONFIRMATION: "banana",
      }),
    ).toThrow(/AUTH_REQUIRE_EMAIL_CONFIRMATION/);
  });
});

describe("Cycle 2 Retry 2 (L-4): one GoTrue getUser() per request via getVerifiedRequestAuth", () => {
  it("statically: only request-auth.ts calls auth.getUser() inside src/lib/services", () => {
    const dir = path.join(process.cwd(), "src/lib/services");
    const offenders: string[] = [];
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".ts")) {
        continue;
      }
      const source = fs.readFileSync(path.join(dir, file), "utf8");
      if (/\.getUser\(/.test(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""))) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual(["request-auth.ts"]);
  });

  it("the helper makes exactly one getUser() call per invocation and fails closed on errors", async () => {
    setEnv();
    mockCreateServerSupabaseClient.mockResolvedValue({
      auth: { getUser: mockGetUser },
    });
    mockGetUser.mockClear();
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: PRIYA_ID, email: "priya.nair@solsticemunicipal.example" } },
      error: null,
    });
    const ok = await getVerifiedRequestAuth();
    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(ok?.user.id).toBe(PRIYA_ID);

    mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "jwt expired" } });
    expect(await getVerifiedRequestAuth()).toBeNull();
  });
});

describe("Cycle 2 Retry 2 (L-4): every service reader routes through the single helper", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    setEnv();
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.doUnmock("@/lib/services/request-auth");
  });

  it("listUserMemberships, listPendingUserInvitations, getWorkspaceContextBySlug, listPendingInvitationsForOrg, listOrganizationMembers, listOrganizationAuditLogs and getCurrentAuthUser never call getUser() themselves", async () => {
    // Any chain of query-builder calls resolves to an empty result set when awaited.
    const emptyChain = (): unknown =>
      new Proxy(() => undefined, {
        get: (_target, prop) =>
          prop === "then"
            ? (resolve: (value: unknown) => void) =>
                resolve({ data: [], error: null })
            : () => emptyChain(),
      });
    mockFrom.mockImplementation(() => emptyChain());
    mockRpc.mockResolvedValue({ data: [], error: null });
    const supabase = {
      auth: { getUser: mockGetUser },
      from: mockFrom,
      rpc: mockRpc,
    };
    mockGetVerifiedRequestAuth.mockResolvedValue({
      supabase,
      user: {
        id: PRIYA_ID,
        email: "priya.nair@solsticemunicipal.example",
        app_metadata: {},
        user_metadata: {},
      },
    });

    vi.doMock("@/lib/services/request-auth", () => ({
      getVerifiedRequestAuth: mockGetVerifiedRequestAuth,
    }));

    const orgs = await import("@/lib/services/organizations");
    const auth = await import("@/lib/services/auth");

    await orgs.listUserMemberships();
    await orgs.listPendingUserInvitations();
    await orgs.getWorkspaceContextBySlug("cobalt-ridge-partners");
    await orgs.listPendingInvitationsForOrg(ORG_ID);
    await orgs.listOrganizationMembers(ORG_ID);
    await orgs.listOrganizationAuditLogs(ORG_ID);
    await auth.getCurrentAuthUser();

    // Seven service entry points -> seven helper calls (React.cache dedupes them in a real render).
    expect(mockGetVerifiedRequestAuth).toHaveBeenCalledTimes(7);
    expect(mockGetUser).not.toHaveBeenCalled();
    expect(mockCreateServerSupabaseClient).not.toHaveBeenCalled();
  });
});
