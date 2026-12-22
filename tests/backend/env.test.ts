import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  getPublicEnv,
  getPublicEnvStatus,
  httpUrlSchema,
  isServiceRoleOrSecretKey,
  parsePublicEnv,
  publicEnvSchema,
} from "@/lib/schemas/env";
import {
  getServerEnv,
  parseServerEnv,
  serverEnvSchema,
} from "@/lib/schemas/env.server";

function encodeBase64UrlJson(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function encodeStandardBase64Json(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

function buildSyntheticJwt(payload: Record<string, unknown>): string {
  const header = encodeBase64UrlJson({ alg: "HS256", typ: "JWT" });
  const body = encodeBase64UrlJson(payload);
  return `${header}.${body}.synthetic_signature_segment_12345`;
}

function buildStandardBase64Jwt(payload: Record<string, unknown>): string {
  const header = encodeStandardBase64Json({ alg: "HS256", typ: "JWT" });
  const body = encodeStandardBase64Json(payload);
  return `${header}.${body}.synthetic_signature_segment_12345`;
}

const VALID_SUPABASE_URL = "https://redwood-crest-sandbox.supabase.co";
const VALID_ANON_JWT = buildSyntheticJwt({
  iss: "supabase",
  ref: "redwoodcrestsandbox",
  role: "anon",
  iat: 1735689600,
  exp: 2051222400,
});
const SERVICE_ROLE_JWT = buildSyntheticJwt({
  iss: "supabase",
  ref: "redwoodcrestsandbox",
  role: "service_role",
  iat: 1735689600,
  exp: 2051222400,
});
// `"???"` and `">>>"` force `/` and `+` in standard Base64 encoding
const STANDARD_BASE64_SERVICE_ROLE_JWT = buildStandardBase64Jwt({
  role: "service_role",
  marker: "???>>>",
});

describe("Module boundary & server-only guards", () => {
  const repoRoot = process.cwd();

  it("enforces import 'server-only' on line 1 of env.server.ts and supabase/server.ts", () => {
    const envServerSource = fs.readFileSync(
      path.join(repoRoot, "src/lib/schemas/env.server.ts"),
      "utf8",
    );
    const supabaseServerSource = fs.readFileSync(
      path.join(repoRoot, "src/lib/supabase/server.ts"),
      "utf8",
    );

    const envServerFirstLine = envServerSource.split(/\r?\n/)[0];
    const supabaseServerFirstLine = supabaseServerSource.split(/\r?\n/)[0];

    expect(envServerFirstLine).toBe('import "server-only";');
    expect(supabaseServerFirstLine).toBe('import "server-only";');
  });

  it("keeps env.ts and supabase/client.ts browser-safe without server-only or Node Buffer", () => {
    const publicEnvSource = fs.readFileSync(
      path.join(repoRoot, "src/lib/schemas/env.ts"),
      "utf8",
    );
    const browserClientSource = fs.readFileSync(
      path.join(repoRoot, "src/lib/supabase/client.ts"),
      "utf8",
    );

    expect(publicEnvSource).not.toContain("server-only");
    expect(publicEnvSource).not.toContain("Buffer.");
    expect(browserClientSource).not.toContain("server-only");
    expect(browserClientSource).not.toContain("env.server");
    expect(browserClientSource).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  });
});

describe("isServiceRoleOrSecretKey", () => {
  const originalAtob = globalThis.atob;

  afterEach(() => {
    globalThis.atob = originalAtob;
  });

  it("detects sb_secret_* keys case-insensitively including surrounding whitespace", () => {
    expect(
      isServiceRoleOrSecretKey("sb_secret_redwood_crest_test_key_001"),
    ).toBe(true);
    expect(
      isServiceRoleOrSecretKey("SB_SECRET_REDWOOD_CREST_UPPERCASE_001"),
    ).toBe(true);
    expect(isServiceRoleOrSecretKey("  Sb_Secret_MixedCase_Key  ")).toBe(true);
  });

  it("detects service_role JWTs across Base64URL mod-4 lengths and standard Base64 (+ / =)", () => {
    expect(STANDARD_BASE64_SERVICE_ROLE_JWT).toMatch(/[+/]/);
    expect(isServiceRoleOrSecretKey(STANDARD_BASE64_SERVICE_ROLE_JWT)).toBe(
      true,
    );

    // Exercise unpadded Base64URL payload lengths with remainder 0, 2, and 3 mod 4
    const jwtMod0 = buildSyntheticJwt({ role: "service_role", pad: "a" });
    const jwtMod2 = buildSyntheticJwt({ role: "service_role", pad: "ab" });
    const jwtMod3 = buildSyntheticJwt({ role: "service_role", pad: "abc" });

    expect(isServiceRoleOrSecretKey(jwtMod0)).toBe(true);
    expect(isServiceRoleOrSecretKey(jwtMod2)).toBe(true);
    expect(isServiceRoleOrSecretKey(jwtMod3)).toBe(true);
  });

  it("detects service_role JWTs even when globalThis.atob is unavailable", () => {
    Object.defineProperty(globalThis, "atob", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    expect(isServiceRoleOrSecretKey(SERVICE_ROLE_JWT)).toBe(true);
    expect(isServiceRoleOrSecretKey(STANDARD_BASE64_SERVICE_ROLE_JWT)).toBe(
      true,
    );
    expect(isServiceRoleOrSecretKey(VALID_ANON_JWT)).toBe(false);
  });

  it("allows publishable keys and anon/authenticated JWTs", () => {
    expect(
      isServiceRoleOrSecretKey("sb_publishable_redwood_crest_public_001"),
    ).toBe(false);
    expect(isServiceRoleOrSecretKey(VALID_ANON_JWT)).toBe(false);
    expect(
      isServiceRoleOrSecretKey(
        buildSyntheticJwt({ role: "authenticated", sub: "user-1" }),
      ),
    ).toBe(false);
  });

  it("returns false cleanly for empty, invalid mod-4, or malformed inputs", () => {
    expect(isServiceRoleOrSecretKey("")).toBe(false);
    expect(isServiceRoleOrSecretKey("   ")).toBe(false);
    expect(isServiceRoleOrSecretKey("hdr.a.sig")).toBe(false); // length % 4 === 1
    expect(isServiceRoleOrSecretKey("not.a.valid_json_jwt")).toBe(false);
    expect(isServiceRoleOrSecretKey("two.parts")).toBe(false);
    expect(isServiceRoleOrSecretKey("a.b.c.d")).toBe(false);
  });
});

describe("Public environment contract (env.ts)", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_APP_URL;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("parses valid public env and defaults NEXT_PUBLIC_APP_URL when undefined or empty", () => {
    const parsedFromUndefined = parsePublicEnv({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      NEXT_PUBLIC_APP_URL: undefined,
    });

    expect(parsedFromUndefined).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });

    const parsedFromEmpty = parsePublicEnv({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_borealis_anon_key_12345",
      NEXT_PUBLIC_APP_URL: "   ",
    });

    expect(parsedFromEmpty.NEXT_PUBLIC_APP_URL).toBe("http://localhost:3000");
  });

  it("preserves an explicit valid http/https NEXT_PUBLIC_APP_URL", () => {
    const parsed = publicEnvSchema.parse({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      NEXT_PUBLIC_APP_URL: "https://portal.redwoodcrest.example",
    });

    expect(parsed.NEXT_PUBLIC_APP_URL).toBe(
      "https://portal.redwoodcrest.example",
    );
  });

  it("rejects non-http(s) URL schemes (javascript:, data:, ftp:) on both URL env vars", () => {
    const forbiddenSchemes = [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://files.redwoodcrest.example",
    ];

    for (const unsafeUrl of forbiddenSchemes) {
      expect(httpUrlSchema.safeParse(unsafeUrl).success).toBe(false);

      expect(() =>
        parsePublicEnv({
          NEXT_PUBLIC_SUPABASE_URL: unsafeUrl,
          NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
        }),
      ).toThrow(/http: or https:/);

      expect(() =>
        parsePublicEnv({
          NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
          NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
          NEXT_PUBLIC_APP_URL: unsafeUrl,
        }),
      ).toThrow(/http: or https:/);
    }
  });

  it("rejects invalid URLs and too-short anon keys", () => {
    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: "not-a-url",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      }),
    ).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);

    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "too-short",
      }),
    ).toThrow(/at least 20 characters/);

    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
        NEXT_PUBLIC_APP_URL: "invalid-app-url",
      }),
    ).toThrow(/NEXT_PUBLIC_APP_URL/);
  });

  it("rejects sb_secret_* (any case) and Base64/Base64URL service_role JWTs with SECURITY_VIOLATION", () => {
    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY:
          "SB_SECRET_ACCIDENTAL_UPPERCASE_PUBLIC_LEAK",
      }),
    ).toThrow(
      /SECURITY_VIOLATION: Service-role or secret key detected in NEXT_PUBLIC_SUPABASE_ANON_KEY/,
    );

    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: SERVICE_ROLE_JWT,
      }),
    ).toThrow(
      /SECURITY_VIOLATION: Service-role or secret key detected in NEXT_PUBLIC_SUPABASE_ANON_KEY/,
    );

    expect(() =>
      parsePublicEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: STANDARD_BASE64_SERVICE_ROLE_JWT,
      }),
    ).toThrow(
      /SECURITY_VIOLATION: Service-role or secret key detected in NEXT_PUBLIC_SUPABASE_ANON_KEY/,
    );
  });

  it("returns structured status from getPublicEnvStatus() and reads process.env in getPublicEnv()", () => {
    const unconfigured = getPublicEnvStatus();
    expect(unconfigured.configured).toBe(false);
    if (!unconfigured.configured) {
      expect(unconfigured.issues.length).toBeGreaterThan(0);
    }

    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_ANON_JWT;
    process.env.NEXT_PUBLIC_APP_URL = "";

    const configured = getPublicEnvStatus();
    expect(configured).toEqual({
      configured: true,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      },
    });

    expect(getPublicEnv()).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });
  });
});

