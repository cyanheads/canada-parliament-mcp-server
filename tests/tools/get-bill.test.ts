/**
 * @fileoverview Deep and sparse official bill dossier contract coverage.
 * @module tests/tools/get-bill.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BillSummarySchema, getBillTool } from '@/mcp-server/tools/definitions/get-bill.tool.js';
import { parseBillDossier, parseBillRecords, parseSessions } from '@/services/legisinfo/parsing.js';
import {
  assertDomainParity,
  assertError,
  assertMeasuredResponse,
  current,
  detail,
  expectExact,
  parseMarkdown,
  rawBill,
  realDossier,
  sessions,
  settle,
  setup,
  teardown,
  trailerFields,
  wireBytes,
} from '../fixtures/bill-tools/harness.js';
import { assertArgumentRejection, assertFilterRejection } from '../fixtures/filter-rejection.js';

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
];
/** Sessions the captured dossiers' picker advertises: each fixture's own and its reinstatement counterparts. */
const realSessions = [
  '45-1',
  '44-1',
  '43-2',
  '43-1',
  '42-1',
  '41-2',
  '41-1',
  '37-1',
  '35-2',
  '35-1',
];
type RealDossier = Parameters<typeof realDossier>[0];
/** Identity and production parse of a captured dossier, the oracle for its tool pages. */
function realBill(name: RealDossier) {
  const [parliament, number, prefix, code] = name.split('-');
  const session = `${parliament}-${number}`;
  const billCode = `${prefix?.toUpperCase()}-${code?.toUpperCase()}`;
  const index = parseSessions(
    realSessions.map((value) => `<a data-input="parlsession" data-value="${value}"></a>`).join(''),
  );
  return {
    session,
    billCode,
    parsed: parseBillDossier(parseBillRecords(realDossier(name)), session, billCode, index),
  };
}
/** Values the sparse `rawBill()` dossier carries; every section not listed here is null. */
const sparseSections: Record<string, unknown> = {
  sponsor: {
    chamber: null,
    name: null,
    personId: null,
    riding: null,
    title: { en: null, fr: null },
  },
  milestones: {
    houseFirstReading: null,
    houseFirstReadingOttawaDate: null,
    houseSecondReading: null,
    houseSecondReadingOttawaDate: null,
    houseThirdReading: null,
    houseThirdReadingOttawaDate: null,
    senateFirstReading: null,
    senateFirstReadingOttawaDate: null,
    senateSecondReading: null,
    senateSecondReadingOttawaDate: null,
    senateThirdReading: null,
    senateThirdReadingOttawaDate: null,
  },
  reinstatement: { from: null, as: null },
};
const prose = ' Synthetic\rtext\nwith\r\n``` fences &amp; [links](https://evil.test) ';
const historicalNotice =
  'This session has ended. The status describes the bill in that session. Check reinstatement.as for a recorded successor and similarBills for related bills, which may all be earlier.';
const decision = {
  'nested\r\nkey': [
    { text: prose, count: 0, flag: false, absent: null },
    ['deep', { last: 'last leaf' }],
  ],
  empty: [],
};
const stage = (id: number) => ({
  BillStageId: id,
  BillStageNameEn: `Synthetic stage ${id}`,
  BillStageNameFr: `Étape ${id}`,
  ChamberOrganizationId: 0,
  State: 3,
  StateNameEn: 'Complete',
  StateNameFr: 'Terminé',
  StateAsOfDate: '2026-01-02',
  Committee: {
    CommitteeOrganizationId: 700,
    CommitteeAcronym: 'SYN',
    CommitteeNameEn: 'Synthetic committee',
    CommitteeNameFr: 'Comité synthétique',
  },
  Sittings: [
    { Number: 17, Date: '2026-01-01', NameEn: prose, NameFr: 'Séance', IsPublished: false },
    { Number: '18A', Date: null, NameEn: null, NameFr: null, IsPublished: true },
  ],
  CommitteeMeetings: [
    {
      Number: '2',
      Date: '2026-01-02',
      CommitteeOrganizationId: 701,
      CommitteeAcronym: 'SYN2',
      CommitteeNameEn: 'Second committee',
      CommitteeNameFr: 'Deuxième comité',
    },
  ],
  Decisions: [decision, { second: { url: 'https://example.test/decision?a=1&b=2' } }],
  SignificantEvents: [{ event: ['first', { deeper: prose }] }],
  EndOfStageEvent: { closed: false, remarks: prose },
});
const expectedStage = (id: number, chamber: 'House' | 'Senate' | null) => ({
  id,
  name: { en: `Synthetic stage ${id}`, fr: `Étape ${id}` },
  chamber,
  state: { id: 3, en: 'Complete', fr: 'Terminé' },
  stateAsOf: '2026-01-02',
  committee: {
    id: 700,
    acronym: 'SYN',
    name: { en: 'Synthetic committee', fr: 'Comité synthétique' },
  },
  sittings: [
    { number: '17', date: '2026-01-01', name: { en: prose, fr: 'Séance' }, published: false },
    { number: '18A', date: null, name: { en: null, fr: null }, published: true },
  ],
  committeeMeetings: [
    {
      number: '2',
      date: '2026-01-02',
      committeeId: 701,
      acronym: 'SYN2',
      name: { en: 'Second committee', fr: 'Deuxième comité' },
    },
  ],
  decisions: [decision, { second: { url: 'https://example.test/decision?a=1&b=2' } }],
  speeches: null,
  significantEvents: [{ event: ['first', { deeper: prose }] }],
  endOfStageEvent: { closed: false, remarks: prose },
});

