/**
 * Zod schemas for `ai-extract`: request body, model output and RPC results.
 * Pure (zod only) so it runs under Vitest and typechecks with the root tsconfig.
 */
import { z } from "zod";

export const MAX_QUOTE_CODE_POINTS = 1000;
export const MAX_AMOUNT_TEXT_LENGTH = 64;
const MAX_SOURCE_BYTES = 16384;

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const aiExtractRequestSchema = z
  .object({ organizationId: uuid, communicationId: uuid, dealId: uuid })
  .strict();
export type AiExtractRequestBody = z.infer<typeof aiExtractRequestSchema>;

/** Surrounding whitespace is dropped: the trimmed text is still a verbatim slice of the source. */
const trimmedText = (maxCodePoints: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .refine((value) => {
      const length = Array.from(value).length;
      return length >= 1 && length <= maxCodePoints && !/\p{Surrogate}/u.test(value);
    });

export const modelOutputSchema = z
  .object({
    commitment: z
      .object({
        amount_text: trimmedText(MAX_AMOUNT_TEXT_LENGTH),
        evidence_quote: trimmedText(MAX_QUOTE_CODE_POINTS),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ModelOutput = z.infer<typeof modelOutputSchema>;

/**
 * Sent to Gemini as `responseJsonSchema`. It only shapes the output: string lengths are not
 * enforced by the provider, so `modelOutputSchema` above is the authority. Keep in step
 * (tests/ai/extraction.test.ts checks parity).
 */
export const MODEL_OUTPUT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["commitment"],
  properties: {
    commitment: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["amount_text", "evidence_quote"],
          properties: {
            amount_text: {
              type: "string",
              description: "The amount exactly as written, with its currency and scale, e.g. $12.5 million",
            },
            evidence_quote: {
              type: "string",
              description: "A verbatim sentence from body_text that contains amount_text (max 1000 characters)",
            },
          },
        },
      ],
    },
  },
} as const;

export const suggestionStatusSchema = z.enum(["pending", "approved", "dismissed", "superseded"]);
export type SuggestionStatus = z.infer<typeof suggestionStatusSchema>;

/** `authorize_ai_extraction` result: either an existing suggestion or the source to analyze. */
export const authorizeResultSchema = z.union([
  z.object({ existing: z.object({ suggestion_id: uuid, status: suggestionStatusSchema }) }),
  z.object({
    existing: z.null(),
    source: z.object({
      source_event_id: z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/),
      kind: z.enum(["email", "meeting"]),
      occurred_at: z.string().max(64).nullable(),
      subject: z.string().nullable(),
      body_text: z.string().min(1).max(MAX_SOURCE_BYTES),
    }),
    currency: z.enum(["USD", "EUR", "GBP"]),
    requested_by: uuid,
  }),
]);

export const recordResultSchema = z.object({
  suggestion_id: uuid,
  status: suggestionStatusSchema,
  created: z.boolean(),
});
