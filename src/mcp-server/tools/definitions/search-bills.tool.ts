/**
 * @fileoverview LEGISinfo keyword and sponsor search with local filters and indexed MP fallback.
 * @module mcp-server/tools/definitions/search-bills.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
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
  PERSON_ID,
  PERSON_ID_FORMAT,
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

const LanguageSchema = z.enum(['en', 'fr']);

const enrichment = {
  appliedFilters: z
    .object({
      session: z.string().describe('Resolved official session.'),
      titleContains: z.string().nullable().describe('Trimmed literal title filter, or null.'),
      keywords: z.string().nullable().describe('Trimmed LEGISinfo search expression, or null.'),
      language: LanguageSchema.describe('Language of the LEGISinfo search.'),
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
      sponsorPersonId: z
        .string()
        .nullable()
        .describe('Official ID used for LEGISinfo sponsor filtering, or null.'),
      sponsorName: z
        .string()
        .nullable()
        .describe(
          'Sponsor name from the official roster or matching dossier, or from the indexed profile for indexed results. Null when unavailable.',
        ),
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

/** Find bills after intersecting every filter in the requested session. */
export const searchBillsTool = tool('canparl_search_bills', {
  description:
    'Find House and Senate bills in one session by keywords, title, number, type, chamber, status, sponsor or dates of readings or royal assent. Use sponsorPersonId for an official MP or Senator ID. Set includeMilestones for the six Ottawa reading dates. Use canparl_get_bill for the sponsor, stages, divisions and statute citation. Omitted session means the verified current official session. Follow nextOffset with identical filters. Keyword order is stable within the cached feed and may change on refresh.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { query: 'titleContains' },
  input: z.object({
    session: SessionInputSchema,
    titleContains: OptionalStringSchema.describe(
      'Literal substring of any English or French long or short title; matching ignores case, accents, dash and quote styles, and repeated whitespace. Between letters or digits, runs of dashes and spaces match each other.',
    ),
    keywords: OptionalStringSchema.describe(
      'Search beyond titles with LEGISinfo. Words default to AND. Use OR for alternatives or double quotes for a phrase. English housing can also match house, so try "affordable housing". Hits need not contain the phrase in the latest bill body.',
    ),
    language: LanguageSchema.default('en').describe(
      'LEGISinfo search language, en (default) or fr. Title matching remains bilingual.',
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
      "MP OpenParliament slug, /politicians/ path or HTTPS profile URL, or a current MP's official personId. Digits in any form resolve as a current personId first, otherwise as an indexed OpenParliament ID with a notice for former-MP collisions. Current personIds and named profiles with one official ID use LEGISinfo. For a Senator or former MP's official ID, use sponsorPersonId instead.",
    ),
    sponsorPersonId: optionalFormat(PERSON_ID_FORMAT).describe(
      'Official decimal personId of an MP, former MP or Senator, such as sponsor.personId from canparl_get_bill. Searches LEGISinfo directly. Omit sponsor.',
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
        'Matching bills in LEGISinfo order for keywords, otherwise by chamber prefix, number, then split-bill suffix letter.',
      ),
    pagination: PaginationSchema.describe('Local continuation in the filtered ordering.'),
    sponsorCoverage: z
      .enum(['not_applied', 'official', 'openparliament_index'])
      .describe(
        'Sponsor filter source. Official uses LEGISinfo. The OpenParliament index may lag and excludes Senators.',
      ),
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
      when: 'Unrecognized chamber, type or status, a malformed sponsor slug, or conflicting sponsor filters.',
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
        'Pass an official MP or Senator ID as sponsorPersonId instead of sponsor. For an OpenParliament profile, call canparl_search_members with includeFormer true and a surname or full name, then pass a returned slug as sponsor.',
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
      if (input.sponsor && input.sponsorPersonId)
        throw ctx.fail('invalid_bill_filter', 'sponsorPersonId: Cannot be combined with sponsor.', {
          field: 'sponsorPersonId',
          recovery: {
            hint: 'Use sponsorPersonId for an official ID or sponsor for a profile, but send only one.',
          },
        });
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
      const { keywords, language } = input;
      // Validate observed vocabulary against the session, and the session before any MP lookup.
      const whole =
        input.billType || input.status
          ? await official.listBills(session, request, { language })
          : null;
      if (whole) provenance.push(...whole.provenance);
      else if (sponsor)
        provenance.push(...(await official.verifySession(session, request)).provenance);
      let billType: string | null;
      let status: string | null;
      try {
        const types = extendVocabulary(BILL_TYPES, whole?.data.map((bill) => bill.billType) ?? []);
        billType =
          normalizeFilter('billType', input.billType, (value) =>
            normalizeVocabulary(value, types),
          ) ?? null;
        const statuses = extendVocabulary(
          BILL_STATUSES,
          whole?.data.map((bill) => bill.status) ?? [],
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
      let sponsorPersonId = input.sponsorPersonId ?? null;
      const notices: string[] = [];
      if (sponsor !== null) {
        const { profile, formerMember, currentMember } = await resolvePolitician(
          sponsor,
          request,
          provenance,
        );
        if (!profile)
          throw ctx.fail(
            'sponsor_not_found',
            undefined,
            formerMember ? formerMemberRecovery('sponsor') : undefined,
          );
        if (formerMember)
          notices.push(formerMemberNotice(sponsor, profile, formerMember, 'sponsor'));
        if (currentMember) {
          sponsorPersonId = currentMember.personId;
          sponsorName = currentMember.name;
        } else if (!PERSON_ID.test(sponsor) && profile.personIds?.length === 1) {
          sponsorPersonId = profile.personIds[0] as string;
        } else {
          sponsorName = profile.name;
        }
        sponsor = profile.slug;
      }
      if (sponsorPersonId !== null) sponsorPersonId = sponsorPersonId.replace(/^0+/, '') || '0';
      const result =
        whole && !keywords && sponsorPersonId === null
          ? whole
          : await official.listBills(session, request, { keywords, language, sponsorPersonId });
      if (result !== whole) provenance.push(...result.provenance);
      if (sponsor !== null && sponsorPersonId === null) {
        const index = getOpenParliamentService();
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
      // List rows carry placeholder names. Verify the dossier belongs to the requested sponsor.
      const first = result.data[0];
      if (first && sponsorPersonId !== null && sponsorName === null) {
        try {
          const dossier = await official.getBill(session, first.billCode, request);
          provenance.push(...dossier.provenance);
          if (dossier.data.sponsor.personId === sponsorPersonId)
            sponsorName = dossier.data.sponsor.name;
        } catch (error) {
          request.throwIfOuterAborted();
          if (!(error instanceof McpError) || error.code === JsonRpcErrorCode.RequestCancelled)
            throw error;
          // The dossier is optional. A 400 or 422 here describes its HTTP request, not the caller's filters.
          if (
            typeof error.data?.status !== 'number' &&
            ![
              JsonRpcErrorCode.NotFound,
              JsonRpcErrorCode.ServiceUnavailable,
              JsonRpcErrorCode.Timeout,
              JsonRpcErrorCode.RateLimited,
              JsonRpcErrorCode.SerializationError,
            ].includes(error.code)
          )
            throw error;
        }
        if (sponsorName === null)
          notices.push('The official sponsor name could not be verified from the bill dossier.');
      }
      const bounded = activityFrom !== undefined || activityTo !== undefined;
      const inRange = (day: string | null) =>
        day !== null &&
        (!activityFrom || day >= activityFrom) &&
        (!activityTo || day <= activityTo);
      const filtered = result.data.filter(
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
      );
      if (!keywords) filtered.sort((a, b) => compareBillCodes(a.billCode, b.billCode));
      const page = paginate(filtered, input.offset, limit.value);
      if (limit.notice) notices.push(limit.notice);
      if (page.total === 0) {
        if (keywords)
          notices.push(
            'No bills matched. Check language, reword keywords or relax other filters. A search using only common words can return no matches.',
          );
        else if (sponsorPersonId !== null && !first)
          notices.push(
            'No bills matched this official sponsor. LEGISinfo returns the same empty list for an unknown ID and for a person who sponsored nothing in this session. Check sponsorPersonId or try another session.',
          );
        else
          notices.push(
            bounded
              ? 'No bills matched the applied filters. Widen or remove activityFrom and activityTo and retry canparl_search_bills. Only recorded readings and royal assent with known Ottawa dates count.'
              : 'No bills matched the applied filters. Try a different session, or broaden or remove a filter and retry canparl_search_bills.',
          );
      }
      if (sponsorKeys)
        notices.push(
          "Sponsor coverage is limited to OpenParliament's index, which may lag and does not index Senators as politicians. For an official ID use sponsorPersonId instead of sponsor.",
        );
      if (input.offset > 0 && input.offset >= page.total)
        notices.push(
          'This offset is past the matching bills; retry canparl_search_bills with offset 0.',
        );
      ctx.enrich({
        appliedFilters: {
          session,
          titleContains: input.titleContains ?? null,
          keywords: keywords ?? null,
          language,
          billCode,
          originatingChamber,
          billType,
          status,
          activityFrom: activityFrom ?? null,
          activityTo: activityTo ?? null,
          sponsor,
          sponsorPersonId,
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
        sponsorCoverage:
          sponsorPersonId !== null
            ? ('official' as const)
            : sponsorKeys
              ? ('openparliament_index' as const)
              : ('not_applied' as const),
        provenance,
      };
    } finally {
      request.dispose();
    }
  },
  format: (result) => formatResult(result),
});
