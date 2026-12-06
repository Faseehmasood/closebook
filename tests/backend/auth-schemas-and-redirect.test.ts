import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  authCallbackQuerySchema,
  internalRedirectPathSchema,
  sanitizeInternalRedirectPath,
  signInSchema,
  signUpSchema,
} from "@/lib/schemas/auth";
import {
  getSandboxDemoCredentials,
  parseServerEnv,
} from "@/lib/schemas/env.server";
import {
  acceptOrganizationInviteSchema,
  addOrganizationMemberSchema,
  createOrganizationSchema,
  deriveSlugFromName,
  orgMemberRoleSchema,
  orgMemberStatusSchema,
  removeOrganizationMemberSchema,
  RESERVED_ORG_SLUGS,
  updateOrganizationMemberRoleSchema,
  updateOrganizationSchema,
  workspaceSlugSchema,
} from "@/lib/schemas/organizations";

const VALID_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
const VALID_PUBLISHABLE_KEY = "sb_publishable_redwood_crest_public_key_001";
const VALID_ORG_ID = "22222222-2222-4222-8222-222222222202";
const VALID_MEMBER_ID = "33333333-3333-4333-8333-333333333305";

describe("Cycle 2 module boundaries & zero-key-leakage static checks", () => {
  const repoRoot = process.cwd();

  it("enforces import 'server-only' on line 1 of auth.ts and organizations.ts services", () => {
    for (const relPath of [
      "src/lib/services/auth.ts",
      "src/lib/services/organizations.ts",
    ]) {
      const source = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
      const firstLine = source.split(/\r?\n/)[0];
      expect(firstLine).toBe('import "server-only";');
    }
  });

  it('enforces "use server" on line 1 of auth and organization Server Actions', () => {
    for (const relPath of [
      "src/actions/auth.ts",
      "src/actions/organizations.ts",
    ]) {
      const source = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
      const firstLine = source.split(/\r?\n/)[0];
      expect(firstLine).toBe('"use server";');
    }
  });

  it("guarantees ZERO SUPABASE_SERVICE_ROLE_KEY usage and ZERO direct audit_logs inserts in user-facing modules", () => {
    const userFacingPaths = [
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/supabase/middleware.ts",
      "src/lib/services/auth.ts",
      "src/lib/services/organizations.ts",
      "src/actions/auth.ts",
      "src/actions/organizations.ts",
      "src/app/api/auth/callback/route.ts",
    ];

    for (const relPath of userFacingPaths) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
      expect(content).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    }

    const orgActionsSource = fs.readFileSync(
      path.join(repoRoot, "src/actions/organizations.ts"),
      "utf8",
    );
    expect(orgActionsSource).not.toContain('.from("audit_logs")');
    expect(orgActionsSource).not.toContain(".from('audit_logs')");
  });
});

describe("sanitizeInternalRedirectPath & internalRedirectPathSchema", () => {
  it("preserves safe internal paths with query strings and hashes", () => {
    expect(sanitizeInternalRedirectPath("/app")).toBe("/app");
    expect(sanitizeInternalRedirectPath("/app/redwood-crest-capital")).toBe(
      "/app/redwood-crest-capital",
    );
    expect(
      sanitizeInternalRedirectPath(
        "/app/solstice-municipal-partners/settings?tab=members#invites",
      ),
    ).toBe("/app/solstice-municipal-partners/settings?tab=members#invites");
    expect(sanitizeInternalRedirectPath("/onboarding")).toBe("/onboarding");
  });

  it("blocks open-redirect vectors, backslash tricks, control chars, and auth loops", () => {
    const maliciousPayloads: unknown[] = [
      "//evil.example.com",
      "///evil.example.com",
      "/\\evil.example.com",
      "/%5cevil.example.com",
      "/%5Cevil.example.com",
      "/%2f%2fevil.example.com",
      "/%2f/evil.com",
      "/%09/evil.com",
      "/%2e%2e%2f/evil.com",
      "/a/..%2f/evil.com",
      "/%252f/evil.com",
      "/%255cevil.com",
      "/%6cogin",
      "/%73ignup",
      "/api/%61uth/callback",
      "https://evil.example.com/app",
      "http://evil.example.com",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "/app\r\nSet-Cookie: session=hijacked",
      "/app\u0000/admin",
      "/%0d%0aLocation:https://evil.example.com",
      "/%E0%A4%A",
      "app/redwood-crest-capital",
      "/login",
      "/login?next=/app",
      "/LOGIN/reset",
      "/signup",
      "/signup/verify",
      "/api/auth",
      "/api/auth/callback?code=123",
      "",
      "   ",
      null,
      undefined,
      12345,
      { next: "/app" },
    ];

    for (const payload of maliciousPayloads) {
      expect(sanitizeInternalRedirectPath(payload)).toBe("/app");
      expect(internalRedirectPathSchema.parse(payload)).toBe("/app");
    }
  });

  it("normalizes an unsafe custom fallback back to /app", () => {
    expect(sanitizeInternalRedirectPath("//evil.example", "//bad.example")).toBe(
      "/app",
    );
    expect(
      sanitizeInternalRedirectPath("//evil.example", "/onboarding"),
    ).toBe("/onboarding");
  });
});

