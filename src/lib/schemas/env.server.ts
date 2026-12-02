import "server-only";

import { z } from "zod";
import { publicEnvSchema } from "@/lib/schemas/env";

const emptyStringToUndefined = (value: unknown): unknown => {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
};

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
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

function readRawServerEnv(): Record<string, string | undefined> {
  return {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NODE_ENV: process.env.NODE_ENV,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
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
