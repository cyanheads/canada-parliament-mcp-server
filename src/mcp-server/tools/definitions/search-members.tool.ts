/**
 * @fileoverview Complete current roster search and sparse historical name lookup.
 * @module mcp-server/tools/definitions/search-members.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  clampCount,
  filterFailure,
  foldText,
  normalizeFilter,
  normalizeNameQuery,
  normalizePostalCode,
  normalizeProvince,
  normalizeVocabulary,
  POSTAL_CODE_FORMAT,
  paginate,
  textMatcher,
} from '@/domain/normalization.js';
import { extendVocabulary, OFFICIAL_PARTY_ALIASES, PARTIES } from '@/domain/reference-catalog.js';
import { createRequestContext, type RequestContext } from '@/domain/request-context.js';
import {
  HISTORICAL_MEMBER_CAP,
  JsonRecordSchema,
  LIST_CAP,
  LimitSchema,
  OffsetSchema,
  OptionalStringSchema,
  optionalFormat,
  PaginationSchema,
  type Source,
  type SourceResult,
  SourceSchema,
} from '@/domain/schemas.js';
import { getOpenParliamentService } from '@/services/openparliament/index.js';
import { getOurCommonsService, type RosterMember } from '@/services/ourcommons/index.js';
import { OFFICE_FEEDS, type OfficeFeed } from '@/services/ourcommons/types.js';
import { formatResult, measuredTrailer } from './_format.js';

const MAX_NAME_DISTANCE = 2;

function rosterOrder(a: RosterMember, b: RosterMember): number {
  return (
    a.lastName.localeCompare(b.lastName, 'en-CA') ||
    a.firstName.localeCompare(b.firstName, 'en-CA') ||
    a.personId.localeCompare(b.personId)
  );
}

/** Levenshtein distance within two edits. Cells beyond the diagonal band cannot qualify. */
function nameDistance(query: string[], value: string): number {
  const target = Array.from(foldText(value));
  const outside = MAX_NAME_DISTANCE + 1;
  if (Math.abs(target.length - query.length) > MAX_NAME_DISTANCE) return outside;
  let previous = new Map<number, number>();
  let current = new Map<number, number>();
  for (let j = 0; j <= Math.min(target.length, MAX_NAME_DISTANCE); j++) previous.set(j, j);
  for (let i = 1; i <= query.length; i++) {
    current.clear();
    if (i <= MAX_NAME_DISTANCE) current.set(0, i);
    const start = Math.max(1, i - MAX_NAME_DISTANCE);
    const end = Math.min(target.length, i + MAX_NAME_DISTANCE);
    let best = current.get(0) ?? outside;
    for (let j = start; j <= end; j++) {
      const distance = Math.min(
        (previous.get(j) ?? outside) + 1,
        (current.get(j - 1) ?? outside) + 1,
        (previous.get(j - 1) ?? outside) + Number(query[i - 1] !== target[j - 1]),
      );
      current.set(j, distance);
      best = Math.min(best, distance);
    }
    if (best > MAX_NAME_DISTANCE) return outside;
    [previous, current] = [current, previous];
  }
  return previous.get(target.length) ?? outside;
}

function currentNameMiss(name: string, roster: RosterMember[]): string {
  const query = Array.from(foldText(name));
  const near = roster
    .map((member) => ({
      member,
      distance: Math.min(nameDistance(query, member.name), nameDistance(query, member.lastName)),
    }))
    .filter(({ distance }) => distance <= MAX_NAME_DISTANCE)
    .sort((a, b) => a.distance - b.distance || rosterOrder(a.member, b.member))
    .slice(0, 3)
    .map(({ member }) => `${member.name} (personId ${member.personId})`);
  return near.length
    ? `No current roster name matched. Close names: ${near.join(', ')}.`
    : 'No current roster name matched. No close names found.';
}

