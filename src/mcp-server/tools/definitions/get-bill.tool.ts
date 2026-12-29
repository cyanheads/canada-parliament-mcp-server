/**
 * @fileoverview Complete official bill dossiers with source-preserving stage records.
 * @module mcp-server/tools/definitions/get-bill.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  BILL_CODE_FORMAT,
  clampCount,
  type InputFormat,
  normalizeBillCode,
} from '@/domain/normalization.js';
import { createRequestContext } from '@/domain/request-context.js';
import {
  BilingualTextSchema,
  COUNT_CEILING,
  JsonRecordSchema,
  optionalFormat,
  requiredFormat,
  SessionInputSchema,
  SourceSchema,
} from '@/domain/schemas.js';
import { getLegisinfoService } from '@/services/legisinfo/index.js';
import type { BillDossier } from '@/services/legisinfo/types.js';
import { formatResult, OUTLINE_THRESHOLD_BYTES, renderValue, responseBytes } from './_format.js';

const text = () => z.string().nullable();
/** LEGISinfo, the Library and the printed bill publish distinct summaries. */
function missingSection(section: string, dossier: BillDossier): string {
  if (section !== 'summary.en' && section !== 'summary.fr')
    return 'Section is unavailable in the official source.';
  const language = section === 'summary.en' ? 'en' : 'fr';
  const library = dossier.legislativeSummaryUrl
    ? ' See legislativeSummaryUrl for the separate Library of Parliament summary.'
    : '';
  return `LEGISinfo has no short summary in ${language === 'en' ? 'English' : 'French'}.${library} For the summary printed in the bill, if available, call canparl_get_bill_text with the same session and billCode, segment: "introduction" and language: "${language}".`;
}

const integer = () => z.number().int().nullable();
const chamber = () => z.enum(['House', 'Senate']).nullable();
const sectionNames = [
  'sponsor',
  'stages.house',
  'stages.senate',
  'stages.royalAssent',
  'interChamberMessages',
  'divisions',
  'senateVoteDetails',
  'publications',
  'statute',
  'summary.en',
  'summary.fr',
  'notes.en',
  'notes.fr',
  'milestones',
  'webReferences',
  'reinstatement',
  'similarBills',
  'speakerRulings',
  'bibliographicNotices',
] as const;
/** Exactly one listed selector. */
const SECTION_FORMAT: InputFormat = {
  source: `(?:${sectionNames.map((name) => name.replaceAll('.', '\\.')).join('|')})`,
  expectation: `Unknown section. Available sections: ${sectionNames.join(', ')}.`,
};
/** Default collection page size; any other `limit` without a collection section is rejected. */
const SECTION_LIMIT_DEFAULT = 20;
/** Sections returned whole; only the remaining collections accept offset and limit. */
const scalarSections = new Set<string>([
  'sponsor',
  'statute',
  'summary.en',
  'summary.fr',
  'notes.en',
  'notes.fr',
  'milestones',
  'reinstatement',
]);
/** Plain-text bilingual field; a `<field>.en` or `<field>.fr` section carries one language. */
const languageText = (what: string) =>
  z
    .object({
      en: text().describe(`English ${what}, or null when unavailable.`),
      fr: text().describe(`French ${what}, or null when unavailable.`),
    })
    .partial()
    .strict();
const reading = (what: string) => text().describe(`${what} date-time, or null.`);
/** The Ottawa calendar date beside a converted UTC instant field. */
const ottawaDate = (field: string) =>
  text().describe(
    `Ottawa calendar date (YYYY-MM-DD) of ${field}, the day of LEGISinfo's Ottawa clock; use it to date or count days, since the UTC instant's date part is the next day from 20:00 Ottawa daylight time or 19:00 standard time. Null when ${field} is null or relayed as published.`,
  );
const reinstatementLink = (adjacent: 'previous' | 'next') =>
  z
    .object({
      session: text().describe(
        `The same Parliament's ${adjacent} session in the official session index, or null when the index does not list it.`,
      ),
      billCode: text().describe('Bill code in that session, or null when the dossier names none.'),
    })
    .strict()
    .nullable();
