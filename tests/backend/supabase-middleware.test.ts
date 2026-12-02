import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateServerClient,
  mockCreateBrowserClient,
  mockCookies,
  mockGetUser,
  mockGetSession,
} = vi.hoisted(() => ({
  mockCreateServerClient: vi.fn(),
  mockCreateBrowserClient: vi.fn(),
  mockCookies: vi.fn(),
  mockGetUser: vi.fn(),
  mockGetSession: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockCreateServerClient,
  createBrowserClient: mockCreateBrowserClient,
}));

vi.mock("next/headers", () => ({
  cookies: mockCookies,
}));

import { createBrowserSupabaseClient } from "@/lib/supabase/client";
import { updateSession } from "@/lib/supabase/middleware";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const VALID_SUPABASE_URL = "https://solstice-pension-sandbox.supabase.co";
const VALID_PUBLISHABLE_KEY = "sb_publishable_solstice_pension_anon_key_001";

describe("Supabase SSR middleware, server client & browser client", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_APP_URL;

    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockCreateServerClient.mockImplementation(() => ({
      auth: {
        getUser: mockGetUser,
        getSession: mockGetSession,
      },
    }));
    mockCreateBrowserClient.mockReturnValue({ auth: {} });
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("never references SUPABASE_SERVICE_ROLE_KEY or auth.getSession() in src/lib/supabase/**", () => {
    const repoRoot = process.cwd();
    for (const relPath of [
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/supabase/middleware.ts",
    ]) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), "utf8");
      expect(content).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
      expect(content).not.toContain("auth.getSession(");
    }
  });

  it("gracefully passes through without throwing when public Supabase env vars are missing", async () => {
    const request = new NextRequest("http://localhost:3000/");
    const response = await updateSession(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(mockCreateServerClient).not.toHaveBeenCalled();
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("refreshes session via auth.getUser() without redirecting unauthenticated users and propagates cookies", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;

    mockCreateServerClient.mockImplementation(
      (
        _url: string,
        _key: string,
        options: {
          cookies: {
            getAll: () => { name: string; value: string }[];
            setAll: (
              cookies: {
                name: string;
                value: string;
                options: { path?: string; httpOnly?: boolean };
              }[],
            ) => void;
          };
        },
      ) => ({
        auth: {
          getUser: async () => {
            expect(options.cookies.getAll()).toEqual([
              { name: "sb-solstice-auth-token", value: "stale-jwt" },
            ]);
            options.cookies.setAll([
              {
                name: "sb-solstice-auth-token",
                value: "refreshed-jwt",
                options: { path: "/", httpOnly: true },
              },
            ]);
            return { data: { user: null }, error: null };
          },
          getSession: mockGetSession,
        },
      }),
    );

    const request = new NextRequest("http://localhost:3000/", {
      headers: {
        cookie: "sb-solstice-auth-token=stale-jwt",
      },
    });

    const response = await updateSession(request);

    expect(mockCreateServerClient).toHaveBeenCalledTimes(1);
    expect(mockCreateServerClient).toHaveBeenCalledWith(
      VALID_SUPABASE_URL,
      VALID_PUBLISHABLE_KEY,
      expect.any(Object),
    );
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(request.cookies.get("sb-solstice-auth-token")?.value).toBe(
      "refreshed-jwt",
    );
    expect(response.cookies.get("sb-solstice-auth-token")?.value).toBe(
      "refreshed-jwt",
    );
  });

  it("degrades gracefully if supabase.auth.getUser() throws a transient network error", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
    mockGetUser.mockRejectedValueOnce(new Error("Auth upstream timeout"));

    const request = new NextRequest("http://localhost:3000/");
    const response = await updateSession(request);

    expect(response.status).toBe(200);
    expect(mockGetUser).toHaveBeenCalledTimes(1);
  });

  it("wires createBrowserSupabaseClient() with validated public env and blocks secret keys", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;

    createBrowserSupabaseClient();
    expect(mockCreateBrowserClient).toHaveBeenCalledWith(
      VALID_SUPABASE_URL,
      VALID_PUBLISHABLE_KEY,
    );

    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY =
      "sb_secret_forbidden_in_browser_client";
    expect(() => createBrowserSupabaseClient()).toThrow(/SECURITY_VIOLATION/);
  });

  it("wires createServerSupabaseClient() with next/headers cookies and swallows read-only RSC setAll errors", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;

    const getAllSpy = vi
      .fn()
      .mockReturnValue([{ name: "sb-token", value: "abc" }]);
    const setSpy = vi.fn().mockImplementation(() => {
      throw new Error("Cookies can only be modified in a Server Action or Route Handler");
    });

    mockCookies.mockResolvedValue({
      getAll: getAllSpy,
      set: setSpy,
    });

    let capturedCookiesAdapter:
      | {
          getAll: () => { name: string; value: string }[];
          setAll: (
            cookies: {
              name: string;
              value: string;
              options: Record<string, unknown>;
            }[],
          ) => void;
        }
      | undefined;

    mockCreateServerClient.mockImplementation(
      (
        _url: string,
        _key: string,
        options: {
          cookies: {
            getAll: () => { name: string; value: string }[];
            setAll: (
              cookies: {
                name: string;
                value: string;
                options: Record<string, unknown>;
              }[],
            ) => void;
          };
        },
      ) => {
        capturedCookiesAdapter = options.cookies;
        return { auth: { getUser: mockGetUser } };
      },
    );

    await createServerSupabaseClient();

    expect(capturedCookiesAdapter).toBeDefined();
    expect(capturedCookiesAdapter?.getAll()).toEqual([
      { name: "sb-token", value: "abc" },
    ]);
    // Should not throw when called inside a read-only React Server Component
    expect(() =>
      capturedCookiesAdapter?.setAll([
        { name: "sb-token", value: "updated", options: { path: "/" } },
      ]),
    ).not.toThrow();
    expect(setSpy).toHaveBeenCalledTimes(1);
  });
});
