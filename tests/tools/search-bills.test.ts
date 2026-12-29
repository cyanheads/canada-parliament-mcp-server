/**
 * @fileoverview Complete-session and sponsor-intersection bill tool contracts.
 * @module tests/tools/search-bills.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BILL_STATUSES, BILL_TYPES } from '@/domain/reference-catalog.js';
import { searchBillsTool } from '@/mcp-server/tools/definitions/search-bills.tool.js';
import { disposeOurCommonsService, initOurCommonsService } from '@/services/ourcommons/index.js';
import {
  assertDomainParity,
  assertError,
  assertMeasuredResponse,
  current,
  detail,
  expectExact,
  listing,
  parseMarkdown,
  rawBill,
  sessions,
  settle,
  setup,
  teardown,
  trailerFields,
} from '../fixtures/bill-tools/harness.js';
import {
  assertArgumentRejection,
  assertFilterRejection,
  type FilterRejection,
} from '../fixtures/filter-rejection.js';
import { warmBun } from '../fixtures/markdown-decode.js';
import {
  currentListUrl,
  realCrosswalkRoster,
  realCurrentList,
  routeCapturedMember,
} from '../fixtures/member-tools/crosswalk.js';
import { parliamentRosterUrl, realRoster } from '../fixtures/member-tools/harness.js';
import { collection, rawPerson, rosterUrl } from '../fixtures/vote-tools/harness.js';

const rows = [
  rawBill('S-20', { OriginatingChamberNameEn: 'Senate' }),
  rawBill('C-10'),
  rawBill('C-2'),
  rawBill('C-8', {
    LongTitleEn: 'Other subject',
    LongTitleFr: null,
    ShortTitleEn: null,
    ShortTitleFr: null,
    StatusNameEn: 'Historical synthetic stage',
    BillDocumentTypeNameEn: 'Historical synthetic type',
  }),
];
const profile = 'https://api.openparliament.ca/politicians/synthetic-member/';
const hint =
  "Retry canparl_search_bills with a value or shape the error names; canparl_list_reference topics bill_types and bill_statuses list types and statuses, and a sponsor is member.slug from canparl_get_member, a slug from an includeFormer canparl_search_members row, or a current MP's personId.";

describe('canparl_search_bills production contract', () => {
  let http: ReturnType<typeof setup>;
  beforeEach(() => {
    http = setup();
    sessions(http, ['45-1', '35-2', '44-1', '35-1', '39-2']);
  });
  afterEach(() => teardown(http));
  const feed = (data = rows) => http.route({ match: listing(), respond: Response.json(data) });
  const call = (input: Record<string, unknown> = {}) =>
    settle(runToolContract(searchBillsTool, input));
  it.each(['titleContains', 'query'])('rejects mark-only %s before I/O', async (key) => {
    const rejected = '\u0301 \u0301';
    const result = await call({ [key]: rejected });
    expect(http.calls).toHaveLength(0);
    assertFilterRejection(result, { field: 'titleContains', rejected, shape: 'searchable text' });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'empty_text_filter', retryable: false } },
    });
  });
  const sponsor = (pages: string[][], continuation = false, introduced?: string) => {
    http.route({
      match: profile,
      respond: Response.json({ url: '/politicians/synthetic-member/', name: 'Synthetic Member' }),
    });
    http.route({
      match: (request) => new URL(request.url).pathname === '/bills/',
      respond: (request) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('sponsor_politician')).toBe('/politicians/synthetic-member/');
        expect(url.searchParams.get('session')).toBe('45-1');
        expect(url.searchParams.get('limit')).toBe('100');
        const offset = Number(url.searchParams.get('offset'));
        const index = offset / 100;
        const next = index + 1 < pages.length || continuation;
        const nextUrl = new URL(url);
        nextUrl.searchParams.set('offset', String(offset + 100));
        return Response.json({
          objects: (pages[index] ?? []).map((code) => ({
            introduced,
            session: '45-1',
            number: code,
            url: `/bills/45-1/${code}/`,
          })),
          pagination: { offset, limit: 100, next_url: next ? nextUrl.href : null },
        });
      },
    });
  };
  function check(result: Awaited<ReturnType<typeof call>>) {
    expect(result.isError).not.toBe(true);
    const structured = result.structuredContent as Record<string, unknown>;
    // The body is checked separately so trailer presentation cannot hide domain rows.
    const body = result.content.find((block) => block.type === 'text');
    expect(body?.type).toBe('text');
    const markdown = result.content
      .slice(1)
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    warmBun([body!.text, markdown]);
    const parsedBody = searchBillsTool.output.parse(structured);
    assertDomainParity(parsedBody, searchBillsTool.format!(parsedBody));
    assertDomainParity(parsedBody, [body!]);
    const enrichment = searchBillsTool.enrichment;
    if (!enrichment) throw new Error('Missing declared enrichment');
    for (const [key, schema] of Object.entries(enrichment)) schema.parse(structured[key]);
    const trailer = parseMarkdown(markdown).text;
    expectExact(trailerFields(result.content.slice(1)).appliedFilters, structured.appliedFilters);
    for (const key of ['shown', 'cap', 'truncated'])
      expect(trailer).toContain(`${key}: ${String(structured[key])}`);
    expect(trailer).toContain(`totalCount: ${String(structured.totalCount)}`);
    if (structured.notice) expect(trailer).toContain(structured.notice);
    expect(structured.totalCount).toBe(parsedBody.total);
    expect(structured.shown).toBe(parsedBody.bills.length);
    expect(structured.cap).toBe(parsedBody.pagination.limit);
    expect(structured.truncated).toBe(parsedBody.pagination.hasMore);
    return structured;
  }

  it.each([
    ['45-1', 'cybersecurity', ['C-22', 'C-8', 'C-15']],
    ['45-1', '"artificial intelligence"', ['C-277', 'C-297', 'C-34', 'C-216', 'C-36', 'C-16']],
    ['44-1', '"foreign interference"', ['C-70', 'S-237', 'C-290', 'C-47', 'S-289']],
    ['35-1', 'firearms', ['C-68', 'C-293', 'C-260', 'C-118', 'C-34', 'C-7', 'C-41', 'C-37']],
    ['39-2', '"climate change"', ['C-377', 'C-468', 'C-387']],
  ] as const)('preserves LEGISinfo order for %s %s', async (session, keywords, codes) => {
    const [ParliamentNumber, SessionNumber] = session.split('-').map(Number);
    http.route({
      match: `${listing(session)}&${new URLSearchParams({ keywords })}`,
      respond: Response.json(
        codes.map((code) => rawBill(code, { ParliamentNumber, SessionNumber })),
      ),
    });
    expect(check(await call({ session, keywords: ` ${keywords} ` }))).toMatchObject({
      total: codes.length,
      bills: codes.map((billCode) => ({ billCode })),
      appliedFilters: { keywords, language: 'en' },
    });
  });
  it('keeps bilingual title matching local while selecting the keyword language', async () => {
    const keywords = 'armes à feu';
    const french =
      'https://www.parl.ca/legisinfo/fr/projets-de-loi/json?parlsession=45-1&keywords=armes+%C3%A0+feu';
    http.route(
      { match: french, respond: Response.json([rawBill('S-6'), rawBill('C-31')]) },
      { match: `${listing()}&keywords=armes+%C3%A0+feu`, respond: Response.json([]) },
    );
    expect(
      check(await call({ session: '45-1', language: ' FR ', keywords, query: 'marine' })),
    ).toMatchObject({
      bills: [{ billCode: 'S-6' }, { billCode: 'C-31' }],
      appliedFilters: { titleContains: 'marine', language: 'fr', keywords },
    });
    expect(check(await call({ session: '45-1', keywords }))).toMatchObject({
      total: 0,
      notice: expect.stringContaining('language'),
    });
  });
  it('keeps French session reads on the French route for local and indexed filters', async () => {
    const french = 'https://www.parl.ca/legisinfo/fr/projets-de-loi/json?parlsession=45-1';
    http.route({ match: french, respond: Response.json(rows) });
    sponsor([['C-8']]);
    for (const input of [
      {},
      { status: 'Historical synthetic stage' },
      { billType: 'Historical synthetic type' },
      { sponsor: 'synthetic-member' },
    ]) {
      const result = check(
        await call({ session: '45-1', language: 'fr', keywords: ' ', ...input }),
      );
      expect(result).toMatchObject({
        appliedFilters: { language: 'fr', keywords: null },
        provenance: expect.arrayContaining([expect.objectContaining({ url: french })]),
        total: Object.keys(input).length ? 1 : 4,
      });
    }
  });
  it('never takes the sponsor name from a dossier naming a different person', async () => {
    http.route(
      { match: `${listing()}&sponsor=58945`, respond: Response.json([rawBill('S-2')]) },
      {
        match: detail('S-2'),
        respond: Response.json([
          rawBill('S-2', { SponsorPersonId: 95498, SponsorPersonName: 'Marc Gold' }),
        ]),
      },
    );
    expect(check(await call({ session: '45-1', sponsorPersonId: '58945' }))).toMatchObject({
      appliedFilters: { sponsorName: null },
      notice: expect.stringContaining('name'),
    });
  });
  it('propagates cancellation while reading an optional official name', async () => {
    const caller = new AbortController();
    http.route(
      { match: `${listing()}&sponsor=95498`, respond: Response.json([rawBill('S-2')]) },
      {
        match: detail('S-2'),
        respond: (request) =>
          new Promise<Response>((_, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason), {
              once: true,
            });
          }),
      },
    );
    const outcome = runToolContract(
      searchBillsTool,
      { session: '45-1', sponsorPersonId: '95498' },
      { context: { signal: caller.signal } },
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(http.calls.at(-1)?.request.url).toBe(detail('S-2'));
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    const result = await outcome;
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(JSON.stringify(result.content)).toMatch(/cancel/i);
  });
  it.each(['titleContains', 'query'])('matches Self-Government through %s', async (key) => {
    feed([rawBill('C-11', { LongTitleEn: 'Self-Government Act' }), rawBill('C-12')]);
    expect(check(await call({ session: '45-1', [key]: 'self government' }))).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-11' }],
      appliedFilters: { titleContains: 'self government' },
    });
  });
  it('validates against the whole session even when no keyword hits remain', async () => {
    feed();
    http.route({ match: `${listing()}&keywords=the`, respond: Response.json([]) });
    expect(
      check(
        await call({
          session: '45-1',
          keywords: 'the',
          status: 'Historical synthetic stage',
          billType: 'Historical synthetic type',
        }),
      ),
    ).toMatchObject({
      total: 0,
      notice: expect.stringContaining('common words'),
    });
    assertError(
      await call({ session: '45-1', keywords: 'the', status: 'unknown' }),
      'invalid_bill_filter',
      JsonRpcErrorCode.ValidationError,
      hint,
    );
  });
  it('intersects the indexed sponsor across pages without reordering keyword results', async () => {
    feed();
    sponsor([['C-10'], ['S-20']]);
    http.route({ match: `${listing()}&keywords=marine`, respond: Response.json(rows) });
    expect(
      check(await call({ session: '45-1', keywords: 'marine', sponsor: 'synthetic-member' })),
    ).toMatchObject({
      total: 2,
      bills: [{ billCode: 'S-20' }, { billCode: 'C-10' }],
      sponsorCoverage: 'openparliament_index',
    });
  });
  it('pages official sponsor and keyword hits in cached feed order before and after exhaustion', async () => {
    http.route(
      { match: current, respond: Response.json([rawBill()]) },
      {
        match: `${listing()}&keywords=cybersecurity&sponsor=89449`,
        respond: Response.json([rawBill('C-22'), rawBill('C-8')]),
      },
      {
        match: detail('C-22'),
        respond: Response.json([
          rawBill('C-22', { SponsorPersonName: 'Gary Anandasangaree', SponsorPersonId: 89449 }),
        ]),
      },
    );
    for (const [offset, code, nextOffset] of [
      [0, 'C-22', 1],
      [1, 'C-8', null],
      [2, null, null],
    ] as const) {
      const result = check(
        await call({ keywords: 'cybersecurity', sponsorPersonId: ' 0089449 ', limit: 1, offset }),
      );
      expect(result).toMatchObject({
        total: 2,
        bills: code ? [{ billCode: code }] : [],
        pagination: { nextOffset },
        sponsorCoverage: 'official',
        appliedFilters: {
          sponsor: null,
          sponsorPersonId: '89449',
          sponsorName: 'Gary Anandasangaree',
        },
      });
      if (!code) expect(result.notice).toContain('past the matching bills');
      else expect(result).not.toHaveProperty('notice');
    }
    expect(http.calls).toHaveLength(4);
  });
  it('keeps a Senator on official results and avoids a false empty-sponsor diagnosis', async () => {
    http.route(
      {
        match: `${listing()}&sponsor=58945`,
        respond: Response.json([rawBill('S-235'), rawBill('S-221')]),
      },
      {
        match: detail('S-235'),
        respond: Response.json([
          rawBill('S-235', { SponsorPersonId: 58945, SponsorPersonName: 'Salma Ataullahjan' }),
        ]),
      },
    );
    const input = { session: '45-1', sponsorPersonId: '58945', sponsor: '  ' };
    expect(check(await call(input))).toMatchObject({
      sponsorCoverage: 'official',
      appliedFilters: { sponsorName: 'Salma Ataullahjan' },
      bills: [{ billCode: 'S-221' }, { billCode: 'S-235' }],
    });
    const empty = check(await call({ ...input, billCode: 'S-1' }));
    expect(empty.total).toBe(0);
    expect(empty.notice).not.toContain('unknown');
    expect(empty.notice).toContain('broaden or remove a filter');
    expect(empty.notice).not.toMatch(/titleContains|status|billType/);
  });
  it.each(['0', '99999999', '99999999999999999999'])(
    'retains %s as an official filter on an empty feed',
    async (sponsorPersonId) => {
      http.route({ match: `${listing()}&sponsor=${sponsorPersonId}`, respond: Response.json([]) });
      expect(check(await call({ session: '45-1', sponsorPersonId }))).toMatchObject({
        total: 0,
        sponsorCoverage: 'official',
        appliedFilters: { sponsorPersonId, sponsorName: null },
        notice: expect.stringContaining('unknown'),
      });
    },
  );
  it('rejects conflicting sponsor inputs before session resolution', async () => {
    const result = await call({ sponsorPersonId: '58945', sponsor: 'synthetic-member' });
    assertError(
      result,
      'invalid_bill_filter',
      JsonRpcErrorCode.ValidationError,
      'Use sponsorPersonId for an official ID or sponsor for a profile, but send only one.',
    );
    assertFilterRejection(result, {
      field: 'sponsorPersonId',
      rejected: '58945',
      shape: 'sponsor',
    });
    expect(http.calls).toHaveLength(0);
  });
  it.each([{ sponsorPersonId: 'S-1' }, { language: 'es' }])(
    'refuses malformed %j before I/O',
    async (input) => {
      const result = await call(input);
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_arguments' } },
      });
      expect(JSON.stringify(result.content)).toContain(Object.keys(input)[0]);
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each([400, 401, 403, 404, 422, 429, 503])(
    'preserves official results when the optional name lookup returns %i',
    async (status) => {
      http.route(
        { match: `${listing()}&sponsor=95498`, respond: Response.json([rawBill('S-2')]) },
        { match: detail('S-2'), respond: () => new Response('', { status }) },
      );
      expect(check(await call({ session: '45-1', sponsorPersonId: '95498' }))).toMatchObject({
        total: 1,
        appliedFilters: { sponsorName: null },
        notice: expect.stringContaining('name'),
      });
    },
  );
  it('resolves current from the source and sorts numbers numerically before paginating', async () => {
    http.route({ match: current, respond: Response.json([rawBill()]) });
    feed();
    const result = await call({ limit: 2 });
    check(result);
    expect(result.structuredContent).toMatchObject({
      session: '45-1',
      total: 4,
      bills: [{ billCode: 'C-2' }, { billCode: 'C-8' }],
      pagination: { offset: 0, limit: 2, nextOffset: 2, hasMore: true },
      sponsorCoverage: 'not_applied',
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      current,
      'https://www.parl.ca/legisinfo/en/bills',
      listing(),
    ]);
  });
  it.each([1500, 15000])(
    'returns every whole bill record with repeated %i-character titles in one page',
    async (size) => {
      const title = 'é'.repeat(size);
      feed(Array.from({ length: 8 }, (_, i) => rawBill(`C-${i + 1}`, { LongTitleEn: title })));
      const result = await call({ session: '45-1', limit: 10_000 });
      const data = check(result) as { bills: { billCode: string; longTitle: { en: string } }[] };
      expect(assertMeasuredResponse(result, searchBillsTool)).toBeGreaterThan(24_000);
      expect(result.structuredContent).toMatchObject({
        total: 8,
        shown: 8,
        cap: 100,
        truncated: false,
        pagination: { offset: 0, limit: 100, nextOffset: null, hasMore: false },
        notice: 'limit 10000 exceeds the per-call maximum of 100; returned up to 100.',
      });
      for (const row of data.bills) expect(row.longTitle.en).toBe(title);
      expect(data.bills.map((row) => row.billCode)).toEqual(
        Array.from({ length: 8 }, (_, i) => `C-${i + 1}`),
      );
    },
  );
  it('continues heavy records by limit alone, returning each exactly once', async () => {
    const title = 'é'.repeat(15_000);
    feed(Array.from({ length: 8 }, (_, i) => rawBill(`C-${i + 1}`, { LongTitleEn: title })));
    const ids: string[] = [];
    const sizes: number[] = [];
    let offset: number | null = 0;
    do {
      const result = await call({ session: '45-1', limit: 3, offset });
      const data = check(result) as {
        bills: { billCode: string }[];
        pagination: { nextOffset: number | null };
      };
      expect(data).not.toHaveProperty('notice');
      sizes.push(data.bills.length);
      ids.push(...data.bills.map((row) => row.billCode));
      offset = data.pagination.nextOffset;
      if (offset !== null) expect(offset).toBe(ids.length);
    } while (offset !== null);
    expect(sizes).toEqual([3, 3, 2]);
    expect(ids).toEqual(Array.from({ length: 8 }, (_, i) => `C-${i + 1}`));
  });
  it.each([
    ['House', 'C-901'],
    ['Senate', 'S-902'],
  ])('filters explicit chamber evidence for %s', async (chamber, code) => {
    feed([
      rawBill('C-901', {
        OriginatingChamberNameEn: null,
        IsHouseBill: true,
        IsSenateBill: false,
        OriginatingChamberOrganizationId: 1,
      }),
      rawBill('S-902', {
        OriginatingChamberNameEn: null,
        IsHouseBill: false,
        IsSenateBill: true,
        OriginatingChamberOrganizationId: 2,
      }),
    ]);
    const reply = await call({ session: '45-1', originatingChamber: chamber });
    check(reply);
    expect(reply.structuredContent).toMatchObject({
      total: 1,
      bills: [{ billCode: code, originatingChamber: chamber }],
    });
  });
  it('reports the latest major stage chamber from the list organization ID', async () => {
    feed([
      rawBill('C-15', {
        LatestCompletedMajorStageNameEn: 'Royal assent',
        LatestCompletedMajorStageChamberNameEn: null,
        LatestCompletedMajorStageChamberOrganizationId: 2,
      }),
      rawBill('S-3', {
        OriginatingChamberNameEn: 'Senate',
        LatestCompletedMajorStageChamberNameEn: null,
        LatestCompletedMajorStageChamberOrganizationId: 1,
      }),
    ]);
    const reply = await call({ session: '45-1' });
    check(reply);
    expect(
      (reply.structuredContent as { bills: { latestMajorStage: unknown }[] }).bills.map(
        (bill) => bill.latestMajorStage,
      ),
    ).toEqual([
      { name: 'Royal assent', chamber: 'Senate' },
      { name: 'First reading', chamber: 'House' },
    ]);
  });
  it('keeps reading fields off default bill summaries on both surfaces', async () => {
    feed([rawBill('C-38', { PassedHouseThirdReadingDateTime: '2026-10-20T20:12:03.737-04:00' })]);
    const result = await call({ session: '45-1' });
    expect(check(result)).toMatchObject({ total: 1, bills: [{ billCode: 'C-38' }] });
    expect(JSON.stringify(result)).not.toMatch(/milestones|houseThirdReading/);
  });
  it('reports list royal assent values as the UTC instants of their Ottawa clocks, each beside that clock’s day', async () => {
    feed([
      rawBill('C-15', { ReceivedRoyalAssentDateTime: '2026-03-26T06:50:00-04:00' }),
      rawBill('C-2', { ReceivedRoyalAssentDateTime: '1997-12-17T19:00:00-05:00' }),
      rawBill('C-12', { ReceivedRoyalAssentDateTime: '2026-03-26T16:00:00-04:00' }),
      rawBill('C-20', { ReceivedRoyalAssentDateTime: '2026-03-26T10:50:00' }),
      rawBill('C-21'),
    ]);
    const reply = await call({ session: '45-1' });
    check(reply);
    const bills = (reply.structuredContent as { bills: Record<string, unknown>[] }).bills;
    expect(
      bills.map(({ billCode, royalAssentDate, royalAssentOttawaDate }) => [
        billCode,
        royalAssentDate,
        royalAssentOttawaDate,
      ]),
    ).toEqual([
      // Ottawa midnight, which the list writes as the previous evening.
      ['C-2', '1997-12-18T05:00:00Z', '1997-12-18'],
      // An evening assent whose UTC instant falls on the next day.
      ['C-12', '2026-03-27T00:00:00Z', '2026-03-26'],
      ['C-15', '2026-03-26T14:50:00Z', '2026-03-26'],
      // An offset-less list clock states no zone, so it is relayed without a date.
      ['C-20', '2026-03-26T10:50:00', null],
      ['C-21', null, null],
    ]);
    const body = reply.content[0]?.type === 'text' ? reply.content[0].text : '';
    expect(body).toContain('royalAssentOttawaDate: 1997-12-18');
  });
  it('applies every filter together, aliases values, and computes totals before slicing', async () => {
    feed();
    sponsor([
      ['C-2', 'C-10'],
      ['S-20', 'C-999'],
    ]);
    const result = await call({
      session: { parliament: 45, session: 1 },
      query: '  MARINE  ',
      billCode: 'bill c10',
      originatingChamber: ' house OF commons ',
      billType: ' government   bill ',
      status: ' at second reading in the house of commons ',
      sponsor: 'https://openparliament.ca/politicians/synthetic-member/',
      limit: 1,
    });
    check(result);
    expect(result.structuredContent).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-10' }],
      pagination: { nextOffset: null, hasMore: false },
      sponsorCoverage: 'openparliament_index',
    });
    expect(http.calls.filter((c) => new URL(c.request.url).pathname === '/bills/')).toHaveLength(2);
    expect(JSON.stringify(result.structuredContent)).toContain('appliedFilters');
    expect(
      parseMarkdown(
        result.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('\n'),
      ).text,
    ).toContain('synthetic-member');
  });
  it.each([
    [{ limit: 4 }, 4, 4, false, null],
    [{ limit: 10 }, 4, 4, false, null],
    [{ limit: 2, offset: 2 }, 4, 2, false, null],
    [{ offset: 10 }, 4, 0, false, null],
    [{ titleContains: 'absent' }, 0, 0, false, null],
  ])(
    'keeps exact totals and honest continuation for %j',
    async (input, total, shown, hasMore, nextOffset) => {
      feed();
      const result = await call({ session: '045-01', ...input });
      check(result);
      expect(result.structuredContent).toMatchObject({
        total,
        pagination: { hasMore, nextOffset },
      });
      expect((result.structuredContent as { bills: unknown[] }).bills).toHaveLength(shown);
      if ('offset' in input && input.offset === 10)
        expect(JSON.stringify(result.structuredContent)).toContain('past the matching bills');
      if (total === 0)
        expect(JSON.stringify(result.structuredContent)).toContain('No bills matched');
    },
  );
  it.each(['LongTitleEn', 'LongTitleFr', 'ShortTitleEn', 'ShortTitleFr'])(
    'matches a literal Unicode title in %s',
    async (field) => {
      feed([
        rawBill('C-11', {
          LongTitleEn: null,
          LongTitleFr: null,
          ShortTitleEn: null,
          ShortTitleFr: null,
          [field]: 'Préfixe ÉCOLE [x].* suffixe',
        }),
      ]);
      const result = await call({ session: '45-1', titleContains: 'e\u0301cole [x].*' });
      check(result);
      expect(result.structuredContent).toMatchObject({ total: 1 });
    },
  );
  it('matches a title typed without its accents or with other apostrophes, returning it as published', async () => {
    const title = "Loi sur l'unit\u00e9 de l'\u00e9conomie canadienne";
    feed([
      rawBill('C-5', { ShortTitleFr: title }),
      rawBill('C-6', { ShortTitleFr: "Loi sur l'unit\u00e9 de la recherche" }),
    ]);
    const typed = 'loi sur l\u2019unite  de l\u2019economie';
    const result = await call({ session: '45-1', titleContains: typed });
    check(result);
    expect(result.structuredContent).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-5', shortTitle: { fr: title } }],
      appliedFilters: { titleContains: typed },
    });
  });
  it('treats optional blanks as unset and uses session-observed vocabulary', async () => {
    feed();
    const blanks = await call({
      session: '45-1',
      titleContains: ' ',
      billCode: '',
      originatingChamber: '\t',
      billType: '',
      status: ' ',
      sponsor: '',
      sponsorPersonId: ' ',
      keywords: ' ',
      language: '',
    });
    check(blanks);
    expect(blanks.structuredContent).toMatchObject({ total: 4 });
    const historical = await call({
      session: '45-1',
      billType: 'historical synthetic TYPE',
      status: 'Historical Synthetic Stage',
    });
    check(historical);
    expect(historical.structuredContent).toMatchObject({ total: 1, bills: [{ billCode: 'C-8' }] });
  });
  it.each([true, false])('filters by Awaiting royal assent with a match: %s', async (present) => {
    const status = 'Awaiting royal assent';
    feed(present ? [rawBill('C-7', { StatusNameEn: status })] : rows);
    const data = check(await call({ session: '45-1', status: 'awaiting royal assent' }));
    expect(data).toMatchObject({
      appliedFilters: { status },
      total: present ? 1 : 0,
      bills: present ? [{ billCode: 'C-7', status }] : [],
    });
    if (!present) expect(data.notice).toContain('No bills matched');
  });
  it('recognizes known vocabulary even when no source row currently matches', async () => {
    feed([]);
    const result = await call({ session: '45-1', billType: 'House Government Bill' });
    check(result);
    expect(result.structuredContent).toMatchObject({ total: 0, bills: [] });
  });
  it.each([
    [{ originatingChamber: 'senate' }, ['S-20']],
    [{ billCode: 'c2' }, ['C-2']],
    [{ billCode: 'C 2' }, ['C-2']],
    [{ billCode: 'bill c–10' }, ['C-10']],
    [{ titleContains: 'marine', originatingChamber: 'Senate', billCode: 'C-2' }, []],
    [{ status: 'Royal assent received' }, []],
    [{ billType: 'Private Member\u0027s Bill' }, []],
  ])('combines independent filters with AND for %j', async (input, codes) => {
    feed();
    const result = await call({ session: '45-1', ...input });
    check(result);
    expect(
      (result.structuredContent as { bills: { billCode: string }[] }).bills.map((b) => b.billCode),
    ).toEqual(codes);
    expect(result.structuredContent).toMatchObject({ total: codes.length });
  });
  const split = [
    rawBill('C-16'),
    rawBill('C-15B'),
    rawBill('C-15'),
    rawBill('S-1', { OriginatingChamberNameEn: 'Senate' }),
    rawBill('C-15A'),
    rawBill('C-2'),
  ];
  const codes = (result: Awaited<ReturnType<typeof call>>) =>
    (result.structuredContent as { bills: { billCode: string }[] }).bills.map((b) => b.billCode);
  const c38 = rawBill('C-38', {
    PassedHouseFirstReadingDateTime: '2026-09-21T11:17:05.263-04:00',
    PassedHouseSecondReadingDateTime: '2026-09-22T19:59:59-04:00',
    PassedHouseThirdReadingDateTime: '2026-10-20T20:12:03.737-04:00',
    PassedSenateFirstReadingDateTime: '2026-10-21T06:05:00-04:00',
    PassedSenateSecondReadingDateTime: '2026-10-27T06:15:00-04:00',
    PassedSenateThirdReadingDateTime: '2026-10-28T06:05:00-04:00',
    ReceivedRoyalAssentDateTime: '2026-10-29T06:00:00-04:00',
  });
  it('projects reading dates only on request across cached bill pages', async () => {
    feed([c38, rawBill('C-40')]);
    for (const [index, options] of [
      { includeMilestones: true },
      { includeMilestones: false },
      {},
      { includeMilestones: true },
    ].entries()) {
      const result = await call({ session: '45-1', limit: 1, ...options });
      const data = check(result);
      expect(data).toMatchObject({
        total: 2,
        bills: [{ billCode: 'C-38' }],
        pagination: { nextOffset: 1 },
        provenance: [{}, { url: listing(), cached: index > 0 }],
      });
      if (options.includeMilestones) {
        expect(searchBillsTool.output.parse(data).bills[0]?.milestones).toEqual({
          houseFirstReadingOttawaDate: '2026-09-21',
          houseSecondReadingOttawaDate: '2026-09-22',
          houseThirdReadingOttawaDate: '2026-10-21',
          senateFirstReadingOttawaDate: '2026-10-21',
          senateSecondReadingOttawaDate: '2026-10-27',
          senateThirdReadingOttawaDate: '2026-10-28',
        });
      } else expect(JSON.stringify(result)).not.toContain('milestones');
    }
    expect(http.calls).toHaveLength(2);
  });
  it('matches one recorded activity within both Ottawa bounds exactly once', async () => {
    feed([
      c38,
      rawBill('C-12', { ReceivedRoyalAssentDateTime: '2026-03-26T16:00:00-04:00' }),
      rawBill('C-201'),
    ]);
    for (const [day, expected] of [
      ['2026-03-26', ['C-12']],
      ['2026-03-27', []],
      ['2026-09-21', ['C-38']],
      ['2026-09-22', ['C-38']],
      ['2026-10-20', []],
      ['2026-10-21', ['C-38']],
      ['2026-10-22', []],
      ['2026-10-27', ['C-38']],
      ['2026-10-28', ['C-38']],
      ['2026-10-29', ['C-38']],
    ] as const) {
      const result = await call({ session: '45-1', activityFrom: ` ${day} `, activityTo: day });
      expect(check(result)).toMatchObject({
        total: expected.length,
        appliedFilters: { activityFrom: day, activityTo: day },
      });
      expect(codes(result)).toEqual(expected);
      expect(JSON.stringify(result)).not.toContain('milestones');
    }
    expect(http.calls).toHaveLength(2);
  });
  it('applies open bounds before the cap and preserves the filtered ordering through past-end', async () => {
    feed([
      rawBill('C-1'),
      ...Array.from({ length: 101 }, (_, index) =>
        rawBill(`C-${102 - index}`, {
          PassedSenateFirstReadingDateTime: '2026-10-20T20:00:00-04:00',
        }),
      ),
      rawBill('C-103', { PassedHouseFirstReadingDateTime: '2026-10-19T10:00:00-04:00' }),
    ]);
    const input = { session: '45-1', activityFrom: '2026-10-21', limit: 101 };
    const first = await call(input);
    expect(check(first)).toMatchObject({ total: 101, shown: 100, pagination: { nextOffset: 100 } });
    expect(codes(first)).toEqual(Array.from({ length: 100 }, (_, i) => `C-${i + 2}`));
    expect(check(await call({ ...input, offset: 100, includeMilestones: true }))).toMatchObject({
      total: 101,
      bills: [{ billCode: 'C-102', milestones: { senateFirstReadingOttawaDate: '2026-10-21' } }],
      pagination: { nextOffset: null },
    });
    expect(check(await call({ ...input, offset: 102 }))).toMatchObject({
      total: 101,
      bills: [],
      notice: expect.stringContaining('offset is past'),
    });
    expect(check(await call({ session: '45-1', activityTo: '2026-10-19' }))).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-103' }],
      appliedFilters: { activityFrom: null, activityTo: '2026-10-19' },
    });
  });
  it('preserves sponsor coverage guidance when no indexed bill has a dated activity', async () => {
    feed([c38, rawBill('C-201')]);
    sponsor([['C-201']]);
    const data = check(
      await call({ session: '45-1', sponsor: 'synthetic-member', activityFrom: '2026-01-01' }),
    );
    expect(data.total).toBe(0);
    expect(data.notice).toContain('Widen or remove activityFrom and activityTo');
    expect(data.notice).toContain('Sponsor coverage is limited');
  });
  it.each([{}, { session: '45-1' }])(
    'rejects invalid activity bounds before any request for %j',
    async (session) => {
      for (const field of ['activityFrom', 'activityTo']) {
        assertArgumentRejection(await call({ ...session, [field]: 'tomorrow' }), {
          lines: [`${field}: Expected a real calendar date written YYYY-MM-DD.`],
          rejected: 'tomorrow',
        });
      }
      for (const [input, field, shape] of [
        [{ activityFrom: '2026-02-29' }, 'activityFrom', 'YYYY-MM-DD'],
        [{ activityTo: '2026-13-01' }, 'activityTo', 'YYYY-MM-DD'],
        [
          { activityFrom: '2026-10-22', activityTo: '2026-10-21' },
          'activityFrom',
          'no later than activityTo',
        ],
      ] as const) {
        const result = await call({ ...session, ...input });
        assertError(
          result,
          'invalid_date_range',
          JsonRpcErrorCode.ValidationError,
          'Retry canparl_search_bills with real YYYY-MM-DD dates and activityFrom no later than activityTo.',
        );
        assertFilterRejection(result, { field, shape, rejected: Object.values(input)[0]! });
      }
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each([
    [{}, ['C-2', 'C-15', 'C-15A', 'C-15B', 'C-16', 'S-1'], 2],
    [{ limit: 2, offset: 2 }, ['C-15A', 'C-15B'], 4],
    [{ limit: 2, offset: 4 }, ['C-16', 'S-1'], null],
  ])(
    'orders split bills after their base number and before the next, %j',
    async (input, expected, nextOffset) => {
      feed(split);
      const result = await call({ session: '45-1', ...input });
      check(result);
      expect(codes(result)).toEqual(expected);
      expect(result.structuredContent).toMatchObject({
        total: 6,
        pagination: {
          nextOffset: 'limit' in input ? nextOffset : null,
          hasMore: 'limit' in input && nextOffset !== null,
        },
      });
    },
  );
  it.each(['c-15a', 'C 15A', 'bill c15a', 'C–15A'])(
    'filters split bill code %j exactly',
    async (billCode) => {
      feed(split);
      const result = await call({ session: '45-1', billCode });
      check(result);
      expect(codes(result)).toEqual(['C-15A']);
      expect(result.structuredContent).toMatchObject({ appliedFilters: { billCode: 'C-15A' } });
    },
  );
  it('intersects exact suffixed sponsor bill codes regardless of the unused introduction date', async () => {
    feed(split);
    sponsor([['C-15A', 'C-16']], false, '2026-10-20T00:00:00Z');
    const result = await call({ session: '45-1', sponsor: 'synthetic-member' });
    check(result);
    expect(codes(result)).toEqual(['C-15A', 'C-16']);
  });
  it('keeps each row’s session flag, including unknowns, independently of session discovery', async () => {
    http.reset();
    sessions(http, ['45-1', '44-1']);
    http.route({
      match: listing('44-1'),
      respond: Response.json([
        rawBill('C-63', { ParliamentNumber: 44, IsSessionOngoing: false }),
        rawBill('C-64', { ParliamentNumber: 44, IsSessionOngoing: null }),
        rawBill('C-65', { ParliamentNumber: 44, IsSessionOngoing: undefined }),
      ]),
    });
    const result = check(await call({ session: '44-1' }));
    expect(result.bills).toMatchObject([
      {
        billCode: 'C-63',
        sessionOngoing: false,
        status: 'At second reading in the House of Commons',
      },
      { billCode: 'C-64', sessionOngoing: null },
      { billCode: 'C-65', sessionOngoing: null },
    ]);
  });
  it('uses an explicitly selected historical session without consulting current', async () => {
    http.route({
      match: listing('35-2'),
      respond: Response.json([rawBill('S-9', { ParliamentNumber: 35, SessionNumber: 2 })]),
    });
    const result = await call({ session: '035-02' });
    check(result);
    expect(result.structuredContent).toMatchObject({
      session: '35-2',
      total: 1,
      bills: [{ session: '35-2', billCode: 'S-9' }],
    });
    expect(http.calls.map((c) => c.request.url)).not.toContain(current);
  });
  it('returns 10 rows by default and the whole explicit 25-row page', async () => {
    feed(Array.from({ length: 30 }, (_, i) => rawBill(`C-${i + 1}`)));
    const byDefault = check(await call({ session: '45-1' }));
    expect(byDefault).toMatchObject({
      totalCount: 30,
      shown: 10,
      cap: 10,
      truncated: true,
      pagination: { offset: 0, limit: 10, nextOffset: 10, hasMore: true },
    });
    expect(byDefault.notice).toBeUndefined();
    const explicit = check(await call({ session: '45-1', limit: 25 }));
    expect(explicit).toMatchObject({
      shown: 25,
      cap: 25,
      truncated: true,
      pagination: { limit: 25, nextOffset: 25, hasMore: true },
    });
    expect(explicit.notice).toBeUndefined();
  });
  it('returns the whole 100-row cap past 24000 bytes', async () => {
    feed(Array.from({ length: 100 }, (_, i) => rawBill(`C-${100 - i}`)));
    const result = await call({ session: '45-1', limit: 100 });
    const data = check(result);
    expect(result.structuredContent).toMatchObject({
      total: 100,
      shown: 100,
      cap: 100,
      truncated: false,
      pagination: { hasMore: false, nextOffset: null },
    });
    expect(data.notice).toBeUndefined();
    expect(assertMeasuredResponse(result, searchBillsTool)).toBeGreaterThan(24_000);
  });
  it.each([150, 10_000])(
    'clamps limit %i to the 100-row cap and continues from nextOffset',
    async (limit) => {
      feed(Array.from({ length: 150 }, (_, i) => rawBill(`C-${i + 1}`)));
      const notice = `limit ${limit} exceeds the per-call maximum of 100; returned up to 100.`;
      const ids: string[] = [];
      const sizes: number[] = [];
      let offset: number | null = 0;
      do {
        const result = await call({ session: '45-1', limit, offset });
        const data = check(result) as {
          bills: { billCode: string }[];
          pagination: { nextOffset: number | null };
        };
        assertMeasuredResponse(result, searchBillsTool);
        expect(result.structuredContent).toMatchObject({
          total: 150,
          cap: 100,
          notice,
          pagination: { offset, limit: 100 },
        });
        sizes.push(data.bills.length);
        ids.push(...data.bills.map((row) => row.billCode));
        offset = data.pagination.nextOffset;
        if (offset !== null) expect(offset).toBe(ids.length);
        expect(ids.length).toBeLessThanOrEqual(150);
      } while (offset !== null);
      expect(sizes).toEqual([100, 50]);
      expect(ids).toEqual(Array.from({ length: 150 }, (_, i) => `C-${i + 1}`));
    },
  );
  it('reads a billType written with a modifier letter apostrophe as the official label', async () => {
    feed([...rows, rawBill('C-201', { BillDocumentTypeNameEn: 'Private Member’s Bill' })]);
    const data = check(
      await call({
        session: '45-1',
        billType: `private member${String.fromCodePoint(0x02bc)}s bill`,
      }),
    );
    expect(data).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-201', billType: 'Private Member’s Bill' }],
      appliedFilters: { billType: 'Private Member’s Bill' },
    });
  });
  it.each([{ billType: 'not a known type' }, { status: 'imaginary stage' }])(
    'returns declared filter recovery for %j',
    async (input) => {
      feed();
      assertError(
        await call({ session: '45-1', ...input }),
        'invalid_bill_filter',
        JsonRpcErrorCode.ValidationError,
        hint,
      );
    },
  );
  it.each(['C-0', 'Q-77777'])(
    'rejects billCode %j by its advertised format before any request',
    async (billCode) => {
      feed();
      assertArgumentRejection(await call({ session: '45-1', billCode }), {
        lines: [
          'billCode: Expected a House or Senate bill code such as C-15, C-15A, or S-1001: C or S, an optional single dash or space, a number without leading zeros, then an optional suffix letter.',
        ],
        rejected: billCode,
      });
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each<[Record<string, string>, FilterRejection]>([
    [
      { billType: 'zz unknown type' },
      {
        field: 'billType',
        rejected: 'zz unknown type',
        allowed: [...BILL_TYPES, 'Government Bill', 'Historical synthetic type'],
      },
    ],
    [
      { status: 'passed' },
      {
        field: 'status',
        rejected: 'passed',
        allowed: [...BILL_STATUSES, 'Historical synthetic stage'],
      },
    ],
  ])('names the rejected field and what it accepts for %j', async (input, expected) => {
    feed();
    const result = await call({ session: '45-1', ...input });
    assertError(result, 'invalid_bill_filter', JsonRpcErrorCode.ValidationError, hint);
    assertFilterRejection(result, expected);
    expect(http.calls.some((c) => c.request.url.includes('openparliament'))).toBe(false);
  });
  const chambers = ['House', 'House of Commons', 'Senate'];
  const slugShape = 'Expected an OpenParliament politician slug';
  const inputRejections: [Record<string, string>, FilterRejection][] = [
    [
      { originatingChamber: 'Assembly' },
      { field: 'originatingChamber', rejected: 'Assembly', allowed: chambers },
    ],
    [
      { originatingChamber: 'Mars' },
      { field: 'originatingChamber', rejected: 'Mars', allowed: chambers },
    ],
    [
      { sponsor: 'Justin Trudeau' },
      { field: 'sponsor', rejected: 'Justin Trudeau', shape: slugShape },
    ],
    [{ sponsor: 'https://' }, { field: 'sponsor', rejected: 'https://', shape: slugShape }],
    [{ sponsor: 'Not A Slug!' }, { field: 'sponsor', rejected: 'Not A Slug!', shape: slugShape }],
    [
      { originatingChamber: 'Zz Assembly', billType: 'zz unknown type' },
      { field: 'originatingChamber', rejected: 'Zz Assembly', allowed: chambers },
    ],
    [
      { sponsor: 'Not A Slug!', status: 'imaginary stage' },
      { field: 'sponsor', rejected: 'Not A Slug!', shape: slugShape },
    ],
  ];
  it.each<[string, Record<string, unknown>]>([
    ['a listed session', { session: '45-1' }],
    ['an omitted session', {}],
    ['a session absent from the index', { session: '99-1' }],
  ])('rejects chamber and sponsor shapes before any request for %s', async (_case, session) => {
    http.route({ match: current, respond: Response.json([rawBill()]) });
    feed();
    for (const [input, expected] of inputRejections) {
      const result = await call({ ...session, ...input });
      assertError(result, 'invalid_bill_filter', JsonRpcErrorCode.ValidationError, hint);
      assertFilterRejection(result, expected);
    }
    expect(http.calls).toHaveLength(0);
  });
  it('returns declared unknown-session recovery without requesting its feed', async () => {
    const result = await call({ session: '46-1' });
    assertError(
      result,
      'unknown_session',
      JsonRpcErrorCode.ValidationError,
      'Call canparl_list_reference with topic sessions and choose a listed bill session.',
    );
    assertFilterRejection(result, {
      field: 'session',
      rejected: '46-1',
      allowed: ['45-1', '35-2', '44-1', '35-1', '39-2'],
      shape: 'Expected a session in the official bill session index',
    });
    expect(http.calls).toHaveLength(1);
  });
  it.each(['45-0', '9007199254740992-1'])(
    'rejects malformed session %j as unknown_session before HTTP',
    async (session) => {
      const result = await call({ session });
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
  it('verifies sponsor existence before requesting any indexed bills', async () => {
    feed();
    http.route({ match: profile, respond: new Response('', { status: 404 }) });
    assertError(
      await call({ session: '45-1', sponsor: 'synthetic-member' }),
      'sponsor_not_found',
      JsonRpcErrorCode.NotFound,
      'Pass an official MP or Senator ID as sponsorPersonId instead of sponsor. For an OpenParliament profile, call canparl_search_members with includeFormer true and a surname or full name, then pass a returned slug as sponsor.',
    );
    expect(http.calls.some((c) => new URL(c.request.url).pathname === '/bills/')).toBe(false);
  });
  it('intersects the complete sponsor index while disclosing subset coverage', async () => {
    feed();
    sponsor([['C-999'], ['C-10', 'S-20']]);
    const result = await call({
      session: '45-1',
      sponsor: '/politicians/synthetic-member/',
      limit: 1,
    });
    check(result);
    expect(result.structuredContent).toMatchObject({
      total: 2,
      bills: [{ billCode: 'C-10' }],
      pagination: { hasMore: true, nextOffset: 1 },
    });
    expect(JSON.stringify(result.structuredContent)).toContain('does not index Senators');
  });
  it('fails after ten complete 100-row sponsor pages rather than inventing a total', async () => {
    feed();
    sponsor(
      Array.from({ length: 10 }, (_, p) =>
        Array.from({ length: 100 }, (_, i) => `C-${p * 100 + i + 1}`),
      ),
      true,
    );
    assertError(
      await call({ session: '45-1', sponsor: 'synthetic-member' }),
      'sponsor_scan_incomplete',
      JsonRpcErrorCode.ServiceUnavailable,
      'Call canparl_search_bills without sponsor and inspect a specific result with canparl_get_bill.',
    );
    expect(http.calls.filter((c) => new URL(c.request.url).pathname === '/bills/')).toHaveLength(
      10,
    );
  });
  it('fails required sponsor work at its deadline instead of returning a partial total', async () => {
    feed();
    http.route({
      match: profile,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    const outcome = runToolContract(searchBillsTool, {
      session: '45-1',
      sponsor: 'synthetic-member',
    });
    await vi.advanceTimersByTimeAsync(45_001);
    const result = await outcome;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.Timeout } });
    expect(result.structuredContent).not.toHaveProperty('total');
    expect(
      result.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n'),
    ).toMatch(/deadline|tim(?:e|ed)/i);
    const count = http.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(http.calls).toHaveLength(count);
  });
  it('stops a required source fetch on caller cancellation on both error surfaces', async () => {
    const caller = new AbortController();
    http.route({
      match: listing(),
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    const outcome = runToolContract(
      searchBillsTool,
      { session: '45-1' },
      { context: { signal: caller.signal } },
    );
    await vi.advanceTimersByTimeAsync(300);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    const result = await outcome;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(
      result.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n'),
    ).toMatch(/cancel/i);
    const count = http.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(http.calls).toHaveLength(count);
  });
  it.each([
    { limit: 0 },
    { limit: 10_001 },
    { offset: -1 },
    { session: { parliament: 45, session: 0 } },
  ])('rejects invalid schema input before HTTP %j', async (input) => {
    const result = await call(input);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(http.calls).toHaveLength(0);
  });
});

describe('canparl_search_bills sponsor identity', () => {
  const api = 'https://api.openparliament.ca';
  const river = '/politicians/river-example/';
  const namePage = `${api}/politicians/?limit=4&offset=0&include=all&name=River+Example`;
  const notFound = searchBillsTool.errors!.find((error) => error.reason === 'sponsor_not_found')!;
  let http: ReturnType<typeof setup>;
  beforeEach(() => {
    http = setup();
    initOurCommonsService({ userAgent: 'synthetic-bill-contract-tests' });
    sessions(http);
    http.route({ match: listing(), respond: Response.json(rows) });
  });
  afterEach(() => {
    disposeOurCommonsService();
    teardown(http);
  });
  const roster = (...ids: number[]) =>
    http.route({
      match: rosterUrl,
      respond: new Response(
        collection(
          'ArrayOfMemberOfParliament',
          'MemberOfParliament',
          ids.map((id) => rawPerson(id)),
        ),
      ),
    });
  const politician = (path: string, extra: Record<string, unknown> = {}) =>
    http.route({
      match: `${api}${path}`,
      respond: Response.json({ url: path, name: 'River Example', ...extra }),
    });
  const candidates = (paths: string[]) =>
    http.route({
      match: namePage,
      respond: Response.json({
        objects: paths.map((url) => ({ url, name: 'River Example' })),
        pagination: { offset: 0, limit: 4, next_url: null },
      }),
    });
  const indexed = (path: string, pages: string[][]) =>
    pages.forEach((codes, index) => {
      const url = new URL('/bills/', api);
      url.searchParams.set('limit', '100');
      url.searchParams.set('offset', String(index * 100));
      url.searchParams.set('sponsor_politician', path);
      url.searchParams.set('session', '45-1');
      const next = new URL(url);
      next.searchParams.set('offset', String((index + 1) * 100));
      http.route({
        match: url.href,
        respond: Response.json({
          objects: codes.map((code) => ({
            session: '45-1',
            number: code,
            url: `/bills/45-1/${code}/`,
          })),
          pagination: {
            offset: index * 100,
            limit: 100,
            next_url: index + 1 < pages.length ? next.href : null,
          },
        }),
      });
    });
  const call = (input: Record<string, unknown>) =>
    settle(runToolContract(searchBillsTool, { session: '45-1', ...input }));
  const urls = () => http.calls.map((c) => c.request.url);
  function contract(result: Awaited<ReturnType<typeof call>>) {
    expect(result.isError).not.toBe(true);
    const structured = result.structuredContent as Record<string, unknown>;
    warmBun(result.content.filter((block) => block.type === 'text').map((block) => block.text));
    const body = searchBillsTool.output.parse(structured);
    assertDomainParity(body, searchBillsTool.format!(body));
    assertDomainParity(body, [result.content[0]!]);
    for (const [key, schema] of Object.entries(searchBillsTool.enrichment!))
      schema.parse(structured[key]);
    expectExact(trailerFields(result.content.slice(1)).appliedFilters, structured.appliedFilters);
    return structured;
  }
  const everyoneUrl = parliamentRosterUrl('*');
  /** Captured all-Parliaments roster, holding former MP 1463 Jim Abbott. */
  const everyone = () =>
    http.route({ match: everyoneUrl, respond: new Response(realRoster('all')) });

  const official = (personId: string, codes: string[]) =>
    http.route({
      match: `${listing()}&sponsor=${personId}`,
      respond: Response.json(codes.map((code) => rawBill(code))),
    });
  it('checks the session before a named lookup without downloading unfiltered bills, even when name verification fails', async () => {
    politician(river, { other_info: { parl_mp_id: ['2897'] } });
    official('2897', ['C-10', 'C-2']);
    http.route({ match: detail('C-10'), respond: new Response('', { status: 422 }) });
    expect(contract(await call({ sponsor: 'river-example' }))).toMatchObject({
      bills: [{ billCode: 'C-2' }, { billCode: 'C-10' }],
      sponsorCoverage: 'official',
      appliedFilters: { sponsorName: null, sponsorPersonId: '2897' },
      notice: expect.stringContaining('name'),
    });
    expect(urls()).toEqual([
      'https://www.parl.ca/legisinfo/en/bills',
      `${api}${river}`,
      `${listing()}&sponsor=2897`,
      detail('C-10'),
    ]);
  });
  it('distinguishes the same verified profile reached by name and by current ID', async () => {
    roster(2897);
    candidates([river]);
    politician(river, { other_info: { parl_mp_id: ['2897'] } });
    official('2897', ['C-10']);
    http.route({
      match: detail('C-10'),
      respond: Response.json([
        rawBill('C-10', { SponsorPersonId: 2897, SponsorPersonName: 'R. Example' }),
      ]),
    });
    for (const [sponsor, sponsorName] of [
      ['river-example', 'R. Example'],
      ['2897', 'River Example'],
    ]) {
      expect(contract(await call({ sponsor }))).toMatchObject({
        bills: [{ billCode: 'C-10' }],
        sponsorCoverage: 'official',
        appliedFilters: { sponsor: 'river-example', sponsorName, sponsorPersonId: '2897' },
      });
    }
    expect(urls().filter((url) => url.includes('&sponsor='))).toEqual([
      `${listing()}&sponsor=2897`,
    ]);
    expect(urls().filter((url) => url === detail('C-10'))).toHaveLength(1);
  });
  it('filters by the verified profile when sponsor is a current personId', async () => {
    roster(2897);
    candidates([river]);
    politician(river, { other_info: { parl_mp_id: ['2897'] } });
    politician('/politicians/2897/', { name: 'Unrelated Candidate' });
    official('2897', ['S-20', 'C-10']);
    const data = contract(await call({ sponsor: ' 2897 ' }));
    expect(data).toMatchObject({
      total: 2,
      bills: [{ billCode: 'C-10' }, { billCode: 'S-20' }],
      sponsorCoverage: 'official',
      appliedFilters: {
        sponsor: 'river-example',
        sponsorName: 'River Example',
        sponsorPersonId: '2897',
      },
    });
    expect(urls().filter((url) => new URL(url).origin === api || url === rosterUrl)).toEqual([
      rosterUrl,
      namePage,
      `${api}${river}`,
    ]);
    expect(urls()).toContain(`${listing()}&sponsor=2897`);
  });
  it('resolves Judy Sgro through the surname fallback for sponsor personId 1787', async () => {
    const judy = '/politicians/judy-sgro/';
    http.route({
      match: rosterUrl,
      respond: new Response(
        collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [
          rawPerson(1787, { PersonOfficialFirstName: 'Judy A.', PersonOfficialLastName: 'Sgro' }),
        ]),
      ),
    });
    const exact = `${api}/politicians/?limit=4&offset=0&include=all&name=Judy+A.+Sgro`;
    const surname = `${api}/politicians/?limit=4&offset=0&include=all&family_name=Sgro`;
    http.route(
      {
        match: exact,
        respond: Response.json({
          objects: [],
          pagination: { offset: 0, limit: 4, next_url: null },
        }),
      },
      {
        match: surname,
        respond: Response.json({
          objects: [{ url: judy, name: 'Judy Sgro' }],
          pagination: { offset: 0, limit: 4, next_url: null },
        }),
      },
    );
    politician(judy, {
      name: 'Judy Sgro',
      other_info: { parl_mp_id: ['1787'], alternate_name: ['judy a. sgro'] },
    });
    official('1787', ['C-10']);
    expect(contract(await call({ sponsor: '1787' }))).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-10' }],
      appliedFilters: { sponsor: 'judy-sgro', sponsorName: 'Judy A. Sgro' },
    });
    expect(urls().filter((url) => new URL(url).origin === api || url === rosterUrl)).toEqual([
      rosterUrl,
      exact,
      surname,
      `${api}${judy}`,
    ]);
    expect(urls()).toContain(`${listing()}&sponsor=1787`);
  });
  it.each(['/politicians/2897/', 'https://openparliament.ca/politicians/2897/'])(
    'reads sponsor %j, holding a current personId, through the verified crosswalk',
    async (sponsor) => {
      roster(2897);
      candidates([river]);
      politician(river, { other_info: { parl_mp_id: ['2897'] } });
      official('2897', ['C-10']);
      expect(contract(await call({ sponsor }))).toMatchObject({
        total: 1,
        appliedFilters: { sponsor: 'river-example', sponsorName: 'River Example' },
      });
      expect(urls().filter((url) => new URL(url).origin === api || url === rosterUrl)).toEqual([
        rosterUrl,
        namePage,
        `${api}${river}`,
      ]);
      expect(urls()).toContain(`${listing()}&sponsor=2897`);
    },
  );
  it('describes how sponsor reads a current personId', () => {
    expect(searchBillsTool.input.shape.sponsor.description).toBe(
      "MP OpenParliament slug, /politicians/ path or HTTPS profile URL, or a current MP's official personId. Digits in any form resolve as a current personId first, otherwise as an indexed OpenParliament ID with a notice for former-MP collisions. Current personIds and named profiles with one official ID use LEGISinfo. For a Senator or former MP's official ID, use sponsorPersonId instead.",
    );
  });
  it('fails with the source failure, not sponsor_not_found, when the current-list read is unavailable', async () => {
    roster(2897);
    candidates([]);
    const surnamePage = `${api}/politicians/?limit=4&offset=0&include=all&family_name=Example`;
    http.route(
      {
        match: surnamePage,
        respond: Response.json({
          objects: [],
          pagination: { offset: 0, limit: 4, next_url: null },
        }),
      },
      { match: currentListUrl, respond: () => new Response('', { status: 503 }) },
    );
    const pending = runToolContract(searchBillsTool, { session: '45-1', sponsor: '2897' });
    await vi.advanceTimersByTimeAsync(44_000);
    const result = await pending;
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: Record<string, unknown> };
    };
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { status: 503, retryAttempts: 3 },
    });
    expect(error.data.reason).toBeUndefined();
    expect(error.data.retryable).not.toBe(false);
    expect(JSON.stringify(result.content)).not.toContain('not retryable');
    expect(urls().filter((url) => new URL(url).origin === api)).toEqual([
      namePage,
      surnamePage,
      currentListUrl,
      currentListUrl,
      currentListUrl,
    ]);
  });
  it.each([
    ['no candidate', [] as string[]],
    ['an unverified candidate', [river]],
  ])(
    'fails sponsor_not_found for a current personId with %s, before any bill index request',
    async (_case, paths) => {
      roster(2897);
      candidates(paths);
      const surnamePage = `${api}/politicians/?limit=4&offset=0&include=all&family_name=Example`;
      if (!paths.length)
        http.route({
          match: surnamePage,
          respond: Response.json({
            objects: [],
            pagination: { offset: 0, limit: 4, next_url: null },
          }),
        });
      politician(river, { other_info: { parl_mp_id: ['1'] } });
      // The captured current list holds no row for the synthetic riding.
      http.route({ match: currentListUrl, respond: () => Response.json(realCurrentList()) });
      assertError(
        await call({ sponsor: '2897' }),
        'sponsor_not_found',
        JsonRpcErrorCode.NotFound,
        notFound.recovery,
      );
      expect(urls().filter((url) => new URL(url).origin === api)).toEqual([
        namePage,
        ...(!paths.length ? [surnamePage] : []),
        ...paths.map((path) => `${api}${path}`),
        currentListUrl,
      ]);
    },
  );
  it('filters by the captured Amanpreet Gill, verified through his riding on the current list', async () => {
    http.route({ match: rosterUrl, respond: () => new Response(realCrosswalkRoster()) });
    http.route({ match: currentListUrl, respond: () => Response.json(realCurrentList()) });
    const sequence = routeCapturedMember(http, '123418');
    official('123418', ['C-10']);
    expect(contract(await call({ sponsor: '123418' }))).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-10' }],
      appliedFilters: { sponsor: 'amanpreet-gill', sponsorName: 'Amanpreet Gill' },
    });
    expect(urls().filter((url) => new URL(url).origin === api || url === rosterUrl)).toEqual([
      rosterUrl,
      ...sequence,
    ]);
    expect(urls()).toContain(`${listing()}&sponsor=123418`);
  });
  it('filters by a sponsor profile whose links are relative or protocol-relative', async () => {
    politician(river, {
      links: [{ url: '/members/relative-link/' }, { url: '//example-mp.test/home' }],
    });
    indexed(river, [['C-2']]);
    const data = contract(await call({ sponsor: 'river-example' }));
    expect(data).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-2' }],
      appliedFilters: { sponsor: 'river-example', sponsorName: 'River Example' },
    });
  });
  it('keeps a numeric sponsor absent from the roster as an OpenParliament ID, read after the roster', async () => {
    roster(1);
    everyone();
    politician('/politicians/5724/', { name: 'Numeric Example' });
    indexed('/politicians/5724/', [['C-2']]);
    const data = contract(await call({ sponsor: 'https://openparliament.ca/politicians/5724/' }));
    expect(data).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-2' }],
      appliedFilters: { sponsor: '5724', sponsorName: 'Numeric Example' },
    });
    expect(
      urls()
        .filter((url) => new URL(url).origin === api || url === rosterUrl)
        .slice(0, 2),
    ).toEqual([rosterUrl, `${api}/politicians/5724/`]);
    expect(data.notice).not.toContain('former MP');
  });
  it('keeps a numeric slug on the index even when the profile supplies one official ID', async () => {
    roster(1);
    http.route({
      match: everyoneUrl,
      respond: new Response(
        collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [
          rawPerson(184, {
            PersonOfficialFirstName: 'Gilbert',
            PersonOfficialLastName: 'Normand',
            ToDateTime: '2004-05-23',
          }),
        ]),
      ),
    });
    politician('/politicians/184/', {
      name: 'Diane Marleau',
      other_info: { parl_mp_id: ['1013'] },
    });
    indexed('/politicians/184/', [['C-10']]);
    const data = contract(await call({ sponsor: '184' }));
    expect(data).toMatchObject({
      bills: [{ billCode: 'C-10' }],
      sponsorCoverage: 'openparliament_index',
      appliedFilters: { sponsor: '184', sponsorName: 'Diane Marleau' },
    });
    expect(data.notice).toContain('Gilbert Normand');
  });
  it('keeps a named profile with ambiguous official IDs on the index', async () => {
    politician(river, { other_info: { parl_mp_id: ['2897', '1013'] } });
    indexed(river, [['C-10']]);
    expect(contract(await call({ sponsor: 'river-example' }))).toMatchObject({
      bills: [{ billCode: 'C-10' }],
      sponsorCoverage: 'openparliament_index',
    });
  });
  it('fails sponsor_not_found when a numeric sponsor answers with another canonical profile', async () => {
    roster(1);
    everyone();
    politician('/politicians/413/', { url: river });
    assertError(
      await call({ sponsor: '413' }),
      'sponsor_not_found',
      JsonRpcErrorCode.NotFound,
      notFound.recovery,
    );
    expect(urls().some((url) => new URL(url).pathname === '/bills/')).toBe(false);
  });
  it.each<[Record<string, number>, string]>([
    [{}, ''],
    [{ limit: 150 }, 'limit 150 exceeds the per-call maximum of 100; returned up to 100. '],
  ])(
    'names the former MP whose personId a numeric sponsor URL also is, before the other notices, with %j',
    async (input, clamp) => {
      roster(1);
      everyone();
      // OpenParliament answers /politicians/1463/ with an unrelated, membership-less profile.
      politician('/politicians/1463/', { name: 'Wendy Walker' });
      indexed('/politicians/1463/', [[]]);
      const result = await call({
        sponsor: 'https://openparliament.ca/politicians/1463/',
        ...input,
      });
      const data = contract(result);
      expect(data).toMatchObject({
        total: 0,
        appliedFilters: { sponsor: '1463', sponsorName: 'Wendy Walker' },
        provenance: expect.arrayContaining([expect.objectContaining({ url: everyoneUrl })]),
      });
      expect(data.notice).toBe(
        `1463 was read as OpenParliament's Wendy Walker; it is also the official personId of former MP Jim Abbott. For that member, pass 1463 as sponsorPersonId instead of sponsor. ${clamp}No bills matched the applied filters. Try a different session, or broaden or remove a filter and retry canparl_search_bills. Sponsor coverage is limited to OpenParliament's index, which may lag and does not index Senators as politicians. For an official ID use sponsorPersonId instead of sponsor.`,
      );
      expectExact(trailerFields(result.content.slice(1)).notice, data.notice);
    },
  );
  it('routes a numeric sponsor holding no profile but a former personId to sponsorPersonId', async () => {
    roster(1);
    everyone();
    http.route({
      match: `${api}/politicians/1463/`,
      respond: new Response('', { status: 404 }),
    });
    assertError(
      await call({ sponsor: '1463' }),
      'sponsor_not_found',
      JsonRpcErrorCode.NotFound,
      "The sponsor value matches no OpenParliament profile, but its digits are a former MP's official personId. Pass those digits as sponsorPersonId instead of sponsor.",
    );
    expect(
      urls().filter((url) => new URL(url).origin === api || url.startsWith(rosterUrl)),
    ).toEqual([rosterUrl, `${api}/politicians/1463/`, everyoneUrl]);
  });
  it('names a slug sponsor without reading the roster, and echoes null without a sponsor', async () => {
    politician(river);
    indexed(river, [['C-8']]);
    expect(contract(await call({ sponsor: 'river-example' }))).toMatchObject({
      appliedFilters: { sponsor: 'river-example', sponsorName: 'River Example' },
    });
    expect(contract(await call({}))).toMatchObject({
      appliedFilters: { sponsor: null, sponsorName: null },
    });
    expect(urls()).not.toContain(rosterUrl);
  });
  it('reuses the cached roster on a later digit-only sponsor call', async () => {
    roster(1);
    everyone();
    politician('/politicians/5724/', { name: 'Numeric Example' });
    indexed('/politicians/5724/', [['C-2']]);
    contract(await call({ sponsor: '5724' }));
    const second = contract(await call({ sponsor: '5724' }));
    expect(urls().filter((url) => url === rosterUrl)).toHaveLength(1);
    expect(second.provenance).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: rosterUrl, cached: true })]),
    );
    expect(urls().filter((url) => url === everyoneUrl)).toHaveLength(1);
    expect(second.provenance).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: everyoneUrl, cached: true })]),
    );
  });
  it('uses 4 OpenParliament operations followed by the official feed for a current personId sponsor', async () => {
    roster(2897);
    const paths = [0, 1, 2].map((i) => `/politicians/candidate-${i}/`);
    candidates(paths);
    for (const [i, path] of paths.entries())
      politician(path, { other_info: { parl_mp_id: [i === 2 ? '2897' : '99'] } });
    official('2897', ['C-10']);
    const pending = runToolContract(searchBillsTool, { session: '45-1', sponsor: '2897' });
    await vi.advanceTimersByTimeAsync(44_000);
    const data = contract(await pending);
    expect(data).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-10' }],
      appliedFilters: { sponsor: 'candidate-2', sponsorName: 'River Example' },
    });
    expect(urls().filter((url) => new URL(url).origin === api)).toHaveLength(4);
    expect(urls().at(-1)).toBe(`${listing()}&sponsor=2897`);
  });
  it('uses 10 OpenParliament operations followed by the official feed for a sponsor verified on the current list', async () => {
    http.route({
      match: rosterUrl,
      respond: new Response(
        collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [
          rawPerson(2897, { PersonOfficialLastName: 'Éxample' }),
        ]),
      ),
    });
    const tier = (filter: Record<string, string>, rows: string[]) => {
      const url = new URL('/politicians/', api);
      for (const [key, value] of Object.entries({
        limit: '4',
        offset: '0',
        include: 'all',
        ...filter,
      }))
        url.searchParams.set(key, value);
      http.route({
        match: url.href,
        respond: Response.json({
          objects: rows.map((path) => ({ url: path, name: 'River Example' })),
          pagination: { offset: 0, limit: 4, next_url: null },
        }),
      });
    };
    const paths = [0, 1, 2, 3, 4, 5].map((i) => `/politicians/candidate-${i}/`);
    // One exact-name page, two surname pages, three name candidates that fail verification.
    tier({ name: 'River Éxample' }, []);
    tier({ family_name: 'Éxample' }, paths.slice(0, 2));
    tier({ family_name: 'Example' }, paths.slice(2, 3));
    // The current list, three riding rows, and the last of their profiles verifies.
    http.route({
      match: currentListUrl,
      respond: () =>
        Response.json({
          objects: paths.slice(3).map((url) => ({
            url,
            name: 'Listed Name',
            current_riding: { name: { en: 'Synthetic [riding]' }, province: 'ON' },
          })),
          pagination: { offset: 0, limit: 500, next_url: null },
        }),
    });
    for (const [i, path] of paths.entries())
      politician(path, { other_info: { parl_mp_id: [i === 5 ? '2897' : '99'] } });
    official('2897', ['C-10']);
    const pending = runToolContract(searchBillsTool, { session: '45-1', sponsor: '2897' });
    await vi.advanceTimersByTimeAsync(44_000);
    const data = contract(await pending);
    expect(data).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-10' }],
      appliedFilters: { sponsor: 'candidate-5', sponsorName: 'River Éxample' },
    });
    expect(urls().filter((url) => new URL(url).origin === api)).toHaveLength(10);
    expect(urls().at(-1)).toBe(`${listing()}&sponsor=2897`);
  });
});