/** Official bill identity and list metadata, without fabricated sponsor fields. */
export const BillSummarySchema = z
  .object({
    session: z.string().describe('Verified parliament-session token.'),
    sessionOngoing: z
      .boolean()
      .nullable()
      .describe('Whether LEGISinfo marks this bill’s session as ongoing, or null if unreported.'),
    billCode: z.string().describe('Canonical House or Senate bill code.'),
    longTitle: BilingualTextSchema.describe('Official long titles.'),
    shortTitle: BilingualTextSchema.describe('Official short titles.'),
    billType: text().describe('Official bill type, or null.'),
    originatingChamber: chamber().describe('Originating chamber, or null.'),
    status: text().describe('Official status wording, or null.'),
    latestMajorStage: z
      .object({
        name: text().describe('Latest completed major stage name, or null.'),
        chamber: chamber().describe(
          'Chamber of the latest completed major stage, or null; royal assent is reported as Senate.',
        ),
      })
      .strict()
      .nullable()
      .describe('Latest completed major stage, or null.'),
    royalAssentDate: text().describe(
      "Royal assent as a UTC instant ending in Z (YYYY-MM-DDTHH:MM:SS[.fraction]Z), converted from LEGISinfo's Ottawa-time clock, or null; the time of day is LEGISinfo's recorded time, which can differ from when assent was signified. A value in another shape is relayed as published. Its Ottawa calendar date is royalAssentOttawaDate.",
    ),
    royalAssentOttawaDate: ottawaDate('royalAssentDate'),
    url: z.string().describe('Absolute HTTPS official bill URL.'),
  })
  .strict()
  .describe('Official bill summary.');
const StageSchema = z
  .object({
    id: z.number().int().describe('Bill stage ID.'),
    name: BilingualTextSchema.describe('Stage names.'),
    chamber: chamber().describe('Containing chamber, or null for royal assent.'),
    state: z
      .object({
        id: integer().describe('Stage state ID.'),
        en: text().describe('English state wording.'),
        fr: text().describe('French state wording.'),
      })
      .strict()
      .describe('Stage state.'),
    stateAsOf: text().describe(
      'State-as-of date-time in Ottawa time as published, without an offset.',
    ),
    committee: z
      .object({
        id: integer().describe('Committee organization ID.'),
        acronym: text().describe('Committee acronym.'),
        name: BilingualTextSchema.describe('Committee names.'),
      })
      .strict()
      .nullable()
      .describe('Committee referral.'),
    sittings: z
      .array(
        z
          .object({
            number: text().describe('Sitting number.'),
            date: text().describe('Sitting date in Ottawa time as published, without an offset.'),
            name: BilingualTextSchema.describe('Sitting names.'),
            published: z.boolean().nullable().describe('Publication flag.'),
          })
          .strict()
          .describe('Sitting record.'),
      )
      .nullable()
      .describe('Sittings.'),
    speeches: z
      .array(
        z
          .object({
            role: BilingualTextSchema.describe('Speech role in English and French.'),
            name: text().describe('Speaker name as recorded.'),
            personId: text().describe(
              'Pass a House personId to canparl_get_member. A Senate personId is not a House member ID.',
            ),
            chamber: chamber().describe('Chamber recorded on the speech.'),
            caucus: BilingualTextSchema.describe('Caucus at the time of the speech.'),
            sittingNumber: text().describe('Sitting number recorded on the speech.'),
            dateTime: text().describe(
              'Speech date-time in Ottawa time as published, without an offset.',
            ),
            url: text().describe('Debate link, or null when blank or unavailable.'),
          })
          .strict()
          .describe('A speech designated by LEGISinfo.'),
      )
      .nullable()
      .describe(
        'Sponsor and response speeches in source order. For House Hansard, pass a verified member.slug as politician to canparl_search_speeches with billDebated and the sitting date as dateFrom and dateTo. Matches can include other interventions.',
      ),
    committeeMeetings: z
      .array(
        z
          .object({
            number: text().describe('Committee meeting number.'),
            date: text().describe(
              'Committee meeting date in Ottawa time as published, without an offset.',
            ),
            committeeId: integer().describe('Committee organization ID.'),
            acronym: text().describe('Committee acronym.'),
            name: BilingualTextSchema.describe('Committee meeting names.'),
          })
          .strict()
          .describe('Committee meeting record.'),
      )
      .nullable()
      .describe('Committee meetings.'),
    decisions: z
      .array(JsonRecordSchema)
      .nullable()
      .describe(
        'Complete variable decision records; their date-times are Ottawa time as published, without an offset.',
      ),
    significantEvents: z
      .array(JsonRecordSchema)
      .nullable()
      .describe(
        'Complete variable significant-event records; their date-times are Ottawa time as published, without an offset.',
      ),
    endOfStageEvent: JsonRecordSchema.nullable().describe(
      'Complete end-of-stage event; its date-times are Ottawa time as published, without an offset.',
    ),
  })
  .strict()
  .describe(
    'Complete official stage; null fields are unavailable and empty arrays have no records.',
  )
  .meta({ id: 'BillStage' });

