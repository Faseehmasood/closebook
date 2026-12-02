import { z } from "zod";

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64BytesFallback(paddedBase64: string): Uint8Array | null {
  const bytes: number[] = [];

  for (let i = 0; i < paddedBase64.length; i += 4) {
    const c0 = paddedBase64[i];
    const c1 = paddedBase64[i + 1];
    const c2 = paddedBase64[i + 2];
    const c3 = paddedBase64[i + 3];

    if (
      c0 === undefined ||
      c1 === undefined ||
      c2 === undefined ||
      c3 === undefined
    ) {
      return null;
    }

    const v0 = BASE64_ALPHABET.indexOf(c0);
    const v1 = BASE64_ALPHABET.indexOf(c1);
    const v2 = c2 === "=" ? 0 : BASE64_ALPHABET.indexOf(c2);
    const v3 = c3 === "=" ? 0 : BASE64_ALPHABET.indexOf(c3);

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      return null;
    }

    bytes.push((v0 << 2) | (v1 >> 4));
    if (c2 !== "=") {
      bytes.push(((v1 & 0x0f) << 4) | (v2 >> 2));
    }
    if (c3 !== "=") {
      bytes.push(((v2 & 0x03) << 6) | v3);
    }
  }

  return Uint8Array.from(bytes);
}

function decodeBase64UrlToUtf8(segment: string): string | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(segment)) {
    return null;
  }

  const normalized = segment
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .replace(/=+$/, "");
  const remainder = normalized.length % 4;
  if (remainder === 1) {
    return null;
  }

  const padded =
    remainder === 0 ? normalized : `${normalized}${"=".repeat(4 - remainder)}`;

  let bytes: Uint8Array | null = null;

  if (typeof globalThis.atob === "function") {
    try {
      const binary = globalThis.atob(padded);
      const buffer = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        buffer[i] = binary.charCodeAt(i);
      }
      bytes = buffer;
    } catch {
      return null;
    }
  } else {
    bytes = decodeBase64BytesFallback(padded);
  }

  if (!bytes) {
    return null;
  }

  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Pure, browser-safe guard that detects if a Supabase key is a `service_role`
 * JWT or `sb_secret_*` secret key that must never be exposed in public env vars.
 */
export function isServiceRoleOrSecretKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (trimmed.toLowerCase().startsWith("sb_secret_")) {
    return true;
  }

  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    return false;
  }

  const payloadSegment = parts[1];
  if (!payloadSegment) {
    return false;
  }

  const decodedPayload = decodeBase64UrlToUtf8(payloadSegment);
  if (!decodedPayload) {
    return false;
  }

  try {
    const parsed: unknown = JSON.parse(decodedPayload);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "role" in parsed &&
      (parsed as Record<string, unknown>)["role"] === "service_role"
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

const emptyStringToUndefined = (value: unknown): unknown => {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
};

function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const httpUrlSchema = z
  .string()
  .trim()
  .url("Must be a valid URL")
  .refine(isHttpOrHttpsUrl, {
    message: "URL must use http: or https: protocol",
  });

function createEnvHttpUrlSchema(varName: string) {
  return z
    .string({
      required_error: `${varName} is required`,
    })
    .trim()
    .url(`${varName} must be a valid URL`)
    .refine(isHttpOrHttpsUrl, {
      message: `${varName} must use http: or https: protocol`,
    });
}

export const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: createEnvHttpUrlSchema("NEXT_PUBLIC_SUPABASE_URL"),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string({
      required_error: "NEXT_PUBLIC_SUPABASE_ANON_KEY is required",
    })
    .trim()
    .superRefine((key, ctx) => {
      if (isServiceRoleOrSecretKey(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "SECURITY_VIOLATION: Service-role or secret key detected in NEXT_PUBLIC_SUPABASE_ANON_KEY",
        });
      }
      if (key.length < 20) {
        ctx.addIssue({
          code: z.ZodIssueCode.too_small,
          minimum: 20,
          type: "string",
          inclusive: true,
          message:
            "NEXT_PUBLIC_SUPABASE_ANON_KEY must be at least 20 characters",
        });
      }
    }),
  NEXT_PUBLIC_APP_URL: z.preprocess(
    emptyStringToUndefined,
    createEnvHttpUrlSchema("NEXT_PUBLIC_APP_URL").default(
      "http://localhost:3000",
    ),
  ),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export type PublicEnvStatus =
  | { configured: true; env: PublicEnv }
  | { configured: false; issues: string[] };

function readRawPublicEnv(): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  };
}

function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const pathPrefix =
      issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${pathPrefix}${issue.message}`;
  });
}

export function getPublicEnvStatus(
  raw?: Record<string, unknown>,
): PublicEnvStatus {
  const result = publicEnvSchema.safeParse(raw ?? readRawPublicEnv());
  if (result.success) {
    return {
      configured: true,
      env: result.data,
    };
  }

  return {
    configured: false,
    issues: formatZodIssues(result.error),
  };
}

export function parsePublicEnv(raw?: Record<string, unknown>): PublicEnv {
  const status = getPublicEnvStatus(raw);
  if (!status.configured) {
    throw new Error(
      `Invalid public environment configuration: ${status.issues.join("; ")}`,
    );
  }

  return status.env;
}

export function getPublicEnv(): PublicEnv {
  return parsePublicEnv();
}
