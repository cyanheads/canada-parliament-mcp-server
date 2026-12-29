/** @fileoverview Joined official division metadata and complete ballot aggregation. @module mcp-server/tools/definitions/get-vote.tool */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  clampCount,
  filterFailure,
  normalizeFilter,
  normalizeProvince,
  normalizeSession,
  normalizeVocabulary,
  PERSON_ID_FORMAT,
  paginate,
} from '@/domain/normalization.js';
import {
  BALLOTS,
  extendVocabulary,
  OFFICIAL_BALLOT_ALIASES,
  OFFICIAL_PARTY_ALIASES,
  PARTIES,
} from '@/domain/reference-catalog.js';
import { createRequestContext } from '@/domain/request-context.js';
import {
  COUNT_CEILING,
  OffsetSchema,
  OptionalStringSchema,
  OttawaTimeSchema,
  optionalFormat,
  PaginationSchema,
  SessionInputSchema,
  type SourceResult,
  SourceSchema,
} from '@/domain/schemas.js';
import { getLegisinfoService } from '@/services/legisinfo/index.js';
import { getOurCommonsService, type RosterMember } from '@/services/ourcommons/index.js';
import { formatResult, measuredTrailer } from './_format.js';
import { DivisionSchema } from './search-votes.tool.js';

const PartyTallySchema = z
  .object({
    party: z.string().nullable().describe('Source caucus, or null for unknown.'),
    yea: z.number().int().nonnegative().describe('Recorded Yea ballots.'),
    nay: z.number().int().nonnegative().describe('Recorded Nay ballots.'),
    paired: z
      .number()
      .int()
      .nonnegative()
      .describe(
        'Participants the House lists as paired (ballots with paired true), each counted once: Paired ballots plus any Yea or Nay cast while paired.',
      ),
    total: z
      .number()
      .int()
      .nonnegative()
      .describe(
        'Recorded participants for this caucus, one per participant; a Yea or Nay cast while paired also counts in paired, so yea + nay + paired can exceed total.',
      ),
  })
  .strict()
  .describe(
    'Unfiltered recorded ballots for one source caucus, counted as the official tally counts them.',
  );
/** Per-call ballot page cap. */
const BALLOT_CAP = 400;
const NO_BALLOT = "Didn't vote";
const BALLOT_FILTERS = [...BALLOTS, NO_BALLOT] as const;
const ROSTER_NOTICE =
  'Inferred rows list roster members without a recorded ballot, including the Speaker or recently elected members. They establish neither attendance nor eligibility. The roster gives only the last seat, riding and caucus in that Parliament, so earlier service can be missing.';