describe("Server environment contract (env.server.ts)", () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
    Reflect.deleteProperty(globalThis, "window");
  });

  it("applies server defaults and drops the Edge-only Gemini settings", () => {
    const parsed = parseServerEnv({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      NODE_ENV: undefined,
      GEMINI_API_KEY: "synthetic_gemini_key_12345",
      GEMINI_MODEL: "gemini-helium",
    });

    expect(parsed).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NODE_ENV: "development",
      AUTH_REQUIRE_EMAIL_CONFIRMATION: true,
    });
    expect(JSON.stringify(parsed)).not.toContain("synthetic_gemini_key_12345");
  });

  it("validates NODE_ENV", () => {
    const base = { NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT };
    expect(serverEnvSchema.parse({ ...base, NODE_ENV: "production" }).NODE_ENV).toBe("production");
    expect(() =>
      parseServerEnv({
        NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
        NODE_ENV: "staging",
      }),
    ).toThrow(/NODE_ENV/);
  });

  it("no file under src/ references the Gemini key / model or imports the Gemini SDK", () => {
    const srcDir = path.join(process.cwd(), "src");
    const files = fs
      .readdirSync(srcDir, { recursive: true, encoding: "utf8" })
      .map((name) => path.join(srcDir, name))
      .filter((file) => fs.statSync(file).isFile());
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.filter((file) =>
      /GEMINI_API_KEY|GEMINI_MODEL|@google\/genai/.test(fs.readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("drops a service-role key from the parsed server env (the Next app does not take one)", () => {
    const parsed = parseServerEnv({
      NEXT_PUBLIC_SUPABASE_URL: VALID_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: VALID_ANON_JWT,
      SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_JWT,
    });
    expect(Object.keys(parsed)).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(JSON.stringify(parsed)).not.toContain(SERVICE_ROLE_JWT);
  });

  it("no file under src/ references SUPABASE_SERVICE_ROLE_KEY", () => {
    const srcDir = path.join(process.cwd(), "src");
    const files = fs
      .readdirSync(srcDir, { recursive: true, encoding: "utf8" })
      .map((name) => path.join(srcDir, name))
      .filter((file) => fs.statSync(file).isFile());
    expect(files.length).toBeGreaterThan(20);
    const offenders = files.filter((file) => fs.readFileSync(file, "utf8").includes("SUPABASE_SERVICE_ROLE_KEY"));
    expect(offenders).toEqual([]);
  });

  it("throws defense-in-depth SECURITY_VIOLATION if getServerEnv() is called when window is defined", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_ANON_JWT;

    expect(getServerEnv().NEXT_PUBLIC_SUPABASE_URL).toBe(VALID_SUPABASE_URL);

    Object.defineProperty(globalThis, "window", {
      value: {},
      configurable: true,
      writable: true,
    });

    expect(() => getServerEnv()).toThrow(
      "SECURITY_VIOLATION: getServerEnv() cannot be called in a browser environment",
    );
  });
});