describe("Sandbox demo environment contract (env.server.ts)", () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
    Reflect.deleteProperty(globalThis, "window");
  });

  it("requires both SANDBOX_DEMO_EMAIL and SANDBOX_DEMO_PASSWORD when either is provided", () => {
    expect(() =>
      parseServerEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_PUBLISHABLE_KEY,
        SANDBOX_DEMO_EMAIL: "elena.vance@redwoodcrest.example",
        SANDBOX_DEMO_PASSWORD: "",
      }),
    ).toThrow(/SANDBOX_DEMO_PASSWORD/);

    expect(() =>
      parseServerEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_PUBLISHABLE_KEY,
        SANDBOX_DEMO_EMAIL: "   ",
        SANDBOX_DEMO_PASSWORD: "SandboxPassword123",
      }),
    ).toThrow(/SANDBOX_DEMO_EMAIL/);
  });

  it("returns structured SandboxDemoCredentials and guards against browser invocation", () => {
    expect(getSandboxDemoCredentials({})).toEqual({ configured: false });
    expect(
      getSandboxDemoCredentials({
        SANDBOX_DEMO_EMAIL: "elena.vance@redwoodcrest.example",
      }),
    ).toEqual({ configured: false });

    expect(
      getSandboxDemoCredentials({
        SANDBOX_DEMO_EMAIL: "  ELENA.VANCE@redwoodcrest.example ",
        SANDBOX_DEMO_PASSWORD: "SandboxDemoPassword2026!",
      }),
    ).toEqual({
      configured: true,
      email: "elena.vance@redwoodcrest.example",
      password: "SandboxDemoPassword2026!",
    });

    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });

    expect(() => getSandboxDemoCredentials()).toThrow(/SECURITY_VIOLATION/);
  });
});

describe("Auth & Organization Zod contracts", () => {
  it("validates signInSchema, signUpSchema, and authCallbackQuerySchema", () => {
    const signIn = signInSchema.parse({
      email: "  PRIYA.NAIR@SolsticeMunicipal.example ",
      password: "InstitutionalPassword99",
      next: "//evil.example/phish",
    });
    expect(signIn).toEqual({
      email: "priya.nair@solsticemunicipal.example",
      password: "InstitutionalPassword99",
      next: "/app",
    });

    expect(
      signUpSchema.safeParse({
        fullName: "Nadia Okafor",
        email: "nadia.okafor@meridianpension.example",
        password: "allletterswithoutdigits",
      }).success,
    ).toBe(false);

    const validSignUp = signUpSchema.parse({
      fullName: "  Nadia Okafor  ",
      email: "NADIA.OKAFOR@meridianpension.example",
      password: "MeridianPassword2026",
      next: "/app/solstice-municipal-partners",
    });
    expect(validSignUp.fullName).toBe("Nadia Okafor");
    expect(validSignUp.email).toBe("nadia.okafor@meridianpension.example");
    expect(validSignUp.next).toBe("/app/solstice-municipal-partners");

    const callbackQuery = authCallbackQuerySchema.parse({
      code: "pkce_auth_code_987",
      next: "/api/auth/callback",
      error: "   ",
    });
    expect(callbackQuery).toEqual({
      code: "pkce_auth_code_987",
      next: "/app",
      error: undefined,
      error_description: undefined,
    });
  });

  it("blocks reserved slugs in workspaceSlugSchema and derives clean slugs via deriveSlugFromName", () => {
    for (const reserved of RESERVED_ORG_SLUGS) {
      if (reserved.length >= 3 && /^[a-z0-9-]+$/.test(reserved)) {
        expect(workspaceSlugSchema.safeParse(reserved).success).toBe(false);
      }
    }

    expect(workspaceSlugSchema.parse("  Redwood-Crest-Capital ")).toBe(
      "redwood-crest-capital",
    );
    expect(deriveSlugFromName("  Borealis University Endowment IV! ")).toBe(
      "borealis-university-endowment-iv",
    );
    expect(deriveSlugFromName("Admin")).toBe("admin-workspace");
    expect(deriveSlugFromName("!!!")).toBe("");
  });

  it("validates organization & RBAC membership mutation schemas strictly", () => {
    expect(orgMemberRoleSchema.options).toEqual([
      "owner",
      "admin",
      "deal_lead",
      "external_lp",
    ]);
    expect(orgMemberStatusSchema.options).toEqual([
      "active",
      "invited",
      "suspended",
    ]);

    const created = createOrganizationSchema.parse({
      name: "  Kestrel Heritage Office  ",
      slug: "kestrel-heritage-office",
      displayName: "   ",
    });
    expect(created).toEqual({
      name: "Kestrel Heritage Office",
      slug: "kestrel-heritage-office",
      baseCurrency: "USD",
      displayName: undefined,
    });

    expect(
      updateOrganizationSchema.parse({
        organizationId: VALID_ORG_ID,
        name: "Solstice Municipal Partners",
        baseCurrency: "GBP",
      }).baseCurrency,
    ).toBe("GBP");

    expect(
      addOrganizationMemberSchema.parse({
        organizationId: VALID_ORG_ID,
        email: "  CLAIRE.BEAUMONT@borealisendowment.example ",
        role: "external_lp",
      }).email,
    ).toBe("claire.beaumont@borealisendowment.example");

    expect(
      acceptOrganizationInviteSchema.safeParse({
        organizationId: VALID_ORG_ID,
      }).success,
    ).toBe(true);
    expect(
      acceptOrganizationInviteSchema.safeParse({
        organizationId: "invalid-uuid",
      }).success,
    ).toBe(false);

    expect(
      updateOrganizationMemberRoleSchema.safeParse({
        organizationId: VALID_ORG_ID,
        memberId: VALID_MEMBER_ID,
        role: "admin",
      }).success,
    ).toBe(true);

    expect(
      removeOrganizationMemberSchema.safeParse({
        organizationId: VALID_ORG_ID,
        memberId: VALID_MEMBER_ID,
      }).success,
    ).toBe(true);
  });
});
