/**
 * @fileoverview Complete official-session bill filtering with bounded sponsor intersection.
 * @module mcp-server/tools/definitions/search-bills.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import {
  BILL_CODE_FORMAT,
  clampCount,
  compareBillCodes,
  DATE_FORMAT,
  filterFailure,
  normalizeBillCode,
  normalizeChamber,
  normalizeDate,
  normalizeFilter,
  normalizeSlug,
  normalizeVocabulary,
  paginate,
  textMatcher,
  validateDateRange,
} from '@/domain/normalization.js';
import { BILL_STATUSES, BILL_TYPES, extendVocabulary } from '@/domain/reference-catalog.js';
import { createRequestContext } from '@/domain/request-context.js';
import {
  LIST_CAP,
  LimitSchema,
  OffsetSchema,
  OptionalStringSchema,
  optionalFormat,
  PaginationSchema,
  SessionInputSchema,
  SourceSchema,
} from '@/domain/schemas.js';
import { getLegisinfoService } from '@/services/legisinfo/index.js';
import { getOpenParliamentService } from '@/services/openparliament/index.js';
import { formatResult, measuredTrailer } from './_format.js';
import { formerMemberNotice, formerMemberRecovery, resolvePolitician } from './_member-identity.js';
import { BillSummarySchema } from './get-bill.tool.js';

const readingDay = z
  .string()
  .nullable()
  .describe('Ottawa calendar date (YYYY-MM-DD), or null if absent or unconvertible.');
const SearchBillSchema = BillSummarySchema.extend({
  milestones: z
    .object({
      houseFirstReadingOttawaDate: readingDay,
      houseSecondReadingOttawaDate: readingDay,
      houseThirdReadingOttawaDate: readingDay,
      senateFirstReadingOttawaDate: readingDay,
      senateSecondReadingOttawaDate: readingDay,
      senateThirdReadingOttawaDate: readingDay,
    })
    .strict()
    .exactOptional()
    .describe('Recorded reading dates, only when includeMilestones is true.'),
}).describe('Official bill summary with optional reading dates.');

const enrichment = {
  appliedFilters: z
    .object({
      session: z.string().describe('Resolved official session.'),
      titleContains: z.string().nullable().describe('Trimmed literal title filter, or null.'),
      billCode: z.string().nullable().describe('Canonical exact bill code, or null.'),
      originatingChamber: z
        .enum(['House', 'Senate'])
        .nullable()
        .describe('Canonical chamber, or null.'),
      billType: z.string().nullable().describe('Canonical official bill type, or null.'),
      status: z.string().nullable().describe('Canonical official status, or null.'),
      activityFrom: z
        .string()
        .nullable()
        .describe('Inclusive Ottawa activity start date, or null.'),
      activityTo: z.string().nullable().describe('Inclusive Ottawa activity end date, or null.'),
      sponsor: z
        .string()
        .nullable()
        .describe('Verified canonical OpenParliament sponsor slug, or null.'),
      sponsorName: z
        .string()
        .nullable()
        .describe('Name on the verified OpenParliament sponsor profile, or null.'),
    })
    .strict()
    .describe('Normalized filters applied together with AND.'),
  totalCount: z.number().int().nonnegative().describe('Exact matching count before slicing.'),
  shown: z.number().int().nonnegative().describe('Number of bills in this page.'),
  cap: z.number().int().positive().describe('Effective page limit after the per-call cap.'),
  truncated: z.boolean().describe('Whether more matching bills remain after this page.'),
  notice: z
    .string()
    .optional()
    .describe(
      'Former-MP personId disclosure, limit clamp, coverage, empty-result, or past-end guidance.',
    ),
};

/** Find official bills after applying all filters to the complete selected session. */
export const searchBillsTool = tool('canparl_search_bills', {
  description:
    'Find House and Senate bills in one session by title, number, type, chamber, status, indexed MP sponsor, or dates of readings or royal assent. Set includeMilestones for the six Ottawa reading dates. Sponsor results are the OpenParliament-indexed subset; fetch a bill for its sponsor, stages, divisions, and statute citation. Omitted session means the verified current official session. Follow nextOffset with identical filters.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'titleContains' },
  input: z.object({
    session: SessionInputSchema,
    titleContains: OptionalStringSchema.describe(
      'Literal substring of any English or French long or short title; matching ignores case, accents, dash and quote styles, and repeated whitespace.',
    ),
    billCode: optionalFormat(BILL_CODE_FORMAT).describe(
      'Exact bill code, including a split-bill suffix letter such as C-15A; accepts bill s321, S321, S 321, or S-321.',
    ),
    originatingChamber: OptionalStringSchema.describe(
      'House, House of Commons, or Senate; case-insensitive.',
    ),
    billType: OptionalStringSchema.describe(
      'Official bill type from canparl_list_reference topic bill_types.',
    ),
    status: OptionalStringSchema.describe(
      'Official bill status from canparl_list_reference topic bill_statuses.',
    ),
    activityFrom: optionalFormat(DATE_FORMAT).describe(
      'Inclusive Ottawa start date (YYYY-MM-DD) for a House or Senate reading or royal assent. If both bounds are set, the same event must satisfy both.',
    ),
    activityTo: optionalFormat(DATE_FORMAT).describe(
      'Inclusive Ottawa end date (YYYY-MM-DD) for a House or Senate reading or royal assent. Either bound may be omitted.',
    ),
    includeMilestones: z
      .boolean()
      .default(false)
      .describe(
        'Include all six reading dates on each bill, independent of activity filters. Defaults to false.',
      ),
    sponsor: OptionalStringSchema.describe(
      "MP OpenParliament slug or politician path/HTTPS URL (member.slug from canparl_get_member, or an includeFormer canparl_search_members row), or a current MP's official personId; Senators are not indexed. A digit-only value equal to a current personId, or its /politicians/<digits>/ path or profile URL, is read as that personId. Any other digit-only value is an OpenParliament ID; a notice names the former MP whose personId it also is.",
    ),
    limit: LimitSchema.unwrap()
      .default(10)
      .describe(
        'Maximum rows, default 10, effective cap 100; values through 10000 are accepted and clamp with a notice.',
      ),
    offset: OffsetSchema,
  }),
  output: z.object({
    session: z.string().describe('Verified official parliament-session token.'),
    total: z
      .number()
      .int()
      .nonnegative()
      .describe('Exact matching count after all filters and before pagination.'),
    bills: z
      .array(SearchBillSchema)
      .describe(
        'Matching official bills ordered by chamber prefix, number, then split-bill suffix letter.',
      ),
    pagination: PaginationSchema.describe('Local continuation in the filtered ordering.'),
    sponsorCoverage: z
      .enum(['not_applied', 'openparliament_index'])
      .describe('Whether the result is restricted to the third-party sponsor index.'),
    provenance: z
      .array(SourceSchema)
      .describe('Original retrieval metadata from all source requests.'),
  }),
  enrichment,
  enrichmentTrailer: measuredTrailer(enrichment),
  errors: [
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'An activity date names no calendar day, or the bounds are reversed.',
      recovery:
        'Retry canparl_search_bills with real YYYY-MM-DD dates and activityFrom no later than activityTo.',
      retryable: false,
    },
    {
      reason: 'unknown_session',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Session with a zero or out-of-range number, or absent from the official bill session index.',
      recovery: 'Call canparl_list_reference with topic sessions and choose a listed bill session.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'invalid_bill_filter',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Unrecognized chamber, type, or status, or a malformed sponsor slug.',
      recovery:
        "Retry canparl_search_bills with a value or shape the error names; canparl_list_reference topics bill_types and bill_statuses list types and statuses, and a sponsor is member.slug from canparl_get_member, a slug from an includeFormer canparl_search_members row, or a current MP's personId.",
      retryable: false,
    },
    {
      reason: 'sponsor_not_found',
      code: JsonRpcErrorCode.NotFound,
      severity: 'notice',
      when: 'Sponsor slug has no profile of its own, or a current personId has no unique verified OpenParliament profile.',
      recovery:
        'Call canparl_search_members with includeFormer true and a surname or full name, then pass a returned slug as sponsor.',
      retryable: false,
    },
    {
      reason: 'sponsor_scan_incomplete',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The bounded ten-page sponsor scan still has a continuation.',
      recovery:
        'Call canparl_search_bills without sponsor and inspect a specific result with canparl_get_bill.',
      retryable: false,
    },
    {
      reason: 'upstream_blocked',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'An official parliamentary source refuses the request with HTTP 403.',
      recovery: 'Retry the affected official source later for parliamentary data.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'empty_text_filter',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'titleContains is nonblank but has no searchable text after removing accents.',
      recovery: 'Provide searchable text in the named field or omit that filter.',
      retryable: false,
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const request = createRequestContext(ctx);
    try {
      const limit = clampCount('limit', input.limit, LIST_CAP);
      let billCode: string | null;
      let originatingChamber: 'House' | 'Senate' | null;
      let sponsor: string | null;
      try {
        billCode = normalizeFilter('billCode', input.billCode, normalizeBillCode) ?? null;
        originatingChamber =
          normalizeFilter('originatingChamber', input.originatingChamber, normalizeChamber) ?? null;
        sponsor = normalizeFilter('sponsor', input.sponsor, normalizeSlug) ?? null;
      } catch (error) {
        throw ctx.fail('invalid_bill_filter', ...filterFailure(error));
      }
      let activityFrom: string | undefined;
      let activityTo: string | undefined;
      try {
        activityFrom = normalizeFilter('activityFrom', input.activityFrom, normalizeDate);
        activityTo = normalizeFilter('activityTo', input.activityTo, normalizeDate);
        normalizeFilter('activityFrom', activityFrom, (from) =>
          validateDateRange(from, activityTo, 'activityTo'),
        );
      } catch (error) {
        throw ctx.fail('invalid_date_range', ...filterFailure(error));
      }
      const titleMatches = input.titleContains
        ? textMatcher('titleContains', input.titleContains)
        : null;
      const official = getLegisinfoService();
      const resolved = await official.resolveSession(input.session, request);
      const session = resolved.data;
      const provenance = [...resolved.provenance];
      const result = await official.listBills(session, request);
      provenance.push(...result.provenance);
      let billType: string | null;
      let status: string | null;
      try {
        const types = extendVocabulary(
          BILL_TYPES,
          result.data.map((bill) => bill.billType),
        );
        billType =
          normalizeFilter('billType', input.billType, (value) =>
            normalizeVocabulary(value, types),
          ) ?? null;
        const statuses = extendVocabulary(
          BILL_STATUSES,
          result.data.map((bill) => bill.status),
        );
        status =
          normalizeFilter('status', input.status, (value) =>
            normalizeVocabulary(value, statuses),
          ) ?? null;
      } catch (error) {
        throw ctx.fail('invalid_bill_filter', ...filterFailure(error));
      }
      let sponsorKeys: Set<string> | null = null;
      let sponsorName: string | null = null;
      let identityNotice: string | null = null;
      if (sponsor !== null) {
        const index = getOpenParliamentService();
        const { profile, formerMember } = await resolvePolitician(sponsor, request, provenance);
        if (!profile)
          throw ctx.fail(
            'sponsor_not_found',
            undefined,
            formerMember ? formerMemberRecovery('sponsor') : undefined,
          );
        if (formerMember)
          identityNotice = formerMemberNotice(sponsor, profile, formerMember, 'sponsor');
        sponsor = profile.slug;
        sponsorName = profile.name;
        sponsorKeys = new Set<string>();
        let offset = 0;
        for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
          const page = await index.listBills({ session, sponsor, limit: 100, offset }, request);
          provenance.push(...page.provenance);
          for (const bill of page.objects) {
            if (bill.session !== session)
              throw serviceUnavailable('The sponsor index did not honor the requested session.', {
                reason: 'upstream_response_invalid',
                retryable: false,
              });
            sponsorKeys.add(`${bill.session}/${bill.billCode}`);
          }
          if (page.nextOffset === null) break;
          if (pageNumber === 9) throw ctx.fail('sponsor_scan_incomplete');
          offset = page.nextOffset;
        }
      }
      const bounded = activityFrom !== undefined || activityTo !== undefined;
      const inRange = (day: string | null) =>
        day !== null &&
        (!activityFrom || day >= activityFrom) &&
        (!activityTo || day <= activityTo);
      const filtered = result.data
        .filter(
          (bill) =>
            (!sponsorKeys || sponsorKeys.has(`${bill.session}/${bill.billCode}`)) &&
            (!billCode || bill.billCode === billCode) &&
            (!originatingChamber || bill.originatingChamber === originatingChamber) &&
            (!billType || bill.billType === billType) &&
            (!status || bill.status === status) &&
            (!bounded ||
              inRange(bill.royalAssentOttawaDate) ||
              Object.values(bill.milestones).some(inRange)) &&
            (!titleMatches ||
              [bill.longTitle.en, bill.longTitle.fr, bill.shortTitle.en, bill.shortTitle.fr].some(
                titleMatches,
              )),
        )
        .sort((a, b) => compareBillCodes(a.billCode, b.billCode));
      const page = paginate(filtered, input.offset, limit.value);
      const notices: string[] = [];
      if (identityNotice) notices.push(identityNotice);
      if (limit.notice) notices.push(limit.notice);
      if (page.total === 0)
        notices.push(
          bounded
            ? 'No bills matched the applied filters. Widen or remove activityFrom and activityTo and retry canparl_search_bills. Only recorded readings and royal assent with known Ottawa dates count.'
            : 'No bills matched the applied filters; remove titleContains, status, or billType and retry canparl_search_bills.',
        );
      if (sponsor)
        notices.push(
          "Sponsor coverage is limited to OpenParliament's index, which may lag and does not index Senators as politicians; use canparl_search_bills without sponsor and canparl_get_bill to check official sponsors.",
        );
      if (input.offset > 0 && input.offset >= page.total)
        notices.push(
          'This offset is past the matching bills; retry canparl_search_bills with offset 0.',
        );
      ctx.enrich({
        appliedFilters: {
          session,
          titleContains: input.titleContains ?? null,
          billCode,
          originatingChamber,
          billType,
          status,
          activityFrom: activityFrom ?? null,
          activityTo: activityTo ?? null,
          sponsor,
          sponsorName,
        },
        totalCount: page.total,
        shown: page.items.length,
        cap: limit.value,
        truncated: page.pagination.hasMore,
        ...(notices.length ? { notice: notices.join(' ') } : {}),
      });
      request.throwIfOuterAborted();
      return {
        session,
        total: page.total,
        bills: input.includeMilestones
          ? page.items
          : page.items.map(({ milestones, ...bill }) => bill),
        pagination: page.pagination,
        sponsorCoverage: sponsor ? ('openparliament_index' as const) : ('not_applied' as const),
        provenance,
      };
    } finally {
      request.dispose();
    }
  },
  format: (result) => formatResult(result),
});
