/**
 * @fileoverview canparl_get_bill_text contracts through the real LEGISinfo service, XML parser, and
 * tool envelope over captured DocumentViewer pages and bill XML.
 * @module tests/tools/get-bill-text.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { textMatcher } from '@/domain/normalization.js';
import {
  getBillTextTool,
  sectionsContaining,
} from '@/mcp-server/tools/definitions/get-bill-text.tool.js';
import { parseBillText } from '@/services/legisinfo/bill-text.js';
import type { BillTextSection } from '@/services/legisinfo/types.js';
import {
  billTextFixture,
  capturedRedirects,
  capturedXml,
} from '../fixtures/bill-tools/bill-text.js';
import {
  assertDomainParity,
  assertError,
  assertMeasuredResponse,
  current,
  detail,
  parseMarkdown,
  picker,
  rawBill,
  realDossier,
  sessions,
  settle,
  setup,
  teardown,
  wireBytes,
} from '../fixtures/bill-tools/harness.js';
import { expectLinearCpu } from '../fixtures/cpu-timing.js';
import { assertArgumentRejection, assertFilterRejection } from '../fixtures/filter-rejection.js';

const ORIGIN = 'https://www.parl.ca';
const viewer = (id: number, language = 'en') => `${ORIGIN}/DocumentViewer/${language}/${id}`;
/** A dossier publication record as LEGISinfo publishes it. */
const publication = (id: number, en: string, fr: string, typeId: number) => ({
  PublicationId: id,
  PublicationTypeId: typeId,
  PublicationTypeNameEn: en,
  PublicationTypeNameFr: fr,
  PublicationTypeName: en,
});
const firstReading = (id: number) => publication(id, 'First Reading', 'Première lecture', 80701);
const royalAssent = (id: number) => publication(id, 'Royal Assent', 'Sanction royale', 80704);
const S2_EXPORT = '/Content/Bills/451/Government/S-2/S-2_1/S-2_E.xml';
const C15_EXPORT = '/Content/Bills/451/Government/C-15/C-15_1/C-15_E.xml';
/** The captured S-2 first-reading page head with its XML export link pointed at `href`. */
function pageLinking(href: string): string {
  const page = billTextFixture('viewer-S-2-first-reading.html');
  expect(page).toContain(`href="${S2_EXPORT}"`);
  return page.replace(`href="${S2_EXPORT}"`, `href="${href}"`);
}
/** A minimal well-formed 45-1 bill XML around `body`, the content of its `Body`. */
const syntheticXml = (code: string, body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Bill xml:lang="en"><Identification><BillNumber>${code}</BillNumber><Parliament><Session>1</Session><Number>45</Number></Parliament></Identification><Body>${body}</Body></Bill>`;
/** Independent parse of the trimmed C-15 fixture: the oracle its pages must rebuild. */
const C15 = parseBillText(billTextFixture('C-15_1_E.xml'), {
  session: '45-1',
  billCode: 'C-15',
  language: 'en',
});
const c15 = { session: '45-1', billCode: 'C-15', publicationId: 13752361 };
/** Independent parses of the S-2 first-reading fixtures, the oracle for filtered pages. */
const S2 = {
  en: parseBillText(billTextFixture('S-2_1_E.xml'), {
    session: '45-1',
    billCode: 'S-2',
    language: 'en',
  }),
  fr: parseBillText(billTextFixture('S-2_1_F.xml'), {
    session: '45-1',
    billCode: 'S-2',
    language: 'fr',
  }),
};
/** Body offsets of the 14 C-15 sections whose marginal note reads Order in council. */
const ORDER_IN_COUNCIL = [193, 198, 215, 285, 331, 335, 351, 387, 397, 455, 458, 461, 569, 605];
const RECOVERY = {
  segment:
    'Remove offset and limit, or add segment headings, body, or schedules to page that segment; send contains only with segment body.',
  contains: 'Send contains with segment body, or remove contains.',
  publication:
    'Retry with a publication ID listed in allowed, or omit publicationId to read the last-listed version.',
  unavailable:
    'Read the version on its DocumentViewer page, the url in canparl_get_bill publications; sessions before 42-1 often have no XML text for any version.',
};

describe('canparl_get_bill_text production contract', () => {
  let http: ReturnType<typeof setup>;
  beforeEach(() => {
    http = setup();
    sessions(http, ['45-1', '43-2', '43-1', '41-2', '41-1', '37-1']);
  });
  afterEach(() => teardown(http));
  const call = (input: Record<string, unknown>) =>
    // Deliberately permit malformed fixtures to reach the production input validator.
    settle(runToolContract(getBillTextTool, input as { billCode: string; session?: unknown }));
  it('rejects an unsearchable contains before any request', async () => {
    const rejected = '\u0301 \u0301';
    const result = await call({ billCode: 'C-12', segment: 'body', contains: rejected });
    expect(http.calls).toHaveLength(0);
    assertFilterRejection(result, { field: 'contains', rejected, shape: 'searchable text' });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'empty_text_filter', retryable: false } },
    });
  });
  const urls = () => http.calls.map((entry) => entry.request.url);
  /** Text a CommonMark reader sees in the domain block of `content[]`. */
  const bodyText = (reply: Awaited<ReturnType<typeof call>>) => {
    const [block] = reply.content;
    return parseMarkdown(block?.type === 'text' ? block.text : '').text;
  };
  /** Both surfaces carry the same complete body, and the shared measure equals the wire. */
  function check(result: Awaited<ReturnType<typeof call>>) {
    expect(result.isError).not.toBe(true);
    const structured = result.structuredContent as Record<string, unknown>;
    const domain = getBillTextTool.output.parse(structured);
    assertDomainParity(domain, getBillTextTool.format!(domain));
    assertDomainParity(domain, result.content.slice(0, 1));
    for (const [key, schema] of Object.entries(getBillTextTool.enrichment!))
      schema.parse(structured[key]);
    assertMeasuredResponse(result, getBillTextTool);
    return domain;
  }
  /** Serve one bill's dossier listing `publications` (null: no publication records). */
  function routeBill(
    code: string,
    publications: unknown[] | null,
    session = '45-1',
    extra: Record<string, unknown> = {},
  ) {
    const [parliament, number] = session.split('-').map(Number);
    http.route({
      match: detail(code, session),
      respond: Response.json([
        rawBill(code, {
          ParliamentNumber: parliament,
          SessionNumber: number,
          Publications: publications,
          ...extra,
        }),
      ]),
    });
  }
  /** Serve a publication's DocumentViewer redirect and the page it names. */
  function routeViewer(id: number, location: string, page: string, language = 'en') {
    http.route(
      {
        match: viewer(id, language),
        respond: new Response(null, { status: 302, headers: { location } }),
      },
      { match: new URL(location, ORIGIN).href, respond: new Response(page) },
    );
  }
  const routeXml = (url: string, xml: string) =>
    http.route({ match: url, respond: new Response(xml) });
  function routeC202(extra?: Record<string, unknown>) {
    routeBill('C-202', [firstReading(13000001), royalAssent(13577949)], '45-1', extra);
    routeViewer(
      13577949,
      capturedRedirects.c202RoyalAssent,
      billTextFixture('viewer-C-202-royal-assent.html'),
    );
    routeXml(capturedXml.c202En, billTextFixture('C-202_4_E.xml'));
  }
  const S2_PUBLICATIONS = [
    firstReading(13542656),
    publication(13810695, 'As passed by the Senate', 'Tel qu’adopté par le Sénat', 80703),
  ];

  it('returns a retry hint on both surfaces when the bill text is still loading at the upstream deadline', async () => {
    routeBill('S-2', [firstReading(13542656)]);
    http.route({
      match: viewer(13542656),
      respond: (request) =>
        new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    const reading = runToolContract(getBillTextTool, { session: '45-1', billCode: 'S-2' });
    await vi.advanceTimersByTimeAsync(45_001);
    const result = await reading;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: {
          reason: 'bill_text_timeout',
          retryable: true,
          recovery: { hint: expect.stringContaining('Retry shortly') },
        },
      },
    });
    expect(bodyText(result)).toContain('Retry shortly');
  });
  function routeS2(language: 'en' | 'fr' = 'en') {
    routeBill('S-2', S2_PUBLICATIONS);
    if (language === 'en')
      routeViewer(
        13542656,
        capturedRedirects.s2FirstReading,
        billTextFixture('viewer-S-2-first-reading.html'),
      );
    else
      routeViewer(
        13542656,
        capturedRedirects.s2PremiereLecture,
        billTextFixture('viewer-S-2-premiere-lecture.html'),
        'fr',
      );
    routeXml(
      language === 'en' ? capturedXml.s2En : capturedXml.s2Fr,
      billTextFixture(language === 'en' ? 'S-2_1_E.xml' : 'S-2_1_F.xml'),
    );
  }
  function routeC15() {
    http.route({ match: detail('C-15'), respond: new Response(realDossier('45-1-c-15')) });
    routeViewer(
      13752361,
      '/documentviewer/en/45-1/bill/C-15/first-reading',
      pageLinking(C15_EXPORT),
    );
    routeXml(`${ORIGIN}${C15_EXPORT}`, billTextFixture('C-15_1_E.xml'));
  }

  it.each(['en', 'fr'])(
    'reads reinstated C-212 in %s, including a publications-only dossier',
    async (language) => {
      const href = `/Content/Bills/432/Private/C-212/C-212_1/C-212_${language === 'en' ? 'E' : 'F'}.xml`;
      const input = { session: '43-2', billCode: 'C-212', language, segment: 'body' };
      let reads = 0;
      http.route({
        match: detail('C-212', '43-2'),
        respond: () =>
          Response.json([
            rawBill('C-212', {
              ParliamentNumber: 43,
              SessionNumber: 2,
              IsSessionOngoing: false,
              Publications: [firstReading(10868407)],
              DidReinstateFromPreviousSession: true,
              ReinstatedFromBillNumberCode: 'C-212',
              SimilarBills: reads++ === 0 ? [] : 'bad',
            }),
          ]),
      });
      routeViewer(
        10868407,
        language === 'en'
          ? '/documentviewer/en/43-2/bill/C-212/first-reading'
          : '/documentviewer/fr/43-2/projet-loi/C-212/premiere-lecture',
        pageLinking(href),
        language,
      );
      routeXml(
        `${ORIGIN}${href}`,
        `<Bill xml:lang="${language}"><Identification><BillNumber>C-212</BillNumber><Parliament><Number>43</Number><Session>1</Session></Parliament><BillHistory><Stages stage="first-reading-house"><Date><YYYY>2020</YYYY><MM>2</MM><DD>20</DD></Date></Stages></BillHistory></Identification><Body><Section><Label>1</Label></Section><Section><Label>2</Label></Section></Body></Bill>`,
      );
      for (const fallback of [false, true]) {
        if (fallback) vi.advanceTimersByTime(900_001);
        expect(check(await call(input))).toMatchObject({
          bill: { session: '43-2', billCode: 'C-212', sessionOngoing: false },
          publication: { id: 10868407, stage: 'first-reading-house', stageDate: '2020-02-20' },
          body: [{ label: '1' }, { label: '2' }],
        });
      }
      expect(reads).toBe(2);
    },
  );

  it.each([
    [{ DidReinstateFromPreviousSession: true }, 'C-212', 1, true],
    [{ DidReinstateFromPreviousSession: true }, 'C-211', 1, false],
    [{ ReinstatedFromBillNumberCode: 'C-211' }, 'C-211', 1, true],
    [{ ReinstatedFromBillNumberCode: 'C-211' }, 'C-212', 1, false],
    [{}, 'C-212', 1, false],
    [
      { DidReinstateFromPreviousSession: false, ReinstatedFromBillNumberCode: 'C-212' },
      'C-212',
      1,
      false,
    ],
    [
      { DidReinstateFromPreviousSession: false, ReinstatedFromBillNumberCode: 'C-212' },
      'C-212',
      2,
      true,
    ],
  ] as const)(
    'uses only the authorized identity for %j and XML %s in session %i',
    async (fields, code, session, accepted) => {
      const href = '/Content/Bills/432/Private/C-212/C-212_1/C-212_E.xml';
      routeBill('C-212', [firstReading(10868407)], '43-2', fields);
      routeViewer(10868407, '/documentviewer/en/43-2/bill/C-212/first-reading', pageLinking(href));
      routeXml(
        `${ORIGIN}${href}`,
        syntheticXml(code, '')
          .replace('<Number>45', '<Number>43')
          .replace('<Session>1', `<Session>${session}`),
      );
      const result = await call({ session: '43-2', billCode: 'C-212' });
      if (accepted)
        expect(check(result).bill).toMatchObject({ billCode: 'C-212', session: '43-2' });
      else {
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'upstream_response_invalid', retryable: false } },
        });
        expect(bodyText(result)).toContain('upstream_response_invalid');
      }
    },
  );

  it('reads both printed sessions of reinstated C-218 under its current dossier', async () => {
    http.route({
      match: detail('C-218', '43-2'),
      respond: new Response(realDossier('43-2-c-218')),
    });
    for (const [publicationId, stage, session] of [
      [10868458, 'first-reading', 1],
      [11467496, 'royal-assent', 2],
    ] as const) {
      const href = `/Content/Bills/432/Private/C-218/C-218_${session === 1 ? 1 : 4}/C-218_E.xml`;
      routeViewer(publicationId, `/documentviewer/en/43-2/bill/C-218/${stage}`, pageLinking(href));
      routeXml(
        `${ORIGIN}${href}`,
        syntheticXml('C-218', '')
          .replace('<Number>45', '<Number>43')
          .replace('<Session>1', `<Session>${session}`),
      );
      expect(
        check(await call({ session: '43-2', billCode: 'C-218', publicationId })),
      ).toMatchObject({
        bill: { session: '43-2', billCode: 'C-218' },
        publication: { id: publicationId },
      });
    }
  });

  it('keeps a reinstated TOC-only C-201 unavailable', async () => {
    http.route({
      match: detail('C-201', '41-2'),
      respond: new Response(realDossier('41-2-c-201')),
    });
    routeViewer(
      6256676,
      '/documentviewer/en/41-2/bill/C-201/first-reading',
      pageLinking('/Content/Bills/412/Private/C-201/C-201_1/C-201-TOC-e.xml'),
    );
    assertError(
      await call({ session: '41-2', billCode: 'C-201' }),
      'bill_text_unavailable',
      JsonRpcErrorCode.NotFound,
      RECOVERY.unavailable,
    );
  });

  it('marks cached sections at each depth, leaving literal signs, notes and plain searches intact', async () => {
    const href = '/Content/Bills/451/Government/C-950/C-950_1/C-950_E.xml';
    routeBill('C-950', [firstReading(950001)]);
    routeViewer(950001, '/documentviewer/en/45-1/bill/C-950/first-reading', pageLinking(href));
    const body =
      '<Heading level="1"/><Section><Text>Before</Text></Section><Heading level="2"/><Section><Text>&gt; literal</Text><AmendedText><MarginalNote>Règlements</MarginalNote><Subsection><Label>(3)</Label><Text>Sous <Ins>réserve</Ins></Text></Subsection><AmendedText><MarginalNote>Permitted infrastructure entities</MarginalNote><Paragraph><Label>(i)</Label></Paragraph><ExplanatoryNote><Text>Aside</Text></ExplanatoryNote></AmendedText><Text>After</Text></AmendedText><Text>End</Text></Section>';
    const schedules =
      '<Schedule/><Schedule><AmendedText><Schedule><row><entry>Column 1</entry><entry><Text>Column 2</Text><ExplanatoryNote><Text>Note</Text></ExplanatoryNote></entry></row></Schedule></AmendedText></Schedule>';
    routeXml(
      `${ORIGIN}${href}`,
      syntheticXml('C-950', body).replace('</Bill>', `${schedules}</Bill>`),
    );
    const input = { session: '45-1', billCode: 'C-950' };
    const marked = { ...input, markAmendedText: true };
    const plain = check(await call(input));
    expect(plain.body?.[1]?.text).toBe(
      '> literal\nRèglements\n(3) Sous réserve\nPermitted infrastructure entities\n(i)\nAfter\nEnd',
    );
    const reads = urls();
    const whole = check(await call(marked));
    const expected =
      '> literal\n> Règlements\n> (3) Sous réserve\n> > Permitted infrastructure entities\n> > (i)\n> After\nEnd';
    expect(whole.body?.[1]).toMatchObject({ text: expected, explanatoryNotes: 'Aside' });
    expect(whole.headings?.map((h) => h.characters)).toEqual([
      6 + expected.length,
      expected.length,
    ]);
    expect(whole.schedules?.[1]).toMatchObject({
      text: '> Column 1 | Column 2',
      explanatoryNotes: 'Note',
    });
    expect(check(await call({ ...marked, segment: 'headings' })).headings).toEqual(whole.headings);
    expect(check(await call({ ...marked, segment: 'schedules', offset: 1 })).schedules).toEqual(
      whole.schedules?.slice(1),
    );
    const match = { ...marked, segment: 'body', contains: 'Règlements (3) Sous réserve' };
    expect(check(await call(match)).body).toEqual(whole.body?.slice(1));
    expect(check(await call({ ...match, markAmendedText: 'true' })).body).toEqual(
      whole.body?.slice(1),
    );
    expect(check(await call({ ...match, contains: '> Règlements' })).totalCount).toBe(0);
    expect(check(await call({ ...match, contains: '> literal' })).totalCount).toBe(1);
    expect(check(await call({ ...match, offset: 1 })).body).toEqual([]);
    expect(check(await call({ ...input, markAmendedText: false })).body).toEqual(plain.body);
    expect(check(await call(input)).schedules).toEqual(plain.schedules);
    expect(urls()).toEqual(reads);
  });

  it('reads the default Royal Assent publication even when unrelated dossier sections change shape', async () => {
    routeC202({
      BibliographicNotices: [{ Title: 'Fixture', LanguageId: '3' }],
      HouseRulingAndStatements: [{ HansardNumber: '12671602' }],
      SponsorAffiliationRoleId: '4',
    });
    const reply = await call({ session: '45-1', billCode: 'C-202' });
    const text = check(reply);
    expect(Object.keys(text)).toEqual([
      'bill',
      'publication',
      'introduction',
      'headings',
      'body',
      'schedules',
      'provenance',
    ]);
    expect(text.bill).toMatchObject({ session: '45-1', billCode: 'C-202' });
    expect(text.bill.sessionOngoing).toBe(true);
    expect(text.publication).toEqual({
      id: 13577949,
      typeId: 80704,
      type: { en: 'Royal Assent', fr: 'Sanction royale' },
      url: 'https://www.parl.ca/DocumentViewer/en/13577949',
      xmlUrl: 'https://www.parl.ca/Content/Bills/451/Private/C-202/C-202_4/C-202_E.xml',
      stage: 'assented-to',
      stageDate: '2025-06-26',
      longTitle:
        'An Act to amend the Department of Foreign Affairs, Trade and Development Act (supply management)',
      shortTitle: null,
      sponsor: null,
    });
    expect(text.body).toHaveLength(1);
    expect(text.body?.[0]).toMatchObject({
      label: '1',
      marginalNote: null,
      headings: ['Department of Foreign Affairs, Trade and Development Act'],
      explanatoryNotes: null,
    });
    expect(text.headings).toEqual([
      {
        index: 0,
        level: 1,
        label: null,
        title: 'Department of Foreign Affairs, Trade and Development Act',
        citation: '2013, c. 33, s. 174',
        offset: 0,
        count: 1,
        firstLabel: '1',
        lastLabel: '1',
        characters: text.body?.[0]?.text?.length,
      },
    ]);
    expect(text.introduction).toMatchObject({
      recommendation: null,
      preamble: null,
      explanatoryNotes: null,
      enactingClause:
        'His Majesty, by and with the advice and consent of the Senate and House of Commons of Canada, enacts as follows:',
    });
    expect(text.schedules).toEqual([]);
    expect(reply.structuredContent).toMatchObject({
      appliedFilters: {
        session: '45-1',
        billCode: 'C-202',
        publicationId: 13577949,
        language: 'en',
        contains: null,
      },
    });
    expect(text.body?.[0]?.offset).toBe(0);
    expect(reply.structuredContent).not.toHaveProperty('notice');
    expect(urls()).toEqual([
      picker,
      detail('C-202'),
      viewer(13577949),
      'https://www.parl.ca/documentviewer/en/45-1/bill/C-202/royal-assent',
      capturedXml.c202En,
    ]);
    expect(text.provenance.map(({ url, cached }) => [url, cached])).toEqual([
      [picker, false],
      [detail('C-202'), false],
      [viewer(13577949), false],
      [capturedXml.c202En, false],
    ]);
    expect(wireBytes(reply)).toBeLessThanOrEqual(24_000);
  });

  it('dates an evening royal assent in bill by its Ottawa day, the day the assented-to XML prints', async () => {
    routeC202({ ReceivedRoyalAssentDateTime: '2025-06-26T20:00:00' });
    const reply = await call({ session: '45-1', billCode: 'C-202' });
    const text = check(reply);
    expect(text.bill).toMatchObject({
      royalAssentDate: '2025-06-27T00:00:00Z',
      royalAssentOttawaDate: '2025-06-26',
    });
    expect(text.publication.stageDate).toBe(text.bill.royalAssentOttawaDate);
    expect(bodyText(reply)).toContain('royalAssentOttawaDate: 2025-06-26');
  });

  it('serves a repeat call for the same publication and language without a viewer or XML request', async () => {
    routeC202();
    const first = check(await call({ session: '45-1', billCode: 'C-202' }));
    const requests = http.calls.length;
    const repeat = check(await call({ session: '45-1', billCode: 'C-202' }));
    expect(http.calls).toHaveLength(requests);
    expect(repeat.body).toEqual(first.body);
    expect(repeat.provenance.slice(2)).toEqual(
      first.provenance.slice(2).map((source) => ({ ...source, cached: true })),
    );
  });

  it('defaults 45-1 S-2 to its last-listed publication 13810695', async () => {
    routeBill('S-2', S2_PUBLICATIONS);
    const export3 = '/Content/Bills/451/Government/S-2/S-2_3/S-2_E.xml';
    routeViewer(13810695, '/documentviewer/en/45-1/bill/S-2/third-reading', pageLinking(export3));
    // The first-reading XML stands in for the S-2_3 body; this case pins the version chosen.
    routeXml(`${ORIGIN}${export3}`, billTextFixture('S-2_1_E.xml'));
    const reply = await call({ session: '45-1', billCode: 'S-2', segment: 'introduction' });
    const text = check(reply);
    expect(text.publication).toMatchObject({
      id: 13810695,
      typeId: 80703,
      type: { en: 'As passed by the Senate', fr: 'Tel qu’adopté par le Sénat' },
      url: viewer(13810695),
      xmlUrl: `${ORIGIN}${export3}`,
    });
    expect(reply.structuredContent).toMatchObject({ appliedFilters: { publicationId: 13810695 } });
    expect(urls()).toContain(viewer(13810695));
    expect(urls()).not.toContain(viewer(13542656));
  });

  it('reads S-2 13542656 section 1 with its existing-text note only in explanatoryNotes', async () => {
    routeS2();
    const reply = await call({
      session: '45-1',
      billCode: 'S-2',
      publicationId: 13542656,
      segment: 'body',
    });
    const page = check(reply);
    expect(page).toMatchObject({
      kind: 'segment',
      totalCount: 11,
      pagination: { segment: 'body', offset: 0, limit: 5, total: 11, nextOffset: 5 },
      publication: {
        id: 13542656,
        xmlUrl: capturedXml.s2En,
        stage: 'first-reading-senate',
        stageDate: '2025-05-29',
        sponsor: 'THE HONOURABLE SENATOR GOLD, P.C.',
      },
    });
    expect(page).not.toHaveProperty('disclosure');
    expect(page.body?.map(({ label }) => label)).toEqual(['1', '2', '3', '4', '5']);
    const [section] = page.body ?? [];
    expect(section?.headings).toEqual(['Indian Act']);
    expect(section?.text).toMatch(
      /^\(1\) The definition mentally incompetent Indian in subsection 2\(1\) of the Indian Act is repealed\.\n/,
    );
    expect(section?.text).not.toContain('Existing text');
    expect(section?.explanatoryNotes).toMatch(
      /^Indian Act\nClause 1: \(1\) Existing text of the definition:\n/,
    );
    expect(bodyText(reply)).toContain('of the Indian Act is repealed.');
  });

  it.each([
    [4, [4, 4, 3], [4, 8, null]],
    [5, [5, 5, 1], [5, 10, null]],
  ])(
    'reads S-2 13542656 in French from S-2_F.xml with the same 11 sections, %i at a time',
    async (limit, expectedSizes, expectedNext) => {
      routeS2('fr');
      const labels: string[] = [];
      const sizes: number[] = [];
      const next: (number | null)[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const reply = await call({
          session: '45-1',
          billCode: 'S-2',
          publicationId: 13542656,
          language: 'fr',
          segment: 'body',
          offset,
          limit,
        });
        const page = check(reply);
        expect(page.publication).toMatchObject({
          url: 'https://www.parl.ca/DocumentViewer/fr/13542656',
          xmlUrl: 'https://www.parl.ca/Content/Bills/451/Government/S-2/S-2_1/S-2_F.xml',
        });
        expect(reply.structuredContent).toMatchObject({ appliedFilters: { language: 'fr' } });
        sizes.push(page.body?.length ?? 0);
        labels.push(...(page.body ?? []).map(({ label }) => label ?? ''));
        offset = page.pagination?.nextOffset ?? null;
        next.push(offset);
      }
      // The last page of a 5-section walk holds one section, which a continuation must still reach.
      expect(sizes).toEqual(expectedSizes);
      expect(next).toEqual(expectedNext);
      expect(labels).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
      // One viewer, page, and XML read serve every page.
      expect(
        urls().filter((url) => url.includes('/documentviewer/') || url.endsWith('.xml')),
      ).toEqual([
        'https://www.parl.ca/documentviewer/fr/45-1/projet-loi/S-2/premiere-lecture',
        capturedXml.s2Fr,
      ]);
      expect(urls().filter((url) => url === viewer(13542656, 'fr'))).toHaveLength(1);
    },
  );

  it('outlines 45-1 C-15 13752361 with segment counts and its six level-1 headings', async () => {
    routeC15();
    const reply = await call(c15);
    const outline = check(reply);
    expect(Object.keys(outline)).toEqual([
      'kind',
      'bill',
      'publication',
      'segments',
      'headings',
      'disclosure',
      'provenance',
    ]);
    expect(outline.kind).toBe('outline');
    expect(outline.bill.sessionOngoing).toBeNull();
    expect(outline.segments).toEqual([
      { name: 'introduction', count: null },
      { name: 'headings', count: 196 },
      { name: 'body', count: 606 },
      { name: 'schedules', count: 6 },
    ]);
    expect(
      outline.headings?.map(({ index, label, offset, count, firstLabel, lastLabel }) => [
        index,
        label,
        offset,
        count,
        firstLabel,
        lastLabel,
      ]),
    ).toEqual([
      [0, null, 0, 1, '1', '1'],
      [1, 'PART 1', 1, 124, '2', '125'],
      [7, 'PART 2', 125, 33, '126', '158'],
      [25, 'PART 3', 158, 18, '159', '176'],
      [38, 'PART 4', 176, 14, '177', '190'],
      [43, 'PART 5', 190, 416, '191', '606'],
    ]);
    expect(outline.headings?.[0]?.title).toBe('Short Title');
    expect(outline.headings?.[5]?.title).toBe('Various Measures');
    expect(outline.publication).toMatchObject({
      id: 13752361,
      typeId: 80701,
      type: { en: 'First Reading', fr: 'Première lecture' },
      url: viewer(13752361),
      xmlUrl: `${ORIGIN}${C15_EXPORT}`,
      stage: 'first-reading-house',
      stageDate: '2025-11-18',
      shortTitle: 'Budget 2025 Implementation Act, No. 1',
      sponsor: 'MINISTER OF FINANCE AND NATIONAL REVENUE',
    });
    expect(outline.disclosure).toBe(
      "Text exceeds the 24000-byte outline threshold. Re-call with segment introduction, headings, body, or schedules; page headings, body, and schedules with offset and limit, and pass a heading's offset with segment body to read its sections. Sections are never split; no text has been discarded.",
    );
    expect(wireBytes(reply)).toBeLessThanOrEqual(24_000);
    // The disclosure's recipe: PART 5's offset opens its first section.
    const part5 = check(await call({ ...c15, segment: 'body', offset: 190, limit: 1 }));
    expect(part5.body?.[0]).toMatchObject({
      label: '191',
      headings: [
        'PART 5 Various Measures',
        'DIVISION 1 High-Speed Rail Network Act',
        'Enactment of Act',
      ],
    });
  });

  it('returns C-15 section 224 whole at body offset 223, limit 1', async () => {
    routeC15();
    const page = check(await call({ ...c15, segment: 'body', offset: 223, limit: 1 }));
    expect(page.body).toEqual([C15.body[223]]);
    expect(page.body?.[0]).toMatchObject({
      offset: 223,
      label: '224',
      marginalNote: 'Enactment of Act',
      headings: [
        'PART 5 Various Measures',
        'DIVISION 9 Consumer-Driven Banking',
        'Consumer-Driven Banking Act',
      ],
    });
    expect(page.pagination).toEqual({
      segment: 'body',
      offset: 223,
      limit: 1,
      total: 606,
      nextOffset: 224,
    });
  });

  it('pages the C-15 body by whole sections and nextOffset rebuilds it', async () => {
    routeC15();
    const rebuilt: unknown[] = [];
    const sizes: number[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = check(await call({ ...c15, segment: 'body', offset, limit: 100 }));
      expect(page.pagination).toMatchObject({ segment: 'body', offset, limit: 100, total: 606 });
      sizes.push(page.body?.length ?? 0);
      rebuilt.push(...(page.body ?? []));
      offset = page.pagination?.nextOffset ?? null;
    }
    expect(sizes).toEqual([100, 100, 100, 100, 100, 100, 6]);
    expect(rebuilt).toEqual(C15.body);
  });

  it('pages C-15 headings 50 at a time by default and rebuilds all 196', async () => {
    routeC15();
    const rebuilt: { index: number }[] = [];
    const sizes: number[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = check(await call({ ...c15, segment: 'headings', offset }));
      expect(page.pagination).toMatchObject({ segment: 'headings', limit: 50, total: 196 });
      sizes.push(page.headings?.length ?? 0);
      rebuilt.push(...(page.headings ?? []));
      offset = page.pagination?.nextOffset ?? null;
    }
    expect(sizes).toEqual([50, 50, 50, 46]);
    expect(rebuilt).toEqual(C15.headings);
    expect(rebuilt.map(({ index }) => index)).toEqual([...Array(196).keys()]);
  });

  it('clamps a limit above 100 to 100 whole sections with a notice', async () => {
    routeC15();
    const reply = await call({ ...c15, segment: 'body', limit: 500 });
    const page = check(reply);
    expect(page.body).toHaveLength(100);
    expect(page.pagination).toEqual({
      segment: 'body',
      offset: 0,
      limit: 100,
      total: 606,
      nextOffset: 100,
    });
    expect(reply.structuredContent).toMatchObject({
      notice: 'limit 500 exceeds the per-call maximum of 100; returned up to 100.',
    });
  });

  it('reports a past-end page and an empty segment explicitly', async () => {
    routeC15();
    const past = check(await call({ ...c15, segment: 'body', offset: 606 }));
    expect(past).toMatchObject({
      kind: 'segment',
      totalCount: 606,
      body: [],
      pagination: { segment: 'body', offset: 606, limit: 5, total: 606, nextOffset: null },
      disclosure:
        'Offset 606 is past the end of the 606 body sections; re-call with an offset below 606.',
    });
    routeC202();
    const empty = check(await call({ session: '45-1', billCode: 'C-202', segment: 'schedules' }));
    expect(empty).toMatchObject({
      kind: 'segment',
      totalCount: 0,
      schedules: [],
      pagination: { segment: 'schedules', offset: 0, limit: 5, total: 0, nextOffset: null },
      disclosure: 'This version has no schedules.',
    });
  });

  it('returns the C-15 introduction whole, without pagination, entities decoded', async () => {
    routeC15();
    const page = check(await call({ ...c15, segment: 'introduction' }));
    expect(Object.keys(page)).toEqual([
      'kind',
      'bill',
      'publication',
      'introduction',
      'provenance',
    ]);
    expect(page.introduction).toEqual(C15.introduction);
    expect(page.introduction?.recommendation).toMatch(/^RECOMMENDATION\nHer Excellency/);
    expect(page.introduction?.summary).toMatch(/^SUMMARY\n/);
    expect(page.introduction?.summary).toContain('SR&ED');
  });

  it('renders a schedule table row as cells joined by " | " on both surfaces', async () => {
    routeC15();
    const reply = await call({ ...c15, segment: 'schedules', offset: 2, limit: 1 });
    const page = check(reply);
    expect(page.schedules?.[0]).toMatchObject({
      label: 'SCHEDULE 3',
      originatingRef: '(Section 290)',
      explanatoryNotes: null,
    });
    expect(page.schedules?.[0]?.text?.split('\n')).toContain('Item | Province | Instrument');
    expect(bodyText(reply)).toContain('Item | Province | Instrument');
  });

  it('keeps the S-2 body sections whose text, marginal note, or explanatory notes contain the phrase', async () => {
    routeS2();
    const input = { session: '45-1', billCode: 'S-2', publicationId: 13542656, segment: 'body' };
    const notes = await call({ ...input, contains: 'Existing text' });
    expect(check(await call({ ...input, contains: 'Existing-text' })).body).toEqual([
      S2.en.body[0],
      S2.en.body[1],
      S2.en.body[5],
    ]);
    const page = check(notes);
    expect(page).toMatchObject({
      kind: 'segment',
      totalCount: 3,
      pagination: { segment: 'body', offset: 0, limit: 5, total: 3, nextOffset: null },
    });
    expect(page).not.toHaveProperty('disclosure');
    // Only their explanatory notes hold the phrase; each row keeps its place in the whole body.
    expect(page.body).toEqual([S2.en.body[0], S2.en.body[1], S2.en.body[5]]);
    expect(page.body?.map(({ offset, label }) => [offset, label])).toEqual([
      [0, '1'],
      [1, '2'],
      [5, '6'],
    ]);
    expect(page.body?.some(({ text }) => text?.includes('Existing text'))).toBe(false);
    expect(notes.structuredContent).toMatchObject({
      appliedFilters: { contains: 'Existing text', language: 'en' },
    });
    expect(bodyText(notes)).toContain('Clause 6: Existing text of the heading and section 51:');
    const margin = check(await call({ ...input, contains: '4TH supp.' }));
    expect(margin.body).toEqual([S2.en.body[1]]);
    expect(margin.body?.[0]?.marginalNote).toBe('R.S., c. 48 (4th Supp.), s. 1');
    const text = check(await call({ ...input, contains: 'Registrar' }));
    expect(text.body).toEqual([S2.en.body[2]]);
    expect(text.body?.[0]).toMatchObject({ offset: 2, marginalNote: null });
    expect(text.body?.[0]?.explanatoryNotes?.toLowerCase()).not.toContain('registrar');
  });

  it('matches the selected language, so French Loi sur les Indiens finds the English Indian Act sections', async () => {
    routeS2();
    const english = check(
      await call({
        session: '45-1',
        billCode: 'S-2',
        publicationId: 13542656,
        segment: 'body',
        contains: 'Indian Act',
        limit: 20,
      }),
    );
    routeS2('fr');
    const input = {
      session: '45-1',
      billCode: 'S-2',
      publicationId: 13542656,
      language: 'fr',
      segment: 'body',
      limit: 20,
    };
    const french = check(await call({ ...input, contains: 'LOI SUR LES INDIENS' }));
    const offsets = [0, 4, 7, 8, 9, 10];
    expect(english.body?.map(({ offset }) => offset)).toEqual(offsets);
    expect(french.body?.map(({ offset }) => offset)).toEqual(offsets);
    expect(french.body).toEqual(offsets.map((offset) => S2.fr.body[offset]));
    // Accents fold: definition matches définition.
    const folded = check(await call({ ...input, contains: 'definition' }));
    expect(folded.body?.map(({ offset }) => offset)).toEqual([0, 1]);
    expect(folded.body?.[0]?.text).toContain('La définition de Indien mentalement incapable');
  });

  it('pages the 14 C-15 Order in council sections by match, nextOffset rebuilding them, and clamps a limit above 100', async () => {
    routeC15();
    const filter = { ...c15, segment: 'body', contains: '  ORDER   in council ' };
    const rebuilt: unknown[] = [];
    const sizes: number[] = [];
    const next: (number | null)[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const reply = await call({ ...filter, offset });
      const page = check(reply);
      expect(page).toMatchObject({
        totalCount: 14,
        pagination: { segment: 'body', offset, limit: 5, total: 14 },
      });
      // Trimmed, never folded.
      expect(reply.structuredContent).toMatchObject({
        appliedFilters: { contains: 'ORDER   in council' },
      });
      sizes.push(page.body?.length ?? 0);
      rebuilt.push(...(page.body ?? []));
      offset = page.pagination?.nextOffset ?? null;
      next.push(offset);
    }
    expect(sizes).toEqual([5, 5, 4]);
    expect(next).toEqual([5, 10, null]);
    expect(rebuilt).toEqual(ORDER_IN_COUNCIL.map((offset) => C15.body[offset]));
    const clamped = await call({ ...filter, limit: 500 });
    expect(check(clamped)).toMatchObject({
      pagination: { offset: 0, limit: 100, total: 14, nextOffset: null },
    });
    expect(check(clamped).body?.map(({ offset }) => offset)).toEqual(ORDER_IN_COUNCIL);
    expect(clamped.structuredContent).toMatchObject({
      notice: 'limit 500 exceeds the per-call maximum of 100; returned up to 100.',
    });
    const past = await call({ ...filter, offset: 14 });
    expect(check(past)).toMatchObject({
      totalCount: 14,
      body: [],
      pagination: { offset: 14, limit: 5, total: 14, nextOffset: null },
      disclosure:
        'Offset 14 is past the end of the 14 body sections matching contains; re-call with an offset below 14.',
    });
    expect(bodyText(past)).toContain('past the end of the 14 body sections matching contains');
  });

  it.each([
    ['a section label', '224'],
    ['a heading path', 'Stablecoin'],
    ['no section', 'no such phrase'],
  ])(
    'returns an empty page with a disclosure when only %s holds the phrase',
    async (_where, contains) => {
      routeC15();
      const reply = await call({ ...c15, segment: 'body', contains, offset: 3 });
      const page = check(reply);
      expect(page).toMatchObject({
        kind: 'segment',
        totalCount: 0,
        body: [],
        pagination: { segment: 'body', offset: 3, limit: 5, total: 0, nextOffset: null },
        disclosure:
          'No body sections of this version match contains; re-call without contains to page all 606 body sections.',
      });
      expect(bodyText(reply)).toContain('No body sections of this version match contains');
    },
  );

  it('keeps the empty-body disclosure when a bill has no body sections to filter', async () => {
    const href = '/Content/Bills/451/Government/C-950/C-950_1/C-950_E.xml';
    routeBill('C-950', [firstReading(950_001)]);
    routeViewer(950_001, '/documentviewer/en/45-1/bill/C-950/first-reading', pageLinking(href));
    routeXml(`${ORIGIN}${href}`, syntheticXml('C-950', ''));
    const page = check(
      await call({ session: '45-1', billCode: 'C-950', segment: 'body', contains: 'Act' }),
    );
    expect(page).toMatchObject({
      totalCount: 0,
      body: [],
      disclosure: 'This version has no body sections.',
    });
  });

  it('reads the text once for filtered and unfiltered pages, adding no request', async () => {
    routeC15();
    const filtered = check(await call({ ...c15, segment: 'body', contains: 'Order in council' }));
    const reads = urls();
    expect(reads).toEqual([
      picker,
      detail('C-15'),
      viewer(13752361),
      `${ORIGIN}/documentviewer/en/45-1/bill/C-15/first-reading`,
      `${ORIGIN}${C15_EXPORT}`,
    ]);
    const unfiltered = check(await call({ ...c15, segment: 'body', offset: 193, limit: 1 }));
    expect(urls()).toEqual(reads);
    expect(unfiltered.body).toEqual(filtered.body?.slice(0, 1));
    expect(unfiltered).not.toHaveProperty('disclosure');
  });

  it('treats a blank contains as unset on every segment', async () => {
    routeC15();
    const headings = await call({ ...c15, segment: 'headings', contains: '  ' });
    expect(check(headings).pagination).toMatchObject({ segment: 'headings', total: 196 });
    expect(headings.structuredContent).toMatchObject({ appliedFilters: { contains: null } });
    const body = check(await call({ ...c15, segment: 'body', contains: '', limit: 100 }));
    expect(body.pagination).toMatchObject({ total: 606, nextOffset: 100 });
    expect(body.body?.map(({ offset }) => offset)).toEqual([...Array(100).keys()]);
  });

  it('treats a blank segment as unset and trims a padded one', async () => {
    routeC202();
    expect(check(await call({ session: '45-1', billCode: 'C-202', segment: '  ' })).kind).toBe(
      undefined,
    );
    expect(
      check(await call({ session: '45-1', billCode: 'C-202', segment: ' headings ' })).pagination,
    ).toMatchObject({ segment: 'headings', total: 1 });
  });

  it('measures the marked rendering for the outline and keeps an oversized section whole', async () => {
    const href = '/Content/Bills/451/Government/C-950/C-950_1/C-950_E.xml';
    routeBill('C-950', [firstReading(950001)]);
    routeViewer(950001, '/documentviewer/en/45-1/bill/C-950/first-reading', pageLinking(href));
    const xml = syntheticXml(
      'C-950',
      `<Heading level="1"/><Section><AmendedText>${'<Text>x</Text>'.repeat(1500)}</AmendedText></Section>`,
    );
    routeXml(`${ORIGIN}${href}`, xml);
    const input = { session: '45-1', billCode: 'C-950' };
    expect(check(await call(input)).kind).toBeUndefined();
    const marked = { ...input, markAmendedText: true };
    expect(check(await call(marked))).toMatchObject({
      kind: 'outline',
      headings: [{ characters: 5999 }],
    });
    const page = check(await call({ ...marked, segment: 'body', limit: 500 }));
    expect(page.pagination?.limit).toBe(100);
    expect(page.body?.[0]?.text).toBe('> x\n'.repeat(1500).trim());
  });

  it('returns the whole text at or below 24000 serialized bytes and the outline above it', async () => {
    let probes = 0;
    /** The unselected response for a one-section bill whose text is `padding` characters. */
    const probe = (padding: number) => {
      const code = `C-${1000 + ++probes}`;
      const id = 900_000 + probes;
      const href = `/Content/Bills/451/Government/${code}/${code}_1/${code}_E.xml`;
      routeBill(code, [firstReading(id)]);
      routeViewer(id, `/documentviewer/en/45-1/bill/${code}/first-reading`, pageLinking(href));
      routeXml(
        `${ORIGIN}${href}`,
        syntheticXml(
          code,
          `<Section><Label>1</Label><Text>${'x'.repeat(padding)}</Text></Section>`,
        ),
      );
      return call({ session: '45-1', billCode: code });
    };
    const kind = (reply: Awaited<ReturnType<typeof call>>) =>
      (reply.structuredContent as { kind?: string }).kind;
    let whole = 0;
    let outlined = 24_000;
    while (outlined - whole > 1) {
      const middle = Math.floor((whole + outlined) / 2);
      if (kind(await probe(middle)) === undefined) whole = middle;
      else outlined = middle;
    }
    const largest = await probe(whole);
    expect(check(largest).kind).toBeUndefined();
    // One more character adds one byte to each surface, crossing the threshold.
    expect(wireBytes(largest)).toBeGreaterThan(23_998);
    expect(wireBytes(largest)).toBeLessThanOrEqual(24_000);
    const outline = check(await probe(outlined));
    expect(outline).toMatchObject({
      kind: 'outline',
      segments: [
        { name: 'introduction', count: null },
        { name: 'headings', count: 0 },
        { name: 'body', count: 1 },
        { name: 'schedules', count: 0 },
      ],
      headings: [],
    });
    // One section of any size returns whole.
    const section = check(
      await call({ session: '45-1', billCode: `C-${1000 + probes}`, segment: 'body' }),
    );
    expect(section.body?.[0]?.text).toBe('x'.repeat(outlined));
  });

  it('resolves an omitted session from the current official feed', async () => {
    http.route({ match: current, respond: Response.json([rawBill('C-202')]) });
    routeC202();
    const reply = await call({ billCode: 'C-202', segment: 'introduction' });
    check(reply);
    expect(reply.structuredContent).toMatchObject({
      appliedFilters: { session: '45-1', billCode: 'C-202', publicationId: 13577949 },
    });
    expect(urls()[0]).toBe(current);
  });

  it.each([
    { offset: 0 },
    { limit: 5 },
    { segment: 'introduction', offset: 1 },
    { segment: 'introduction', limit: 5 },
    { segment: '  ', offset: 3 },
  ])('fails %j as invalid_text_segment before any request', async (paging) => {
    const result = await call({ ...c15, ...paging });
    assertError(result, 'invalid_text_segment', JsonRpcErrorCode.ValidationError, RECOVERY.segment);
    expect(http.calls).toHaveLength(0);
  });

  it.each([
    { contains: 'Order in council' },
    { segment: 'introduction', contains: 'Order in council' },
    { segment: 'headings', contains: 'Order in council' },
    { segment: 'schedules', contains: 'Order in council' },
    { segment: '  ', contains: 'Order in council' },
  ])('fails %j as invalid_text_segment naming contains before any request', async (filter) => {
    const result = await call({ ...c15, ...filter });
    assertError(
      result,
      'invalid_text_segment',
      JsonRpcErrorCode.ValidationError,
      RECOVERY.contains,
    );
    expect(result.structuredContent).toMatchObject({
      error: {
        message: 'contains: Expected segment body; contains filters body sections only.',
        data: { field: 'contains' },
      },
    });
    expect(bodyText(result)).toContain('contains: Expected segment body');
    // The contract recovery addresses offset and limit, which this caller did not send.
    expect(JSON.stringify(result)).not.toContain('Remove offset and limit');
    expect(http.calls).toHaveLength(0);
  });

  it('declares contains in the invalid_text_segment contract', () =>
    expect(
      getBillTextTool.errors?.find(({ reason }) => reason === 'invalid_text_segment'),
    ).toMatchObject({
      when: 'offset or limit supplied without segment headings, body, or schedules, or contains without segment body.',
      recovery: RECOVERY.segment,
    }));

  it('rejects an unknown segment through the schema with the available segments', async () => {
    const result = await call({ ...c15, segment: 'preamble' });
    assertArgumentRejection(result, {
      lines: [
        'segment: Unknown segment. Available segments: introduction, headings, body, schedules.',
      ],
      rejected: 'preamble',
    });
    expect(http.calls).toHaveLength(0);
  });

  it.each([
    ['limit', { segment: 'body', limit: 0 }],
    ['limit', { segment: 'body', limit: 10_001 }],
    ['offset', { segment: 'body', offset: -1 }],
    ['publicationId', { publicationId: 0 }],
    ['publicationId', { publicationId: 1.5 }],
    ['language', { language: 'de' }],
    ['markAmendedText', { markAmendedText: 'sometimes' }],
  ])('rejects invalid %s %j through the schema before any request', async (field, args) => {
    const result = await call({ session: '45-1', billCode: 'C-15', ...args });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });
    expect(JSON.stringify(result.content)).toContain(field);
    expect(http.calls).toHaveLength(0);
  });

  it('fails a publication ID from another bill as unknown_publication with the allowed IDs', async () => {
    routeBill('S-2', S2_PUBLICATIONS);
    const result = await call({ session: '45-1', billCode: 'S-2', publicationId: 13577949 });
    assertError(
      result,
      'unknown_publication',
      JsonRpcErrorCode.ValidationError,
      RECOVERY.publication,
    );
    expect(result.structuredContent).toMatchObject({
      error: {
        message: "publicationId: Expected one of this bill's publication IDs: 13542656, 13810695.",
        data: { field: 'publicationId', allowed: [13542656, 13810695] },
      },
    });
    expect(JSON.stringify(result)).not.toContain('13577949');
    expect(urls()).toEqual([picker, detail('S-2')]);
  });

  it.each([
    {
      name: '41-2 C-8 6270288, a table-of-contents export',
      message: "The publication's XML export is a table-of-contents cover, not the bill text.",
      route: (scope: Routes) => {
        scope.bill('C-8', [firstReading(6270288)], '41-2');
        scope.viewer(
          6270288,
          capturedRedirects.c8TocFirstReading,
          billTextFixture('viewer-41-2-C-8-toc.html'),
        );
      },
      input: { session: '41-2', billCode: 'C-8' },
      requests: [
        detail('C-8', '41-2'),
        viewer(6270288),
        `${ORIGIN}${capturedRedirects.c8TocFirstReading}`,
      ],
    },
    {
      name: '37-1 C-15A 2336876, a PDF-only version',
      message: 'The publication has no XML export of its text.',
      route: (scope: Routes) => {
        scope.bill('C-15A', [royalAssent(2336876)], '37-1');
        scope.viewer(
          2336876,
          capturedRedirects.c15aRoyalAssent,
          billTextFixture('viewer-37-1-C-15A-pdf-only.html'),
        );
      },
      input: { session: '37-1', billCode: 'C-15A' },
      requests: [
        detail('C-15A', '37-1'),
        viewer(2336876),
        `${ORIGIN}${capturedRedirects.c15aRoyalAssent}`,
      ],
    },
    {
      name: 'a viewer redirect to its error page',
      message: 'The official document viewer has no page for this publication.',
      route: (scope: Routes) => {
        scope.bill('C-901', [firstReading(99999999)]);
        scope.redirect(viewer(99999999), capturedRedirects.viewerError);
      },
      input: { session: '45-1', billCode: 'C-901' },
      requests: [detail('C-901'), viewer(99999999)],
    },
    {
      name: 'an XML redirect to the 404 error page',
      message: "The publication's XML text was not found.",
      route: (scope: Routes) => {
        const missing = '/Content/Bills/451/Government/S-2/S-2_9/S-2_E.xml';
        scope.bill('S-2', [firstReading(13542656)]);
        scope.viewer(13542656, capturedRedirects.s2FirstReading, pageLinking(missing));
        scope.redirect(`${ORIGIN}${missing}`, capturedRedirects.xmlError);
      },
      input: { session: '45-1', billCode: 'S-2' },
      requests: [
        detail('S-2'),
        viewer(13542656),
        `${ORIGIN}${capturedRedirects.s2FirstReading}`,
        'https://www.parl.ca/Content/Bills/451/Government/S-2/S-2_9/S-2_E.xml',
      ],
    },
  ])('fails $name as bill_text_unavailable without retry', async (scenario) => {
    scenario.route({
      bill: routeBill,
      viewer: routeViewer,
      redirect: (match, location) =>
        http.route({ match, respond: new Response(null, { status: 302, headers: { location } }) }),
    });
    const result = await call(scenario.input);
    assertError(result, 'bill_text_unavailable', JsonRpcErrorCode.NotFound, RECOVERY.unavailable);
    expect(result.structuredContent).toMatchObject({ error: { message: scenario.message } });
    expect(urls()).toEqual([picker, ...scenario.requests]);
  });

  it.each([
    ['null', null],
    ['empty', []],
  ])('fails a dossier with %s publications as bill_text_unavailable', async (_, publications) => {
    routeBill('C-901', publications);
    const result = await call({ session: '45-1', billCode: 'C-901', publicationId: 13542656 });
    assertError(
      result,
      'bill_text_unavailable',
      JsonRpcErrorCode.NotFound,
      'Call canparl_get_bill for this bill to check its stages; LEGISinfo lists no published version, as for a pro forma bill or one not yet printed.',
    );
    expect(result.structuredContent).toMatchObject({
      error: { message: 'The bill lists no published versions.' },
    });
    expect(urls()).toEqual([picker, detail('C-901')]);
  });

  it('returns the declared unknown-session recovery for an unlisted session', async () => {
    const result = await call({ session: '46-1', billCode: 'C-15' });
    assertError(
      result,
      'unknown_session',
      JsonRpcErrorCode.ValidationError,
      'Call canparl_list_reference with topic sessions and choose a listed bill session.',
    );
    expect(urls()).toEqual([picker]);
  });

  it('rejects an impossible session as unknown_session before any request', async () => {
    const result = await call({ session: '45-0', billCode: 'C-15' });
    assertError(
      result,
      'unknown_session',
      JsonRpcErrorCode.ValidationError,
      'Call canparl_list_reference with topic sessions and choose a listed bill session.',
    );
    expect(http.calls).toHaveLength(0);
  });

  it('returns the declared bill-not-found recovery for a missing dossier', async () => {
    http.route({ match: detail('C-999'), respond: Response.json([]) });
    const result = await call({ session: '45-1', billCode: 'C-999' });
    assertError(
      result,
      'bill_not_found',
      JsonRpcErrorCode.NotFound,
      'Call canparl_search_bills in the same session and copy a returned billCode.',
    );
    expect(urls()).toEqual([picker, detail('C-999')]);
  });

  it('declares no reason for a bill-code shape the schema refuses', async () => {
    expect(getBillTextTool.errors?.map(({ reason }) => reason)).not.toContain('invalid_bill_code');
    assertArgumentRejection(await call({ session: '45-1', billCode: 'K-15' }), {
      lines: ['billCode: Expected a House or Senate bill code'],
      rejected: 'K-15',
    });
    expect(http.calls).toHaveLength(0);
  });
});

/** The contains scan grows linearly in the caller's text and the body together. */
describe('sectionsContaining stays linear', { timeout: 0 }, () => {
  const sizes = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];
  interface Scan {
    query: string;
    sections: BillTextSection[];
  }
  const row = (offset: number, text: string, notes: string | null = null): BillTextSection => ({
    offset,
    label: null,
    marginalNote: notes,
    headings: [],
    text,
    explanatoryNotes: notes,
  });
  it.each([
    [
      'sections with a repeated query',
      (n: number): Scan => ({
        sections: Array.from({ length: n / 64 }, (_, offset) => row(offset, 'Criminal Code', 'x')),
        query: 'Criminal Code '.repeat(n / 14),
      }),
    ],
    [
      'a query matching a long text up to its last character',
      (n: number): Scan => ({
        sections: [row(0, 'ab'.repeat(n / 2))],
        query: `${'ab'.repeat(n / 4)}b`,
      }),
    ],
    [
      'a query line ending in a break',
      (n: number): Scan => ({
        sections: [row(0, '§1 x'.repeat(n / 2))],
        query: `${'§1 x'.repeat(n / 4)}\ny`,
      }),
    ],
    [
      'line breaks throughout a query',
      (n: number): Scan => ({
        sections: [row(0, `${'  \r\n'.repeat(n / 2)}y`)],
        query: `${'  \r\n'.repeat(n / 4)}x`,
      }),
    ],
  ])('on %s', (_shape, build) =>
    expectLinearCpu(
      ({ sections, query }: Scan) => sectionsContaining(sections, textMatcher('contains', query)),
      build,
      sizes,
    ),
  );
});

/** Route builders a table-driven case receives. */
interface Routes {
  bill(code: string, publications: unknown[] | null, session?: string): void;
  redirect(match: string, location: string): void;
  viewer(id: number, location: string, page: string, language?: string): void;
}
