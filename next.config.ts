import path from "node:path";
import type { NextConfig } from "next";

/**
 * Anti-framing and MIME hardening for every route. This stops another site from putting an
 * Approve or Record close button inside a frame. It is NOT protection against script injection:
 * there is deliberately no `script-src` (that needs a nonce per request, which would make every
 * page dynamic) and no `connect-src` (PDF uploads go from the browser to Supabase Storage).
 */
const CONTENT_SECURITY_POLICY = [
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.resolve(__dirname),
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Directory search terms live in the URL; never send them to other origins.
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
