import "server-only";

import { z } from "zod";
import { publicEnvSchema } from "@/lib/schemas/env";

const emptyStringToUndefined = (value: unknown): unknown => {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
};

const sandboxDemoEmailSchema = z
  .string()
  .trim()
  .email("SANDBOX_DEMO_EMAIL must be a valid email address when provided")
  .transform((email) => email.toLowerCase());

const sandboxDemoPasswordSchema = z
  .string()
  .min(
    8,
    "SANDBOX_DEMO_PASSWORD must be at least 8 characters when provided",
  );

/**
 * Boolean env flag parsed from a string. Empty/unset -> `defaultValue`. Accepts
 * true/false/1/0/yes/no (case-insensitive); anything else is a configuration error.
 */
const booleanEnvSchema = (defaultValue: boolean): z.ZodType<boolean, z.ZodTypeDef, unknown> =>
  z.preprocess(
    (value) => {
      const raw = emptyStringToUndefined(value);
      if (typeof raw !== "string") {
        return raw;
      }
      const normalised = raw.trim().toLowerCase();
      if (["true", "1", "yes"].includes(normalised)) {
        return true;
      }
      if (["false", "0", "no"].includes(normalised)) {
        return false;
      }
      return raw;
    },
    z.boolean().default(defaultValue),
  );

export const serverEnvSchema = publicEnvSchema
  .extend({
    NODE_ENV: z.preprocess(
      emptyStringToUndefined,
      z.enum(["development", "test", "production"]).default("development"),
    ),
    SUPABASE_SERVICE_ROLE_KEY: z.preprocess(
      emptyStringToUndefined,
      z
        .string()
        .trim()
        .min(
          20,
          "SUPABASE_SERVICE_ROLE_KEY must be at least 20 characters when provided",
        )
        .optional(),
    ),
    GEMINI_API_KEY: z.preprocess(
      emptyStringToUndefined,
      z
        .string()
        .trim()
        .min(10, "GEMINI_API_KEY must be at least 10 characters when provided")
        .optional(),
    ),
    SANDBOX_DEMO_EMAIL: z.preprocess(
      emptyStringToUndefined,
      sandboxDemoEmailSchema.optional(),
    ),
    SANDBOX_DEMO_PASSWORD: z.preprocess(
      emptyStringToUndefined,
      sandboxDemoPasswordSchema.optional(),
    ),
    // Defence-in-depth only (see `signUpAction`); the real control is the Supabase Auth
    // "Confirm email" setting. Default true = fail closed when signUp returns a session.
    AUTH_REQUIRE_EMAIL_CONFIRMATION: booleanEnvSchema(true),
  })
  .superRefine((data, ctx) => {
    if (
      data.SUPABASE_SERVICE_ROLE_KEY !== undefined &&
      data.SUPABASE_SERVICE_ROLE_KEY.length > 0 &&
      data.SUPABASE_SERVICE_ROLE_KEY === data.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SUPABASE_SERVICE_ROLE_KEY"],
        message:
          "SECURITY_VIOLATION: SUPABASE_SERVICE_ROLE_KEY must not match NEXT_PUBLIC_SUPABASE_ANON_KEY",
      });
    }

    const hasSandboxEmail = data.SANDBOX_DEMO_EMAIL !== undefined;
    const hasSandboxPassword = data.SANDBOX_DEMO_PASSWORD !== undefined;
    if (hasSandboxEmail !== hasSandboxPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [
          hasSandboxEmail ? "SANDBOX_DEMO_PASSWORD" : "SANDBOX_DEMO_EMAIL",
        ],
        message:
          "SANDBOX_DEMO_EMAIL and SANDBOX_DEMO_PASSWORD must both be set when configuring sandbox demo login",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export type SandboxDemoCredentials =
  | { configured: true; email: string; password: string }
  | { configured: false };

const sandboxCredentialsPairSchema = z.object({
  SANDBOX_DEMO_EMAIL: z.preprocess(
    emptyStringToUndefined,
    sandboxDemoEmailSchema,
  ),
  SANDBOX_DEMO_PASSWORD: z.preprocess(
    emptyStringToUndefined,
    sandboxDemoPasswordSchema,
  ),
});

function readRawServerEnv(): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NODE_ENV: process.env.NODE_ENV,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    SANDBOX_DEMO_EMAIL: process.env.SANDBOX_DEMO_EMAIL,
    SANDBOX_DEMO_PASSWORD: process.env.SANDBOX_DEMO_PASSWORD,
    AUTH_REQUIRE_EMAIL_CONFIRMATION: process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION,
  };
}

export function parseServerEnv(raw?: Record<string, unknown>): ServerEnv {
  const result = serverEnvSchema.safeParse(raw ?? readRawServerEnv());
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const pathPrefix =
        issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${pathPrefix}${issue.message}`;
    });
    throw new Error(
      `Invalid server environment configuration: ${issues.join("; ")}`,
    );
  }

  return result.data;
}

export function getServerEnv(): ServerEnv {
  if (typeof window !== "undefined") {
    throw new Error(
      "SECURITY_VIOLATION: getServerEnv() cannot be called in a browser environment",
    );
  }

  return parseServerEnv();
}

export function getSandboxDemoCredentials(
  raw?: Record<string, unknown>,
): SandboxDemoCredentials {
  if (typeof window !== "undefined") {
    throw new Error(
      "SECURITY_VIOLATION: getSandboxDemoCredentials() cannot be called in a browser environment",
    );
  }

  const source = raw ?? {
    SANDBOX_DEMO_EMAIL: process.env.SANDBOX_DEMO_EMAIL,
    SANDBOX_DEMO_PASSWORD: process.env.SANDBOX_DEMO_PASSWORD,
  };

  const parsed = sandboxCredentialsPairSchema.safeParse(source);
  if (!parsed.success) {
    return { configured: false };
  }

  return {
    configured: true,
    email: parsed.data.SANDBOX_DEMO_EMAIL,
    password: parsed.data.SANDBOX_DEMO_PASSWORD,
  };
}

/**
 * Whether `signUpAction` must refuse an immediate session (i.e. email confirmation is NOT being
 * enforced by Supabase Auth). Defaults to `true`. Invalid values fail closed (`true`).
 * Defence-in-depth only: it does not affect direct calls to the Supabase Auth API.
 */
export function getRequireEmailConfirmation(raw?: Record<string, unknown>): boolean {
  if (typeof window !== "undefined") {
    throw new Error(
      "SECURITY_VIOLATION: getRequireEmailConfirmation() cannot be called in a browser environment",
    );
  }

  const parsed = z
    .object({ AUTH_REQUIRE_EMAIL_CONFIRMATION: booleanEnvSchema(true) })
    .safeParse(
      raw ?? {
        AUTH_REQUIRE_EMAIL_CONFIRMATION: process.env.AUTH_REQUIRE_EMAIL_CONFIRMATION,
      },
    );

  return parsed.success ? parsed.data.AUTH_REQUIRE_EMAIL_CONFIRMATION : true;
}
