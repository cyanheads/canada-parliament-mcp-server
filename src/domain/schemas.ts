/**
 * @fileoverview Shared parliamentary values and input shapes.
 * @module domain/schemas
 */
import { z } from '@cyanheads/mcp-ts-core';
import { type InputFormat, SESSION_FORMAT } from './normalization.js';

/** House feeds publish sortable Ottawa local timestamps to the second, without a zone suffix. */
export const OttawaTimeSchema = z.iso.datetime({ local: true, precision: 0 }).length(19);

const blankToUndefined = (value: unknown) =>
  typeof value === 'string' ? value.trim() || undefined : value;
/** Trim an optional input, interpreting a blank form field as absent. */
export const OptionalStringSchema = z
  .preprocess(blankToUndefined, z.string().optional())
  .describe('Optional trimmed text; blank means unset.');
/**
 * `^\s*(?:X\s*)?$`: blank, or the format with surrounding whitespace. `\s` is exactly the set
 * `String.prototype.trim` removes, so the pattern admits what the trimming preprocess accepts.
 */
const optionalPattern = (format: InputFormat) => new RegExp(`^\\s*(?:${format.source}\\s*)?$`);
/** `^\s*X\s*$`: the format with surrounding whitespace, which its normalizer trims. */
const requiredPattern = (format: InputFormat) => new RegExp(`^\\s*${format.source}\\s*$`);
/**
 * Optional input in `format`, trimmed, with a blank meaning unset. The advertised pattern admits
 * exactly the blank and padded values the field accepts, and refuses any other value in time linear
 * in its length; a refusal carries the format's expectation, never the value.
 */
export function optionalFormat(format: InputFormat) {
  return z.preprocess(
    blankToUndefined,
    z.string().regex(optionalPattern(format), format.expectation).optional(),
  );
}
/**
 * Required input in `format`, surrounding whitespace allowed; refuses any other value in time
 * linear in its length with the format's expectation, never the value.
 */
export function requiredFormat(format: InputFormat) {
  return z.string().regex(requiredPattern(format), format.expectation);
}
const SessionNumbersSchema = z
  .object({
    parliament: z.number().int().positive().describe('Positive parliament number.'),
    session: z.number().int().positive().describe('Positive session number.'),
  })
  .strict()
  .describe('Parliament and session numbers.');
const SESSION_TOKEN = 'Parliament-session token, such as 45-1.';
/** Session input; services resolve an omitted value from the current official feed. */
export const SessionInputSchema = z
  .preprocess(
    blankToUndefined,
    z
      .union([
        z
          .string()
          .regex(optionalPattern(SESSION_FORMAT), SESSION_FORMAT.expectation)
          .describe(SESSION_TOKEN),
        SessionNumbersSchema,
      ])
      .optional(),
  )
  .describe('Parliamentary session; omitted means current.');
/** Session a caller must name, as a token or numbers; a blank token is refused, not unset. */
export const RequiredSessionSchema = z
  .union([
    z
      .string()
      .regex(requiredPattern(SESSION_FORMAT), SESSION_FORMAT.expectation)
      .describe(SESSION_TOKEN),
    SessionNumbersSchema,
  ])
  .describe('Parliamentary session.');
/** Accepted session representation before normalization. */
export type SessionInput = z.infer<typeof SessionInputSchema>;
/** Source identifiers are intentionally distinct from display labels. */
export const SourceNameSchema = z
  .enum(['legisinfo', 'ourcommons', 'openparliament'])
  .describe('Public source identifier.');
/** Retrieval provenance, retained unchanged when served from cache. */
export const SourceSchema = z
  .object({
    source: SourceNameSchema,
    url: z
      .string()
      .regex(/^https:\/\//)
      .describe('Absolute HTTPS source request URL.'),
    retrievedAt: z.string().describe('Original ISO retrieval timestamp.'),
    cached: z.boolean().describe('Whether this response came from the in-memory cache.'),
  })
  .strict()
  .describe('Source retrieval metadata.');
/** Source retrieval metadata. */
export type Source = z.infer<typeof SourceSchema>;
/** Parsed source data with its original retrieval provenance. */
export interface SourceResult<T> {
  data: T;
  provenance: Source[];
}
/** Bilingual source text, preserving unavailable translations. */
export const BilingualTextSchema = z
  .object({
    en: z.string().nullable().describe('English text, or null when unavailable.'),
    fr: z.string().nullable().describe('French text, or null when unavailable.'),
  })
  .strict();
/** English/French source text without invented translations. */
export type BilingualText = z.infer<typeof BilingualTextSchema>;
/**
 * Hard ceiling on every count input. Values between a tool's per-call cap and this ceiling clamp to
 * the cap in the handler with a notice; values above it are rejected as absurd input.
 */
export const COUNT_CEILING = 10_000;
/** Per-call row cap of the shared list limit. */
export const LIST_CAP = 100;
/** OpenParliament's sparse historical politician index fits 500 names in one request. */
export const HISTORICAL_MEMBER_CAP = 500;
/** Each handler clamps the requested size to its source's page limit. */
export const LimitSchema = z
  .number()
  .int()
  .min(1)
  .max(COUNT_CEILING)
  .default(25)
  .describe(
    'Maximum returned rows, 1–100 per call; larger values up to 10000 return 100 rows with a notice.',
  );
/** Stable ordering offset, not a server-side cursor. */
export const OffsetSchema = z
  .number()
  .int()
  .nonnegative()
  .default(0)
  .describe('Zero-based offset in the selected ordering.');
/** Explicit continuation metadata. */
export const PaginationSchema = z
  .object({
    offset: z.number().int().nonnegative().describe('Requested zero-based offset.'),
    limit: z.number().int().positive().describe('Effective maximum rows after the per-call cap.'),
    nextOffset: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .describe('Next offset, or null when exhausted.'),
    hasMore: z.boolean().describe('Whether more rows remain.'),
  })
  .strict();
/** Local or upstream-derived pagination. */
export type Pagination = z.infer<typeof PaginationSchema>;
/** JSON values retained losslessly from variable official records. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
/** Variable official JSON object. */
export type JsonRecord = { [key: string]: JsonValue };
/** Recursively serializable JSON values. */
export const JsonValueSchema: z.ZodType<JsonValue> = z
  .lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(JsonValueSchema),
      z.record(z.string(), JsonValueSchema),
    ]),
  )
  .describe('Recursively serializable JSON value.');
/** Variable official record, with unknown fields retained. */
export const JsonRecordSchema = z
  .record(z.string(), JsonValueSchema)
  .describe('Official JSON object with all source fields retained.');