const enrichment = {
  appliedFilters: z
    .object({
      session: z.string().describe('Resolved session.'),
      number: z.number().int().positive().describe('Verified division number.'),
      party: z.string().nullable().describe('Canonical caucus filter, or null.'),
      province: z.string().nullable().describe('Canonical province filter, or null.'),
      ballot: z.string().nullable().describe('Canonical ballot filter, or null.'),
      personId: z.string().nullable().describe('Official person ID filter, or null.'),
    })
    .strict()
    .describe('Normalized ballot filters and division identity.'),
  tallyMatchesBallots: z
    .boolean()
    .nullable()
    .describe(
      'Whether all three official counts match participants, yea and nay counted by ballot and paired by the paired flag; null if any count is absent.',
    ),
  totalCount: z.number().int().nonnegative().describe('Matching member count before pagination.'),
  shown: z.number().int().nonnegative().describe('Returned member count.'),
  cap: z.number().int().positive().describe('Effective ballot page limit after the per-call cap.'),
  truncated: z.boolean().describe('Whether more matching members remain.'),
  notice: z
    .string()
    .optional()
    .describe('Limit clamp, nonvoter, mismatch, empty, or past-end guidance.'),
};
/** Read one division with unfiltered tallies and a filtered ballot page. */
export const getVoteTool = tool('canparl_get_vote', {
  description: `Read a House division, its full official tally, party totals, and a page of ballots. Ballot, personId, party, and province filter only the page. Set ballot to "Didn't vote" for inferred roster rows instead. ${ROSTER_NOTICE} Omitted session means the verified current official session. Follow nextOffset with identical filters.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    session: SessionInputSchema,
    number: z
      .number()
      .int()
      .positive()
      .describe('Division number returned by canparl_search_votes or canparl_get_bill.'),
    party: OptionalStringSchema.describe(
      "Official caucus or Bloc/Green alias. Historical caucuses from the division are accepted, or the Parliament roster for Didn't vote.",
    ),
    province: OptionalStringSchema.describe(
      'English province or territory name, or one of the 13 two-letter abbreviations such as ON.',
    ),
    ballot: OptionalStringSchema.describe(
      "Yea, Nay, Paired, or Didn't vote, case-insensitive. Yes and No mean Yea and Nay. Paired includes Yea and Nay cast while paired. Didn't vote selects roster members with no recorded ballot at the division time.",
    ),
    personId: optionalFormat(PERSON_ID_FORMAT).describe(
      "Decimal official person ID from canparl_search_members detailLookup or a ballot row. Matches this division's participants, or members without a recorded ballot for Didn't vote, including former MPs.",
    ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(COUNT_CEILING)
      .default(30)
      .describe(
        'Maximum returned rows, 1–400 per call, default 30; larger values up to 10000 clamp to 400 with a notice.',
      ),
    offset: OffsetSchema,
  }),
  output: z.object({
    division: DivisionSchema.describe('Verified full-session division metadata.'),
    tally: z
      .object({
        yea: z.number().int().nonnegative().nullable().describe('Official yea count, or null.'),
        nay: z.number().int().nonnegative().nullable().describe('Official nay count, or null.'),
        paired: z
          .number()
          .int()
          .nonnegative()
          .nullable()
          .describe('Official paired count, or null.'),
      })
      .strict()
      .describe('Official counts independent of local filters.'),
    byParty: z
      .array(PartyTallySchema)
      .describe('Complete unfiltered participant aggregation by source caucus.'),
    ballotsTotal: z.number().int().nonnegative().describe('Complete recorded participant count.'),
    ballotsMatched: z
      .number()
      .int()
      .nonnegative()
      .describe('Matching recorded or inferred rows before pagination.'),
    ballots: z
      .array(
        z
          .object({
            personId: z.string().describe('Official person identifier.'),
            name: z.string().describe('Official participant name.'),
            party: z.string().nullable().describe('Source caucus, or null.'),
            riding: z.string().nullable().describe('Source constituency, or null.'),
            province: z.string().nullable().describe('Source province, or null.'),
            ballot: z
              .enum(BALLOT_FILTERS)
              .describe(
                "Recorded ballot, or Didn't vote for an inferred roster row. A member who voted while paired reads Yea or Nay with paired true.",
              ),
            paired: z
              .boolean()
              .nullable()
              .describe(
                'True on every Paired ballot and on a Yea or Nay cast while paired, false when the source flag is false, null for inferred rows or an omitted flag.',
              ),
            url: z.string().describe('Official HTTPS member profile link.'),
          })
          .strict()
          .describe('One recorded participant or inferred roster member.'),
      )
      .describe('Matching members ordered by caucus, surname, given name, then personId.'),
    pagination: PaginationSchema.describe(
      'Continuation within matching members. nextOffset is offset plus rows returned.',
    ),
    provenance: z.array(SourceSchema).describe('Retrieval metadata for every source request.'),
  }),
  enrichment,
  enrichmentTrailer: measuredTrailer(enrichment),
  errors: [
    {
      reason: 'unsupported_vote_session',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Session with a zero or out-of-range number, or absent from the official division picker.',
      recovery:
        'Call canparl_list_reference with topic sessions and choose a session supporting House divisions.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'vote_not_found',
      code: JsonRpcErrorCode.NotFound,
      severity: 'notice',
      when: 'Division absent from session feed or explicit detail 404.',
      recovery: 'Call canparl_search_votes in the same session and use a returned number.',
      retryable: false,
    },
    {
      reason: 'invalid_ballot_filter',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Unrecognized caucus, province, or ballot value.',
      recovery:
        "Retry canparl_get_vote with a caucus from canparl_list_reference topic parties, a two-letter province abbreviation or full name, and ballot Yea, Nay, Paired, or Didn't vote.",
      retryable: false,
    },
    {
      reason: 'membership_time_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The division time or a roster membership interval is missing or invalid.',
      recovery:
        "Omit ballot Didn't vote to read recorded participants without inferring membership.",
      retryable: false,
    },
    {
      reason: 'unsupported_roster',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The House offers no roster for this division’s Parliament.',
      recovery: "Omit ballot Didn't vote to read recorded participants only.",
      retryable: false,
    },
    {
      reason: 'roster_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The House roster was empty or the roster or its Parliament picker returned HTTP 404.',
      recovery:
        "Retry canparl_get_vote later or omit ballot Didn't vote to read only recorded participants.",
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'vote_detail_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A listed division has empty participant detail.',
      recovery:
        'Retry canparl_get_vote later, or inspect its official summary with canparl_search_votes.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_blocked',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'An official parliamentary source refuses the request with HTTP 403.',
      recovery: 'Retry the affected official source later for parliamentary data.',
      retryable: false,
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const request = createRequestContext(ctx);
    try {
      const limit = clampCount('limit', input.limit, BALLOT_CAP);
      let requested: string | undefined;
      try {
        requested = normalizeFilter('session', input.session, (value) => normalizeSession(value));
      } catch (error) {
        throw ctx.fail('unsupported_vote_session', ...filterFailure(error));
      }
      let ballot: string | null;
      let province: string | null;
      try {
        ballot =
          normalizeFilter('ballot', input.ballot, (value) =>
            normalizeVocabulary(value, BALLOT_FILTERS, OFFICIAL_BALLOT_ALIASES),
          ) ?? null;
        province = normalizeFilter('province', input.province, normalizeProvince) ?? null;
      } catch (error) {
        throw ctx.fail('invalid_ballot_filter', ...filterFailure(error));
      }
      const personId = input.personId ?? null;
      const resolved = await getLegisinfoService().resolveSession(requested, request);
      const session = resolved.data;
      const provenance = [...resolved.provenance];
      const official = getOurCommonsService();
      const summary = await official.listVotes(session, request);
      provenance.push(...summary.provenance);
      const division = summary.data.find((row) => row.number === input.number);
      if (!division) throw ctx.fail('vote_not_found');
      const detail = await official.getVoteParticipants(session, input.number, request);
      provenance.push(...detail.provenance);
      let roster: SourceResult<RosterMember[]> | undefined;
      if (ballot === NO_BALLOT) {
        try {
          roster = await official.listParliamentMembers(Number(session.split('-')[0]), request);
        } catch (error) {
          if (
            error instanceof McpError &&
            error.code === JsonRpcErrorCode.ValidationError &&
            error.data?.field === 'parliament'
          )
            throw ctx.fail('unsupported_roster', undefined, undefined, { cause: error });
          throw error;
        }
        provenance.push(...roster.provenance);
      }
      let party: string | null;
      try {
        const parties = extendVocabulary(
          PARTIES,
          (roster?.data ?? detail.data).map((row) => row.party),
        );
        party =
          normalizeFilter('party', input.party, (value) =>
            normalizeVocabulary(value, parties, OFFICIAL_PARTY_ALIASES),
          ) ?? null;
      } catch (error) {
        throw ctx.fail('invalid_ballot_filter', ...filterFailure(error));
      }
      const groups = new Map<string | null, z.infer<typeof PartyTallySchema>>();
      const counted = { yea: 0, nay: 0, paired: 0 };
      // As the House counts: yea and nay by the ballot cast, paired by the flag, so a member who
      // voted while paired counts twice in the tallies and once in total.
      for (const row of detail.data) {
        const group = groups.get(row.party) ?? {
          party: row.party,
          yea: 0,
          nay: 0,
          paired: 0,
          total: 0,
        };
        if (row.ballot !== 'Paired') {
          const key = row.ballot === 'Yea' ? 'yea' : 'nay';
          group[key]++;
          counted[key]++;
        }
        if (row.paired) {
          group.paired++;
          counted.paired++;
        }
        group.total++;
        groups.set(row.party, group);
      }
      const byParty = [...groups.values()].sort((a, b) =>
        (a.party ?? '').localeCompare(b.party ?? ''),
      );
      function inferredRows(members: RosterMember[], time: string | null) {
        if (!time || !OttawaTimeSchema.safeParse(time).success)
          throw ctx.fail('membership_time_unavailable');
        const participants = new Set(detail.data.map((row) => row.personId));
        return members.flatMap(({ from, to, ...member }) => {
          if (participants.has(member.personId)) return [];
          if (
            !from ||
            to === undefined ||
            !OttawaTimeSchema.safeParse(from).success ||
            (to !== null && (!OttawaTimeSchema.safeParse(to).success || to < from))
          )
            throw ctx.fail('membership_time_unavailable');
          if (from > time || (to !== null && to < time)) return [];
          return [{ ...member, ballot: NO_BALLOT, paired: null } as const];
        });
      }
      const rows = roster ? inferredRows(roster.data, division.dateTime) : detail.data;
      const filtered = rows
        .filter(
          (row) =>
            (!ballot || (ballot === 'Paired' ? row.paired === true : row.ballot === ballot)) &&
            (!personId || row.personId === personId) &&
            (!party || row.party === party) &&
            (!province || row.province === province),
        )
        .sort(
          (a, b) =>
            (a.party ?? '').localeCompare(b.party ?? '') ||
            a.lastName.localeCompare(b.lastName) ||
            a.firstName.localeCompare(b.firstName) ||
            a.personId.localeCompare(b.personId),
        );
      const tally = { yea: division.yeas, nay: division.nays, paired: division.paired };
      const tallyMatchesBallots =
        tally.yea === null || tally.nay === null || tally.paired === null
          ? null
          : tally.yea === counted.yea &&
            tally.nay === counted.nay &&
            tally.paired === counted.paired;
      const notices = [
        ...(limit.notice ? [limit.notice] : []),
        roster
          ? ROSTER_NOTICE
          : 'Nonvoters are not listed by default. Use ballot "Didn\'t vote" for roster members without a recorded ballot. Paired members are recorded participants.',
      ];
      if (tallyMatchesBallots === false)
        notices.push(
          'Official tally and recorded participant counts differ; both are retained unchanged.',
        );
      if (!filtered.length)
        notices.push(
          roster
            ? 'No roster members matched. Remove personId, party or province to see all members without a recorded ballot.'
            : 'No recorded ballots matched ballot/personId/party/province; remove those filters and retry canparl_get_vote.',
        );
      else if (input.offset > 0 && input.offset >= filtered.length)
        notices.push('Retry canparl_get_vote with offset 0 and the same filters.');
      const page = paginate(filtered, input.offset, limit.value);
      ctx.enrich({
        appliedFilters: { session, number: input.number, party, province, ballot, personId },
        tallyMatchesBallots,
        totalCount: page.total,
        shown: page.items.length,
        cap: limit.value,
        truncated: page.pagination.hasMore,
        notice: notices.join(' '),
      });
      request.throwIfOuterAborted();
      return {
        division,
        tally,
        byParty,
        ballotsTotal: detail.data.length,
        ballotsMatched: page.total,
        ballots: page.items.map(({ firstName: _firstName, lastName: _lastName, ...row }) => row),
        pagination: page.pagination,
        provenance,
      };
    } finally {
      request.dispose();
    }
  },
  format: (result) => formatResult(result),
});
