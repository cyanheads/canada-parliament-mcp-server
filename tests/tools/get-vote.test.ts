/** @fileoverview Joined division and full-ballot aggregation contracts. @module tests/tools/get-vote.test */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PROVINCES } from '@/domain/normalization.js';
import { PARTIES } from '@/domain/reference-catalog.js';
import { getVoteTool } from '@/mcp-server/tools/definitions/get-vote.tool.js';
import { wireBytes } from '../fixtures/bill-tools/harness.js';
import {
  assertArgumentRejection,
  assertFilterRejection,
  type FilterRejection,
} from '../fixtures/filter-rejection.js';
import { parliamentRosterUrl, rosterPicker } from '../fixtures/member-tools/harness.js';
import {
  ballotParity,
  ballots,
  collection,
  current,
  detailUrl,
  failure,
  rawBill,
  rawPerson,
  rawVote,
  realParticipants,
  realVotes44,
  rosterUrl,
  settle,
  setup,
  teardown,
  votes,
  votesUrl,
} from '../fixtures/vote-tools/harness.js';

const NONVOTERS =
  'Nonvoters are not listed by default. Use ballot "Didn\'t vote" for roster members without a recorded ballot. Paired members are recorded participants.';

function roster(http: ReturnType<typeof setup>, rows: Record<string, unknown>[], parliament = 45) {
  http.route(
    {
      match: rosterPicker,
      respond: new Response(`<a data-input="p" data-value="${parliament}"></a>`),
    },
    {
      match: parliamentRosterUrl(parliament),
      respond: () =>
        new Response(collection('ArrayOfMemberOfParliament', 'MemberOfParliament', rows)),
    },
  );
}

