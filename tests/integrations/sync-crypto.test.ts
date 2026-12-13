import { createHash, createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildKeyAad,
  buildSignedBytes,
  computeKekCheck,
  decryptSigningSecret,
  encryptSigningSecret,
  generateSigningSecret,
  importMasterKey,
  type SyncKeyBinding,
  verifySignature,
} from "../../supabase/functions/_shared/sync-crypto";

const MASTER = randomBytes(32).toString("base64");
const BINDING: SyncKeyBinding = {
  organizationId: "6f1c2b9a-4d3e-4a5b-9c8d-7e6f5a4b3c2d",
  connectionId: "3c0f9a12-7b4e-4c1d-9e2a-5f6b7c8d9e01",
  keyVersion: 1,
};

/** Golden vector (synthetic secret). Reproducible with any HMAC-SHA256 implementation. */
const GOLDEN = {
  secret: `cbsk_${"A".repeat(43)}`,
  timestamp: "1796979900",
  body: '{"schema_version":1}',
  signed: 'v1:1796979900:3c0f9a12-7b4e-4c1d-9e2a-5f6b7c8d9e01:1:{"schema_version":1}',
  signature: "3d30aa90a6caf201880987164ab9da2a9d592dc5584354131502b96c96e10931",
};

async function masterKey(value: string = MASTER): Promise<CryptoKey> {
  const key = await importMasterKey(value);
  expect(key).not.toBeNull();
  return key!;
}

describe("signed string and HMAC", () => {
  const bytes = buildSignedBytes(
    GOLDEN.timestamp,
    BINDING.connectionId.toUpperCase(),
    1,
    new TextEncoder().encode(GOLDEN.body),
  );

  it("matches the golden vector (connection id lowercased)", async () => {
    expect(new TextDecoder().decode(bytes)).toBe(GOLDEN.signed);
    expect(createHmac("sha256", GOLDEN.secret).update(GOLDEN.signed).digest("hex")).toBe(GOLDEN.signature);
    await expect(verifySignature(GOLDEN.secret, GOLDEN.signature, bytes)).resolves.toBe(true);
  });

  it("rejects a changed byte, another secret and malformed hex", async () => {
    const flipped = new Uint8Array(bytes);
    flipped[flipped.length - 1]! ^= 1;
    await expect(verifySignature(GOLDEN.secret, GOLDEN.signature, flipped)).resolves.toBe(false);
    await expect(verifySignature(`cbsk_${"B".repeat(43)}`, GOLDEN.signature, bytes)).resolves.toBe(false);
    for (const bad of ["", GOLDEN.signature.slice(2), `${GOLDEN.signature}00`, GOLDEN.signature.toUpperCase()]) {
      await expect(verifySignature(GOLDEN.secret, bad, bytes)).resolves.toBe(false);
    }
  });
});

describe("secrets and encryption at rest", () => {
  it("generates cbsk_ secrets from 32 random bytes", () => {
    const secrets = new Set(Array.from({ length: 50 }, () => generateSigningSecret()));
    expect(secrets.size).toBe(50);
    for (const secret of secrets) expect(secret).toMatch(/^cbsk_[A-Za-z0-9_-]{43}$/);
  });

  it("round-trips with a fresh 96-bit IV each time, in the shape the database accepts", async () => {
    const key = await masterKey();
    const secret = generateSigningSecret();
    const first = await encryptSigningSecret(key, secret, BINDING);
    const second = await encryptSigningSecret(key, secret, BINDING);

    expect(first.iv).toMatch(/^[A-Za-z0-9+/]{16}$/);
    expect(first.ciphertext).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(JSON.stringify(first)).not.toContain(secret);
    await expect(decryptSigningSecret(key, first, BINDING)).resolves.toBe(secret);
  });

  it("is bound to tenant, connection and version by the AAD", async () => {
    const key = await masterKey();
    const encrypted = await encryptSigningSecret(key, generateSigningSecret(), BINDING);
    expect(buildKeyAad(BINDING)).toBe(
      `closebook/sync-key/v1|${BINDING.organizationId}|${BINDING.connectionId}|1`,
    );
    const others: SyncKeyBinding[] = [
      { ...BINDING, organizationId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d" },
      { ...BINDING, connectionId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d" },
      { ...BINDING, keyVersion: 2 },
    ];
    for (const other of others) {
      await expect(decryptSigningSecret(key, encrypted, other)).resolves.toBeNull();
    }
  });

  it("returns null for another master key, tampering or junk", async () => {
    const key = await masterKey();
    const encrypted = await encryptSigningSecret(key, generateSigningSecret(), BINDING);
    const otherKey = await masterKey(randomBytes(32).toString("base64"));
    await expect(decryptSigningSecret(otherKey, encrypted, BINDING)).resolves.toBeNull();
    const tampered = `${encrypted.ciphertext[0] === "A" ? "B" : "A"}${encrypted.ciphertext.slice(1)}`;
    await expect(decryptSigningSecret(key, { ...encrypted, ciphertext: tampered }, BINDING)).resolves.toBeNull();
    await expect(decryptSigningSecret(key, { ciphertext: "!!", iv: "!!" }, BINDING)).resolves.toBeNull();
  });

  it("derives the master-key check value (golden vector)", async () => {
    // Raw key = bytes 0x00..0x1f. sha256("closebook/kek-check/v1" || key), first 16 bytes.
    const raw = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
    const expected = createHash("sha256").update("closebook/kek-check/v1").update(raw).digest("hex").slice(0, 32);
    expect(expected).toBe("8eb7b2d90fe3b5d7f5360b4429d99d69");
    await expect(computeKekCheck(raw.toString("base64"))).resolves.toBe(expected);
    await expect(computeKekCheck(`  ${raw.toString("base64")}\n`)).resolves.toBe(expected);
    await expect(computeKekCheck(MASTER)).resolves.not.toBe(expected);
    await expect(computeKekCheck("short")).resolves.toBeNull();
    await expect(computeKekCheck(undefined)).resolves.toBeNull();
  });

  it("accepts only a 32-byte base64 master key", async () => {
    for (const bad of [undefined, "", "short", randomBytes(16).toString("base64"), randomBytes(64).toString("base64")]) {
      await expect(importMasterKey(bad)).resolves.toBeNull();
    }
    await expect(importMasterKey(`${MASTER}\n`)).resolves.not.toBeNull();
  });
});