/** Identifiers and known member attributes without inferred historical facts. */
export const MemberSummarySchema = z
  .object({
    personId: z.string().nullable().describe('Official person ID, or null.'),
    slug: z.string().nullable().describe('Verified OpenParliament slug, or null.'),
    name: z.string().describe('Recorded full name.'),
    party: z
      .string()
      .nullable()
      .describe(
        "Source caucus name, or null. An official roster row carries one caucus per member, the last held in its Parliament: a past Parliament's row, or a former member's row from their latest Parliament.",
      ),
    riding: z.string().nullable().describe('Source riding name, or null.'),
    province: z.string().nullable().describe('Province or territory, or null.'),
    current: z
      .boolean()
      .nullable()
      .describe('Current official roster membership, or null if unverified.'),
    from: z
      .string()
      .nullable()
      .describe(
        "Start of the official roster membership this row describes, the roster's FromDateTime as published; null without an official roster row.",
      ),
    to: z
      .string()
      .nullable()
      .describe(
        "End of that membership, the roster's ToDateTime as published; null while sitting or without an official roster row.",
      ),
    url: z.string().describe('Absolute HTTPS member profile URL.'),
    detailLookup: z
      .union([
        z
          .object({ personId: z.string().describe('Official identifier for canparl_get_member.') })
          .strict()
          .describe('Official member lookup.'),
        z
          .object({
            slug: z.string().describe('OpenParliament identifier for canparl_get_member.'),
          })
          .strict()
          .describe('Historical member lookup.'),
      ])
      .describe('Pass exactly this identifier to canparl_get_member.'),
  })
  .strict()
  .describe('Known public member identity.');

const OfficeSchema = z
  .object({
    title: z.string().describe('Current English office title as published.'),
    from: z
      .string()
      .nullable()
      .describe('Start timestamp, or null when the source omits it for parliamentary secretaries.'),
  })
  .strict()
  .describe('One current office matching the title filter.');
const SearchMemberSchema = MemberSummarySchema.extend({
  offices: z
    .array(OfficeSchema)
    .optional()
    .describe('Matching current offices in House feed order, present only for an office search.'),
}).describe('Member identity with any matching offices.');

/** The House pacer bounds the four reads. Process them in feed order, independent of completion time. */
async function officeMatches(
  candidates: RosterMember[],
  matches: (title: string) => boolean,
  request: RequestContext,
) {
  const house = getOurCommonsService();
  const feeds = Object.keys(OFFICE_FEEDS) as OfficeFeed[];
  const results = await Promise.allSettled(
    feeds.map((feed) => house.listOfficeHolders(feed, request)),
  );
  request.throwIfOuterAborted();
  const members = new Map(candidates.map((row) => [row.personId, row]));
  const grouped = new Map<string, RosterMember & { offices: z.infer<typeof OfficeSchema>[] }>();
  const provenance: Source[] = [];
  const missing = feeds.filter((_, index) => results[index]?.status === 'rejected');
  let failure: McpError | undefined;
  for (const result of results) {
    if (result.status === 'rejected') {
      const error: unknown = result.reason;
      if (!(error instanceof McpError) || error.code === JsonRpcErrorCode.RequestCancelled)
        throw error;
      failure ??= error;
      continue;
    }
    provenance.push(...result.value.provenance);
    for (const { personId, ...office } of result.value.data) {
      const member = members.get(personId);
      if (!member || !matches(office.title)) continue;
      const row = grouped.get(personId);
      if (row) row.offices.push(office);
      else grouped.set(personId, { ...member, offices: [office] });
    }
  }
  if (!grouped.size && failure)
    throw new McpError(
      failure.code,
      `Could not verify a match because these House office feeds were unavailable: ${missing.join(', ')}.`,
      { ...failure.data, missingFeeds: missing },
      { cause: failure },
    );
  return { rows: [...grouped.values()], provenance, missing };
}

const enrichment = {
  totalCount: z
    .number()
    .int()
    .optional()
    .describe(
      'Filtered official roster count, incomplete when the notice names missing office feeds. Absent for historical index searches.',
    ),
  appliedFilters: z
    .object({
      includeFormer: z.boolean().describe('Selected historical mode.'),
      parliament: z
        .number()
        .int()
        .nullable()
        .describe('Parliament whose official roster was searched, or null.'),
      name: z.string().nullable().describe('Applied name text.'),
      nameMode: z
        .enum(['substring', 'surname', 'full_name', 'index'])
        .describe('Actual source name matching semantics.'),
      riding: z.string().nullable().describe('Applied riding substring.'),
      office: z.string().nullable().describe('Applied current office title substring.'),
      province: z.string().nullable().describe('Canonical province name.'),
      party: z.string().nullable().describe('Canonical official caucus.'),
      postalCode: z
        .string()
        .nullable()
        .describe('Canonical postal code looked up, such as K1A0A6, or null.'),
    })
    .strict()
    .describe('Normalized AND filters and name semantics.'),
  shown: z.number().int().describe('Returned row count.'),
  cap: z.number().int().describe('Effective page limit after the per-call cap.'),
  truncated: z.boolean().describe('More queried rows remain.'),
  notice: z
    .string()
    .optional()
    .describe('Limit clamp, empty page, missing office feeds or historical coverage guidance.'),
};

