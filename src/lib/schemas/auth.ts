import { z } from "zod";

const DUMMY_INTERNAL_ORIGIN = "https://closebook-internal.local";
const ENCODED_CONTROL_CHAR_PATTERN = /%(?:00|09|0a|0d)/i;
const ENCODED_SLASH_OR_BACKSLASH_PATTERN = /%(?:2f|5c)/i;

function hasControlCharOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
}

function isDisallowedAuthRedirectPathname(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return (
    lower === "/login" ||
    lower.startsWith("/login/") ||
    lower === "/signup" ||
    lower.startsWith("/signup/") ||
    lower === "/api/auth" ||
    lower.startsWith("/api/auth/")
  );
}

function normalizeSafeFallback(fallback: string): string {
  const trimmed = fallback.trim();
  if (
    trimmed.length === 0 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    hasControlCharOrBackslash(trimmed) ||
    ENCODED_SLASH_OR_BACKSLASH_PATTERN.test(trimmed) ||
    isDisallowedAuthRedirectPathname(trimmed)
  ) {
    return "/app";
  }
  return trimmed;
}

/**
 * Sanitizes an untrusted `next` / redirect target so only safe, single-slash
 * internal application paths are allowed. Blocks protocol-relative URLs
 * (`//evil.com`), single- and multi-encoded slash/backslash tricks (`/%2f/evil.com`,
 * `/%252f/evil.com`, `/\evil.com`, `/%5cevil.com`, `/%255cevil.com`), control
 * characters, external origins, and percent-encoded `/login`, `/signup`, `/api/auth*` loops.
 */
export function sanitizeInternalRedirectPath(
  rawNext: unknown,
  fallback = "/app",
): string {
  const safeFallback = normalizeSafeFallback(fallback);

  if (typeof rawNext !== "string") {
    return safeFallback;
  }

  const trimmed = rawNext.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) {
    return safeFallback;
  }

  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    hasControlCharOrBackslash(trimmed) ||
    ENCODED_CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    return safeFallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, DUMMY_INTERNAL_ORIGIN);
  } catch {
    return safeFallback;
  }

  if (
    parsed.origin !== DUMMY_INTERNAL_ORIGIN ||
    !parsed.pathname.startsWith("/") ||
    parsed.pathname.startsWith("//") ||
    hasControlCharOrBackslash(parsed.pathname) ||
    ENCODED_SLASH_OR_BACKSLASH_PATTERN.test(parsed.pathname)
  ) {
    return safeFallback;
  }

  let fullyDecodedPathname = parsed.pathname;
  let stabilized = false;

  for (let pass = 0; pass < 3; pass += 1) {
    let decodedPass: string;
    try {
      decodedPass = decodeURIComponent(fullyDecodedPathname);
    } catch {
      return safeFallback;
    }

    if (
      !decodedPass.startsWith("/") ||
      decodedPass.startsWith("//") ||
      hasControlCharOrBackslash(decodedPass) ||
      ENCODED_SLASH_OR_BACKSLASH_PATTERN.test(decodedPass)
    ) {
      return safeFallback;
    }

    if (decodedPass === fullyDecodedPathname) {
      stabilized = true;
      break;
    }

    fullyDecodedPathname = decodedPass;
  }

  if (!stabilized) {
    try {
      if (decodeURIComponent(fullyDecodedPathname) !== fullyDecodedPathname) {
        return safeFallback;
      }
    } catch {
      return safeFallback;
    }
  }

  let canonicalPathUrl: URL;
  try {
    canonicalPathUrl = new URL(fullyDecodedPathname, DUMMY_INTERNAL_ORIGIN);
  } catch {
    return safeFallback;
  }

  if (
    canonicalPathUrl.origin !== DUMMY_INTERNAL_ORIGIN ||
    !canonicalPathUrl.pathname.startsWith("/") ||
    canonicalPathUrl.pathname.startsWith("//") ||
    hasControlCharOrBackslash(canonicalPathUrl.pathname) ||
    isDisallowedAuthRedirectPathname(canonicalPathUrl.pathname)
  ) {
    return safeFallback;
  }

  return `${canonicalPathUrl.pathname}${parsed.search}${parsed.hash}`;
}

export const internalRedirectPathSchema = z
  .unknown()
  .transform((val) => sanitizeInternalRedirectPath(val, "/app"));

export const institutionalEmailSchema = z
  .string({ required_error: "Email address is required" })
  .trim()
  .min(1, "Email address is required")
  .max(254, "Email address must be at most 254 characters")
  .email("Enter a valid institutional email address")
  .transform((email) => email.toLowerCase());

export const signInSchema = z.object({
  email: institutionalEmailSchema,
  password: z
    .string({ required_error: "Password is required" })
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
  next: internalRedirectPathSchema.optional().default("/app"),
});

export type SignInInput = z.input<typeof signInSchema>;
export type SignInPayload = z.output<typeof signInSchema>;

export const signUpSchema = z.object({
  fullName: z
    .string({ required_error: "Full name is required" })
    .trim()
    .min(2, "Full name must be at least 2 characters")
    .max(120, "Full name must be at most 120 characters"),
  email: institutionalEmailSchema,
  password: z
    .string({ required_error: "Password is required" })
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters")
    .regex(/[A-Za-z]/, "Password must contain at least one letter")
    .regex(/[0-9]/, "Password must contain at least one number"),
  next: internalRedirectPathSchema.optional().default("/app"),
});

export type SignUpInput = z.input<typeof signUpSchema>;
export type SignUpPayload = z.output<typeof signUpSchema>;

export const authCallbackQuerySchema = z.object({
  code: z
    .preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().trim().min(1).max(2048).optional(),
    )
    .optional(),
  next: internalRedirectPathSchema.optional().default("/app"),
  error: z
    .preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().trim().max(120).optional(),
    )
    .optional(),
  error_description: z
    .preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().trim().max(500).optional(),
    )
    .optional(),
});

export type AuthCallbackQuery = z.output<typeof authCallbackQuerySchema>;
