/**
 * Cycle 6 signing-key crypto shared by `sync-connections` and `sync-ingest`. Web Crypto only:
 * no Deno globals and no imports, so it runs identically under Vitest (node) and Deno.
 *
 *   - Signing secret: `cbsk_` + base64url(32 random bytes). The HMAC key is its ASCII bytes.
 *   - At rest: AES-256-GCM under the Edge secret SYNC_KEY_ENCRYPTION_KEY, fresh 96-bit IV per
 *     encryption, AAD binding tenant, connection and key version.
 *   - Master-key check value, stored beside the ciphertext: first 16 bytes (hex) of
 *     SHA-256("closebook/kek-check/v1" || raw master key). It tells a misconfigured master
 *     key apart from unusable ciphertext.
 *   - Signature: HMAC-SHA256 over ASCII("v1:<ts>:<connection>:<keyVersion>:") || raw body bytes.
 *
 * Nothing here logs, and no function throws with key material in its message.
 */

export const SYNC_KEK_VERSION = 1;
export const SYNC_SECRET_PREFIX = "cbsk_";

const AAD_CONTEXT = "closebook/sync-key/v1";
const KEK_CHECK_CONTEXT = "closebook/kek-check/v1";
const KEK_CHECK_BYTES = 16;
const MASTER_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
const SIGNATURE_HEX_PATTERN = /^[0-9a-f]{64}$/;
const IV_BYTES = 12;
const SECRET_BYTES = 32;

export interface SyncKeyBinding {
  organizationId: string;
  connectionId: string;
  keyVersion: number;
}

export interface EncryptedSigningKey {
  ciphertext: string;
  iv: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function utf8(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(value));
}

export function buildKeyAad(binding: SyncKeyBinding): string {
  return [
    AAD_CONTEXT,
    binding.organizationId.toLowerCase(),
    binding.connectionId.toLowerCase(),
    String(binding.keyVersion),
  ].join("|");
}

/** `null` unless the value is exactly 32 bytes of standard base64. */
function masterKeyBytes(value: string | undefined | null): Uint8Array<ArrayBuffer> | null {
  const trimmed = value?.trim() ?? "";
  return MASTER_KEY_PATTERN.test(trimmed) ? fromBase64(trimmed) : null;
}

export async function importMasterKey(value: string | undefined | null): Promise<CryptoKey | null> {
  const raw = masterKeyBytes(value);
  if (raw === null) return null;
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/** 32 lowercase hex characters identifying the master key; `null` for an unusable value. */
export async function computeKekCheck(value: string | undefined | null): Promise<string | null> {
  const raw = masterKeyBytes(value);
  if (raw === null) return null;
  const context = utf8(KEK_CHECK_CONTEXT);
  const input = new Uint8Array(context.length + raw.length);
  input.set(context, 0);
  input.set(raw, context.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return Array.from(digest.slice(0, KEK_CHECK_BYTES), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generateSigningSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
  const encoded = toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${SYNC_SECRET_PREFIX}${encoded}`;
}

export async function encryptSigningSecret(
  masterKey: CryptoKey,
  secret: string,
  binding: SyncKeyBinding,
): Promise<EncryptedSigningKey> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: utf8(buildKeyAad(binding)) },
    masterKey,
    utf8(secret),
  );
  return { ciphertext: toBase64(new Uint8Array(encrypted)), iv: toBase64(iv) };
}

/** `null` for a wrong master key, wrong binding, or tampered / malformed material. */
export async function decryptSigningSecret(
  masterKey: CryptoKey,
  encrypted: EncryptedSigningKey,
  binding: SyncKeyBinding,
): Promise<string | null> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(encrypted.iv), additionalData: utf8(buildKeyAad(binding)) },
      masterKey,
      fromBase64(encrypted.ciphertext),
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    return null;
  }
}

/** The exact bytes a sender signs. `timestamp` is the header string, unchanged. */
export function buildSignedBytes(
  timestamp: string,
  connectionId: string,
  keyVersion: number,
  body: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const prefix = utf8(`v1:${timestamp}:${connectionId.toLowerCase()}:${keyVersion}:`);
  const bytes = new Uint8Array(prefix.length + body.length);
  bytes.set(prefix, 0);
  bytes.set(body, prefix.length);
  return bytes;
}

/** Constant-time: the comparison is done by Web Crypto `verify`, never by string equality. */
export async function verifySignature(secret: string, signatureHex: string, signed: Uint8Array): Promise<boolean> {
  if (!SIGNATURE_HEX_PATTERN.test(signatureHex)) return false;
  const signature = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) signature[i] = Number.parseInt(signatureHex.slice(i * 2, i * 2 + 2), 16);
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, signature, new Uint8Array(signed));
}
