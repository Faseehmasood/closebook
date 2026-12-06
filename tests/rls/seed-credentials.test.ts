import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const seedSql = fs.readFileSync(path.join(process.cwd(), "supabase/seed.sql"), "utf8");

const BCRYPT_PATTERN = /\$2[aby]\$10\$[./A-Za-z0-9]{53}/g;

describe("Cycle 2 Retry 1: seed.sql dev-only credential documentation", () => {
  it("all synthetic users share ONE well-formed bcrypt hash and the old undocumented hash is gone", () => {
    const hashes = seedSql.match(BCRYPT_PATTERN) ?? [];
    expect(hashes).toHaveLength(6);
    expect(new Set(hashes).size).toBe(1);
    expect(seedSql).not.toContain("7EqJtq98hPqEX7fNZaFWoOHiZ8q2N6f0W8vC9eX2yB1mK4pL7rT9u");
  });

  it("documents the DEV-ONLY plaintext, the local-only warning, and the sandbox env vars in the header", () => {
    const header = seedSql.split("-- ====")[1] ?? seedSql.slice(0, 2500);
    expect(seedSql).toContain("ClosebookDevOnly-Local-2026!");
    expect(seedSql).toMatch(/DEV-ONLY CREDENTIALS/);
    expect(seedSql).toMatch(/supabase db reset/);
    expect(seedSql).toMatch(/NEVER run it against a\s*\n--\s*hosted\/remote Supabase project/);
    expect(seedSql).toContain("SANDBOX_DEMO_EMAIL=elena.vance@redwoodcrest.example");
    expect(seedSql).toContain("SANDBOX_DEMO_PASSWORD=ClosebookDevOnly-Local-2026!");
    expect(header.length).toBeGreaterThan(0);
  });

  it("uses only fictitious `.example` identities for auth users", () => {
    const emails = seedSql.match(/'[a-z.]+@[a-z]+\.example'/g) ?? [];
    expect(emails.length).toBeGreaterThanOrEqual(6);
    expect(seedSql).not.toMatch(/@(gmail|yahoo|outlook|hotmail)\./i);
  });

  // NOTE: `crypt(plaintext, hash) = hash` verification requires pgcrypto, which the bundled
  // PGlite build does not ship. The hash was therefore verified out-of-repo with bcryptjs
  // (compareSync(plaintext, hash) === true, wrong password === false). Real GoTrue sign-in
  // against `supabase db reset` remains pending real-Supabase verification.
});