/** Read one official bill dossier without changing unavailable source values. */
export const getBillTool = tool('canparl_get_bill', {
  description:
    "Read one House or Senate bill's official dossier. Large dossiers return an outline; re-call with one section and follow pagination.nextOffset for collections. Stages preserve nested records whole; interChamberMessages records the messages and amendment exchanges between the House and Senate. For earlier or later versions of a bill, read similarBills and reinstatement and pass a returned session and billCode back to canparl_get_bill. Obtain billCode and session from canparl_search_bills; omitted session means the verified current official session.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    session: SessionInputSchema,
    billCode: requiredFormat(BILL_CODE_FORMAT).describe(
      'Bill code from canparl_search_bills, including a split-bill suffix letter such as C-15A; accepts bill s321, S321, S 321, or S-321.',
    ),
    section: optionalFormat(SECTION_FORMAT).describe(
      `One section from the returned outline: ${sectionNames.join(', ')}. Omit for the full dossier or its overflow outline.`,
    ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Zero-based whole-record offset within the selected collection.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(COUNT_CEILING)
      .default(SECTION_LIMIT_DEFAULT)
      .describe(
        'Maximum whole records per selected collection page, 1–100 per call; larger values up to 10000 return 100 with a notice.',
      ),
  }),
  output: z.object({
    totalCount: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe('Selected collection total, or null for unavailable or scalar sections.'),
    kind: z
      .enum(['outline', 'section'])
      .optional()
      .describe('Absent for full dossier; outline lists sections; section returns one selection.'),
    sections: z
      .array(
        z
          .object({
            name: z.string().describe('Exact section selector.'),
            count: z
              .number()
              .int()
              .nullable()
              .describe('Collection record count; null for objects or unavailable data.'),
          })
          .describe('Retrievable dossier section.'),
      )
      .optional()
      .describe('Available section selectors.'),
    pagination: z
      .object({
        section: z.string().describe('Selected section.'),
        offset: z.number().int().describe('Requested zero-based record offset.'),
        limit: z.number().int().describe('Effective maximum page size after the per-call cap.'),
        total: z
          .number()
          .int()
          .nullable()
          .describe('Collection total; null for scalar sections or unavailable collections.'),
        nextOffset: z
          .number()
          .int()
          .nullable()
          .describe('Next whole-record offset; null when complete.'),
      })
      .optional()
      .describe('Whole-record selection continuation.'),
    disclosure: z
      .string()
      .optional()
      .describe('Outline, empty, unavailable, or past-end guidance.'),
    ...z
      .object({
        bill: BillSummarySchema.describe('Official bill summary.'),
        sponsor: z
          .object({
            chamber: chamber().describe('Chamber identified by the sponsor affiliation, or null.'),
            name: text().describe('Official sponsor name, or null.'),
            personId: text().describe(
              'Official person ID, or null. Pass it as sponsorPersonId to canparl_search_bills for either chamber. With chamber House, use it as personId in canparl_get_member. The member, division, and speech tools cover the House only.',
            ),
            riding: text().describe('Sponsor riding, or null.'),
            title: BilingualTextSchema.describe(
              'Sponsor affiliation title, such as a ministerial office or Senator.',
            ),
          })
          .strict()
          .describe('Official sponsor fields.'),
        speakerRulings: z
          .array(
            z
              .object({
                name: BilingualTextSchema.describe('Official event names.'),
                chamber: z.enum(['House', 'Senate']).describe('Chamber of the source collection.'),
                sittingNumber: text().describe('Sitting number as published, or null.'),
                hansardNumber: integer().describe('Hansard number as published, or null.'),
                dateTime: text().describe(
                  'Ruling or statement date-time in Ottawa time as published, without an offset; or null.',
                ),
                url: BilingualTextSchema.describe(
                  'Published URLs in each language, never fetched.',
                ),
              })
              .strict()
              .describe("Official Speaker's ruling or statement."),
          )
          .nullable()
          .describe(
            "Speaker's rulings and statements indexed by LEGISinfo, House then Senate, or null if unavailable.",
          ),
        bibliographicNotices: z
          .array(
            z
              .object({
                title: text().describe('Title as published, or null.'),
                author: text().describe('Author as published, or null.'),
                publication: text().describe('Publication name, or null.'),
                volumePage: text().describe('Volume and page details as published, or null.'),
                publicationDate: text().describe('Publication date wording as published, or null.'),
                classification: text().describe('Library classification as published, or null.'),
                languageId: integer().describe('LEGISinfo language ID, or null.'),
              })
              .strict()
              .describe('Bibliographic entry indexed in the dossier.'),
          )
          .nullable()
          .describe('Bibliographic notices in source order, or null if unavailable.'),
        stages: z
          .object({
            house: z
              .array(StageSchema)
              .nullable()
              .describe('House stages, or null if unavailable.'),
            senate: z
              .array(StageSchema)
              .nullable()
              .describe('Senate stages, or null if unavailable.'),
            royalAssent: z
              .array(StageSchema)
              .nullable()
              .describe('Royal assent stages, or null if unavailable.'),
          })
          .partial()
          .strict()
          .describe('All official stage containers.'),
        interChamberMessages: z
          .array(
            z
              .object({
                name: BilingualTextSchema.describe(
                  'Event names, such as Message sent to the House of Commons or Consideration of Senate amendments.',
                ),
                dateTime: text().describe(
                  'Event date-time in Ottawa time as published, without an offset; or null.',
                ),
                chamber: chamber().describe('Chamber that recorded the event, or null.'),
                sittingNumber: text().describe("That chamber's sitting number, or null."),
              })
              .strict()
              .describe('Official message or amendment exchange between the chambers.'),
          )
          .nullable()
          .describe(
            'Messages between the House and Senate in source order, the record of whether the Senate amended the bill and how the House answered; null if unavailable.',
          ),
        divisions: z
          .array(
            z
              .object({
                session: z.string().describe('Verified division session.'),
                number: z.number().int().describe('House division number for canparl_get_vote.'),
                subject: BilingualTextSchema.describe('Official division subjects.'),
                dateTime: text().describe(
                  'LEGISinfo sitting date-time in Ottawa time as published, without an offset; not the time the division was recorded (canparl_get_vote reports that); or null.',
                ),
                result: text().describe('Official decision wording, or null.'),
                yeas: integer().describe('Yea count, or null.'),
                nays: integer().describe('Nay count, or null.'),
                paired: integer().describe('Paired count, or null.'),
                total: integer().describe('Official total, or null.'),
                url: z.string().describe('Absolute HTTPS House division URL.'),
              })
              .strict()
              .describe('Official House division record.'),
          )
          .nullable()
          .describe('House divisions, or null if unavailable.'),
        senateVoteDetails: z
          .array(JsonRecordSchema)
          .nullable()
          .describe('Complete variable Senate vote records; not House divisions.'),
        publications: z
          .array(
            z
              .object({
                id: z
                  .number()
                  .int()
                  .describe(
                    "Official publication ID; pass it as publicationId to canparl_get_bill_text to read that version's text.",
                  ),
                typeId: integer().describe('Publication type ID, or null.'),
                type: BilingualTextSchema.describe('Publication type wording.'),
                url: z.string().describe('Verified absolute HTTPS document viewer URL.'),
              })
              .strict()
              .describe('Official publication record.'),
          )
          .nullable()
          .describe('Publications, or null if unavailable.'),
        statute: z
          .object({
            year: z.number().int().describe('Statute year.'),
            chapter: z.string().describe('Exact statute chapter designation.'),
            citation: z.string().describe('Statutes of Canada citation.'),
          })
          .strict()
          .nullable()
          .describe('Enacted statute when both year and chapter exist; otherwise null.'),
        legislativeSummaryUrl: z
          .object({
            en: z.string().describe('English Library of Parliament summary link.'),
            fr: z.string().describe('French Library of Parliament summary link.'),
          })
          .strict()
          .nullable()
          .describe(
            'Full dossier, outline and summary sections carry both links when LEGISinfo flags a full Library summary, otherwise null. Links are not fetched.',
          ),
        summary: languageText('short legislative summary as plain text').describe(
          "LEGISinfo's short summary. The summary.en and summary.fr sections each return one language. Check legislativeSummaryUrl separately for a full summary.",
        ),
        notes: languageText('dossier notes as plain text, each link kept as text (href)').describe(
          'Official dossier notes; notes.en and notes.fr sections each return one language.',
        ),
        milestones: z
          .object({
            houseFirstReading: reading('House first reading'),
            houseFirstReadingOttawaDate: ottawaDate('houseFirstReading'),
            houseSecondReading: reading('House second reading'),
            houseSecondReadingOttawaDate: ottawaDate('houseSecondReading'),
            houseThirdReading: reading('House third reading'),
            houseThirdReadingOttawaDate: ottawaDate('houseThirdReading'),
            senateFirstReading: reading('Senate first reading'),
            senateFirstReadingOttawaDate: ottawaDate('senateFirstReading'),
            senateSecondReading: reading('Senate second reading'),
            senateSecondReadingOttawaDate: ottawaDate('senateSecondReading'),
            senateThirdReading: reading('Senate third reading'),
            senateThirdReadingOttawaDate: ottawaDate('senateThirdReading'),
          })
          .strict()
          .describe(
            "Reading milestones as UTC instants ending in Z (YYYY-MM-DDTHH:MM:SS[.fraction]Z), converted from LEGISinfo's Ottawa-time clocks, each beside <reading>OttawaDate, its Ottawa calendar date; Senate times of day are LEGISinfo's recorded times. A value in another shape is relayed as published, with a null date. Royal assent is bill.royalAssentDate and bill.royalAssentOttawaDate.",
          ),
        webReferences: z
          .array(
            z
              .object({
                title: BilingualTextSchema.describe('Reference titles.'),
                typeId: integer().describe('Reference type ID, or null.'),
                type: BilingualTextSchema.describe(
                  'Reference type, such as Press Release or Legislative Costing Note.',
                ),
                url: BilingualTextSchema.describe(
                  'Reference URL or citation as published and never fetched; may be http, prose, or null.',
                ),
              })
              .strict()
              .describe('Official related web reference.'),
          )
          .nullable()
          .describe(
            'Related documents, press releases, and costing notes, or null if unavailable.',
          ),
        reinstatement: z
          .object({
            from: reinstatementLink('previous').describe(
              'Bill this one was reinstated from, or null.',
            ),
            as: reinstatementLink('next').describe('Bill this one was reinstated as, or null.'),
          })
          .strict()
          .describe(
            "Reinstatement links from LEGISinfo's flags. A bill reinstated by government motion carries none; similarBills still lists its earlier version.",
          ),
        similarBills: z
          .array(
            BillSummarySchema.describe('Similar or earlier bill as a canparl_search_bills row.'),
          )
          .nullable()
          .describe(
            'Earlier versions and related bills, newest session first, then by chamber prefix, number, and split-bill suffix letter; null if unavailable.',
          ),
        provenance: z
          .array(SourceSchema)
          .describe('Original retrieval metadata for every source request.'),
      })
      .partial()
      .required({ bill: true, provenance: true }).shape,
  }),
  enrichment: {
    appliedFilters: z
      .object({
        session: z.string().describe('Resolved official session.'),
        billCode: z.string().describe('Canonical bill code.'),
      })
      .strict()
      .describe('Normalized requested bill identity.'),
    notice: z
      .string()
      .optional()
      .describe('Limit clamp, source coverage or historical status guidance when applicable.'),
  },
  enrichmentTrailer: {
    appliedFilters: { render: (value) => renderValue(value, 'appliedFilters') },
    notice: { render: (value) => renderValue(z.string().parse(value), 'notice') },
  },
  errors: [
    {
      reason: 'invalid_bill_section',
      code: JsonRpcErrorCode.ValidationError,
      severity: 'notice',
      when: 'Pagination supplied without a collection section.',
      recovery:
        'Choose an available section from the outline and use offset and limit only for collections.',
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
      reason: 'bill_not_found',
      code: JsonRpcErrorCode.NotFound,
      severity: 'notice',
      when: 'Official dossier has no matching record or returns a missing-record response.',
      recovery: 'Call canparl_search_bills in the same session and copy a returned billCode.',
      retryable: false,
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
      const paginated = input.offset !== 0 || input.limit !== SECTION_LIMIT_DEFAULT;
      if (paginated && (input.section === undefined || scalarSections.has(input.section)))
        throw ctx.fail('invalid_bill_section');
      const limit = clampCount('limit', input.limit, 100);
      const billCode = normalizeBillCode(input.billCode);
      const service = getLegisinfoService();
      const resolved = await service.resolveSession(input.session, request);
      const session = resolved.data;
      const result = await service.getBill(session, billCode, request);
      const notices = [
        ...(limit.notice ? [limit.notice] : []),
        ...(Number(session.split('-')[0]) < 37
          ? [
              'This early session provides basic bill coverage; unavailable dossier fields remain null.',
            ]
          : []),
        ...(result.data.bill.sessionOngoing === false && result.data.bill.royalAssentDate === null
          ? [
              'This session has ended. The status describes the bill in that session. Check reinstatement.as for a recorded successor and similarBills for related bills, which may all be earlier.',
            ]
          : []),
      ];
      const enrichment = {
        appliedFilters: { session, billCode },
        ...(notices.length ? { notice: notices.join(' ') } : {}),
      };
      ctx.enrich(enrichment);
      request.throwIfOuterAborted();
      const full = { ...result.data, provenance: [...resolved.provenance, ...result.provenance] };
      // A dotted selector (`stages.house`, `summary.en`) selects one key under its parent.
      const sections = sectionNames.map((name) => {
        const [parent, child] = name.split('.') as [keyof BillDossier, string?];
        const container: unknown = full[parent];
        const value =
          child === undefined ? container : (container as Record<string, unknown>)[child];
        return { name, parent, child, value };
      });
      if (!input.section) {
        if (responseBytes(full, enrichment) <= OUTLINE_THRESHOLD_BYTES) return full;
        return {
          kind: 'outline' as const,
          bill: full.bill,
          legislativeSummaryUrl: full.legislativeSummaryUrl,
          sponsor: full.sponsor,
          statute: full.statute,
          milestones: full.milestones,
          reinstatement: full.reinstatement,
          provenance: full.provenance,
          sections: sections.map(({ name, value }) => ({
            name,
            count: Array.isArray(value) ? value.length : null,
          })),
          disclosure: `Dossier exceeds the ${OUTLINE_THRESHOLD_BYTES}-byte outline threshold. Re-call with one section selector; collections use offset and limit. No records have been discarded.`,
        };
      }
      // The section pattern admits only listed selectors.
      const selected = sections.find(
        ({ name }) => name === input.section,
      ) as (typeof sections)[number];
      const values = Array.isArray(selected.value) ? selected.value : null;
      const end = values === null ? 0 : Math.min(values.length, input.offset + limit.value);
      const disclosure =
        selected.value === null
          ? missingSection(selected.name, full)
          : values?.length === 0
            ? 'Section has no records.'
            : values !== null && input.offset >= values.length
              ? 'Offset is past the end of this section.'
              : undefined;
      const value = values === null ? selected.value : values.slice(input.offset, end);
      return {
        kind: 'section' as const,
        totalCount: values?.length ?? null,
        bill: full.bill,
        provenance: full.provenance,
        [selected.parent]: selected.child === undefined ? value : { [selected.child]: value },
        ...(selected.parent === 'summary'
          ? { legislativeSummaryUrl: full.legislativeSummaryUrl }
          : {}),
        pagination: {
          section: selected.name,
          offset: input.offset,
          limit: limit.value,
          total: values?.length ?? null,
          nextOffset: values !== null && end < values.length ? end : null,
        },
        ...(disclosure ? { disclosure } : {}),
      };
    } finally {
      request.dispose();
    }
  },
  format: (result) => formatResult(JsonRecordSchema.parse(result)),
});