describe('canparl_get_bill production contract', () => {
  let http: ReturnType<typeof setup>;
  beforeEach(() => {
    http = setup();
    sessions(http);
  });
  afterEach(() => teardown(http));
  const call = (input: Record<string, unknown> = { session: '45-1', billCode: 'C-901' }) =>
    // Deliberately permit malformed fixtures to reach the production input validator.
    settle(runToolContract(getBillTool, input as { billCode: string; session?: unknown }));
  function check(result: Awaited<ReturnType<typeof call>>) {
    expect(result.isError).not.toBe(true);
    const structured = result.structuredContent as Record<string, unknown>;
    const domain = getBillTool.output.parse(structured);
    assertDomainParity(domain, getBillTool.format!(domain));
    assertDomainParity(domain, result.content.slice(0, 1));
    if (!getBillTool.enrichment) throw new Error('Missing declared enrichment');
    for (const [key, schema] of Object.entries(getBillTool.enrichment))
      schema.parse(structured[key]);
    const trailer = parseMarkdown(
      result.content
        .slice(1)
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n'),
    ).text;
    expectExact(trailerFields(result.content.slice(1)).appliedFilters, structured.appliedFilters);
    if (structured.notice) expect(trailer).toContain(structured.notice);
    assertMeasuredResponse(result, getBillTool);
    return domain;
  }
  /** Serve one captured dossier from a picker that advertises its session. */
  function routeReal(name: RealDossier) {
    const bill = realBill(name);
    http.reset();
    sessions(http, realSessions);
    http.route({
      match: detail(bill.billCode, bill.session),
      respond: new Response(realDossier(name)),
    });
    return bill;
  }
  it('returns the designated House speaker and caucus on both surfaces', async () => {
    const { session, billCode } = routeReal('45-1-c-9');
    const page = check(await call({ session, billCode, section: 'stages.house' }));
    const reading = page.stages?.house?.find((row) => row.name.en === 'Second reading');
    expect(reading?.speeches?.[0]).toEqual({
      role: { en: 'Sponsor’s speech', fr: 'Discours du parrain' },
      name: 'Sean Fraser',
      personId: '88316',
      chamber: 'House',
      caucus: { en: 'Liberal', fr: 'Libéral' },
      sittingNumber: '28',
      dateTime: '2025-09-24T15:59:14',
      url: null,
    });
  });
  it('keeps Senate speeches sharing one link in order on a one-stage page', async () => {
    const url = 'https://sencanada.ca/en/content/sen/chamber/451/debates/015db_2025-06-25-e#73';
    const common = {
      Url: url,
      ChamberOrganizationId: 2,
      MeetingNumber: 15,
      SpeechDateTime: '2025-06-25T00:00:00',
    };
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BillStages: {
            SenateBillStages: [
              stage(1),
              {
                BillStageId: 2,
                Speeches: [
                  { ...common, PersonId: 109822, PersonName: 'Hassan Yussuff' },
                  { ...common, PersonId: 29971, PersonName: 'Leo Housakos' },
                ],
              },
            ],
          },
        }),
      ]),
    });
    const page = check(
      await call({
        session: '45-1',
        billCode: 'C-901',
        section: 'stages.senate',
        offset: 1,
        limit: 1,
      }),
    );
    expect(page.stages?.senate).toMatchObject([
      {
        speeches: [
          {
            name: 'Hassan Yussuff',
            chamber: 'Senate',
            personId: '109822',
            url,
            dateTime: '2025-06-25T00:00:00',
            sittingNumber: '15',
          },
          { name: 'Leo Housakos', chamber: 'Senate', personId: '29971', url },
        ],
      },
    ]);
  });
  it('outlines rendered overflow and pages whole nested records without loss', async () => {
    const records = Array.from({ length: 7 }, (_, i) => ({
      id: i,
      nested: { text: 'é & '.repeat(800) },
    }));
    http.route({
      match: detail(),
      respond: Response.json([rawBill('C-901', { SenateVoteDetails: records })]),
    });
    const overview = await call();
    expect(check(overview)).toMatchObject({ kind: 'outline', sections: expect.any(Array) });
    expect(
      Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 1, result: overview })),
    ).toBeLessThanOrEqual(24_000);
    const rebuilt: unknown[] = [];
    const sizes: number[] = [];
    let offset = 0;
    do {
      const reply = await call({
        session: '45-1',
        billCode: 'C-901',
        section: 'senateVoteDetails',
        offset,
        limit: 3,
      });
      const page = check(reply);
      expect(page.kind).toBe('section');
      expect(page).not.toHaveProperty('disclosure');
      sizes.push(page.senateVoteDetails?.length ?? 0);
      rebuilt.push(...(page.senateVoteDetails ?? []));
      offset = page.pagination?.nextOffset ?? -1;
    } while (offset !== -1);
    expect(sizes).toEqual([3, 3, 1]);
    expect(rebuilt).toEqual(records);
  });
  it('returns the full dossier at or below 24000 serialized bytes and the outline above it', async () => {
    let probes = 0;
    /** The unselected response for a dossier whose one record carries `padding` characters. */
    const probe = (padding: number) => {
      const code = `C-${1000 + ++probes}`;
      http.route({
        match: detail(code),
        respond: Response.json([
          rawBill(code, { SenateVoteDetails: [{ text: 'x'.repeat(padding) }] }),
        ]),
      });
      return call({ session: '45-1', billCode: code });
    };
    const kind = (reply: Awaited<ReturnType<typeof call>>) =>
      (reply.structuredContent as { kind?: string }).kind;
    let full = 0;
    let outlined = 24_000;
    while (outlined - full > 1) {
      const middle = Math.floor((full + outlined) / 2);
      if (kind(await probe(middle)) === undefined) full = middle;
      else outlined = middle;
    }
    const largest = await probe(full);
    expect(check(largest).kind).toBeUndefined();
    // One more padding character adds one byte to each surface, crossing the threshold.
    expect(wireBytes(largest)).toBeGreaterThan(23_998);
    expect(wireBytes(largest)).toBeLessThanOrEqual(24_000);
    expect(check(await probe(outlined))).toMatchObject({ kind: 'outline' });
  });
  it('treats a blank section as unset and trims a selected section', async () => {
    http.route({ match: detail(), respond: Response.json([rawBill()]) });
    const full = check(await call({ session: '45-1', billCode: 'C-901', section: '   ' }));
    expect(full.kind).toBeUndefined();
    const selected = check(
      await call({ session: '45-1', billCode: 'C-901', section: ' sponsor ' }),
    );
    expect(selected).toMatchObject({ kind: 'section', sponsor: full.sponsor });
  });
  it('keeps an official sponsor ID available by itself after outlining the dossier', async () => {
    const { session, billCode } = routeReal('45-1-c-15');
    const bill = { session, billCode };
    const outline = check(await call(bill));
    expect(outline.kind).toBe('outline');
    const selected = check(await call({ ...bill, section: 'sponsor' }));
    expect(selected.sponsor).toMatchObject({ personId: '88633' });
    expect(selected.sponsor).toEqual(outline.sponsor);
    expect(outline.sponsor?.chamber).toBe('House');
  });
  it('identifies a Senate sponsor independently of a bill’s originating chamber', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          SponsorPersonName: 'Example Senator',
          SponsorPersonId: 95498,
          SponsorSenateSystemAffiliationId: 208003,
        }),
      ]),
    });
    const full = check(await call());
    expect(full.sponsor).toEqual({
      name: 'Example Senator',
      personId: '95498',
      riding: null,
      chamber: 'Senate',
      title: { en: null, fr: null },
    });
    expect(
      check(await call({ session: '45-1', billCode: 'C-901', section: 'sponsor' })),
    ).toMatchObject({ sponsor: full.sponsor });
  });
  it('pages indexed rulings across chambers without discarding bilingual URLs', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          HouseRulingAndStatements: [
            {
              MeetingNumber: 298,
              HansardNumber: 12671602,
              RulingStatementDateTime: '2024-04-11T15:11:12',
            },
          ],
          SenateRulingAndStatements: [
            {
              EventTypeNameEn: 'Ruling',
              EventTypeNameFr: 'Décision',
              MeetingNumber: 42,
              ChamberOrganizationId: 1,
              UrlEn: 'https://sencanada.ca/en/example',
              UrlFr: 'https://sencanada.ca/fr/example',
            },
          ],
        }),
      ]),
    });
    const input = { session: '45-1', billCode: 'C-901', section: 'speakerRulings', limit: 1 };
    const first = check(await call(input));
    expect(first).toMatchObject({
      speakerRulings: [
        {
          chamber: 'House',
          sittingNumber: '298',
          hansardNumber: 12671602,
          dateTime: '2024-04-11T15:11:12',
          url: { en: null, fr: null },
        },
      ],
      pagination: { total: 2, nextOffset: 1 },
    });
    const second = check(await call({ ...input, offset: first.pagination?.nextOffset }));
    expect(second).toMatchObject({
      speakerRulings: [
        {
          chamber: 'Senate',
          sittingNumber: '42',
          name: { en: 'Ruling', fr: 'Décision' },
          url: { en: 'https://sencanada.ca/en/example', fr: 'https://sencanada.ca/fr/example' },
        },
      ],
      pagination: { total: 2, nextOffset: null },
    });
  });
  it('preserves bibliography source order and sparse fields while paging at the cap', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BibliographicNotices: Array.from({ length: 101 }, (_, index) => ({
            Title: `Notice ${index}`,
            Author: 'Example',
            Publication: 'Example Journal',
            VolumePage: index === 100 ? '1 PDF file (21 p.)' : '',
            PublicationDate: index === 0 ? 'Summer 2001' : '',
            Classification: index === 0 ? 'JL86 P64 I88' : '',
            LanguageId: index === 100 ? 3 : 1,
          })),
        }),
      ]),
    });
    const input = {
      session: '45-1',
      billCode: 'C-901',
      section: 'bibliographicNotices',
      limit: 101,
    };
    const outline = check(await call());
    expect(outline).toMatchObject({
      kind: 'outline',
      sections: expect.arrayContaining([{ name: 'bibliographicNotices', count: 101 }]),
    });
    const first = check(await call(input));
    expect(first.bibliographicNotices?.map(({ title }) => title)).toEqual(
      Array.from({ length: 100 }, (_, index) => `Notice ${index}`),
    );
    expect(first.bibliographicNotices?.[0]).toEqual({
      title: 'Notice 0',
      author: 'Example',
      publication: 'Example Journal',
      volumePage: null,
      publicationDate: 'Summer 2001',
      classification: 'JL86 P64 I88',
      languageId: 1,
    });
    expect(first.pagination).toMatchObject({ total: 101, limit: 100, nextOffset: 100 });
    expect(check(await call({ ...input, offset: 100 }))).toMatchObject({
      bibliographicNotices: [
        {
          title: 'Notice 100',
          languageId: 3,
          publicationDate: null,
          volumePage: '1 PDF file (21 p.)',
        },
      ],
      pagination: { nextOffset: null },
    });
    expect(check(await call({ ...input, offset: 101 }))).toMatchObject({
      bibliographicNotices: [],
      disclosure: 'Offset is past the end of this section.',
    });
  });
  it.each([
    'stages.house',
    'stages.senate',
    'stages.royalAssent',
    'interChamberMessages',
    'divisions',
    'senateVoteDetails',
    'publications',
    'webReferences',
    'similarBills',
    'speakerRulings',
    'bibliographicNotices',
  ])('keeps empty and past-end pages explicit for %s', async (section) => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BillStages: {
            HouseBillStages: [stage(1), stage(2)],
            SenateBillStages: [],
            RoyalAssent: [],
            InterChamberMessages: [],
          },
          HouseVoteDetails: [],
          SenateVoteDetails: [],
          Publications: [],
          WebReferences: [],
          SimilarBills: [],
          HouseRulingAndStatements: [],
          BibliographicNotices: [],
        }),
      ]),
    });
    const reply = await call({ session: '45-1', billCode: 'C-901', section, offset: 99, limit: 1 });
    expect(check(reply)).toMatchObject({
      pagination: { offset: 99, nextOffset: null },
      disclosure: expect.stringMatching(/past the end|no records/),
    });
  });
  it.each(sectionNames)(
    'returns sparse selected section %s alone, marking an absent one unavailable',
    async (section) => {
      http.route({ match: detail(), respond: Response.json([rawBill()]) });
      const page = check(await call({ session: '45-1', billCode: 'C-901', section }));
      const [parent, child] = section.split('.') as [string, string?];
      const value = sparseSections[section] ?? null;
      expect(page).toEqual({
        kind: 'section',
        totalCount: null,
        bill: expect.objectContaining({ session: '45-1', billCode: 'C-901' }),
        provenance: expect.any(Array),
        [parent]: child === undefined ? value : { [child]: value },
        pagination: { section, offset: 0, limit: 20, total: null, nextOffset: null },
        ...(parent === 'summary'
          ? {
              legislativeSummaryUrl: null,
              disclosure: `LEGISinfo has no short summary in ${child === 'en' ? 'English' : 'French'}. For the summary printed in the bill, if available, call canparl_get_bill_text with the same session and billCode, segment: "introduction" and language: "${child}".`,
            }
          : value === null
            ? { disclosure: 'Section is unavailable in the official source.' }
            : {}),
      });
    },
  );
  it('returns an oversized nested record whole without a size disclosure', async () => {
    const record = { nested: { text: ' &é'.repeat(9000) } };
    http.route({
      match: detail(),
      respond: Response.json([rawBill('C-901', { SenateVoteDetails: [record] })]),
    });
    const reply = await call({
      session: '45-1',
      billCode: 'C-901',
      section: 'senateVoteDetails',
      limit: 1,
    });
    const result = check(reply);
    expect(result.senateVoteDetails).toEqual([record]);
    expect(result).not.toHaveProperty('disclosure');
    expect(result.pagination).toMatchObject({ total: 1, nextOffset: null });
    expect(wireBytes(reply)).toBeGreaterThan(24_000);
  });
  it('returns every stage at the default limit, an oversized one included, without disclosure', async () => {
    const remarks = (size: number) => ({ closed: false, remarks: 'é'.repeat(size) });
    const stages = [
      { ...stage(1), EndOfStageEvent: remarks(15_000) },
      ...[2, 3, 4, 5].map((id) => ({ ...stage(id), EndOfStageEvent: remarks(3_000) })),
    ];
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BillStages: { HouseBillStages: stages, SenateBillStages: [], RoyalAssent: [] },
        }),
      ]),
    });
    const reply = await call({ session: '45-1', billCode: 'C-901', section: 'stages.house' });
    const page = check(reply);
    expect(page.stages?.house?.map((record) => record.id)).toEqual([1, 2, 3, 4, 5]);
    expect(page.stages?.house?.[0]?.endOfStageEvent).toEqual(remarks(15_000));
    expect(page.pagination).toMatchObject({ limit: 20, total: 5, nextOffset: null });
    expect(page).not.toHaveProperty('disclosure');
    expect(reply.structuredContent).not.toHaveProperty('notice');
    expect(wireBytes(reply)).toBeGreaterThan(24_000);
  });
  it('pages deep chamber stages by whole records and retains the requested cap', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BillStages: {
            HouseBillStages: [stage(1), stage(2)],
            SenateBillStages: [],
            RoyalAssent: [],
          },
        }),
      ]),
    });
    const first = check(
      await call({ session: '45-1', billCode: 'C-901', section: 'stages.house', limit: 1 }),
    );
    const atCap = await call({
      session: '45-1',
      billCode: 'C-901',
      section: 'stages.house',
      offset: 1,
      limit: 100,
    });
    const second = check(atCap);
    expect(first.stages?.house).toEqual([expectedStage(1, 'House')]);
    expect(first.pagination).toMatchObject({ total: 2, nextOffset: 1, limit: 1 });
    expect(second.stages?.house).toEqual([expectedStage(2, 'House')]);
    expect(second.pagination).toMatchObject({ total: 2, nextOffset: null, limit: 100 });
    expect(atCap.structuredContent).not.toHaveProperty('notice');
  });
  it.each([150, 10_000])(
    'clamps a collection limit of %i to 100 records and continues from nextOffset',
    async (limit) => {
      const records = Array.from({ length: 150 }, (_, n) => ({ n }));
      http.route({
        match: detail(),
        respond: Response.json([rawBill('C-901', { SenateVoteDetails: records })]),
      });
      const notice = `limit ${limit} exceeds the per-call maximum of 100; returned up to 100.`;
      const select = (offset: number) =>
        call({ session: '45-1', billCode: 'C-901', section: 'senateVoteDetails', offset, limit });
      const firstReply = await select(0);
      const first = check(firstReply);
      expect(first.senateVoteDetails).toEqual(records.slice(0, 100));
      expect(first.pagination).toEqual({
        section: 'senateVoteDetails',
        offset: 0,
        limit: 100,
        total: 150,
        nextOffset: 100,
      });
      expect(firstReply.structuredContent).toMatchObject({ notice });
      const restReply = await select(100);
      const rest = check(restReply);
      expect(rest.senateVoteDetails).toEqual(records.slice(100));
      expect(rest.pagination).toMatchObject({ offset: 100, limit: 100, nextOffset: null });
      expect(restReply.structuredContent).toMatchObject({ notice });
    },
  );
  it('returns the whole clamped collection page past 24000 bytes', async () => {
    const records = [
      { big: 'x'.repeat(10_300) },
      ...Array.from({ length: 149 }, (_, n) => ({ n: n + 1, text: 'é'.repeat(60) })),
    ];
    http.route({
      match: detail(),
      respond: Response.json([rawBill('C-901', { SenateVoteDetails: records })]),
    });
    const reply = await call({
      session: '45-1',
      billCode: 'C-901',
      section: 'senateVoteDetails',
      limit: 150,
    });
    const page = check(reply);
    expect(page.senateVoteDetails).toEqual(records.slice(0, 100));
    expect(page.pagination).toMatchObject({ limit: 100, total: 150, nextOffset: 100 });
    expect(reply.structuredContent).toMatchObject({
      notice: 'limit 150 exceeds the per-call maximum of 100; returned up to 100.',
    });
    expect(page).not.toHaveProperty('disclosure');
    expect(wireBytes(reply)).toBeGreaterThan(24_000);
  });
  it('returns all 23 web references of 42-1 C-86 in one page at the clamped limit', async () => {
    const { parsed, ...bill } = routeReal('42-1-c-86');
    const reply = await call({ ...bill, section: 'webReferences', limit: 10_000 });
    const page = check(reply);
    expect(page.webReferences).toEqual(parsed.webReferences);
    expect(page.webReferences).toHaveLength(23);
    expect(page.pagination).toEqual({
      section: 'webReferences',
      offset: 0,
      limit: 100,
      total: 23,
      nextOffset: null,
    });
    expect(reply.structuredContent).toMatchObject({
      notice: 'limit 10000 exceeds the per-call maximum of 100; returned up to 100.',
    });
    expect(page).not.toHaveProperty('disclosure');
    expect(wireBytes(reply)).toBeGreaterThan(24_000);
  });
  it.each([
    { offset: 1 },
    { limit: 150 },
    { section: 'sponsor', offset: 1 },
    { section: 'statute', limit: 3 },
    { section: 'statute', limit: 150 },
    { section: 'summary.en', offset: 1 },
    { section: 'summary.fr', limit: 5 },
    { section: 'notes.en', offset: 1 },
    { section: 'notes.fr', limit: 1 },
    { section: 'milestones', offset: 2 },
    { section: 'reinstatement', offset: 1 },
    { section: 'reinstatement', limit: 5 },
  ])('rejects incompatible selection %j with recovery', async (selection) => {
    http.route({ match: detail(), respond: Response.json([rawBill()]) });
    const reply = await call({ session: '45-1', billCode: 'C-901', ...selection });
    assertError(
      reply,
      'invalid_bill_section',
      JsonRpcErrorCode.ValidationError,
      'Choose an available section from the outline and use offset and limit only for collections.',
    );
    expect(JSON.stringify(reply)).not.toContain('Available sections');
    expect(http.calls).toHaveLength(0);
  });
  it.each<[string, Record<string, unknown>]>([
    ['a bill absent from its session', { session: '45-1', billCode: 'C-9999', limit: 5 }],
    ['a listed bill', { session: '45-1', billCode: 'C-901', section: 'summary.en', offset: 1 }],
    ['an omitted session', { billCode: 'C-901', offset: 1 }],
    ['a session absent from the index', { session: '99-1', billCode: 'C-901', limit: 5 }],
    [
      'a session absent from the index and a scalar section',
      { session: '99-1', billCode: 'C-901', section: 'statute', limit: 3 },
    ],
  ])(
    'rejects pagination without a collection section before any request for %s',
    async (_case, input) => {
      http.route(
        { match: current, respond: Response.json([rawBill()]) },
        { match: detail(), respond: Response.json([rawBill()]) },
        { match: detail('C-9999'), respond: Response.json([]) },
      );
      assertError(
        await call(input),
        'invalid_bill_section',
        JsonRpcErrorCode.ValidationError,
        'Choose an available section from the outline and use offset and limit only for collections.',
      );
      expect(http.calls).toHaveLength(0);
    },
  );
  it('enriches nothing on a rejected selection', async () => {
    http.route({ match: detail(), respond: Response.json([rawBill()]) });
    const ctx = createMockContext({ errors: getBillTool.errors });
    const input = getBillTool.input.parse({
      session: '45-1',
      billCode: 'C-901',
      section: 'summary.en',
      offset: 1,
    });
    const error = await settle(Promise.resolve(getBillTool.handler(input, ctx))).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toMatchObject({ data: { reason: 'invalid_bill_section' } });
    expect(getEnrichment(ctx)).toEqual({});
  });
  /** The sparse `rawBill()` dossier's sections: each `sparseSections` value, null where absent. */
  const sparseDossier = () => {
    const dossier: Record<string, unknown> = {};
    for (const section of sectionNames) {
      const [parent, child] = section.split('.') as [string, string?];
      const value = sparseSections[section] ?? null;
      dossier[parent] =
        child === undefined
          ? value
          : { ...(dossier[parent] as Record<string, unknown>), [child]: value };
    }
    return dossier;
  };
  /** The page a sparse section answers with, as the sparse-section cases pin it. */
  const unavailableSection = (section: string, limit: number) => ({
    kind: 'section',
    totalCount: null,
    bill: expect.objectContaining({ session: '45-1', billCode: 'C-901' }),
    provenance: expect.any(Array),
    [section]: null,
    pagination: { section, offset: 0, limit, total: null, nextOffset: null },
    disclosure: 'Section is unavailable in the official source.',
  });
  it.each<[string, Record<string, unknown>, () => Record<string, unknown>]>([
    [
      'the full dossier',
      {},
      () => ({
        bill: expect.objectContaining({ session: '45-1', billCode: 'C-901' }),
        provenance: expect.any(Array),
        ...sparseDossier(),
        legislativeSummaryUrl: null,
      }),
    ],
    [
      'a collection page',
      { section: 'publications', offset: 0, limit: 5 },
      () => unavailableSection('publications', 5),
    ],
    [
      'a scalar section at the default page',
      { section: 'statute', offset: 0, limit: 20 },
      () => unavailableSection('statute', 20),
    ],
  ])(
    'still serves %s, which supplies no rejected pagination',
    async (_case, selection, expected) => {
      http.route({ match: detail(), respond: Response.json([rawBill()]) });
      const reply = await call({ session: '45-1', billCode: 'C-901', ...selection });
      expect(check(reply)).toEqual(expected());
    },
  );
  it.each([
    ['missing', 'missing'],
    ['summary', ''],
    ['notes.de', 'notes.de'],
    ['Sponsor', 'Sponsor'],
  ])('rejects section %j by its advertised selectors before HTTP', async (section, rejected) => {
    const reply = await call({ session: '45-1', billCode: 'C-901', section });
    assertArgumentRejection(reply, {
      lines: [`section: Unknown section. Available sections: ${sectionNames.join(', ')}.`],
      rejected,
    });
    expect(http.calls).toHaveLength(0);
  });
  it.each([' sponsor ', '', '   '])(
    'reads section %j as its trimmed selector or unset',
    async (section) => {
      http.route({ match: detail(), respond: Response.json([rawBill()]) });
      const reply = await call({ session: '45-1', billCode: 'C-901', section });
      expect(reply.isError).not.toBe(true);
      expect(reply.structuredContent).toMatchObject(
        section.trim()
          ? { kind: 'section', pagination: { section: 'sponsor' } }
          : { bill: { billCode: 'C-901' } },
      );
    },
  );
  it.each([{ offset: -1 }, { limit: 0 }, { limit: 10_001 }])(
    'rejects invalid page %j before HTTP',
    async (page) => {
      const reply = await call({
        session: '45-1',
        billCode: 'C-901',
        section: 'publications',
        ...page,
      });
      expect(reply.isError).toBe(true);
      expect(http.calls).toHaveLength(0);
    },
  );
  it('preserves every nested source leaf from both chambers and all dossier links', async () => {
    const source = rawBill('C-901', {
      SponsorPersonName: 'Synthetic Sponsor',
      SponsorPersonId: 90909,
      SponsorConstituencyNameEn: 'Synthetic Bay',
      BillStages: {
        HouseBillStages: [stage(1), stage(2)],
        SenateBillStages: [stage(3), stage(4)],
        RoyalAssent: [{ BillStageId: 5, Decisions: [], SignificantEvents: [] }, { BillStageId: 6 }],
      },
      HouseBillStages: [{ BillStageId: 999, BillStageNameEn: 'Root decoy' }],
      HouseVoteDetails: [71, 72].map((number) => ({
        DivisionNumber: number,
        DivisionSubjectEn: `Synthetic division ${number}`,
        DivisionSubjectFr: `Vote ${number}`,
        DecisionDateTime: '2026-01-02T12:00:00',
        DecisionResultNameEn: 'Agreed To',
        DivisionVotesYeas: 200,
        DivisionVotesNays: 100,
        DivisionVotePaired: 0,
        DivisionVoteTotal: 300,
        ParliamentNumber: 0,
        SessionNumber: 0,
      })),
      SenateVoteDetails: [{ nested: { result: ['yea', 'nay'], exact: prose } }],
      Publications: [8001, 8002].map((id) => ({
        PublicationId: id,
        PublicationTypeId: 9,
        PublicationTypeNameEn: 'As passed',
        PublicationTypeNameFr: 'Adopté',
      })),
      StatuteYear: 2026,
      StatuteChapter: 'A-1.2',
      ReceivedRoyalAssentDateTime: '2026-01-03',
      SponsorAffiliationTitleEn: 'Minister of Synthetic Affairs',
      SponsorAffiliationTitleFr: 'ministre des Affaires synthétiques',
      ShortLegislativeSummaryEn: '<div>First line.<br/><br/>1 & [two]</div>',
      ShortLegislativeSummaryFr: null,
      NotesEn:
        '<div>Refer to the <a href="https://sencanada.ca/en/committees/nffn/45-1">committee</a>.</div>',
      NotesFr: '',
      PassedHouseFirstReadingDateTime: '2026-01-01T15:12:48.157',
      PassedHouseSecondReadingDateTime: null,
      PassedHouseThirdReadingDateTime: null,
      PassedSenateFirstReadingDateTime: null,
      PassedSenateSecondReadingDateTime: null,
      PassedSenateThirdReadingDateTime: '2026-01-02T00:00:00',
      WebReferences: [
        {
          BillDocumentId: 0,
          TitleEn: 'Costing note',
          TitleFr: 'Note de coût',
          Title: 'Costing note',
          WebReferenceTypeId: 13,
          WebReferenceTypeNameEn: 'Legislative Costing Note',
          WebReferenceTypeNameFr: 'Note sur le coût',
          WebReferenceTypeName: 'Legislative Costing Note',
          UrlEn: 'https://www.pbo-dpb.ca/en/publications/x?a=1&b=2',
          UrlFr: 'http://www.pbo-dpb.ca/fr/publications/x',
          Url: 'https://www.pbo-dpb.ca/en/publications/x?a=1&b=2',
        },
        {
          TitleEn: 'Citation',
          TitleFr: null,
          WebReferenceTypeId: 8,
          WebReferenceTypeNameEn: 'Related Links',
          WebReferenceTypeNameFr: 'Liens connexes',
          UrlEn: 'Parliament of Canada. « 7. Section 8 ». 2015.',
          UrlFr: '',
        },
      ],
    });
    http.route({ match: detail(), respond: Response.json([source]) });
    const result = await call();
    const domain = check(result);
    expect(domain).toEqual({
      bill: {
        session: '45-1',
        sessionOngoing: true,
        billCode: 'C-901',
        longTitle: { en: 'Synthetic marine act', fr: 'Loi synthétique sur la mer' },
        shortTitle: { en: 'Marine Act', fr: 'Loi marine' },
        billType: 'Government Bill',
        originatingChamber: 'House',
        status: 'At second reading in the House of Commons',
        latestMajorStage: { name: 'First reading', chamber: 'House' },
        royalAssentDate: '2026-01-03',
        royalAssentOttawaDate: null,
        url: 'https://www.parl.ca/legisinfo/en/bill/45-1/c-901',
      },
      sponsor: {
        chamber: 'House',
        name: 'Synthetic Sponsor',
        personId: '90909',
        riding: 'Synthetic Bay',
        title: {
          en: 'Minister of Synthetic Affairs',
          fr: 'ministre des Affaires synthétiques',
        },
      },
      stages: {
        house: [expectedStage(1, 'House'), expectedStage(2, 'House')],
        senate: [expectedStage(3, 'Senate'), expectedStage(4, 'Senate')],
        royalAssent: [5, 6].map((id, index) => ({
          id,
          name: { en: null, fr: null },
          chamber: null,
          state: { id: null, en: null, fr: null },
          stateAsOf: null,
          committee: null,
          sittings: null,
          speeches: null,
          committeeMeetings: null,
          decisions: index === 0 ? [] : null,
          significantEvents: index === 0 ? [] : null,
          endOfStageEvent: null,
        })),
      },
      interChamberMessages: null,
      divisions: [71, 72].map((number) => ({
        session: '45-1',
        number,
        subject: { en: `Synthetic division ${number}`, fr: `Vote ${number}` },
        dateTime: '2026-01-02T12:00:00',
        result: 'Agreed To',
        yeas: 200,
        nays: 100,
        paired: 0,
        total: 300,
        url: `https://www.ourcommons.ca/Members/en/votes/45/1/${number}`,
      })),
      senateVoteDetails: [{ nested: { result: ['yea', 'nay'], exact: prose } }],
      publications: [8001, 8002].map((id) => ({
        id,
        typeId: 9,
        type: { en: 'As passed', fr: 'Adopté' },
        url: `https://www.parl.ca/DocumentViewer/en/${id}`,
      })),
      statute: { year: 2026, chapter: 'A-1.2', citation: 'S.C. 2026, c. A-1.2' },
      legislativeSummaryUrl: null,
      summary: { en: 'First line.\n\n1 & [two]', fr: null },
      notes: {
        en: 'Refer to the committee (https://sencanada.ca/en/committees/nffn/45-1).',
        fr: null,
      },
      milestones: {
        houseFirstReading: '2026-01-01T20:12:48.157Z',
        houseFirstReadingOttawaDate: '2026-01-01',
        houseSecondReading: null,
        houseSecondReadingOttawaDate: null,
        houseThirdReading: null,
        houseThirdReadingOttawaDate: null,
        senateFirstReading: null,
        senateFirstReadingOttawaDate: null,
        senateSecondReading: null,
        senateSecondReadingOttawaDate: null,
        senateThirdReading: '2026-01-02T05:00:00Z',
        senateThirdReadingOttawaDate: '2026-01-02',
      },
      webReferences: [
        {
          title: { en: 'Costing note', fr: 'Note de coût' },
          typeId: 13,
          type: { en: 'Legislative Costing Note', fr: 'Note sur le coût' },
          url: {
            en: 'https://www.pbo-dpb.ca/en/publications/x?a=1&b=2',
            fr: 'http://www.pbo-dpb.ca/fr/publications/x',
          },
        },
        {
          title: { en: 'Citation', fr: null },
          typeId: 8,
          type: { en: 'Related Links', fr: 'Liens connexes' },
          url: { en: 'Parliament of Canada. « 7. Section 8 ». 2015.', fr: null },
        },
      ],
      reinstatement: { from: null, as: null },
      similarBills: null,
      speakerRulings: null,
      bibliographicNotices: null,
      provenance: [
        {
          source: 'legisinfo',
          url: 'https://www.parl.ca/legisinfo/en/bills',
          retrievedAt: '2026-10-20T00:00:00.000Z',
          cached: false,
        },
        { source: 'legisinfo', url: detail(), retrievedAt: expect.any(String), cached: false },
      ],
    });
    expect(http.calls).toHaveLength(2);
    expect(result.structuredContent).toMatchObject({
      appliedFilters: { session: '45-1', billCode: 'C-901' },
    });
  });
  it('reports a dossier royal assent Ottawa clock as its UTC instant', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', { ReceivedRoyalAssentDateTime: '2026-03-26T10:50:00' }),
      ]),
    });
    const result = check(await call({ session: '45-1', billCode: 'C-901', section: 'statute' }));
    expect(result.bill.royalAssentDate).toBe('2026-03-26T14:50:00Z');
  });
  describe('Ottawa calendar dates of 45-1 C-12', () => {
    /** The dossier's published royal assent and reading clocks, captured 2026-12-07. */
    const c12 = (extra: Record<string, unknown> = {}) =>
      rawBill('C-12', {
        ReceivedRoyalAssentDateTime: '2026-03-26T20:00:00',
        PassedHouseFirstReadingDateTime: '2025-10-08T15:22:47.743',
        PassedHouseSecondReadingDateTime: '2025-10-23T16:40:04',
        PassedHouseThirdReadingDateTime: '2025-12-11T16:06:57.797',
        PassedSenateFirstReadingDateTime: '2025-12-11T23:59:00',
        PassedSenateSecondReadingDateTime: '2026-02-05T10:45:00',
        PassedSenateThirdReadingDateTime: '2026-03-12T10:50:00',
        ...extra,
      });
    const assent = { royalAssentDate: '2026-03-27T00:00:00Z', royalAssentOttawaDate: '2026-03-26' };
    const milestones = {
      houseFirstReading: '2025-10-08T19:22:47.743Z',
      houseFirstReadingOttawaDate: '2025-10-08',
      houseSecondReading: '2025-10-23T20:40:04Z',
      houseSecondReadingOttawaDate: '2025-10-23',
      houseThirdReading: '2025-12-11T21:06:57.797Z',
      houseThirdReadingOttawaDate: '2025-12-11',
      senateFirstReading: '2025-12-12T04:59:00Z',
      senateFirstReadingOttawaDate: '2025-12-11',
      senateSecondReading: '2026-02-05T15:45:00Z',
      senateSecondReadingOttawaDate: '2026-02-05',
      senateThirdReading: '2026-03-12T14:50:00Z',
      senateThirdReadingOttawaDate: '2026-03-12',
    };
    const bill = { session: '45-1', billCode: 'C-12' };
    const body = (reply: Awaited<ReturnType<typeof call>>) =>
      reply.content[0]?.type === 'text' ? reply.content[0].text : '';
    it('carries royal assent and all six reading dates on the whole dossier', async () => {
      http.route({ match: detail('C-12'), respond: Response.json([c12()]) });
      const reply = await call(bill);
      const full = check(reply);
      expect(full.kind).toBeUndefined();
      expect(full.bill).toMatchObject(assent);
      expect(full.milestones).toEqual(milestones);
      expect(body(reply)).toContain('royalAssentOttawaDate: 2026-03-26');
      expect(body(reply)).toContain('senateFirstReadingOttawaDate: 2025-12-11');
    });
    it('carries them on the milestones section', async () => {
      http.route({ match: detail('C-12'), respond: Response.json([c12()]) });
      const reply = await call({ ...bill, section: 'milestones' });
      const page = check(reply);
      expect(page).toMatchObject({ kind: 'section', bill: assent, milestones });
      expect(page.milestones).toEqual(milestones);
      expect(body(reply)).toContain('houseThirdReadingOttawaDate: 2025-12-11');
    });
    it('carries them inline on the outline of an oversized dossier', async () => {
      http.route({
        match: detail('C-12'),
        respond: Response.json([c12({ SenateVoteDetails: [{ text: 'x'.repeat(30_000) }] })]),
      });
      const reply = await call(bill);
      const outline = check(reply);
      expect(outline).toMatchObject({ kind: 'outline', bill: assent });
      expect(outline.milestones).toEqual(milestones);
      expect(outline.sections?.map(({ name }) => name)).toEqual(sectionNames);
      expect(body(reply)).toContain('senateFirstReadingOttawaDate: 2025-12-11');
    });
  });
  it('retains the last recorded status and stage of 44-1 C-63 after its session ends', async () => {
    http.reset();
    sessions(http, ['45-1', '44-1']);
    http.route({
      match: detail('C-63', '44-1'),
      respond: Response.json([rawBill('C-63', { ParliamentNumber: 44, IsSessionOngoing: false })]),
    });
    const reply = await call({ session: '44-1', billCode: 'C-63' });
    const full = check(reply);
    expect(full.kind).toBeUndefined();
    expect(reply.structuredContent).toMatchObject({ notice: historicalNotice });
    expect(full.bill).toMatchObject({
      sessionOngoing: false,
      status: 'At second reading in the House of Commons',
      latestMajorStage: { name: 'First reading', chamber: 'House' },
      royalAssentDate: null,
    });
  });
  it('dates 36-1 C-2 royal assent at Ottawa midnight by its own day', async () => {
    http.reset();
    sessions(http, ['45-1', '36-1']);
    http.route({
      match: detail('C-2', '36-1'),
      respond: Response.json([
        rawBill('C-2', {
          ParliamentNumber: 36,
          SessionNumber: 1,
          IsSessionOngoing: false,
          ReceivedRoyalAssentDateTime: '1997-12-18T00:00:00',
          PassedSenateThirdReadingDateTime: '1997-12-18T00:00:00',
        }),
      ]),
    });
    const reply = await call({ session: '36-1', billCode: 'C-2' });
    const full = check(reply);
    expect(reply.structuredContent).toMatchObject({
      notice:
        'This early session provides basic bill coverage; unavailable dossier fields remain null.',
    });
    expect(full.bill).toMatchObject({
      sessionOngoing: false,
      royalAssentDate: '1997-12-18T05:00:00Z',
      royalAssentOttawaDate: '1997-12-18',
    });
    expect(full.milestones).toMatchObject({
      senateThirdReading: '1997-12-18T05:00:00Z',
      senateThirdReadingOttawaDate: '1997-12-18',
    });
  });
  it('preserves every message, similar-bill, and reinstatement leaf of a full dossier on both surfaces', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BillStages: {
            InterChamberMessages: [
              {
                EventNameEn: prose,
                EventNameFr: 'Message envoyé',
                EventName: prose,
                Date: '2026-01-04T00:00:00.5',
                ParliamentNumber: 45,
                SessionNumber: 1,
                MeetingNumber: '12',
                ChamberOrganizationId: 2,
              },
              { EventNameEn: 'Concurrence', MeetingNumber: 13, ChamberOrganizationId: 1 },
            ],
          },
          SimilarBills: [
            rawBill('S-12', {
              ParliamentNumber: 44,
              SessionNumber: 1,
              IsSessionOngoing: false,
              OriginatingChamberNameEn: 'Senate',
              LatestCompletedMajorStageChamberNameEn: 'Senate',
              LatestCompletedMajorStageChamberOrganizationId: 2,
              ReceivedRoyalAssentDateTime: '2024-06-20T15:00:00',
            }),
            rawBill('C-900', { ParliamentNumber: 44, SessionNumber: 2, IsSessionOngoing: null }),
          ],
          DidReinstateFromPreviousSession: true,
          ReinstatedFromBillNumberCode: 'C-900',
          DidReinstateInNextSession: false,
          ReinstatedAsBillNumberCode: null,
        }),
      ]),
    });
    const reply = await call();
    const full = check(reply);
    expect(full.kind).toBeUndefined();
    expect(full.bill.sessionOngoing).toBe(true);
    expect(reply.structuredContent).not.toHaveProperty('notice');
    expect(full.interChamberMessages).toEqual([
      {
        name: { en: prose, fr: 'Message envoyé' },
        dateTime: '2026-01-04T00:00:00.5',
        chamber: 'Senate',
        sittingNumber: '12',
      },
      {
        name: { en: 'Concurrence', fr: null },
        dateTime: null,
        chamber: 'House',
        sittingNumber: '13',
      },
    ]);
    // The index lists no 45-0, so the predecessor's session stays unknown.
    expect(full.reinstatement).toEqual({ from: { session: null, billCode: 'C-900' }, as: null });
    const summary = {
      longTitle: { en: 'Synthetic marine act', fr: 'Loi synthétique sur la mer' },
      shortTitle: { en: 'Marine Act', fr: 'Loi marine' },
      billType: 'Government Bill',
      status: 'At second reading in the House of Commons',
    };
    expect(full.similarBills).toEqual([
      {
        session: '44-2',
        sessionOngoing: null,
        billCode: 'C-900',
        ...summary,
        originatingChamber: 'House',
        latestMajorStage: { name: 'First reading', chamber: 'House' },
        royalAssentDate: null,
        royalAssentOttawaDate: null,
        url: 'https://www.parl.ca/legisinfo/en/bill/44-2/c-900',
      },
      {
        session: '44-1',
        sessionOngoing: false,
        billCode: 'S-12',
        ...summary,
        originatingChamber: 'Senate',
        latestMajorStage: { name: 'First reading', chamber: 'Senate' },
        royalAssentDate: '2024-06-20T19:00:00Z',
        royalAssentOttawaDate: '2024-06-20',
        url: 'https://www.parl.ca/legisinfo/en/bill/44-1/s-12',
      },
    ]);
  });
  it('starts a notes block that follows inline text on a new paragraph on both surfaces', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          NotesEn:
            '<div>On December 14, 2021, the Senate adopted the following motion:<p>That, notwithstanding any provisions of the Rules:</p></div>',
          NotesFr:
            '<div>Le Sénat a adopté la motion suivante le 14 décembre 2021 : <p>Que, nonobstant toute disposition du Règlement :</p></div>',
        }),
      ]),
    });
    expect(check(await call()).notes).toEqual({
      en: 'On December 14, 2021, the Senate adopted the following motion:\n\nThat, notwithstanding any provisions of the Rules:\n\n',
      fr: 'Le Sénat a adopté la motion suivante le 14 décembre 2021 : \n\nQue, nonobstant toute disposition du Règlement :\n\n',
    });
  });
  it.each([false, true])(
    'links the full Library summary with missing short texts (outline %s)',
    async (outline) => {
      http.route({
        match: detail('S-11'),
        respond: Response.json([
          rawBill('S-11', {
            IsFullLegislativeSummaryAvailable: true,
            ShortLegislativeSummaryEn: '<p> </p>',
            NotesFr: outline ? 'x'.repeat(25_000) : null,
          }),
        ]),
      });
      const bill = { session: '45-1', billCode: 's11' };
      const links = {
        en: 'https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=S-11&lang=en_CA&parlSession=451',
        fr: 'https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=S-11&lang=fr_CA&parlSession=451',
      };
      const result = check(await call(bill));
      expect(result.kind).toBe(outline ? 'outline' : undefined);
      expect(result.legislativeSummaryUrl).toEqual(links);
      for (const language of ['en', 'fr']) {
        const page = check(await call({ ...bill, section: `summary.${language}` }));
        expect(page.summary).toEqual({ [language]: null });
        expect(page.legislativeSummaryUrl).toEqual(links);
        expect(page.disclosure).toContain('legislativeSummaryUrl');
        expect(page.disclosure).toContain('canparl_get_bill_text');
        expect(page.disclosure).toContain(`language: "${language}"`);
      }
      expect(http.calls).toHaveLength(2);
    },
  );
  it('selects only the requested short summary even when a separate Library summary exists', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          IsFullLegislativeSummaryAvailable: true,
          ShortLegislativeSummaryEn: '<p>Short text</p>',
        }),
      ]),
    });
    const bill = { session: '45-1', billCode: 'C-901' };
    const page = check(await call({ ...bill, section: 'summary.en' }));
    expect(page.summary).toEqual({ en: 'Short text' });
    expect(page.legislativeSummaryUrl?.en).toContain('billNumber=C-901&lang=en_CA&parlSession=451');
    expect(page).not.toHaveProperty('disclosure');
    expect(check(await call({ ...bill, section: 'summary.fr' })).summary).toEqual({ fr: null });
    expect(http.calls).toHaveLength(2);
  });
  it('joins summary table cells with " | ", one row per paragraph, on both surfaces', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          ShortLegislativeSummaryEn:
            '<div>Totals:<table><tr><th>Year</th><th>Amount</th></tr><tr><td>2025</td><td>100</td></tr></table></div>',
        }),
      ]),
    });
    const result = await call({ session: '45-1', billCode: 'C-901', section: 'summary.en' });
    expect(check(result).summary).toEqual({ en: 'Totals:\n\nYear | Amount\n\n2025 | 100\n\n' });
    const body = result.content[0];
    expect(body?.type === 'text' ? body.text : '').toContain(
      'en: Totals:&#10;&#10;Year | Amount&#10;&#10;2025 | 100&#10;&#10;',
    );
  });
  it('retains nulls for a sparse historical dossier and reports limited coverage', async () => {
    http.route({
      match: detail('S-7', '35-2'),
      respond: Response.json([
        {
          ParliamentNumber: 35,
          SessionNumber: 2,
          NumberCode: 'S-7',
          SponsorPersonName: '  ',
          StatuteYear: 1996,
        },
      ]),
    });
    const result = await call({ session: '035-02', billCode: 'bill s7' });
    const domain = check(result);
    expect(domain).toMatchObject({
      bill: {
        session: '35-2',
        sessionOngoing: null,
        billCode: 'S-7',
        longTitle: { en: null, fr: null },
        shortTitle: { en: null, fr: null },
        billType: null,
        originatingChamber: null,
        status: null,
        latestMajorStage: null,
        royalAssentDate: null,
      },
      sponsor: { name: null, personId: null, riding: null },
      stages: { house: null, senate: null, royalAssent: null },
      divisions: null,
      senateVoteDetails: null,
      publications: null,
      statute: null,
    });
    expect(domain).toMatchObject({
      sponsor: { title: { en: null, fr: null } },
      summary: { en: null, fr: null },
      notes: { en: null, fr: null },
      milestones: {
        houseFirstReading: null,
        houseSecondReading: null,
        houseThirdReading: null,
        senateFirstReading: null,
        senateSecondReading: null,
        senateThirdReading: null,
      },
      webReferences: null,
    });
    expect(result.structuredContent).toMatchObject({
      appliedFilters: { session: '35-2', billCode: 'S-7' },
      notice:
        'This early session provides basic bill coverage; unavailable dossier fields remain null.',
    });
    expect(http.calls.map((c) => c.request.url)).not.toContain(current);
  });
  it('resolves current session for blank input and accepts canonical numeric code aliases', async () => {
    http.route(
      { match: current, respond: Response.json([rawBill()]) },
      {
        match: detail('S-321'),
        respond: Response.json([
          rawBill('S-321', {
            OriginatingChamberNameEn: 'Senate',
            StatuteYear: 2026,
            StatuteChapter: 17,
            BillStages: { HouseBillStages: [], SenateBillStages: [], RoyalAssent: [] },
            Publications: [],
            HouseVoteDetails: [],
            SenateVoteDetails: [],
          }),
        ]),
      },
    );
    const result = await call({ session: ' ', billCode: ' S321 ' });
    expect(check(result)).toMatchObject({
      bill: { billCode: 'S-321', originatingChamber: 'Senate' },
      statute: { year: 2026, chapter: '17', citation: 'S.C. 2026, c. 17' },
      stages: { house: [], senate: [], royalAssent: [] },
      publications: [],
      divisions: [],
      senateVoteDetails: [],
    });
    expect(result.structuredContent).toMatchObject({
      appliedFilters: { session: '45-1', billCode: 'S-321' },
    });
    expect(http.calls.map((c) => c.request.url)).toContain(current);
  });
  it.each(['C-0', 'C-1/S-1', '', 'https://evil.test/C-1', 'C - 901', 'C-0901', 'C-15AB', 'C-15A1'])(
    'rejects billCode %j by its advertised format before HTTP',
    async (billCode) => {
      const result = await call({ session: '45-1', billCode });
      assertArgumentRejection(result, {
        lines: [
          'billCode: Expected a House or Senate bill code such as C-15, C-15A, or S-1001: C or S, an optional single dash or space, a number without leading zeros, then an optional suffix letter.',
        ],
        rejected: billCode,
      });
      expect(http.calls).toHaveLength(0);
    },
  );
  it('declares no reason for a bill-code shape the schema refuses', () => {
    expect(getBillTool.errors?.map(({ reason }) => reason)).not.toContain('invalid_bill_code');
  });
  it.each(['C 901', 'c–901', 'Bill C 901'])(
    'reads the canonical dossier for separator variant %j',
    async (billCode) => {
      http.route({ match: detail(), respond: Response.json([rawBill()]) });
      const result = await call({ session: '45-1', billCode });
      expect(check(result)).toMatchObject({ bill: { billCode: 'C-901' } });
      expect(result.structuredContent).toMatchObject({
        appliedFilters: { session: '45-1', billCode: 'C-901' },
      });
    },
  );
  it.each(['C-15A', 'c-15a', 'C 15A', 'bill c15a'])(
    'reads split-bill dossier %j at its lowercase suffixed path',
    async (billCode) => {
      http.route({ match: detail('C-15A'), respond: Response.json([rawBill('C-15A')]) });
      const result = await call({ session: '45-1', billCode });
      expect(check(result)).toMatchObject({
        bill: { billCode: 'C-15A', url: 'https://www.parl.ca/legisinfo/en/bill/45-1/c-15a' },
      });
      expect(result.structuredContent).toMatchObject({
        appliedFilters: { session: '45-1', billCode: 'C-15A' },
      });
      expect(http.calls.map((c) => c.request.url)).toContain(
        'https://www.parl.ca/legisinfo/en/bill/45-1/c-15a/json',
      );
    },
  );
  it('returns the declared unknown-session recovery', async () => {
    const result = await call({ session: '46-1', billCode: 'C-901' });
    assertError(
      result,
      'unknown_session',
      JsonRpcErrorCode.ValidationError,
      'Call canparl_list_reference with topic sessions and choose a listed bill session.',
    );
    assertFilterRejection(result, {
      field: 'session',
      rejected: '46-1',
      allowed: ['45-1', '35-2'],
      shape: 'Expected a session in the official bill session index',
    });
    expect(http.calls).toHaveLength(1);
  });
  it.each(['45-0', '9007199254740992-1'])(
    'rejects malformed session %j as unknown_session before HTTP',
    async (session) => {
      const result = await call({ session, billCode: 'C-901' });
      assertError(
        result,
        'unknown_session',
        JsonRpcErrorCode.ValidationError,
        'Call canparl_list_reference with topic sessions and choose a listed bill session.',
      );
      assertFilterRejection(result, {
        field: 'session',
        rejected: session,
        shape: 'Expected a parliament-session token such as 45-1',
      });
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each(['empty', '404', 'redirect'])(
    'returns bill-not-found recovery for %s without following error HTML',
    async (mode) => {
      const response =
        mode === 'empty'
          ? Response.json([])
          : mode === '404'
            ? new Response('', { status: 404 })
            : new Response('', {
                status: 302,
                headers: { location: '/ErrorPage/en?StatusCode=404' },
              });
      http.route({ match: detail(), respond: response });
      assertError(
        await call(),
        'bill_not_found',
        JsonRpcErrorCode.NotFound,
        'Call canparl_search_bills in the same session and copy a returned billCode.',
      );
      expect(http.calls).toHaveLength(2);
    },
  );
  it('rejects missing required billCode through the schema on both error surfaces', async () => {
    const result = await call({ session: '45-1' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text', text: expect.stringContaining('billCode') }),
      ]),
    );
    expect(http.calls).toHaveLength(0);
  });
  it('outlines 45-1 C-15 with its sponsor, statute, milestones, and reinstatement inline and all 19 sections', async () => {
    const { parsed, ...bill } = routeReal('45-1-c-15');
    const reply = await call(bill);
    const outline = check(reply);
    expect(Object.keys(outline).sort()).toEqual(
      [
        'kind',
        'bill',
        'sponsor',
        'statute',
        'legislativeSummaryUrl',
        'milestones',
        'reinstatement',
        'provenance',
        'sections',
        'disclosure',
      ].sort(),
    );
    expect(outline.reinstatement).toEqual({ from: null, as: null });
    expect(outline).toMatchObject({
      kind: 'outline',
      sponsor: {
        name: 'François-Philippe Champagne',
        personId: '88633',
        riding: 'Saint-Maurice—Champlain',
        title: {
          en: 'Minister of Finance and National Revenue',
          fr: 'ministre des Finances et du Revenu national',
        },
      },
      statute: { year: 2026, chapter: '3', citation: 'S.C. 2026, c. 3' },
      milestones: parsed.milestones,
      disclosure:
        'Dossier exceeds the 24000-byte outline threshold. Re-call with one section selector; collections use offset and limit. No records have been discarded.',
    });
    expect(Object.values(outline.milestones ?? {})).not.toContain(null);
    expect(outline.sections).toEqual(
      sectionNames.map((name) => ({
        name,
        count: name === 'publications' ? 4 : name === 'webReferences' ? 21 : null,
      })),
    );
    expect(wireBytes(reply)).toBeLessThanOrEqual(24_000);
    expect(http.calls).toHaveLength(2);
  });
  it('returns 44-1 C-69 summary.en alone and whole, without a size disclosure', async () => {
    const { parsed, ...bill } = routeReal('44-1-c-69');
    const reply = await call({ ...bill, section: 'summary.en' });
    const page = check(reply);
    expect(page).toEqual({
      kind: 'section',
      totalCount: null,
      bill: parsed.bill,
      provenance: expect.any(Array),
      summary: { en: parsed.summary.en },
      legislativeSummaryUrl: null,
      pagination: { section: 'summary.en', offset: 0, limit: 20, total: null, nextOffset: null },
    });
    expect(parsed.summary.en?.length).toBeGreaterThan(28_000);
    expect(wireBytes(reply)).toBeGreaterThan(24_000);
  });
  it.each([
    ['summary.fr', 'summary', 'fr'],
    ['notes.en', 'notes', 'en'],
    ['notes.fr', 'notes', 'fr'],
  ] as const)('returns 44-1 C-69 %s as its one language', async (section, field, language) => {
    const { parsed, ...bill } = routeReal('44-1-c-69');
    const page = check(await call({ ...bill, section }));
    expect(page[field]).toEqual({ [language]: parsed[field][language] });
    expect(page.pagination).toMatchObject({ section, total: null, nextOffset: null });
    expect(parsed[field][language]).toEqual(expect.any(String));
  });
  it('returns the milestones section of 45-1 C-15 without disclosure', async () => {
    const { parsed, ...bill } = routeReal('45-1-c-15');
    const page = check(await call({ ...bill, section: 'milestones' }));
    expect(page.milestones).toEqual(parsed.milestones);
    expect(page.milestones).toMatchObject({
      houseFirstReading: '2025-11-18T20:12:48.157Z',
      houseThirdReading: '2026-02-26T21:29:18.793Z',
    });
    expect(page.bill.royalAssentDate).toBe('2026-03-26T14:50:00Z');
    expect(page).toMatchObject({ totalCount: null, pagination: { total: null, nextOffset: null } });
    expect(page.disclosure).toBeUndefined();
  });
  // Each page decodes content[] through two CommonMark parsers, which runs past 5 s under load.
  it('pages all 23 web references of 42-1 C-86 by whole records at the default limit', async () => {
    const { parsed, ...bill } = routeReal('42-1-c-86');
    expect(parsed.webReferences).toHaveLength(23);
    const rebuilt: unknown[] = [];
    const sizes: number[] = [];
    let offset = 0;
    do {
      const reply = await call({ ...bill, section: 'webReferences', offset });
      const page = check(reply);
      expect(page).toMatchObject({ totalCount: 23, pagination: { offset, limit: 20, total: 23 } });
      expect(page).not.toHaveProperty('disclosure');
      sizes.push(page.webReferences?.length ?? 0);
      rebuilt.push(...(page.webReferences ?? []));
      offset = page.pagination?.nextOffset ?? -1;
    } while (offset !== -1);
    expect(rebuilt).toEqual(parsed.webReferences);
    expect(sizes).toEqual([20, 3]);
    const past = check(await call({ ...bill, section: 'webReferences', offset: 23 }));
    expect(past).toMatchObject({
      webReferences: [],
      pagination: { offset: 23, total: 23, nextOffset: null },
      disclosure: 'Offset is past the end of this section.',
    });
    expect(http.calls).toHaveLength(2);
  }, 20_000);
  it('relays http and citation reference values as text on both surfaces', async () => {
    const { parsed, ...bill } = routeReal('41-1-c-38');
    const page = check(await call({ ...bill, section: 'webReferences' }));
    expect(page.webReferences).toEqual(parsed.webReferences);
    expect(page.webReferences?.[0]?.url).toEqual({
      en: 'http://www.fin.gc.ca/n12/12-050-eng.asp',
      fr: 'http://www.fin.gc.ca/n12/12-050-fra.asp',
    });
  });
  it('returns the 35-1 C-1 dossier whole with null new leaves and no web references', async () => {
    const { parsed, ...bill } = routeReal('35-1-c-1');
    const full = check(await call(bill));
    expect(full.kind).toBeUndefined();
    expect(full).toMatchObject({
      sponsor: { title: { en: null, fr: null } },
      summary: { en: null, fr: null },
      notes: { en: null, fr: null },
      milestones: parsed.milestones,
      webReferences: [],
    });
    const reply = await call({ ...bill, section: 'webReferences', limit: 150 });
    const references = check(reply);
    expect(reply.structuredContent).toMatchObject({
      notice: `limit 150 exceeds the per-call maximum of 100; returned up to 100. This early session provides basic bill coverage; unavailable dossier fields remain null. ${historicalNotice}`,
    });
    expect(references.bill.sessionOngoing).toBe(false);
    expect(references).toMatchObject({ webReferences: [], disclosure: 'Section has no records.' });
  });
  it('outlines 41-2 C-201 now that its similar bills cross the threshold, counting all 19 sections', async () => {
    const bill = routeReal('41-2-c-201');
    const reply = await call({ session: bill.session, billCode: bill.billCode });
    const outline = check(reply);
    expect(reply.structuredContent).toMatchObject({ notice: historicalNotice });
    expect(outline).toMatchObject({
      kind: 'outline',
      bill: { sessionOngoing: false },
      reinstatement: { from: { session: '41-1', billCode: 'C-201' }, as: null },
      disclosure:
        'Dossier exceeds the 24000-byte outline threshold. Re-call with one section selector; collections use offset and limit. No records have been discarded.',
    });
    const counts: Record<string, number> = {
      'stages.house': 5,
      'stages.senate': 3,
      'stages.royalAssent': 0,
      interChamberMessages: 0,
      divisions: 1,
      senateVoteDetails: 0,
      publications: 1,
      webReferences: 0,
      similarBills: 6,
      speakerRulings: 0,
      bibliographicNotices: 0,
    };
    expect(outline.sections).toEqual(
      sectionNames.map((name) => ({ name, count: counts[name] ?? null })),
    );
    expect(wireBytes(reply)).toBeLessThanOrEqual(24_000);
    expect(http.calls).toHaveLength(2);
  });
  it('pages the six similar bills of 41-2 C-201 as search rows, newest session first', async () => {
    const bill = routeReal('41-2-c-201');
    const select = async (offset: number) =>
      check(
        await call({
          session: bill.session,
          billCode: bill.billCode,
          section: 'similarBills',
          offset,
          limit: 4,
        }),
      );
    const first = await select(0);
    const second = await select(4);
    expect([first.pagination, second.pagination]).toEqual([
      { section: 'similarBills', offset: 0, limit: 4, total: 6, nextOffset: 4 },
      { section: 'similarBills', offset: 4, limit: 4, total: 6, nextOffset: null },
    ]);
    const rows = [...(first.similarBills ?? []), ...(second.similarBills ?? [])];
    for (const row of rows) expect(BillSummarySchema.parse(row)).toEqual(row);
    expect(rows.map(({ session, billCode, url }) => [session, billCode, url])).toEqual([
      ['41-1', 'C-201', 'https://www.parl.ca/legisinfo/en/bill/41-1/c-201'],
      ['40-3', 'C-227', 'https://www.parl.ca/legisinfo/en/bill/40-3/c-227'],
      ['40-2', 'C-227', 'https://www.parl.ca/legisinfo/en/bill/40-2/c-227'],
      ['40-1', 'C-227', 'https://www.parl.ca/legisinfo/en/bill/40-1/c-227'],
      ['39-2', 'C-390', 'https://www.parl.ca/legisinfo/en/bill/39-2/c-390'],
      ['39-1', 'C-390', 'https://www.parl.ca/legisinfo/en/bill/39-1/c-390'],
    ]);
    expect(await select(6)).toMatchObject({
      similarBills: [],
      pagination: { offset: 6, total: 6, nextOffset: null },
      disclosure: 'Offset is past the end of this section.',
    });
    expect(http.calls).toHaveLength(2);
  }, 20_000);
  it.each([
    ['41-1-c-201', { from: null, as: { session: '41-2', billCode: 'C-201' } }],
    ['43-2-c-218', { from: { session: '43-1', billCode: 'C-218' }, as: null }],
  ] as const)('returns the reinstatement section of %s alone', async (name, reinstatement) => {
    const { parsed, ...bill } = routeReal(name);
    expect(check(await call({ ...bill, section: 'reinstatement' }))).toEqual({
      kind: 'section',
      totalCount: null,
      bill: parsed.bill,
      provenance: expect.any(Array),
      reinstatement,
      pagination: { section: 'reinstatement', offset: 0, limit: 20, total: null, nextOffset: null },
    });
  });
  it('returns 41-1 C-201 whole with its successor, five similar bills, and no messages on both surfaces', async () => {
    const { parsed, ...bill } = routeReal('41-1-c-201');
    const full = check(await call(bill));
    expect(full.kind).toBeUndefined();
    expect(full).toMatchObject({
      reinstatement: { from: null, as: { session: '41-2', billCode: 'C-201' } },
      interChamberMessages: [],
      similarBills: parsed.similarBills,
    });
    expect(full.similarBills?.map(({ session, billCode }) => `${session} ${billCode}`)).toEqual([
      '40-3 C-227',
      '40-2 C-227',
      '40-1 C-227',
      '39-2 C-390',
      '39-1 C-390',
    ]);
  });
  it('counts the six 45-1 C-9 messages in its outline and returns them whole in source order', async () => {
    const bill = routeReal('45-1-c-9');
    const outline = check(await call({ session: bill.session, billCode: bill.billCode }));
    expect(outline.kind).toBe('outline');
    expect(outline.sections).toEqual(
      expect.arrayContaining([
        { name: 'interChamberMessages', count: 6 },
        { name: 'similarBills', count: null },
      ]),
    );
    const page = check(
      await call({
        session: bill.session,
        billCode: bill.billCode,
        section: 'interChamberMessages',
      }),
    );
    expect(page.pagination).toEqual({
      section: 'interChamberMessages',
      offset: 0,
      limit: 20,
      total: 6,
      nextOffset: null,
    });
    expect(page.interChamberMessages?.[0]).toEqual({
      name: {
        en: 'Message sent to the House of Commons',
        fr: 'Message envoyé à la Chambre des communes',
      },
      dateTime: '2026-06-04T22:30:00',
      chamber: 'Senate',
      sittingNumber: '79',
    });
    expect(page.interChamberMessages?.[5]).toMatchObject({
      dateTime: '2026-06-17T15:30:00',
      chamber: 'House',
      sittingNumber: '138',
    });
    expect(
      check(
        await call({ session: bill.session, billCode: bill.billCode, section: 'similarBills' }),
      ),
    ).toMatchObject({
      totalCount: null,
      similarBills: null,
      disclosure: 'Section is unavailable in the official source.',
    });
  });
  it('lists the same-session split parent of 37-1 C-15A as its one similar bill', async () => {
    const bill = routeReal('37-1-c-15a');
    const page = check(
      await call({ session: bill.session, billCode: bill.billCode, section: 'similarBills' }),
    );
    expect(page.similarBills).toEqual([
      {
        session: '37-1',
        sessionOngoing: false,
        billCode: 'C-15',
        longTitle: {
          en: 'An Act to amend the Criminal Code and to amend other Acts',
          fr: expect.any(String),
        },
        shortTitle: { en: 'Criminal Law Amendment Act, 2001', fr: expect.any(String) },
        billType: 'House Government Bill',
        originatingChamber: 'House',
        status: 'At report stage in the House of Commons',
        latestMajorStage: { name: 'Second reading', chamber: 'House' },
        royalAssentDate: null,
        royalAssentOttawaDate: null,
        url: 'https://www.parl.ca/legisinfo/en/bill/37-1/c-15',
      },
    ]);
  });
  it('keeps 43-2 S-230 messages empty and 35-2 C-2 messages unavailable', async () => {
    const senate = routeReal('43-2-s-230');
    expect(
      check(
        await call({
          session: senate.session,
          billCode: senate.billCode,
          section: 'interChamberMessages',
        }),
      ),
    ).toMatchObject({
      interChamberMessages: [],
      pagination: { total: 0, nextOffset: null },
      disclosure: 'Section has no records.',
    });
    const early = routeReal('35-2-c-2');
    const reply = await call({ session: early.session, billCode: early.billCode });
    const full = check(reply);
    expect(full.kind).toBeUndefined();
    expect(full).toMatchObject({
      interChamberMessages: null,
      similarBills: null,
      reinstatement: { from: null, as: null },
    });
    expect(reply.structuredContent).toMatchObject({
      notice:
        'This early session provides basic bill coverage; unavailable dossier fields remain null.',
    });
  });
  it('fails a message from an unknown chamber as an invalid official response without retrying', async () => {
    http.route({
      match: detail(),
      respond: Response.json([
        rawBill('C-901', {
          BillStages: {
            InterChamberMessages: [{ EventNameEn: 'Message', ChamberOrganizationId: 3 }],
          },
        }),
      ]),
    });
    const reply = await call();
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.SerializationError,
        data: { reason: 'upstream_response_invalid', retryable: false },
      },
    });
    expect(http.calls).toHaveLength(2);
  });
  it('states the Ottawa source clock and UTC shape for assent and milestones', () => {
    expect(BillSummarySchema.shape.royalAssentDate.description).toBe(
      "Royal assent as a UTC instant ending in Z (YYYY-MM-DDTHH:MM:SS[.fraction]Z), converted from LEGISinfo's Ottawa-time clock, or null; the time of day is LEGISinfo's recorded time, which can differ from when assent was signified. A value in another shape is relayed as published. Its Ottawa calendar date is royalAssentOttawaDate.",
    );
    const milestones = getBillTool.output.shape.milestones.unwrap();
    expect(milestones.description).toBe(
      "Reading milestones as UTC instants ending in Z (YYYY-MM-DDTHH:MM:SS[.fraction]Z), converted from LEGISinfo's Ottawa-time clocks, each beside <reading>OttawaDate, its Ottawa calendar date; Senate times of day are LEGISinfo's recorded times. A value in another shape is relayed as published, with a null date. Royal assent is bill.royalAssentDate and bill.royalAssentOttawaDate.",
    );
    const dated = (field: string) =>
      `Ottawa calendar date (YYYY-MM-DD) of ${field}, the day of LEGISinfo's Ottawa clock; use it to date or count days, since the UTC instant's date part is the next day from 20:00 Ottawa daylight time or 19:00 standard time. Null when ${field} is null or relayed as published.`;
    expect(BillSummarySchema.shape.royalAssentOttawaDate.description).toBe(
      dated('royalAssentDate'),
    );
    expect(milestones.shape.senateFirstReadingOttawaDate.description).toBe(
      dated('senateFirstReading'),
    );
  });
  it('describes division and stage date-times as Ottawa time without an offset', () => {
    const divisions = getBillTool.output.shape.divisions.unwrap().unwrap().element;
    expect(divisions.shape.dateTime.description).toContain(
      'LEGISinfo sitting date-time in Ottawa time as published, without an offset',
    );
    const stage = getBillTool.output.shape.stages.unwrap().shape.house.unwrap().unwrap().element;
    for (const description of [
      stage.shape.stateAsOf.description,
      stage.shape.sittings.unwrap().element.shape.date.description,
      stage.shape.speeches.unwrap().element.shape.dateTime.description,
      stage.shape.committeeMeetings.unwrap().element.shape.date.description,
      stage.shape.decisions.description,
      stage.shape.significantEvents.description,
      stage.shape.endOfStageEvent.description,
    ])
      expect(description).toContain('Ottawa time as published, without an offset');
  });
  it('declares unknown_session for impossible and unlisted sessions alike', () => {
    expect(getBillTool.errors?.find(({ reason }) => reason === 'unknown_session')?.when).toBe(
      'Session with a zero or out-of-range number, or absent from the official bill session index.',
    );
  });
});