describe('canparl_get_vote production contract', () => {
  let http: ReturnType<typeof setup>;
  beforeEach(() => {
    http = setup();
  });
  afterEach(() => teardown(http));
  const call = (input: Record<string, unknown> = {}) =>
    settle(runToolContract(getVoteTool, { number: 901, session: '45-1', ...input }));
  const ids = (data: Record<string, unknown>) =>
    (data.ballots as { personId: string }[]).map((row) => row.personId);
  /** Follow nextOffset with identical filters until the last page, checking each continuation. */
  async function walk(input: Record<string, unknown>) {
    const pages: Record<string, unknown>[] = [];
    let offset = 0;
    for (;;) {
      const data = ballotParity(await call({ ...input, offset }), getVoteTool);
      pages.push(data);
      const next = (data.pagination as { nextOffset: number | null }).nextOffset;
      if (next === null) return pages;
      expect(next).toBe(offset + ids(data).length);
      offset = next;
    }
  }
  const people = [
    rawPerson(4, { CaucusShortName: 'Historical caucus', VoteValueName: 'Paired' }),
    rawPerson(3, {
      CaucusShortName: null,
      VoteValueName: 'Nay',
      ConstituencyName: null,
      ConstituencyProvinceTerritoryName: null,
    }),
    rawPerson(2, {
      CaucusShortName: 'Bloc Québécois',
      PersonOfficialLastName: 'Zulu',
      ConstituencyProvinceTerritoryName: 'Quebec',
    }),
    rawPerson(1, {
      CaucusShortName: 'Bloc Québécois',
      PersonOfficialLastName: 'Alpha',
      ConstituencyProvinceTerritoryName: 'Quebec',
    }),
  ];
  function feed() {
    votes(http);
    ballots(http, people);
  }
  const missing = { ballot: "Didn't vote" };
  const seat = (id: number, extra: Record<string, unknown> = {}) =>
    rawPerson(id, { FromDateTime: '2025-04-28T00:00:00', ToDateTime: null, ...extra });
  function seatFeed() {
    feed();
    roster(http, [
      seat(1),
      seat(4),
      seat(5, { ToDateTime: '2026-10-19T23:58:59' }),
      seat(6, { ToDateTime: '2026-10-19T23:59:00' }),
      seat(7, { FromDateTime: '2026-10-19T23:59:00' }),
      seat(8, { FromDateTime: '2026-10-19T23:59:01' }),
      seat(9, { CaucusShortName: 'Earlier party' }),
    ]);
  }
  it('pages only roster members without a participant row at the Ottawa division timestamp', async () => {
    seatFeed();
    const baseline = ballotParity(await call(), getVoteTool);
    expect(http.calls.map((c) => c.request.url)).not.toContain(rosterPicker);
    const pages = await walk({ ballot: 'didn’t  VOTE', limit: 1 });
    expect(pages.flatMap(ids)).toEqual(['9', '6', '7']);
    for (const page of pages) {
      for (const key of ['division', 'tally', 'byParty', 'ballotsTotal', 'tallyMatchesBallots'])
        expect(page[key]).toStrictEqual(baseline[key]);
      expect(page).toMatchObject({
        ballots: [{ ballot: "Didn't vote", paired: null }],
        appliedFilters: missing,
        totalCount: 3,
        ballotsMatched: 3,
        shown: 1,
        notice: expect.stringContaining('Speaker'),
        provenance: expect.arrayContaining([
          expect.objectContaining({ url: rosterPicker }),
          expect.objectContaining({ url: parliamentRosterUrl(45), cached: page !== pages[0] }),
        ]),
      });
    }
  });
  it('intersects roster filters before pagination and distinguishes a past-end page', async () => {
    seatFeed();
    const input = { ...missing, party: 'Earlier party', province: 'on', personId: '9' };
    expect(ids(ballotParity(await call(input), getVoteTool))).toEqual(['9']);
    for (const filters of [{ province: 'SK' }, { party: 'Liberal' }, { personId: '1' }])
      expect(ballotParity(await call({ ...input, ...filters }), getVoteTool)).toMatchObject({
        ballots: [],
        ballotsMatched: 0,
        notice: expect.stringContaining('No roster members matched'),
      });
    expect(
      ballotParity(await call({ ...missing, offset: 3, limit: 401 }), getVoteTool),
    ).toMatchObject({
      ballots: [],
      ballotsMatched: 3,
      cap: 400,
      notice: expect.stringContaining('offset 0'),
    });
  });
  it.each([
    [null, '2025-01-01T00:00:00', null],
    ['2026-10-19T23:59:00', null, null],
    ['2026-10-19T23:59:00', '2025-01-01T00:00:00', undefined],
    ['2026-10-19T23:59:00', '2025-02-29T00:00:00', null],
    ['2026-10-19T23:59:00', '2025-01-01T00:00:00', '2026-10-19T25:00:00'],
    ['2026-10-19T23:59:00', '2025-01-01T00:00:00', '2024-01-01T00:00:00'],
  ])('reports unusable timestamps %j / %j / %j', async (time, from, to) => {
    votes(http, [rawVote(901, { DecisionEventDateTime: time })]);
    ballots(http);
    roster(http, [seat(5, { FromDateTime: from, ToDateTime: to })]);
    failure(
      await call(missing),
      getVoteTool.errors!.find((e) => e.reason === 'membership_time_unavailable')!,
    );
    expect(ids(ballotParity(await call(), getVoteTool))).toEqual(['1']);
  });
  it('accepts blank and nil ends and needs no dates to exclude recorded participants', async () => {
    feed();
    roster(http, [rawPerson(1), seat(5, { ToDateTime: '' }), seat(6)]);
    expect(ids(ballotParity(await call(missing), getVoteTool))).toEqual(['5', '6']);
  });
  it.each([rosterPicker, parliamentRosterUrl(45)])(
    'identifies a missing roster source %s separately from the division',
    async (url) => {
      feed();
      if (url !== rosterPicker)
        http.route({
          match: rosterPicker,
          respond: new Response('<a data-input="p" data-value="45"></a>'),
        });
      http.route({ match: url, respond: new Response('', { status: 404 }) });
      const result = await call(missing);
      failure(result, getVoteTool.errors!.find((e) => e.reason === 'roster_unavailable')!);
      expect(result.structuredContent).toMatchObject({
        error: { data: { retryable: true, status: 404 } },
      });
      expect(ballotParity(await call(), getVoteTool).ballotsTotal).toBe(4);
    },
  );
  it.each([45, 44])('reports empty or unsupported Parliament rosters (%i)', async (offered) => {
    feed();
    roster(http, [], offered);
    const reason = offered === 45 ? 'roster_unavailable' : 'unsupported_roster';
    failure(await call(missing), getVoteTool.errors!.find((e) => e.reason === reason)!);
  });
  it('propagates cancellation during a roster lookup', async () => {
    feed();
    const controller = new AbortController();
    http.route({
      match: rosterPicker,
      respond: () => {
        controller.abort();
        return new Response('');
      },
    });
    const result = await settle(
      runToolContract(
        getVoteTool,
        { number: 901, session: '45-1', ...missing },
        {
          context: { signal: controller.signal },
        },
      ),
    );
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(http.calls.at(-1)?.request.url).toBe(rosterPicker);
  });
  it('joins all official metadata and preserves full tallies independently of intersection and page', async () => {
    feed();
    const result = await call({ party: 'Bloc', province: 'qc', limit: 1, offset: 1 });
    const data = ballotParity(result, getVoteTool);
    expect(data).toMatchObject({
      division: { session: '45-1', number: 901, billCode: 'S-321', yeas: 2, nays: 1, paired: 1 },
      tally: { yea: 2, nay: 1, paired: 1 },
      ballotsTotal: 4,
      ballotsMatched: 2,
      ballots: [
        {
          personId: '2',
          name: 'River Zulu',
          party: 'Bloc Québécois',
          province: 'Quebec',
          ballot: 'Yea',
        },
      ],
      byParty: [
        { party: null, yea: 0, nay: 1, paired: 0, total: 1 },
        { party: 'Bloc Québécois', yea: 2, nay: 0, paired: 0, total: 2 },
        { party: 'Historical caucus', yea: 0, nay: 0, paired: 1, total: 1 },
      ],
      tallyMatchesBallots: true,
      appliedFilters: {
        session: '45-1',
        number: 901,
        party: 'Bloc Québécois',
        province: 'Quebec',
        ballot: null,
        personId: null,
      },
      shown: 1,
      cap: 1,
      totalCount: 2,
      truncated: false,
    });
  });
  it.each([
    [{ limit: 4 }, ['3', '1', '2', '4']],
    [{ limit: 2 }, ['3', '1']],
    [{ offset: 4 }, []],
    [{ offset: 10 }, []],
    [{ party: 'Historical CAUCUS' }, ['4']],
    [{ party: 'Independent' }, []],
    [{ party: 'Green' }, []],
    [{ party: 'Bloc', province: 'ON' }, []],
    [{ party: '', province: ' ' }, ['3', '1', '2', '4']],
  ])('sorts and bounds complete ballots for %j', async (input, ids) => {
    feed();
    const result = await call(input);
    const data = ballotParity(result, getVoteTool);
    expect((data.ballots as { personId: string }[]).map((row) => row.personId)).toEqual(ids);
    expect(data.ballotsTotal).toBe(4);
    expect(data.notice).toContain('Nonvoters are not listed');
    if ('offset' in input) expect(data.notice).toContain('offset 0');
    if (!ids.length && !('offset' in input))
      expect(data).toMatchObject({
        ballotsMatched: 0,
        notice: expect.stringContaining('No recorded ballots matched'),
      });
  });
  it.each<[Record<string, unknown>, string[], string]>([
    [{ ballot: 'nay' }, ['3'], 'Nay'],
    [{ ballot: 'Paired' }, ['4'], 'Paired'],
    [{ ballot: 'No' }, ['3'], 'Nay'],
    [{ ballot: ' YES ' }, ['1', '2'], 'Yea'],
    [{ ballot: 'yea', party: 'Bloc', province: 'QC' }, ['1', '2'], 'Yea'],
    [{ ballot: 'Yea', province: 'ON' }, [], 'Yea'],
  ])(
    'filters the ballot page by recorded ballot %j without touching division totals',
    async (input, expected, canonical) => {
      feed();
      const all = ballotParity(await call(), getVoteTool);
      const data = ballotParity(await call(input), getVoteTool);
      expect(ids(data)).toEqual(expected);
      expect(ids(data)).toEqual(ids(all).filter((id) => expected.includes(id)));
      for (const key of ['division', 'tally', 'byParty', 'ballotsTotal', 'tallyMatchesBallots'])
        expect(data[key]).toStrictEqual(all[key]);
      expect(data).toMatchObject({
        ballotsMatched: expected.length,
        totalCount: expected.length,
        appliedFilters: { ballot: canonical, personId: null },
      });
      expect((data.ballots as { ballot: string }[]).every((row) => row.ballot === canonical)).toBe(
        true,
      );
    },
  );
  it.each<[string | undefined, string[]]>([
    [undefined, ['1', '2', '3', '4']],
    ['Paired', ['1', '3']],
    ['Yea', ['1']],
    ['Nay', ['2', '4']],
  ])(
    'carries the House paired flag on each ballot and matches ballot %s by it',
    async (ballot, expected) => {
      votes(http, [
        rawVote(901, {
          DecisionDivisionNumberOfYeas: 1,
          DecisionDivisionNumberOfNays: 2,
          DecisionDivisionNumberOfPaired: 2,
        }),
      ]);
      ballots(http, [
        rawPerson(1, { IsVoteYea: 'true', IsVoteNay: 'false', IsVotePaired: 'true' }),
        rawPerson(2, { VoteValueName: 'Nay', IsVotePaired: 'false' }),
        rawPerson(3, { VoteValueName: 'Paired' }),
        rawPerson(4, { VoteValueName: 'Nay' }),
      ]);
      const data = ballotParity(await call({ ballot }), getVoteTool);
      const rows = {
        '1': ['Yea', true],
        '2': ['Nay', false],
        '3': ['Paired', true],
        '4': ['Nay', null],
      };
      expect(
        (data.ballots as { personId: string; ballot: string; paired: unknown }[]).map((row) => [
          row.personId,
          row.ballot,
          row.paired,
        ]),
      ).toEqual(expected.map((id) => [id, ...rows[id as keyof typeof rows]]));
      expect(data).toMatchObject({
        tally: { yea: 1, nay: 2, paired: 2 },
        byParty: [{ party: 'Liberal', yea: 1, nay: 2, paired: 2, total: 4 }],
        ballotsTotal: 4,
        ballotsMatched: expected.length,
        tallyMatchesBallots: true,
        appliedFilters: { ballot: ballot ?? null },
        notice: NONVOTERS,
      });
    },
  );
  it.each([
    [{ personId: '2' }, ['2']],
    [{ personId: ' 3 ', ballot: 'No' }, ['3']],
    [{ personId: '2', ballot: 'Nay' }, []],
    [{ personId: '1', party: 'Bloc' }, ['1']],
  ])('filters the ballot page by recorded participant %j', async (input, expected) => {
    feed();
    const all = ballotParity(await call(), getVoteTool);
    const data = ballotParity(await call(input), getVoteTool);
    expect(ids(data)).toEqual(expected);
    for (const key of ['tally', 'byParty', 'ballotsTotal', 'tallyMatchesBallots'])
      expect(data[key]).toStrictEqual(all[key]);
    expect(data).toMatchObject({
      ballotsMatched: expected.length,
      appliedFilters: { personId: String(input.personId).trim() },
    });
  });
  it('returns an empty page with the nonvoter notice for a personId with no recorded ballot', async () => {
    feed();
    const data = ballotParity(await call({ personId: '999' }), getVoteTool);
    expect(data).toMatchObject({
      ballots: [],
      ballotsMatched: 0,
      totalCount: 0,
      ballotsTotal: 4,
      tally: { yea: 2, nay: 1, paired: 1 },
      tallyMatchesBallots: true,
      appliedFilters: { personId: '999', ballot: null, party: null, province: null },
      pagination: { offset: 0, nextOffset: null, hasMore: false },
      notice: `${NONVOTERS} No recorded ballots matched ballot/personId/party/province; remove those filters and retry canparl_get_vote.`,
    });
  });
  it.each<[string, Record<string, unknown>, string]>([
    [
      'zero matches past offset 0',
      { personId: '999', offset: 5 },
      `${NONVOTERS} No recorded ballots matched ballot/personId/party/province; remove those filters and retry canparl_get_vote.`,
    ],
    [
      'a past-end offset over matching ballots',
      { offset: 10 },
      `${NONVOTERS} Retry canparl_get_vote with offset 0 and the same filters.`,
    ],
  ])('gives one coherent empty-page notice for %s', async (_, input, notice) => {
    feed();
    const data = ballotParity(await call(input), getVoteTool);
    expect(data).toMatchObject({ ballots: [], notice });
  });
  it('matches a participant who is absent from the current roster without reading the roster', async () => {
    feed();
    http.route({ match: rosterUrl, respond: new Response('<ArrayOfMember/>') });
    const data = ballotParity(await call({ personId: '4' }), getVoteTool);
    expect(ids(data)).toEqual(['4']);
    expect(http.calls.map((entry) => entry.request.url)).not.toContain(rosterUrl);
  });
  it.each([
    [null, null],
    [0, false],
  ])('preserves absent or mismatching official counts %s', async (yeas, matches) => {
    votes(http, [rawVote(901, { DecisionDivisionNumberOfYeas: yeas })]);
    ballots(http, people);
    const result = await call();
    const data = ballotParity(result, getVoteTool);
    expect(data).toMatchObject({
      tally: { yea: yeas },
      tallyMatchesBallots: matches,
      ballotsTotal: 4,
    });
    if (matches === false) expect(data.notice).toContain('both are retained unchanged');
  });
  it('resolves current and accepts explicit historical identities from each source', async () => {
    http.route({ match: current, respond: Response.json([rawBill()]) });
    feed();
    ballotParity(await call({ session: undefined }), getVoteTool);
    votes(http, [rawVote(901, { ParliamentNumber: 38 })], '38-1');
    ballots(http, [rawPerson(1, { ParliamentNumber: 38 })], '38-1');
    const historical = await call({ session: '038-01' });
    ballotParity(historical, getVoteTool);
    expect(historical.structuredContent).toMatchObject({ division: { session: '38-1' } });
  });
  it('breaks ballot ties by surname, given name and person identity before pagination', async () => {
    votes(http);
    ballots(http, [
      rawPerson(2, { PersonOfficialFirstName: 'Amy' }),
      rawPerson(10, { PersonOfficialFirstName: 'Amy' }),
      rawPerson(3, { PersonOfficialFirstName: 'Zoe' }),
      rawPerson(4, { PersonOfficialLastName: 'Alpha' }),
    ]);
    const result = await call({ limit: 2, offset: 1 });
    const data = ballotParity(result, getVoteTool);
    expect((data.ballots as { personId: string }[]).map((row) => row.personId)).toEqual([
      '10',
      '2',
    ]);
    expect(data).toMatchObject({
      ballotsMatched: 4,
      totalCount: 4,
      pagination: { hasMore: true, nextOffset: 3 },
    });
  });
  const yeas = (count: number) =>
    rawVote(901, {
      DecisionDivisionNumberOfYeas: count,
      DecisionDivisionNumberOfNays: 0,
      DecisionDivisionNumberOfPaired: 0,
    });
  it('returns 30 ballots by default and the rest from nextOffset', async () => {
    votes(http, [yeas(45)]);
    ballots(
      http,
      Array.from({ length: 45 }, (_, i) => rawPerson(i + 1)),
    );
    const first = ballotParity(await call(), getVoteTool);
    expect(first).toMatchObject({
      shown: 30,
      cap: 30,
      truncated: true,
      pagination: { offset: 0, limit: 30, nextOffset: 30, hasMore: true },
      notice: NONVOTERS,
    });
    const rest = ballotParity(await call({ offset: 30 }), getVoteTool);
    expect(rest).toMatchObject({ shown: 15, truncated: false, notice: NONVOTERS });
  });
  it('returns all 400 paired ballots in one page without doubling paired participants', async () => {
    votes(http, [
      rawVote(901, {
        DecisionDivisionNumberOfYeas: 0,
        DecisionDivisionNumberOfNays: 0,
        DecisionDivisionNumberOfPaired: 400,
      }),
    ]);
    ballots(
      http,
      Array.from({ length: 400 }, (_, i) => rawPerson(i + 1, { VoteValueName: 'Paired' })),
    );
    const result = await call({ limit: 400 });
    const page = ballotParity(result, getVoteTool);
    expect(wireBytes(result)).toBeGreaterThan(24_000);
    expect(ids(page)).toEqual(Array.from({ length: 400 }, (_, i) => String(i + 1)).sort());
    expect(page).toMatchObject({
      ballotsTotal: 400,
      ballotsMatched: 400,
      tallyMatchesBallots: true,
      byParty: [{ paired: 400, total: 400 }],
      shown: 400,
      cap: 400,
      truncated: false,
      pagination: { offset: 0, limit: 400, nextOffset: null, hasMore: false },
      notice: NONVOTERS,
    });
  });
  it.each([401, 10_000])(
    'clamps limit %i to the 400-ballot cap and keeps both disclosures across pages',
    async (limit) => {
      votes(http, [
        rawVote(901, {
          DecisionDivisionNumberOfYeas: 450,
          DecisionDivisionNumberOfNays: 0,
          DecisionDivisionNumberOfPaired: 0,
        }),
      ]);
      ballots(
        http,
        Array.from({ length: 450 }, (_, i) =>
          rawPerson(i + 1, { PersonOfficialLastName: `Surname${String(i).padStart(3, '0')}` }),
        ),
      );
      const clamp = `limit ${limit} exceeds the per-call maximum of 400; returned up to 400.`;
      const pages = await walk({ limit });
      expect(pages.map((page) => ids(page).length)).toEqual([400, 50]);
      expect(pages.flatMap(ids)).toEqual(Array.from({ length: 450 }, (_, i) => String(i + 1)));
      for (const [index, page] of pages.entries()) {
        const last = index === pages.length - 1;
        expect(page).toMatchObject({
          ballotsTotal: 450,
          ballotsMatched: 450,
          totalCount: 450,
          shown: last ? 50 : 400,
          cap: 400,
          truncated: !last,
          tallyMatchesBallots: true,
          byParty: [{ yea: 450, total: 450 }],
          pagination: { limit: 400, hasMore: !last },
          notice: `${clamp} ${NONVOTERS}`,
        });
      }
    },
  );
  it('returns a whole page past 24000 bytes and continues filtered ballots by limit alone', async () => {
    votes(http, [yeas(200)]);
    ballots(
      http,
      Array.from({ length: 200 }, (_, i) =>
        rawPerson(i + 1, {
          PersonOfficialLastName: `Surname ${'é'.repeat(i % 7)}${String(i).padStart(3, '0')}`,
          ...(i % 2 ? { ConstituencyProvinceTerritoryName: 'Quebec' } : {}),
        }),
      ),
    );
    const result = await call({ limit: 400, offset: 7 });
    const whole = ballotParity(result, getVoteTool);
    expect(wireBytes(result)).toBeGreaterThan(24_000);
    expect(whole).toMatchObject({
      shown: 193,
      cap: 400,
      truncated: false,
      pagination: { offset: 7, limit: 400, nextOffset: null, hasMore: false },
      notice: NONVOTERS,
    });
    const quebec = ballotParity(await call({ province: 'QC', limit: 400 }), getVoteTool);
    expect(quebec).toMatchObject({ shown: 100, ballotsMatched: 100, truncated: false });
    const pages = await walk({ province: 'QC', limit: 30 });
    expect(pages.map((page) => ids(page).length)).toEqual([30, 30, 30, 10]);
    expect(pages.flatMap(ids)).toEqual(ids(quebec));
  });
  const provinces = [...Object.values(PROVINCES), ...Object.keys(PROVINCES)];
  it.each<[Record<string, unknown>, FilterRejection | null]>([
    [
      { party: 'Imaginary' },
      {
        field: 'party',
        rejected: 'Imaginary',
        allowed: [...PARTIES, 'Historical caucus', 'Bloc', 'Green'],
      },
    ],
    [
      { session: '35-2' },
      {
        field: 'session',
        rejected: '35-2',
        allowed: ['45-1', '38-1', '46-2'],
        shape: 'Expected a session in the official House division session index',
      },
    ],
    [{ number: 902 }, null],
  ])('returns declared errors for %j', async (input, expected) => {
    feed();
    const reason =
      'session' in input
        ? 'unsupported_vote_session'
        : 'number' in input
          ? 'vote_not_found'
          : 'invalid_ballot_filter';
    const result = await call(input);
    failure(result, getVoteTool.errors!.find((error) => error.reason === reason)!);
    if (expected) assertFilterRejection(result, expected);
  });
  const ballotValues = ['Yea', 'Nay', 'Paired', "Didn't vote", 'Yes', 'No'];
  it.each<[Record<string, unknown>, FilterRejection]>([
    [{ ballot: 'Absent' }, { field: 'ballot', rejected: 'Absent', allowed: ballotValues }],
    [{ ballot: 'Didn’t' }, { field: 'ballot', rejected: 'Didn’t', allowed: ballotValues }],
    [{ province: 'PQ' }, { field: 'province', rejected: 'PQ', allowed: provinces }],
    [{ province: 'Pacific' }, { field: 'province', rejected: 'Pacific', allowed: provinces }],
  ])('rejects invalid ballot filter %j before HTTP', async (input, expected) => {
    feed();
    const result = await call(input);
    failure(result, getVoteTool.errors!.find((error) => error.reason === 'invalid_ballot_filter')!);
    assertFilterRejection(result, expected);
    expect(http.calls).toHaveLength(0);
  });
  it.each<[string, Record<string, unknown>]>([
    ['a division absent from its session', { number: 99999 }],
    ['a listed division', {}],
    ['an omitted session', { session: undefined }],
    ['a session absent from the division picker', { session: '35-2' }],
    ['an invalid caucus beside it', { party: 'Imaginary' }],
  ])('rejects an unknown province before any request for %s', async (_case, input) => {
    feed();
    http.route({ match: current, respond: Response.json([rawBill()]) });
    const result = await call({ province: 'XX', ...input });
    failure(result, getVoteTool.errors!.find((error) => error.reason === 'invalid_ballot_filter')!);
    assertFilterRejection(result, { field: 'province', rejected: 'XX', allowed: provinces });
    expect(http.calls).toHaveLength(0);
  });
  it.each(['M2897', '-41', '28.97', 'river-example'])(
    'rejects personId %j by its advertised format before HTTP',
    async (personId) => {
      feed();
      assertArgumentRejection(await call({ personId }), {
        lines: [
          'personId: Expected a decimal official person ID, as in a canparl_search_members detailLookup or a canparl_get_vote ballot row.',
        ],
        rejected: personId,
      });
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each(['45-0', '9007199254740992-1'])(
    'rejects malformed session %j as unsupported_vote_session before HTTP',
    async (session) => {
      const result = await call({ session });
      failure(
        result,
        getVoteTool.errors!.find((error) => error.reason === 'unsupported_vote_session')!,
      );
      assertFilterRejection(result, {
        field: 'session',
        rejected: session,
        shape: 'Expected a parliament-session token such as 45-1',
      });
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each([404, 200])(
    'distinguishes explicit missing detail from empty listed detail (%s)',
    async (status) => {
      votes(http);
      http.route({
        match: detailUrl(),
        respond: new Response(status === 200 ? '<ArrayOfVoteParticipant/>' : '', { status }),
      });
      const reason = status === 404 ? 'vote_not_found' : 'vote_detail_unavailable';
      const result = await call();
      failure(result, getVoteTool.errors!.find((error) => error.reason === reason)!);
      if (status === 200)
        expect(result.structuredContent).toMatchObject({ error: { data: { retryable: true } } });
    },
  );
  it.each([{ number: 0 }, { number: 1.5 }, { limit: 10_001 }, { limit: 0 }, { offset: -1 }])(
    'rejects invalid input before HTTP %j',
    async (input) => {
      expect((await call(input)).structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(http.calls).toHaveLength(0);
    },
  );
});

describe('canparl_get_vote on real 44-1 divisions where a member voted while paired', () => {
  let http: ReturnType<typeof setup>;
  beforeEach(() => {
    http = setup(['45-1', '44-1']);
  });
  afterEach(() => teardown(http));
  type Row = { personId: string; ballot: string; paired: boolean | null };
  function division(number: 321 | 323) {
    http.route(
      { match: votesUrl('44-1'), respond: () => new Response(realVotes44()) },
      { match: detailUrl('44-1', number), respond: () => new Response(realParticipants(number)) },
    );
  }
  const call = (number: 321 | 323, input: Record<string, unknown> = {}) =>
    settle(runToolContract(getVoteTool, { session: '44-1', number, ...input }));
  const rows = (data: Record<string, unknown>) => data.ballots as Row[];
  it.each([321, 323] as const)(
    'excludes members voting while paired on division %i',
    async (number) => {
      division(number);
      roster(
        http,
        [89139, 957, 999999].map((id) =>
          rawPerson(id, {
            FromDateTime: '2021-09-20T00:00:00',
            ToDateTime: null,
            CaucusShortName: 'Other',
          }),
        ),
        44,
      );
      const result = ballotParity(await call(number, { ballot: "Didn't vote" }), getVoteTool);
      expect(rows(result).map((r) => r.personId)).toEqual(['999999']);
      expect(result.tallyMatchesBallots).toBe(true);
    },
  );
  const party = (name: string, yea: number, nay: number, paired: number, total: number) => ({
    party: name,
    yea,
    nay,
    paired,
    total,
  });
  it.each<[321 | 323, Record<string, unknown>, number, unknown[], [string, string][]]>([
    [
      323,
      { billCode: 'C-13', yeas: 301, nays: 1, paired: 14 },
      315,
      [
        party('Bloc Québécois', 28, 0, 1, 29),
        party('Conservative', 104, 0, 6, 109),
        party('Green Party', 2, 0, 0, 2),
        party('Independent', 2, 0, 0, 2),
        party('Liberal', 141, 1, 7, 149),
        party('NDP', 24, 0, 0, 24),
      ],
      [['89139', 'Yea']],
    ],
    [
      321,
      { billCode: 'S-5', yeas: 168, nays: 142, paired: 12 },
      320,
      [
        party('Bloc Québécois', 0, 28, 1, 29),
        party('Conservative', 0, 110, 5, 113),
        party('Green Party', 0, 2, 0, 2),
        party('Independent', 1, 2, 0, 3),
        party('Liberal', 143, 0, 6, 149),
        party('NDP', 24, 0, 0, 24),
      ],
      [
        ['63908', 'Nay'],
        ['89139', 'Nay'],
      ],
    ],
  ])(
    'reads #%i whole, counting a member who voted while paired in yea or nay and in paired',
    async (number, counts, total, byParty, votedWhilePaired) => {
      division(number);
      const data = ballotParity(await call(number, { limit: 400 }), getVoteTool);
      expect(data).toMatchObject({
        division: { session: '44-1', number, ...counts },
        tally: { yea: counts.yeas, nay: counts.nays, paired: counts.paired },
        ballotsTotal: total,
        ballotsMatched: total,
        tallyMatchesBallots: true,
        notice: NONVOTERS,
      });
      expect(data.byParty).toEqual(byParty);
      expect(
        rows(data)
          .filter((row) => row.paired && row.ballot !== 'Paired')
          .map((row) => [row.personId, row.ballot]),
      ).toEqual(votedWhilePaired);
      expect(rows(data).every((row) => typeof row.paired === 'boolean')).toBe(true);
    },
  );
  it('filters Independent ballots without narrowing the full division', async () => {
    division(323);
    const data = ballotParity(await call(323, { party: 'independent' }), getVoteTool);
    expect(data).toMatchObject({
      ballotsTotal: 315,
      ballotsMatched: 2,
      appliedFilters: { party: 'Independent' },
      byParty: expect.arrayContaining([party('Independent', 2, 0, 0, 2)]),
    });
  });
  it("returns Liepert's #323 ballot as Yea with paired true", async () => {
    division(323);
    const data = ballotParity(await call(323, { personId: '89139' }), getVoteTool);
    expect(data.ballots).toEqual([
      {
        personId: '89139',
        name: 'Ron Liepert',
        party: 'Conservative',
        riding: 'Calgary Signal Hill',
        province: 'Alberta',
        ballot: 'Yea',
        paired: true,
        url: 'https://www.ourcommons.ca/Members/en/89139',
      },
    ]);
    expect(data).toMatchObject({ ballotsTotal: 315, ballotsMatched: 1, tallyMatchesBallots: true });
  });
  const paired323 = [
    ['104944', 'Paired'],
    ['89156', 'Paired'],
    ['84672', 'Paired'],
    ['88938', 'Paired'],
    ['59148', 'Paired'],
    ['89139', 'Yea'],
    ['89084', 'Paired'],
    ['104555', 'Paired'],
    ['88756', 'Paired'],
    ['89408', 'Paired'],
    ['89010', 'Paired'],
    ['88384', 'Paired'],
    ['13218', 'Paired'],
    ['957', 'Paired'],
  ];
  const paired321 = [
    ['104944', 'Paired'],
    ['89156', 'Paired'],
    ['84672', 'Paired'],
    ['63908', 'Nay'],
    ['59148', 'Paired'],
    ['89139', 'Nay'],
    ['104555', 'Paired'],
    ['88756', 'Paired'],
    ['89408', 'Paired'],
    ['89010', 'Paired'],
    ['13218', 'Paired'],
    ['957', 'Paired'],
  ];
  it.each<[321 | 323, string, number, string[][] | null]>([
    [323, 'Paired', 14, paired323],
    [323, 'Yea', 301, null],
    [323, 'nay', 1, null],
    [321, 'Paired', 12, paired321],
    [321, 'No', 142, null],
    [321, 'Yea', 168, null],
  ])(
    'matches #%i ballot %s to the official tally, leaving whole-division totals unfiltered',
    async (number, ballot, matched, expected) => {
      division(number);
      const all = ballotParity(await call(number, { limit: 400 }), getVoteTool);
      const data = ballotParity(await call(number, { ballot, limit: 400 }), getVoteTool);
      for (const key of ['division', 'tally', 'byParty', 'ballotsTotal', 'tallyMatchesBallots'])
        expect(data[key]).toStrictEqual(all[key]);
      expect(data).toMatchObject({ ballotsMatched: matched, totalCount: matched, shown: matched });
      const canonical = (data.appliedFilters as { ballot: string }).ballot;
      expect(
        rows(data).every((row) =>
          canonical === 'Paired' ? row.paired === true : row.ballot === canonical,
        ),
      ).toBe(true);
      if (expected) expect(rows(data).map((row) => [row.personId, row.ballot])).toEqual(expected);
    },
  );
});
