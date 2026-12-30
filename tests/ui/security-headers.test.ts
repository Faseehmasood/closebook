import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

describe("security headers", () => {
  it("sends exactly the four headers on every route", async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toEqual([
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
          },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ]);
  });

  it("claims no script or connect policy", async () => {
    const serialized = JSON.stringify(await nextConfig.headers?.());
    expect(serialized).not.toMatch(/script-src|connect-src|default-src/);
  });
});