/** Search complete current roster or page the source historical name index. */
export const searchMembersTool = tool('canparl_search_members', {
  description:
    "Find House MPs by name, riding, province, caucus, office or postal code in the current official roster, or set parliament to search everyone who sat in that Parliament (36th onward) with official personIds and membership dates. A postal code finds the MPs who represent it today. Office matches list ministers, parliamentary secretaries, party leaders and House officers, then presiding officers. Set includeFormer for OpenParliament's historical name index; its rows may contain only a name and slug. Follow nextOffset with identical filters and use detailLookup with canparl_get_member.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    includeFormer: z
      .boolean()
      .default(false)
      .describe(
        'Use the sparse historical name index instead of an official roster; parliament, riding, province, party, office and postalCode are rejected with it.',
      ),
    parliament: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Parliament number, such as 41, whose official House roster to search instead of the current one: everyone who sat in it, one row each with the caucus and riding last held there. The official roster offers the 36th onward; another number fails listing those offered. Not with includeFormer, office or postalCode.',
      ),
    name: OptionalStringSchema.describe(
      "Official roster: literal name substring; matching ignores case, accents, dash and quote styles, and repeated whitespace. Between letters or digits, runs of dashes and spaces match each other. Historical: OpenParliament's exact match, case- and accent-sensitive (Chrétien, not chretien) but ignoring dash and apostrophe styles and repeated whitespace; one token is a surname and several are a full recorded name, never a substring. For case- and accent-insensitive substring search, use parliament (36th onward) instead.",
    ),
    riding: OptionalStringSchema.describe(
      'Literal riding substring; matching ignores case, accents, dash and quote styles, and repeated whitespace. Between letters or digits, runs of dashes and spaces match each other. Official rosters only, not includeFormer.',
    ),
    office: OptionalStringSchema.describe(
      'English title substring such as Speaker or Minister of Finance. Matching ignores case, accents, dash and quote styles, and repeated whitespace. Between letters or digits, runs of dashes and spaces match each other. Current roster only, not with includeFormer or parliament.',
    ),
    province: OptionalStringSchema.describe(
      'Two-letter province or territory abbreviation such as ON, or the full English name; official rosters only, not includeFormer.',
    ),
    party: OptionalStringSchema.describe(
      "Official caucus name; Bloc and Green aliases accepted; official rosters only, not includeFormer. With parliament, matches the one caucus each member last held in that Parliament, and that roster's own caucus names are accepted.",
    ),
    postalCode: optionalFormat(POSTAL_CODE_FORMAT).describe(
      'Complete Canadian postal code such as K1A 0A6, any case, with or without one space or dash: keeps the sitting MPs whose ridings contain it, every one when it spans ridings. Current roster only, not with includeFormer or parliament.',
    ),
    limit: LimitSchema.describe(
      `Maximum rows, default 25. Official rosters allow ${LIST_CAP} per page and includeFormer allows ${HISTORICAL_MEMBER_CAP}. Larger values through 10000 clamp to the applicable cap with a notice.`,
    ),
    offset: OffsetSchema,
  }),
  output: z.object({
    total: z
      .number()
      .int()
      .nullable()
      .describe(
        'Filtered member count, incomplete when the notice names missing office feeds. Null for the historical index.',
      ),
    members: z.array(SearchMemberSchema).describe('Returned member identities.'),
    pagination: PaginationSchema.describe('Continuation in the selected source ordering.'),
    provenance: z.array(SourceSchema).describe('Original source retrieval metadata.'),
  }),
  enrichment,
  enrichmentTrailer: measuredTrailer(enrichment),
  errors: [
    {
      reason: 'unsupported_historical_filter',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Historical mode includes parliament, geographic, or caucus filters, or office or postalCode accompanies includeFormer or parliament.',
      recovery:
        'Retry canparl_search_members without includeFormer to use parliament, riding, province, or party, and without includeFormer or parliament to use postalCode or office; omit those filters for historical name lookup.',
      retryable: false,
    },
    {
      reason: 'invalid_member_filter',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Unknown province, a caucus absent from the searched roster and the catalog, or a parliament the official roster does not offer.',
      recovery:
        'Retry canparl_search_members with a listed caucus, two-letter province abbreviation, full province name, or offered Parliament number. canparl_list_reference topic parties lists known caucuses and marks those on the current roster.',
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
      reason: 'roster_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The House roster was empty or the roster or its Parliament picker returned HTTP 404.',
      recovery:
        'Retry canparl_search_members later with the same parliament, or omit parliament to search the current roster.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'empty_text_filter',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Official roster name, riding or office is nonblank but has no searchable text after removing accents.',
      recovery: 'Provide searchable text in the named field or omit that filter.',
      retryable: false,
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const request = createRequestContext(ctx);
    try {
      const currentOnly =
        input.postalCode !== undefined
          ? 'postalCode'
          : input.office !== undefined
            ? 'office'
            : null;
      if (currentOnly && (input.includeFormer || input.parliament !== undefined))
        throw ctx.fail(
          'unsupported_historical_filter',
          `${currentOnly} searches the current roster only, so it cannot be combined with includeFormer or parliament.`,
        );
      if (
        input.includeFormer &&
        (input.riding || input.province || input.party || input.parliament !== undefined)
      )
        throw ctx.fail('unsupported_historical_filter');
      let province: string | undefined;
      try {
        province = normalizeFilter('province', input.province, normalizeProvince);
      } catch (error) {
        throw ctx.fail('invalid_member_filter', ...filterFailure(error));
      }
      const limit = clampCount(
        'limit',
        input.limit,
        input.includeFormer ? HISTORICAL_MEMBER_CAP : LIST_CAP,
      );
      const notices: string[] = limit.notice ? [limit.notice] : [];
      if (input.includeFormer) {
        // The source's filters are exact; send the name in its recorded form, echo it as typed.
        const query = input.name ? normalizeNameQuery(input.name) : '';
        const nameMode: 'full_name' | 'surname' | 'index' = query
          ? query.includes(' ')
            ? 'full_name'
            : 'surname'
          : 'index';
        const page = await getOpenParliamentService().listPoliticians(
          {
            include: 'all',
            limit: limit.value,
            offset: input.offset,
            ...(nameMode === 'surname'
              ? { familyName: query }
              : nameMode === 'full_name'
                ? { name: query }
                : {}),
          },
          request,
        );
        const members = page.objects.map((row) => ({
          personId: null,
          slug: row.slug,
          name: row.name,
          party: null,
          riding: null,
          province: null,
          current: null,
          from: null,
          to: null,
          url: row.url,
          detailLookup: { slug: row.slug },
        }));
        if (!members.length)
          notices.push(
            input.offset
              ? 'Retry canparl_search_members with offset 0 and the same filters.'
              : "No recorded surname or full name matched; OpenParliament's historical match is case- and accent-sensitive. Retry canparl_search_members includeFormer true with a surname alone or the full recorded name in its recorded capitals and accents, or without includeFormer and with parliament (36th onward) for case- and accent-insensitive substring search.",
          );
        ctx.enrich({
          appliedFilters: {
            includeFormer: true,
            parliament: null,
            name: input.name ?? null,
            nameMode,
            riding: null,
            office: null,
            province: null,
            party: null,
            postalCode: null,
          },
          shown: members.length,
          cap: limit.value,
          truncated: page.nextOffset !== null,
          ...(notices.length ? { notice: notices.join(' ') } : {}),
        });
        request.throwIfAborted();
        return {
          total: null,
          members,
          pagination: {
            offset: input.offset,
            limit: limit.value,
            nextOffset: page.nextOffset,
            hasMore: page.nextOffset !== null,
          },
          provenance: page.provenance,
        };
      }
      const nameMatches = input.name ? textMatcher('name', input.name) : null;
      const ridingMatches = input.riding ? textMatcher('riding', input.riding) : null;
      const titleMatches = input.office ? textMatcher('office', input.office) : null;
      const house = getOurCommonsService();
      const postalCode =
        input.postalCode === undefined ? undefined : normalizePostalCode(input.postalCode);
      // The filter's primary read: a failed lookup fails the call rather than widen to the roster.
      const lookup =
        postalCode === undefined
          ? undefined
          : await house.listPostalCodeMembers(postalCode, request);
      let roster: SourceResult<RosterMember[]>;
      let isCurrent = (_personId: string) => true;
      if (input.parliament === undefined) roster = await house.listMembers(request);
      else {
        try {
          roster = await house.listParliamentMembers(input.parliament, request);
        } catch (error) {
          throw ctx.fail('invalid_member_filter', ...filterFailure(error));
        }
        // Currentness comes from the current roster, never from a Parliament row's dates.
        const current = await house.listMembers(request);
        const currentIds = new Set(current.data.map((row) => row.personId));
        isCurrent = (personId) => currentIds.has(personId);
        roster = { ...roster, provenance: [...roster.provenance, ...current.provenance] };
      }
      let party: string | undefined;
      try {
        const parties = extendVocabulary(
          PARTIES,
          roster.data.map((row) => row.party),
        );
        party = normalizeFilter('party', input.party, (value) =>
          normalizeVocabulary(value, parties, OFFICIAL_PARTY_ALIASES),
        );
      } catch (error) {
        throw ctx.fail('invalid_member_filter', ...filterFailure(error));
      }
      const postalIds = lookup && new Set(lookup.data.map((row) => row.personId));
      // A lookup row counts only through its current roster row, so one off the roster drops out.
      const candidates = postalIds
        ? roster.data.filter((row) => postalIds.has(row.personId))
        : roster.data;
      const filtered = candidates.filter(
        (row) =>
          (!nameMatches || nameMatches(row.name)) &&
          (!ridingMatches || ridingMatches(row.riding)) &&
          (!province || row.province === province) &&
          (!party || row.party === party),
      );
      const office = titleMatches ? await officeMatches(filtered, titleMatches, request) : null;
      if (office?.missing.length)
        notices.push(
          `Missing House office feeds: ${office.missing.join(', ')}. Results and total are incomplete. Retry with the same filters later.`,
        );
      const rows = office?.rows ?? filtered.sort(rosterOrder);
      const page = paginate(rows, input.offset, limit.value);
      const members = page.items.map(({ firstName: _first, lastName: _last, ...member }) =>
        SearchMemberSchema.parse({
          ...member,
          to: member.to ?? null,
          current: isCurrent(member.personId),
          slug: null,
          detailLookup: { personId: member.personId },
        }),
      );
      if (!members.length)
        notices.push(
          input.offset && page.total
            ? 'Retry canparl_search_members with offset 0 and the same filters.'
            : postalIds && !candidates.length
              ? 'No sitting MP matched this postal code: it is unassigned, or its riding is vacant. Check the code, or retry canparl_search_members with riding set to the riding name.'
              : office
                ? 'No sitting MP matched the filters. Only current published English office titles are searched. Try a shorter part of a title such as National Defence.'
                : input.name &&
                    input.parliament === undefined &&
                    !input.riding &&
                    !province &&
                    !party &&
                    !postalCode
                  ? currentNameMiss(input.name, roster.data)
                  : 'No MPs matched; broaden or remove a filter and retry canparl_search_members.',
        );
      ctx.enrich({
        totalCount: page.total,
        appliedFilters: {
          includeFormer: false,
          parliament: input.parliament ?? null,
          name: input.name ?? null,
          nameMode: 'substring',
          riding: input.riding ?? null,
          office: input.office ?? null,
          province: province ?? null,
          party: party ?? null,
          postalCode: postalCode ?? null,
        },
        shown: members.length,
        cap: limit.value,
        truncated: page.pagination.hasMore,
        ...(notices.length ? { notice: notices.join(' ') } : {}),
      });
      if (office?.missing.length) request.throwIfOuterAborted();
      else request.throwIfAborted();
      return {
        total: page.total,
        members,
        pagination: page.pagination,
        provenance: [
          ...(lookup?.provenance ?? []),
          ...roster.provenance,
          ...(office?.provenance ?? []),
        ],
      };
    } finally {
      request.dispose();
    }
  },
  format: (result) => formatResult(JsonRecordSchema.parse(result)),
});
