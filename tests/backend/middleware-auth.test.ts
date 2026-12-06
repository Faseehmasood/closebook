import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateServerClient,
  mockGetUser,
  mockExchangeCodeForSession,
  mockCookies,
} = vi.hoisted(() => ({
  mockCreateServerClient: vi.fn(),
  mockGetUser: vi.fn(),
  mockExchangeCodeForSession: vi.fn(),
  mockCookies: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mockCreateServerClient,
}));

vi.mock("next/headers", () => ({
  cookies: mockCookies,
}));

import { GET as authCallbackGET } from "@/app/api/auth/callback/route";
import { updateSession } from "@/lib/supabase/middleware";

const VALID_SUPABASE_URL = "https://solstice-pension-sandbox.supabase.co";
const VALID_PUBLISHABLE_KEY = "sb_publishable_solstice_pension_anon_key_001";

describe("Cycle 2 middleware route protection & cookie preservation", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";

    mockGetUser.mockResolvedValue({ data: { user: null }, error: null });
    mockExchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
    mockCookies.mockResolvedValue({
      getAll: () => [],
      set: vi.fn(),
    });

    mockCreateServerClient.mockImplementation(() => ({
      auth: {
        getUser: mockGetUser,
        exchangeCodeForSession: mockExchangeCodeForSession,
      },
    }));
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("redirects /app/** to /login?reason=env_unconfigured when env is missing without looping on /login", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const appReq = new NextRequest(
      "http://localhost:3000/app/redwood-crest-capital",
    );
    const appRes = await updateSession(appReq);
    expect(appRes.status).toBe(307);
    expect(appRes.headers.get("location")).toBe(
      "http://localhost:3000/login?reason=env_unconfigured",
    );

    const loginReq = new NextRequest(
      "http://localhost:3000/login?reason=env_unconfigured",
    );
    const loginRes = await updateSession(loginReq);
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("location")).toBeNull();
    expect(mockCreateServerClient).not.toHaveBeenCalled();
  });

  it("redirects unauthenticated /app/** requests to /login?next=<sanitizedPath> while preserving rotated cookies", async () => {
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
                options: { path?: string; maxAge?: number; httpOnly?: boolean };
              }[],
            ) => void;
          };
        },
      ) => ({
        auth: {
          getUser: async () => {
            options.cookies.setAll([
              {
                name: "sb-solstice-auth-token",
                value: "",
                options: { path: "/", maxAge: 0, httpOnly: true },
              },
            ]);
            return { data: { user: null }, error: null };
          },
        },
      }),
    );

    const req = new NextRequest(
      "http://localhost:3000/app/solstice-municipal-partners?tab=members",
    );
    const res = await updateSession(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/login?next=%2Fapp%2Fsolstice-municipal-partners%3Ftab%3Dmembers",
    );
    expect(res.cookies.get("sb-solstice-auth-token")?.value).toBe("");
  });

  it("redirects authenticated users visiting /login or /signup to safeNext (/app default) and preserves refreshed cookies", async () => {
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
            options.cookies.setAll([
              {
                name: "sb-solstice-auth-token",
                value: "fresh-jwt-token",
                options: { path: "/", httpOnly: true },
              },
            ]);
            return {
              data: {
                user: {
                  id: "11111111-1111-4111-8111-111111111103",
                  email: "priya.nair@solsticemunicipal.example",
                },
              },
              error: null,
            };
          },
        },
      }),
    );

    const validNextReq = new NextRequest(
      "http://localhost:3000/login?next=%2Fapp%2Fsolstice-municipal-partners",
    );
    const validNextRes = await updateSession(validNextReq);
    expect(validNextRes.status).toBe(307);
    expect(validNextRes.headers.get("location")).toBe(
      "http://localhost:3000/app/solstice-municipal-partners",
    );
    expect(validNextRes.cookies.get("sb-solstice-auth-token")?.value).toBe(
      "fresh-jwt-token",
    );

    const unsafeNextReq = new NextRequest(
      "http://localhost:3000/signup?next=%2F%2Fevil.example.com",
    );
    const unsafeNextRes = await updateSession(unsafeNextReq);
    expect(unsafeNextRes.status).toBe(307);
    expect(unsafeNextRes.headers.get("location")).toBe(
      "http://localhost:3000/app",
    );
  });

  it("fails closed on /app/** when supabase.auth.getUser() throws an upstream error", async () => {
    mockGetUser.mockRejectedValueOnce(new Error("Upstream auth unreachable"));

    const req = new NextRequest("http://localhost:3000/app");
    const res = await updateSession(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/login?next=%2Fapp",
    );
  });
});

describe("PKCE Auth Callback Route Handler (/api/auth/callback)", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = VALID_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = VALID_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";

    mockExchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
    mockCookies.mockResolvedValue({
      getAll: () => [],
      set: vi.fn(),
    });
    mockCreateServerClient.mockImplementation(() => ({
      auth: {
        exchangeCodeForSession: mockExchangeCodeForSession,
      },
    }));
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("exchanges a valid PKCE code and redirects to sanitized internal next path", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/auth/callback?code=pkce_code_123&next=%2Fapp%2Fredwood-crest-capital",
    );
    const res = await authCallbackGET(req);

    expect(mockExchangeCodeForSession).toHaveBeenCalledWith("pkce_code_123");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/app/redwood-crest-capital",
    );
  });

  it("neutralizes external open-redirect attempts in callback next parameter", async () => {
    const req = new NextRequest(
      "http://localhost:3000/api/auth/callback?code=pkce_code_123&next=%2F%5Cevil.example.com",
    );
    const res = await authCallbackGET(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3000/app");
  });

  it("redirects cleanly to /login?error=auth_callback_failed when code is missing or exchange fails", async () => {
    const missingCodeReq = new NextRequest(
      "http://localhost:3000/api/auth/callback",
    );
    const missingCodeRes = await authCallbackGET(missingCodeReq);
    expect(missingCodeRes.status).toBe(307);
    expect(missingCodeRes.headers.get("location")).toBe(
      "http://localhost:3000/login?error=auth_callback_failed",
    );
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();

    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "Expired PKCE code" },
    });
    const failedExchangeReq = new NextRequest(
      "http://localhost:3000/api/auth/callback?code=expired_code",
    );
    const failedExchangeRes = await authCallbackGET(failedExchangeReq);
    expect(failedExchangeRes.status).toBe(307);
    expect(failedExchangeRes.headers.get("location")).toBe(
      "http://localhost:3000/login?error=auth_callback_failed",
    );
  });
});
