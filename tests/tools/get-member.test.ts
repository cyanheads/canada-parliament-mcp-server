/** @fileoverview Verified identities and independently bounded hydrated activity. @module tests/tools/get-member.test */
import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequestContext } from '@/domain/request-context.js';
import { getMemberTool } from '@/mcp-server/tools/definitions/get-member.tool.js';
import { getOpenParliamentService } from '@/services/openparliament/index.js';
import {
  assertArgumentRejection,
  assertFilterRejection,
  type FilterRejection,
} from '../fixtures/filter-rejection.js';
import {
  currentListUrl,
  realCrosswalkRoster,
  realCurrentList,
  routeCapturedMember,
} from '../fixtures/member-tools/crosswalk.js';
import {
  actor,
  collection,
  failure,
  json,
  lawrenceCannon,
  memberVotesUrl,
  origin,
  page,
  parity,
  parliamentRosterUrl,
  profile,
  rawPerson,
  realMemberVotes,
  realRoster,
  rolesUrl,
  rolesXml,
  rosterUrl,
  setup,
  teardown,
  votePicker,
} from '../fixtures/member-tools/harness.js';

describe('canparl_get_member production contract', () => {
  let http: ReturnType<typeof setup>;
  let rolesResponse: (id: string) => Response;
  beforeEach(() => {
    http = setup();
    rolesResponse = (id) => new Response(rolesXml(id));
    http.route({
      match: /^https:\/\/www\.ourcommons\.ca\/Members\/en\/[1-9]\d*\/roles\/xml$/,
      respond: (request) => rolesResponse(new URL(request.url).pathname.split('/')[3]!),
    });
  });
  afterEach(() => teardown(http));
  const call = async (input: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const pending = runToolContract(
      getMemberTool,
      input,
      signal ? { context: { signal } } : undefined,
    );
    await vi.advanceTimersByTimeAsync(44_000);
    return pending;
  };
  const roster = (rows = [rawPerson()]) =>
    http.route({
      match: rosterUrl,
      respond: new Response(collection('ArrayOfMemberOfParliament', 'MemberOfParliament', rows)),
    });
  const surnamePage = `${origin}/politicians/?limit=4&offset=0&include=all&family_name=Example`;
  /**
   * River Example's name tiers; the captured current list, read once they verify no profile, holds
   * no row for the synthetic riding.
   */
  const candidates = (rows: unknown[], next: number | null = null) => {
    http.route({ match: currentListUrl, respond: () => Response.json(realCurrentList()) });
    if (rows.length === 0 && next === null)
      page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', family_name: 'Example' },
        [],
      );
    return page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', name: 'River Example' },
      rows,
      next,
    );
  };
  const disabled = { sponsoredBills: 0, recentVotes: 0 };
  it('reads roles once across repeated profiles and keeps them independent of memberships', async () => {
    roster();
    json(http, actor, profile({ memberships: null }));
    for (const cached of [false, true]) {
      const data = parity(await call({ slug: actor, ...disabled }), getMemberTool);
      expect(data).toMatchObject({
        terms: [
          {
            riding: 'Test riding',
            province: 'Ontario',
            lastCaucus: null,
            from: '2025-04-28T00:00:00',
            to: null,
          },
        ],
        committees: [],
        offices: [],
        caucuses: [],
        memberships: null,
        provenance: expect.arrayContaining([
          expect.objectContaining({ url: rolesUrl('1'), cached }),
        ]),
      });
    }
    expect(http.calls.map((c) => c.request.url)).toEqual([
      `${origin}${actor}`,
      rosterUrl,
      rolesUrl('1'),
    ]);
  });
  it.each([403, 200])(
    'retains the official profile when roles are refused or mismatched (%i)',
    async (status) => {
      roster();
      json(http, actor, profile());
      rolesResponse = () => new Response(rolesXml('2'), { status });
      const data = parity(await call({ slug: actor, ...disabled }), getMemberTool);
      expect(data).toMatchObject({
        member: { personId: '1' },
        offices: null,
        committees: null,
        terms: null,
        caucuses: null,
        unavailable: [
          {
            section: 'roles',
            failure: {
              code: status === 403 ? 'ServiceUnavailable' : 'SerializationError',
              retryable: false,
            },
          },
        ],
      });
    },
  );
  it('propagates caller cancellation during the optional roles read', async () => {
    roster();
    json(http, actor, profile());
    const controller = new AbortController();
    rolesResponse = (id) => {
      controller.abort();
      return new Response(rolesXml(id));
    };
    const result = await call({ slug: actor, ...disabled }, controller.signal);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.RequestCancelled,
        message: expect.stringContaining('Caller cancelled'),
      },
    });
  });
  it('skips the sponsor index with zero limit and retains the requested offset', async () => {
    json(http, actor, profile({ other_info: {}, image: null }));
    const data = parity(await call({ slug: actor, ...disabled, billsOffset: 9 }), getMemberTool);
    expect(data.sponsoredBills).toEqual({
      status: 'not_requested',
      offset: 9,
      limit: 0,
      total: null,
      items: [],
      hasMore: false,
      nextOffset: null,
      failure: null,
    });
    expect(http.calls.map((call) => call.request.url)).toEqual([`${origin}${actor}`]);
  });
  it.each([{ personId: '1787' }, { slug: '1787' }])(
    'crosswalks the captured Judy Sgro name/alias/ID through %j on both surfaces',
    async (input) => {
      roster([
        rawPerson(1787, { PersonOfficialFirstName: 'Judy A.', PersonOfficialLastName: 'Sgro' }),
      ]);
      // Exact response and identity fields captured from OpenParliament on 2026-10-24.
      page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', name: 'Judy A. Sgro' },
        [],
      );
      page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', family_name: 'Sgro' }, [
        { name: 'Judy Sgro', url: '/politicians/judy-sgro/' },
      ]);
      json(http, '/politicians/judy-sgro/', {
        name: 'Judy Sgro',
        given_name: 'Judy',
        family_name: 'Sgro',
        gender: 'female',
        url: '/politicians/judy-sgro/',
        other_info: {
          parl_mp_id: ['1787'],
          alternate_name: ['judy sgro', 'the honourable judy sgro', 'judy a. sgro'],
        },
      });
      const data = parity(await call({ ...input, ...disabled }), getMemberTool);
      expect(data).toMatchObject({
        member: { personId: '1787', name: 'Judy A. Sgro', slug: 'judy-sgro' },
        openParliament: { status: 'available', reason: null },
        appliedFilters: { personId: '1787', slug: null },
      });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        `${origin}/politicians/?limit=4&offset=0&include=all&name=Judy+A.+Sgro`,
        `${origin}/politicians/?limit=4&offset=0&include=all&family_name=Sgro`,
        `${origin}/politicians/judy-sgro/`,
        rolesUrl('1787'),
      ]);
    },
  );
  const memberVotes = (personId: string, body: string, session?: string) =>
    http.route({ match: memberVotesUrl(personId, session), respond: () => new Response(body) });
  const bill = (number: number, detail = false) => ({
    url: `/bills/45-1/C-${number}/`,
    session: '45-1',
    number: `C-${number}`,
    name: { en: 'Act [one]\n# title', fr: 'Loi `deux`' },
    ...(detail ? { status: { en: 'At second reading' } } : {}),
  });
  it('sorts the whole sponsor index before hydration and retains the total past the end', async () => {
    json(http, actor, profile({ other_info: {}, image: null }));
    const initial = Array.from({ length: 100 }, (_, i) => ({
      ...bill(i + 1),
      ...(i === 1 || i === 99 ? { introduced: '2026-02-01' } : {}),
    }));
    const tail = [
      { ...bill(101), introduced: null },
      { ...bill(102), introduced: '2026-03-01' },
    ];
    const first = page(
      http,
      '/bills/',
      { limit: 100, offset: 0, sponsor_politician: actor },
      initial,
      100,
    );
    const next = page(
      http,
      '/bills/',
      { limit: 100, offset: 100, sponsor_politician: actor },
      tail,
    );
    for (const number of [102, 2, 100, 1])
      json(http, `/bills/45-1/C-${number}/`, {
        ...bill(number, true),
        introduced: '2026-01-01T00:00:00Z',
      });
    for (const [offset, expected, nextOffset] of [
      [
        0,
        [
          ['C-102', '2026-03-01'],
          ['C-2', '2026-02-01'],
        ],
        2,
      ],
      [
        2,
        [
          ['C-100', '2026-02-01'],
          ['C-1', null],
        ],
        4,
      ],
      [109, [], null],
    ] as const) {
      const result = parity(
        await call({ slug: actor, sponsoredBills: 2, recentVotes: 0, billsOffset: offset }),
        getMemberTool,
      );
      const section = result.sponsoredBills as {
        items: { billCode: string; introduced: string | null; status: string }[];
      };
      expect(section).toMatchObject({
        status: 'available',
        offset,
        limit: 2,
        total: 102,
        nextOffset,
        hasMore: nextOffset !== null,
        failure: null,
      });
      expect(section.items.map(({ billCode, introduced }) => [billCode, introduced])).toEqual(
        expected,
      );
      expect(section.items.every(({ status }) => status === 'At second reading')).toBe(true);
    }
    expect(http.calls.map((call) => call.request.url)).toEqual([
      `${origin}${actor}`,
      first,
      next,
      ...[102, 2, 100, 1].map((n) => `${origin}/bills/45-1/C-${n}/`),
    ]);
  });
  it('discards an incomplete sponsor scan before attempting any bill hydration', async () => {
    json(http, actor, profile({ other_info: {}, image: null }));
    const first = page(
      http,
      '/bills/',
      { limit: 100, offset: 0, sponsor_politician: actor },
      [bill(1)],
      100,
    );
    const next = page(http, '/bills/', { limit: 100, offset: 100, sponsor_politician: actor }, [
      { ...bill(2), introduced: '2026-02-29' },
    ]);
    const result = parity(await call({ slug: actor, recentVotes: 0 }), getMemberTool);
    expect(result.sponsoredBills).toMatchObject({
      status: 'unavailable',
      items: [],
      total: null,
      nextOffset: null,
      hasMore: false,
      failure: {
        code: 'SerializationError',
        reason: 'enrichment_unavailable',
        retryable: false,
        recovery: expect.stringContaining('returned identifier'),
      },
    });
    expect(result.provenance).toEqual(
      expect.arrayContaining([expect.objectContaining({ url: first })]),
    );
    expect(http.calls.map((call) => call.request.url)).toEqual([`${origin}${actor}`, first, next]);
  });
  const ballot = (number: number) => ({
    politician_url: actor,
    vote_url: `/votes/45-1/${number}/`,
    ballot: 'Yes',
  });
  const vote = (number: number) => ({
    url: `/votes/45-1/${number}/`,
    session: '45-1',
    number,
    date: '2026-10-19',
    description: { en: 'Motion\n[subject]' },
  });
  it('verifies exact full-name candidates against profile IDs and preserves historical depth', async () => {
    roster();
    candidates([
      { name: 'Different Name', url: '/politicians/other/' },
      { name: 'River Example', url: actor },
    ]);
    json(http, actor, profile());
    const data = parity(await call({ personId: ' 1 ', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: {
        personId: '1',
        slug: 'river-example',
        name: 'River Example',
        party: 'Liberal',
        current: true,
        gender: 'Nonbinary',
        imageUrl: 'https://images.example.test/portrait.png',
        links: [
          { url: 'https://example.test/profile?a=1&b=2', note: 'Public [site]\n`reference`' },
        ],
        detailLookup: { personId: '1' },
      },
      memberships: [
        {
          party: { name: 'Historical party', shortName: 'Past' },
          riding: 'Old riding',
          province: 'British Columbia',
          startDate: '2001-01-01',
          endDate: '2002-12-31',
          label: 'Historical\nlabel',
        },
        {
          url: 'https://api.openparliament.ca/politicians/memberships/12/',
          party: { name: 'Later party', shortName: 'Later' },
          riding: 'Later riding',
          province: 'Ontario',
          startDate: '2003-01-01',
          endDate: null,
          label: null,
        },
      ],
      openParliament: { status: 'available', reason: null },
      sponsoredBills: { status: 'not_requested', offset: 0, limit: 0 },
      recentVotes: { status: 'not_requested' },
      unavailable: [],
      shown: { sponsoredBills: 0, recentVotes: 0 },
      cap: disabled,
      truncated: { sponsoredBills: false, recentVotes: false },
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`,
      `${origin}${actor}`,
      rolesUrl('1'),
    ]);
  });
  it.each(['none', 'mismatch', 'multiple', 'four', 'continuation'] as const)(
    'retains official identity without guessing for %s',
    async (scenario) => {
      roster();
      const count =
        scenario === 'none' ? 0 : scenario === 'four' ? 4 : scenario === 'multiple' ? 2 : 1;
      const rows = Array.from({ length: count }, (_, i) => ({
        name: 'River Example',
        url: `/politicians/candidate-${i}/`,
      }));
      candidates(rows, scenario === 'continuation' ? 4 : null);
      if (scenario !== 'four' && scenario !== 'continuation')
        rows.forEach((row, i) => {
          json(
            http,
            row.url,
            profile({
              url: row.url,
              other_info: { parl_mp_id: [scenario === 'mismatch' ? '2' : '1'] },
              image: null,
              memberships: [],
              links: [],
              gender: null,
              name: 'River Example',
              given_name: String(i),
            }),
          );
        });
      memberVotes('1', realMemberVotes('empty'));
      const data = parity(await call({ personId: '1' }), getMemberTool);
      expect(data).toMatchObject({
        member: { personId: '1', slug: null, current: true },
        memberships: null,
        openParliament: { status: 'unavailable', reason: 'profile_not_verified' },
        unavailable: ['openParliament', 'sponsoredBills'].map((section) => ({
          section,
          failure: {
            code: 'NotFound',
            reason: 'profile_not_verified',
            retryable: false,
            recovery: expect.stringContaining('sponsorPersonId'),
          },
        })),
        sponsoredBills: {
          status: 'unavailable',
          items: [],
          offset: 0,
          limit: 5,
          failure: {
            code: 'NotFound',
            reason: 'profile_not_verified',
            retryable: false,
            recovery: expect.stringContaining('canparl_search_bills'),
          },
        },
        recentVotes: { status: 'available', items: [], limit: 10, failure: null },
        notice: expect.stringContaining('No verified OpenParliament match'),
      });
      // Two verified candidates stay ambiguous; every other scenario also reads the current list.
      const listRead = scenario !== 'multiple';
      expect(http.calls).toHaveLength(
        4 +
          (['four', 'continuation'].includes(scenario) ? 0 : count) +
          (scenario === 'none' ? 1 : 0) +
          Number(listRead),
      );
      expect(http.calls.some((c) => c.request.url === currentListUrl)).toBe(listRead);
    },
  );
  it.each([true, false, null])(
    'determines slug currentness only from verified identity %j',
    async (current) => {
      json(
        http,
        actor,
        profile({
          other_info: current === null ? {} : { parl_mp_id: ['1'] },
          memberships: null,
          image: null,
          links: [],
          gender: null,
        }),
      );
      if (current !== null) roster(current ? [rawPerson()] : []);
      const data = parity(
        await call({ slug: `https://openparliament.ca${actor}`, personId: '', ...disabled }),
        getMemberTool,
      );
      expect(data).toMatchObject({
        member: { current, imageUrl: null, gender: null },
        memberships: null,
        unavailable: expect.arrayContaining([
          {
            section: 'memberships',
            failure: expect.objectContaining({ reason: 'membership_history_unavailable' }),
          },
        ]),
      });
      expect(http.calls).toHaveLength(current === null ? 1 : 3);
    },
  );
  it('hydrates independent activity pages and preserves actual detail status and subject', async () => {
    json(http, actor, profile({ other_info: {}, image: null }));
    page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [
      ...Array.from({ length: 7 }, (_, i) => ({ ...bill(i + 3), introduced: '2026-02-02' })),
      { ...bill(2), introduced: '2026-02-01' },
      bill(1),
      bill(10),
      bill(11),
      bill(12),
    ]);
    json(http, '/bills/45-1/C-2/', bill(2, true));
    json(http, '/bills/45-1/C-1/', bill(1));
    page(
      http,
      '/votes/ballots/',
      { limit: 2, offset: 9, politician: actor },
      [ballot(2), { ...ballot(2), ballot: "Didn't vote" }],
      15,
    );
    json(http, '/votes/45-1/2/', vote(2));
    const data = parity(
      await call({
        slug: actor,
        sponsoredBills: 2,
        billsOffset: 7,
        recentVotes: 2,
        votesOffset: 9,
      }),
      getMemberTool,
    );
    expect(data).toMatchObject({
      sponsoredBills: {
        status: 'available',
        offset: 7,
        limit: 2,
        total: 12,
        nextOffset: 9,
        hasMore: true,
        failure: null,
        items: [
          {
            billCode: 'C-2',
            status: 'At second reading',
            title: { en: 'Act [one]\n# title', fr: 'Loi `deux`' },
          },
          { billCode: 'C-1', status: null },
        ],
      },
      recentVotes: {
        status: 'available',
        offset: 9,
        limit: 2,
        total: null,
        nextOffset: 15,
        items: [
          { number: 2, subject: 'Motion\n[subject]', date: '2026-10-19', ballot: 'Yes' },
          { ballot: "Didn't vote" },
        ],
      },
      shown: { sponsoredBills: 2, recentVotes: 2 },
      truncated: { sponsoredBills: true, recentVotes: true },
    });
    expect(http.calls.filter((c) => c.request.url === `${origin}/votes/45-1/2/`)).toHaveLength(1);
  });
  const someUnavailable =
    'Some optional enrichment is unavailable; inspect unavailable and section failure metadata before drawing historical conclusions.';
  const noBills =
    'No sponsored bills were returned by this OpenParliament page; use canparl_search_bills to inspect official bill records.';
  const noBallots =
    'No ballots were returned by this OpenParliament page; use canparl_search_votes to inspect official divisions.';
  const billsPastEnd = 'Retry canparl_get_member with billsOffset 0 for sponsored bills.';
  const votesPastEnd = 'Retry canparl_get_member with votesOffset 0 for ballots.';
  it.each<[number, number, string]>([
    [0, 0, `${someUnavailable} ${noBills} ${noBallots}`],
    [20, 20, `${someUnavailable} ${billsPastEnd} ${votesPastEnd}`],
    [20, 0, `${someUnavailable} ${billsPastEnd} ${noBallots}`],
    [0, 20, `${someUnavailable} ${noBills} ${votesPastEnd}`],
  ])(
    'keeps truly empty activity distinct from unavailable at billsOffset %i and votesOffset %i',
    async (billsOffset, votesOffset, notice) => {
      json(http, actor, profile({ other_info: {}, image: null }));
      page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, []);
      page(http, '/votes/ballots/', { limit: 10, offset: votesOffset, politician: actor }, []);
      const data = parity(
        await call({ slug: 'river-example', billsOffset, votesOffset }),
        getMemberTool,
      );
      expect(data).toMatchObject({
        sponsoredBills: {
          status: 'available',
          items: [],
          total: 0,
          failure: null,
          nextOffset: null,
        },
        recentVotes: { status: 'available', items: [], total: null, failure: null },
      });
      expect(data.notice).toBe(notice);
    },
  );
  it('names sponsored bills, not ballots, when only the bills page of an official member is empty', async () => {
    roster([rawPerson(110572)]);
    candidates([{ name: 'River Example', url: actor }]);
    json(http, actor, profile({ other_info: { parl_mp_id: ['110572'] }, image: null }));
    page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, []);
    memberVotes('110572', realMemberVotes('110572-latest'));
    const data = parity(await call({ personId: '110572' }), getMemberTool);
    expect(data).toMatchObject({
      sponsoredBills: { status: 'available', items: [], total: 0 },
      recentVotes: { status: 'available', total: 196, nextOffset: 10 },
      unavailable: [],
    });
    expect(data.notice).toBe(noBills);
  });
  it.each(['bills', 'votes'])(
    'discards a whole partially hydrated %s section while preserving the other',
    async (section) => {
      json(http, actor, profile({ other_info: {}, image: null }));
      page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [
        ...Array.from({ length: 3 }, (_, i) => ({ ...bill(i + 3), introduced: '2026-02-01' })),
        bill(1),
        bill(2),
      ]);
      json(http, '/bills/45-1/C-1/', bill(1, true));
      json(http, '/bills/45-1/C-2/', section === 'bills' ? {} : bill(2, true));
      page(http, '/votes/ballots/', { limit: 2, offset: 4, politician: actor }, [
        ballot(1),
        ballot(2),
      ]);
      json(http, '/votes/45-1/1/', vote(1));
      json(http, '/votes/45-1/2/', section === 'votes' ? {} : vote(2));
      const data = parity(
        await call({
          slug: 'river-example',
          sponsoredBills: 2,
          billsOffset: 3,
          recentVotes: 2,
          votesOffset: 4,
        }),
        getMemberTool,
      );
      expect(data[section === 'bills' ? 'sponsoredBills' : 'recentVotes']).toMatchObject({
        status: 'unavailable',
        items: [],
        offset: section === 'bills' ? 3 : 4,
        limit: 2,
        total: null,
        nextOffset: null,
        hasMore: false,
        failure: {
          reason: 'enrichment_unavailable',
          retryable: false,
          recovery: expect.stringContaining('returned identifier'),
        },
      });
      expect(data[section === 'bills' ? 'recentVotes' : 'sponsoredBills']).toMatchObject({
        status: 'available',
        items: expect.any(Array),
      });
    },
  );
  it('completes the cold maximum 10 OpenParliament operations, with ballots from one official request', async () => {
    roster([rawPerson(2897)]);
    candidates(
      [0, 1, 2].map((i) => ({ name: 'River Example', url: `/politicians/candidate-${i}/` })),
    );
    for (let i = 0; i < 3; i++)
      json(
        http,
        `/politicians/candidate-${i}/`,
        profile({
          url: `/politicians/candidate-${i}/`,
          other_info: { parl_mp_id: [i === 2 ? '2897' : '99'] },
          image: null,
        }),
      );
    const selected = '/politicians/candidate-2/';
    page(
      http,
      '/bills/',
      { limit: 100, offset: 0, sponsor_politician: selected },
      Array.from({ length: 5 }, (_, i) => bill(i + 1)),
    );
    for (let i = 1; i <= 5; i++) json(http, `/bills/45-1/C-${i}/`, bill(i, true));
    memberVotes('2897', realMemberVotes('2897-45-1'));
    const data = parity(await call({ personId: '2897' }), getMemberTool);
    expect(data).toMatchObject({
      shown: { sponsoredBills: 5, recentVotes: 10 },
      cap: { sponsoredBills: 5, recentVotes: 10 },
    });
    expect(data).not.toHaveProperty('notice');
    const urls = http.calls.map((c) => c.request.url);
    expect(urls.filter((url) => url.startsWith(origin))).toHaveLength(10);
    expect(urls.filter((url) => !url.startsWith(origin))).toEqual([
      rosterUrl,
      memberVotesUrl('2897'),
      rolesUrl('2897'),
    ]);
  });
  it.each([
    [6, 150],
    [10_000, 10_000],
  ])(
    'clamps sponsoredBills %i to 5 before any request and official recentVotes %i to 100',
    async (sponsoredBills, recentVotes) => {
      json(http, actor, profile({ image: null, other_info: { parl_mp_id: ['110572'] } }));
      roster([rawPerson(110572)]);
      const billsPage = page(
        http,
        '/bills/',
        { limit: 100, offset: 0, sponsor_politician: actor },
        Array.from({ length: 6 }, (_, i) => bill(i + 1)),
      );
      for (let i = 1; i <= 5; i++) json(http, `/bills/45-1/C-${i}/`, bill(i, true));
      memberVotes('110572', realMemberVotes('110572-latest'));
      const data = parity(await call({ slug: actor, sponsoredBills, recentVotes }), getMemberTool);
      expect(data).toMatchObject({
        sponsoredBills: { status: 'available', limit: 5, total: 6, nextOffset: 5, hasMore: true },
        recentVotes: {
          status: 'available',
          limit: 100,
          total: 196,
          nextOffset: 100,
          hasMore: true,
        },
        appliedFilters: { sponsoredBills: 5, billsOffset: 0, recentVotes: 100, votesOffset: 0 },
        shown: { sponsoredBills: 5, recentVotes: 100 },
        cap: { sponsoredBills: 5, recentVotes: 100 },
        truncated: { sponsoredBills: true, recentVotes: true },
        notice: `sponsoredBills ${sponsoredBills} exceeds the per-call maximum of 5; returned up to 5. recentVotes ${recentVotes} exceeds the per-call maximum of 100; returned up to 100.`,
      });
      const urls = http.calls.map((c) => c.request.url);
      expect(urls.filter((url) => url.includes('/bills/'))).toEqual([
        billsPage,
        ...Array.from({ length: 5 }, (_, i) => `${origin}/bills/45-1/C-${i + 1}/`),
      ]);
      expect(urls.filter((url) => url.includes('/votes/'))).toEqual([memberVotesUrl('110572')]);
      expect(urls.filter((url) => url.startsWith(origin))).toHaveLength(7);
    },
  );
  it('clamps only the section over its cap and leaves the other unannounced', async () => {
    json(http, actor, profile({ image: null, other_info: { parl_mp_id: ['2897'] } }));
    roster([rawPerson(2897)]);
    page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [bill(1)]);
    json(http, '/bills/45-1/C-1/', bill(1, true));
    memberVotes('2897', realMemberVotes('2897-45-1'));
    const data = parity(
      await call({ slug: actor, sponsoredBills: 2, recentVotes: 101 }),
      getMemberTool,
    );
    expect(data).toMatchObject({
      recentVotes: { limit: 100, total: 25, nextOffset: null, hasMore: false },
      appliedFilters: { sponsoredBills: 2, recentVotes: 100 },
      cap: { sponsoredBills: 2, recentVotes: 100 },
      notice: 'recentVotes 101 exceeds the per-call maximum of 100; returned up to 100.',
    });
  });
  it('clamps OpenParliament ballots to 10 before the first ballot request, keeping the cold maximum', async () => {
    json(http, actor, profile({ other_info: {}, image: null }));
    const billsPage = page(
      http,
      '/bills/',
      { limit: 100, offset: 0, sponsor_politician: actor },
      Array.from({ length: 6 }, (_, i) => bill(i + 1)),
    );
    for (let i = 1; i <= 5; i++) json(http, `/bills/45-1/C-${i}/`, bill(i, true));
    const ballotsPage = page(
      http,
      '/votes/ballots/',
      { limit: 10, offset: 0, politician: actor },
      Array.from({ length: 10 }, (_, i) => ballot(i + 1)),
      10,
    );
    for (let i = 1; i <= 10; i++) json(http, `/votes/45-1/${i}/`, vote(i));
    const data = parity(await call({ slug: actor, recentVotes: 50 }), getMemberTool);
    expect(data).toMatchObject({
      member: { personId: null },
      recentVotes: {
        status: 'available',
        limit: 10,
        total: null,
        nextOffset: 10,
        hasMore: true,
      },
      appliedFilters: { recentVotes: 10 },
      shown: { sponsoredBills: 5, recentVotes: 10 },
      cap: { sponsoredBills: 5, recentVotes: 10 },
      notice: `recentVotes 50 exceeds the per-call maximum of 10; returned up to 10. ${someUnavailable}`,
    });
    expect((data.recentVotes as { items: { source: string }[] }).items).toHaveLength(10);
    expect(http.calls.map((c) => c.request.url)).toEqual([
      `${origin}${actor}`,
      billsPage,
      ...Array.from({ length: 5 }, (_, i) => `${origin}/bills/45-1/C-${i + 1}/`),
      ballotsPage,
      ...Array.from({ length: 10 }, (_, i) => `${origin}/votes/45-1/${i + 1}/`),
    ]);
  });
  const exactlyOne = 'Expected exactly one of slug or personId';
  it.each<[Record<string, string>, FilterRejection]>([
    [{}, { field: 'slug|personId', rejected: '', shape: exactlyOne }],
    [
      { slug: '', personId: ' ' },
      { field: 'slug|personId', rejected: '', shape: exactlyOne },
    ],
    [
      { slug: 'river-example', personId: '1' },
      { field: 'slug|personId', rejected: 'river-example', shape: exactlyOne },
    ],
    [
      { slug: 'https://evil.test/politicians/river-example/' },
      {
        field: 'slug',
        rejected: 'evil.test',
        shape: 'Expected an OpenParliament politician slug',
      },
    ],
    [
      { slug: 'https://' },
      { field: 'slug', rejected: 'https://', shape: 'Expected an OpenParliament' },
    ],
  ])('returns declared identifier recovery %j', async (input, expected) => {
    const result = await call(input);
    failure(result, getMemberTool.errors![0]!);
    assertFilterRejection(result, expected);
    expect(http.calls).toHaveLength(0);
  });
  it.each<[Record<string, string>, string]>([
    [{ personId: 'x' }, ''],
    [{ personId: 'zzQ9' }, 'zzQ9'],
    [{ personId: '58 733' }, '58 733'],
  ])('rejects %j by its advertised personId format before any request', async (input, rejected) => {
    assertArgumentRejection(await call(input), {
      lines: [
        'personId: Expected a decimal official person ID, as in a canparl_search_members detailLookup or a canparl_get_vote ballot row.',
      ],
      rejected,
    });
    expect(http.calls).toHaveLength(0);
  });
  it('reads an integer personId as its decimal string', async () => {
    roster();
    candidates([{ name: 'River Example', url: actor }]);
    json(http, actor, profile());
    const data = parity(await call({ personId: 1, ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { personId: '1', slug: 'river-example' },
      appliedFilters: { personId: '1', slug: null },
    });
  });
  it('returns historical lookup recovery for an unknown official ID', async () => {
    roster([]);
    http.route({ match: parliamentRosterUrl('*'), respond: new Response(realRoster('all')) });
    failure(await call({ personId: '9' }), getMemberTool.errors![1]!);
  });
  it('retains a slug profile while roster currentness is unavailable', async () => {
    json(http, actor, profile({ image: null }));
    http.route({ match: rosterUrl, respond: new Response('<broken/>') });
    const data = parity(await call({ slug: actor, ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { current: null, slug: 'river-example', personId: '1' },
      openParliament: { status: 'available' },
      unavailable: [
        {
          section: 'currentness',
          failure: {
            code: 'SerializationError',
            reason: 'enrichment_unavailable',
            retryable: false,
          },
        },
      ],
    });
  });
  it('does not assign currentness when several current IDs match one profile', async () => {
    json(http, actor, profile({ other_info: { parl_mp_id: ['1', '2'] }, image: null }));
    roster([rawPerson(1), rawPerson(2)]);
    const data = parity(await call({ slug: actor, ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { current: null, personId: null, detailLookup: { slug: 'river-example' } },
      unavailable: [
        { section: 'currentness', failure: { code: 'ServiceUnavailable', retryable: false } },
        {
          section: 'roles',
          failure: { code: 'NotFound', reason: 'official_identity_unavailable', retryable: false },
        },
      ],
    });
  });
  it('propagates required malformed profile failures rather than inventing an official fallback', async () => {
    json(http, actor, {});
    const result = await call({ slug: actor, ...disabled });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.SerializationError } },
    });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('malformed response'),
        }),
      ]),
    );
    expect(http.calls).toHaveLength(1);
  });
  it('preserves sparse activity detail and empty membership history without fabricating labels', async () => {
    json(
      http,
      actor,
      profile({ other_info: {}, memberships: [], image: null, links: [], gender: null }),
    );
    page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [bill(1)]);
    json(http, '/bills/45-1/C-1/', { ...bill(1), name: {} });
    page(http, '/votes/ballots/', { limit: 1, offset: 0, politician: actor }, [
      { ...ballot(1), ballot: 'No' },
    ]);
    json(http, '/votes/45-1/1/', { ...vote(1), date: null, description: {} });
    const data = parity(
      await call({ slug: actor, sponsoredBills: 1, recentVotes: 1 }),
      getMemberTool,
    );
    expect(data).toMatchObject({
      memberships: [],
      sponsoredBills: { items: [{ title: { en: null, fr: null }, status: null }], hasMore: false },
      recentVotes: {
        items: [
          {
            date: null,
            subject: null,
            ballot: 'No',
            yeas: null,
            nays: null,
            paired: null,
            documentType: null,
          },
        ],
        hasMore: false,
      },
    });
    expect(data.unavailable).toEqual([
      expect.objectContaining({ section: 'currentness' }),
      expect.objectContaining({ section: 'roles' }),
    ]);
  });
  it('rejects a candidate profile with the correct ID but a different recorded name', async () => {
    roster();
    candidates([{ name: 'River Example', url: actor }]);
    json(http, actor, profile({ name: 'Different Person' }));
    const data = parity(await call({ personId: '1', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { slug: null },
      openParliament: { status: 'unavailable' },
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`,
      `${origin}${actor}`,
      currentListUrl,
      rolesUrl('1'),
    ]);
  });
  it('returns a real profile whose one link is http, relayed as published and rendered as text', async () => {
    json(http, '/politicians/lawrence-cannon/', lawrenceCannon());
    const result = await call({ slug: 'lawrence-cannon', ...disabled });
    const data = parity(result, getMemberTool);
    expect(data).toMatchObject({
      member: {
        personId: null,
        slug: 'lawrence-cannon',
        name: 'Lawrence Cannon',
        current: null,
        imageUrl: 'https://openparliament.ca/media/polpics/414.jpg',
        links: [{ url: 'http://www.lawrencecannon.com/', note: 'Official site' }],
      },
      memberships: [
        { riding: 'Pontiac', province: 'Quebec', label: 'Conservative MP for Pontiac' },
      ],
    });
    const [body] = result.content;
    expect(body?.type === 'text' ? body.text.split('\n') : []).toContain(
      '>>>> url: http://www.lawrencecannon.com/\\',
    );
    expect(http.calls.map((c) => c.request.url)).toEqual([
      `${origin}/politicians/lawrence-cannon/`,
    ]);
  });
  it('resolves relative and protocol-relative profile links against OpenParliament', async () => {
    json(
      http,
      actor,
      profile({
        other_info: {},
        links: [
          { url: '/members/relative-link/', note: null },
          { url: '//example-mp.test/home', note: 'Site' },
        ],
      }),
    );
    const result = await call({ slug: actor, ...disabled });
    expect(parity(result, getMemberTool)).toMatchObject({
      member: {
        links: [
          { url: 'https://openparliament.ca/members/relative-link/', note: null },
          { url: 'https://example-mp.test/home', note: 'Site' },
        ],
      },
    });
  });
  it('returns historical lookup recovery for a missing slug', async () => {
    http.route({ match: `${origin}${actor}`, respond: new Response('', { status: 404 }) });
    failure(await call({ slug: actor }), getMemberTool.errors![1]!);
  });
  const numericProfile = (id: string, extra: Record<string, unknown> = {}) =>
    profile({
      url: `/politicians/${id}/`,
      name: 'Numeric Example',
      other_info: {},
      memberships: [],
      image: null,
      links: [],
      gender: null,
      ...extra,
    });
  const allParliamentsUrl = parliamentRosterUrl('*');
  /** Captured all-Parliaments roster; a digit-only slug absent from the current roster reads it. */
  const allParliaments = () =>
    http.route({ match: allParliamentsUrl, respond: () => new Response(realRoster('all')) });
  it('keeps a digit-only slug absent from the current roster as an OpenParliament ID', async () => {
    roster();
    allParliaments();
    json(http, '/politicians/5724/', numericProfile('5724'));
    const data = parity(await call({ slug: '5724', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: {
        personId: null,
        slug: '5724',
        name: 'Numeric Example',
        current: null,
        url: 'https://openparliament.ca/politicians/5724/',
        detailLookup: { slug: '5724' },
      },
      openParliament: { status: 'available', reason: null },
      appliedFilters: { slug: '5724', personId: null },
    });
    expect(data.notice).not.toContain('former MP');
  });
  it('reads a digit-only slug that is a current personId through the verified crosswalk', async () => {
    roster([rawPerson(2897)]);
    candidates([{ name: 'River Example', url: actor }]);
    json(http, actor, profile({ other_info: { parl_mp_id: ['2897'] } }));
    json(http, '/politicians/2897/', numericProfile('2897', { name: 'Unrelated Candidate' }));
    const data = parity(await call({ slug: ' 2897 ', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: {
        personId: '2897',
        slug: 'river-example',
        name: 'River Example',
        current: true,
        detailLookup: { personId: '2897' },
      },
      openParliament: { status: 'available', reason: null },
      appliedFilters: { slug: null, personId: '2897' },
      unavailable: [],
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`,
      `${origin}${actor}`,
      rolesUrl('2897'),
    ]);
  });
  it.each([
    '/politicians/2897/',
    'https://openparliament.ca/politicians/2897/',
    'https://api.openparliament.ca/politicians/2897/',
  ])('reads slug %j, holding a current personId, through the verified crosswalk', async (slug) => {
    roster([rawPerson(2897)]);
    candidates([{ name: 'River Example', url: actor }]);
    json(http, actor, profile({ other_info: { parl_mp_id: ['2897'] } }));
    const data = parity(await call({ slug, ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { personId: '2897', slug: 'river-example', detailLookup: { personId: '2897' } },
      appliedFilters: { slug: null, personId: '2897' },
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`,
      `${origin}${actor}`,
      rolesUrl('2897'),
    ]);
  });
  it('describes the slug personId reading and the profile link rule', () => {
    expect(getMemberTool.input.shape.slug.description).toBe(
      'Returned OpenParliament slug, politician path, or HTTPS OpenParliament profile URL; never a guessed name. A digit-only value equal to a current official personId, or its /politicians/<digits>/ path or profile URL, is read as that personId. Any other digit-only value is an OpenParliament ID; a notice names the former MP whose personId it also is.',
    );
    expect(getMemberTool.output.shape.member.shape.links.element.shape.url.description).toBe(
      'Absolute http or https URL as published, or a relative value resolved against https://openparliament.ca; never fetched, and only https values render as links.',
    );
  });
  it('retains the official profile when a current personId slug has no verified crosswalk', async () => {
    roster([rawPerson(2897)]);
    candidates([]);
    const data = parity(await call({ slug: '2897', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { personId: '2897', slug: null, current: true, detailLookup: { personId: '2897' } },
      memberships: null,
      openParliament: { status: 'unavailable', reason: 'profile_not_verified' },
      appliedFilters: { slug: null, personId: '2897' },
      unavailable: [
        {
          section: 'openParliament',
          failure: {
            code: 'NotFound',
            reason: 'profile_not_verified',
            retryable: false,
          },
        },
      ],
      notice: expect.stringContaining('No verified OpenParliament match'),
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`,
      surnamePage,
      currentListUrl,
      rolesUrl('2897'),
    ]);
  });
  it('keeps a candidate 404 distinct from a completed miss and still returns the House roles', async () => {
    roster([rawPerson(49344)]);
    candidates([{ name: 'River Example', url: actor }]);
    http.route({ match: `${origin}${actor}`, respond: new Response('', { status: 404 }) });
    rolesResponse = () =>
      new Response(
        readFileSync(new URL('../fixtures/member-tools/roles/49344.xml', import.meta.url), 'utf8'),
      );
    const data = parity(await call({ personId: '49344', recentVotes: 0 }), getMemberTool);
    expect(data).toMatchObject({
      member: { personId: '49344', slug: null },
      openParliament: { status: 'unavailable', reason: 'enrichment_unavailable' },
      sponsoredBills: {
        failure: { code: 'NotFound', reason: 'enrichment_unavailable', retryable: false },
      },
      notice: expect.stringContaining('Retry canparl_get_member'),
      offices: expect.arrayContaining([expect.objectContaining({ title: 'Co-Chair' })]),
      committees: expect.arrayContaining([
        expect.objectContaining({ name: 'Fisheries and Oceans', role: 'Member', session: '45-1' }),
      ]),
      caucuses: expect.arrayContaining([
        expect.objectContaining({ party: 'Liberal', parliament: 45 }),
      ]),
    });
  });
  it('reports a rate-limited current-list read as a retryable openParliament failure', async () => {
    roster([rawPerson(2897)]);
    const namePage = page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', name: 'River Example' },
      [],
    );
    page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', family_name: 'Example' },
      [],
    );
    http.route({ match: currentListUrl, respond: () => new Response('', { status: 429 }) });
    const data = parity(await call({ personId: '2897', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { personId: '2897', slug: null, current: true },
      openParliament: { status: 'unavailable', reason: 'enrichment_unavailable' },
      unavailable: [
        {
          section: 'openParliament',
          failure: { code: 'RateLimited', reason: 'enrichment_unavailable', retryable: true },
        },
      ],
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      namePage,
      surnamePage,
      currentListUrl,
      currentListUrl,
      currentListUrl,
      rolesUrl('2897'),
    ]);
  });
  it.each([{ personId: '71902' }, { slug: '71902' }])(
    'crosswalks the captured Michelle Rempel Garner through her riding on the current list for %j',
    async (input) => {
      http.route({ match: rosterUrl, respond: () => new Response(realCrosswalkRoster()) });
      http.route({ match: currentListUrl, respond: () => Response.json(realCurrentList()) });
      const sequence = routeCapturedMember(http, '71902');
      const data = parity(await call({ ...input, ...disabled }), getMemberTool);
      expect(data).toMatchObject({
        member: {
          personId: '71902',
          name: 'Michelle Rempel Garner',
          slug: 'michelle-rempel',
          current: true,
        },
        openParliament: { status: 'available', reason: null },
        appliedFilters: { personId: '71902', slug: null },
        unavailable: [],
      });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        ...sequence,
        rolesUrl('71902'),
      ]);
    },
  );
  it('reads the roster once, before OpenParliament, for a numeric slug and reuses it for currentness', async () => {
    roster();
    allParliaments();
    json(http, '/politicians/5724/', numericProfile('5724', { other_info: { parl_mp_id: ['9'] } }));
    const data = parity(await call({ slug: '5724', ...disabled }), getMemberTool);
    expect(data).toMatchObject({
      member: { slug: '5724', current: false, personId: '9', detailLookup: { slug: '5724' } },
      unavailable: [],
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/5724/`,
      allParliamentsUrl,
      rolesUrl('9'),
    ]);
    expect((data.provenance as { url: string }[]).map((source) => source.url)).toEqual([
      rosterUrl,
      `${origin}/politicians/5724/`,
      allParliamentsUrl,
      rolesUrl('9'),
    ]);
  });
  it.each(['413', '/politicians/413/'])(
    'returns historical lookup recovery when numeric slug %j answers with another canonical profile',
    async (slug) => {
      roster();
      allParliaments();
      json(http, '/politicians/413/', numericProfile('413', { url: actor }));
      failure(await call({ slug, ...disabled }), getMemberTool.errors![1]!);
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        `${origin}/politicians/413/`,
        allParliamentsUrl,
      ]);
    },
  );
  it('fails a digit-only slug on an unavailable roster before any OpenParliament request', async () => {
    http.route({ match: rosterUrl, respond: new Response('<broken/>') });
    const result = await call({ slug: '2897', ...disabled });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.SerializationError } },
    });
    expect(http.calls.map((c) => c.request.url)).toEqual([rosterUrl]);
  });
  it.each([
    { sponsoredBills: 10_001 },
    { sponsoredBills: -1 },
    { recentVotes: 10_001 },
    { recentVotes: -1 },
    { billsOffset: -1 },
    { votesOffset: -1 },
  ])('rejects invalid activity bounds %j before HTTP', async (input) => {
    expect((await call({ slug: actor, ...input })).structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(http.calls).toHaveLength(0);
  });
  it('propagates caller cancellation without converting it to optional unavailability', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await call({ personId: '1' }, controller.signal);
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    expect(http.calls).toHaveLength(0);
  });
  it('aborts in-flight required profile I/O and starts no later enrichment', async () => {
    const controller = new AbortController();
    let aborted = false;
    http.route({
      match: `${origin}${actor}`,
      respond: (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(request.signal.reason);
            },
            { once: true },
          );
        }),
    });
    const pending = runToolContract(
      getMemberTool,
      { slug: actor },
      { context: { signal: controller.signal } },
    );
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await pending;
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
    });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text', text: expect.stringMatching(/cancel/i) }),
      ]),
    );
    expect(aborted).toBe(true);
    expect(http.calls).toHaveLength(1);
  });
  it('expires optional work at 45 seconds, discards partial hydration, and never starts later ballots', async () => {
    json(http, actor, profile({ other_info: {}, image: null }));
    page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [
      ...Array.from({ length: 7 }, (_, i) => ({ ...bill(i + 6), introduced: '2026-02-01' })),
      ...Array.from({ length: 5 }, (_, i) => bill(i + 1)),
    ]);
    let aborted = false;
    for (let i = 1; i <= 5; i++)
      http.route({
        match: `${origin}/bills/45-1/C-${i}/`,
        respond: (request) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve(Response.json(bill(i, true))), 9_000);
            request.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                aborted = true;
                reject(request.signal.reason);
              },
              { once: true },
            );
          }),
      });
    const pending = runToolContract(getMemberTool, {
      slug: actor,
      billsOffset: 7,
      votesOffset: 13,
    });
    await vi.advanceTimersByTimeAsync(45_001);
    const data = parity(await pending, getMemberTool);
    expect(data).toMatchObject({
      member: { slug: 'river-example' },
      sponsoredBills: {
        status: 'unavailable',
        items: [],
        offset: 7,
        limit: 5,
        nextOffset: null,
        failure: { code: 'Timeout', reason: 'enrichment_timeout' },
      },
      recentVotes: {
        status: 'unavailable',
        offset: 13,
        limit: 10,
        failure: { code: 'Timeout', reason: 'enrichment_timeout' },
      },
    });
    expect(aborted).toBe(true);
    expect(http.calls.some((c) => c.request.url.includes('/votes/ballots/'))).toBe(false);
  });
  it('expires queued optional hydration behind competing calls without partial activity or later dispatch', async () => {
    http.route({
      match: `${origin}${actor}`,
      respond: async () => {
        await new Promise((resolve) => setTimeout(resolve, 9_000));
        return Response.json(profile({ other_info: {}, image: null }));
      },
    });
    page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [
      ...Array.from({ length: 7 }, (_, i) => ({ ...bill(i + 6), introduced: '2026-02-01' })),
      ...Array.from({ length: 5 }, (_, i) => bill(i + 1)),
    ]);
    for (let i = 1; i <= 5; i++)
      http.route({
        match: `${origin}/bills/45-1/C-${i}/`,
        respond: async () => {
          await new Promise((resolve) => setTimeout(resolve, 9_000));
          return Response.json(bill(i, true));
        },
      });
    const pending = runToolContract(getMemberTool, {
      slug: actor,
      billsOffset: 7,
      votesOffset: 13,
    });
    await vi.advanceTimersByTimeAsync(28_000);
    const competingBudget = createRequestContext(createMockContext());
    const competitors = Array.from({ length: 12 }, (_, i) => {
      const slug = `competitor-${i}`;
      json(
        http,
        `/politicians/${slug}/`,
        profile({ url: `/politicians/${slug}/`, other_info: {}, image: null }),
      );
      return getOpenParliamentService().getPolitician(slug, competingBudget);
    });
    const competingOutcomes = Promise.allSettled(competitors);
    try {
      await vi.advanceTimersByTimeAsync(17_001);
      const data = parity(await pending, getMemberTool);
      expect(data).toMatchObject({
        member: { slug: 'river-example' },
        sponsoredBills: {
          status: 'unavailable',
          items: [],
          offset: 7,
          limit: 5,
          nextOffset: null,
          hasMore: false,
          failure: {
            code: 'Timeout',
            reason: 'enrichment_timeout',
            retryable: true,
            recovery: expect.any(String),
          },
        },
        recentVotes: {
          status: 'unavailable',
          items: [],
          offset: 13,
          limit: 10,
          failure: { code: 'Timeout', reason: 'enrichment_timeout' },
        },
      });
      const ownUrls = () =>
        http.calls.map((c) => c.request.url).filter((url) => !url.includes('competitor-'));
      expect(ownUrls()).toEqual([
        `${origin}${actor}`,
        `${origin}/bills/?limit=100&offset=0&sponsor_politician=%2Fpoliticians%2Friver-example%2F`,
        `${origin}/bills/45-1/C-1/`,
        `${origin}/bills/45-1/C-2/`,
      ]);
      expect(http.calls.some((c) => c.request.url.includes('competitor-'))).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
      await competingOutcomes;
      expect(ownUrls()).toHaveLength(4);
    } finally {
      competingBudget.dispose();
    }
  });

  describe('official member ballots', () => {
    type Row = Record<string, unknown> & { number: number };
    type Section = { items: Row[] } & Record<string, unknown>;
    const reason = (name: string) => getMemberTool.errors!.find((entry) => entry.reason === name)!;
    const division = (number: number) =>
      `https://www.ourcommons.ca/Members/en/votes/45/1/${number}`;
    const official179 = {
      session: '45-1',
      number: 179,
      date: '2026-10-20',
      subject: 'Opposition Motion (Affordability crisis)',
      ballot: 'Yes',
      url: division(179),
      source: 'ourcommons',
      officialBallot: 'Yea',
      officialPaired: false,
      billCode: null,
      result: 'Negatived',
      yeas: 153,
      nays: 165,
      paired: 14,
      documentType: 'Supply',
    };
    const official178 = {
      session: '45-1',
      number: 178,
      date: '2026-10-08',
      subject:
        '2nd reading of Bill C-39, An Act respecting certain measures to strengthen the economy',
      ballot: 'No',
      url: division(178),
      source: 'ourcommons',
      officialBallot: 'Nay',
      officialPaired: false,
      billCode: 'C-39',
      result: 'Agreed To',
      yeas: 296,
      nays: 26,
      paired: 10,
      documentType: 'Legislative Process',
    };
    const sessions = () =>
      http.route({
        match: votePicker,
        respond: () =>
          new Response(
            ['45-1', '44-1']
              .map((value) => `<a data-input="parlSession" data-value="${value}">${value}</a>`)
              .join(''),
          ),
      });
    /** Current member 2897 without a verified crosswalk, so only official ballots are read. */
    const officialOnly = (body = realMemberVotes('2897-45-1'), session?: string) => {
      roster([rawPerson(2897)]);
      candidates([]);
      memberVotes('2897', body, session);
    };
    const namePage = `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`;
    const numbers = (data: Record<string, unknown>) =>
      (data.recentVotes as Section).items.map((row) => row.number);
    const emptyNotice =
      "No official ballots matched; the member-votes feed covers one session, the member's latest unless votesSession names another, so change votesSession or remove votesBillCode and retry canparl_get_member, or use canparl_search_votes.";
    /** Notices every officialOnly call carries: no crosswalk, so OpenParliament is unavailable. */
    const officialOnlyNotice = `No verified OpenParliament match uniquely identifies this official ID. An immediate retry will not help. Use recentVotes for official ballots and canparl_search_bills with sponsorPersonId for official sponsored bills. ${someUnavailable}`;
    /** The real feed with division 176 listed ahead of 177 at 177's date-time: only the number orders them. */
    const tied = (() => {
      const rows = realMemberVotes('2897-45-1').split('</MemberVote>');
      const at = rows.findIndex((row) => row.includes('<DecisionDivisionNumber>177<'));
      const [row177 = '', row176 = ''] = rows.slice(at, at + 2);
      const time = (row: string) => /<DecisionEventDateTime>([^<]+)</.exec(row)?.[1] ?? '';
      rows.splice(at, 2, row176.replace(time(row176), time(row177)), row177);
      return rows.join('</MemberVote>');
    })();

    it('replaces OpenParliament ballot hydration with one official request at default limits', async () => {
      roster([rawPerson(2897)]);
      candidates([{ name: 'River Example', url: actor }]);
      json(http, actor, profile({ other_info: { parl_mp_id: ['2897'] }, image: null }));
      page(
        http,
        '/bills/',
        { limit: 100, offset: 0, sponsor_politician: actor },
        Array.from({ length: 5 }, (_, i) => bill(i + 1)),
      );
      for (let i = 1; i <= 5; i++) json(http, `/bills/45-1/C-${i}/`, bill(i, true));
      memberVotes('2897', realMemberVotes('2897-45-1'));
      const data = parity(await call({ personId: '2897' }), getMemberTool);
      const section = data.recentVotes as Section;
      expect(section).toMatchObject({
        status: 'available',
        offset: 0,
        limit: 10,
        total: 25,
        nextOffset: 10,
        hasMore: true,
        failure: null,
      });
      expect(section.items[0]).toEqual(official179);
      expect(section.items[1]).toEqual(official178);
      expect(numbers(data)).toEqual([179, 178, 177, 176, 175, 174, 173, 172, 171, 170]);
      expect(data).toMatchObject({
        appliedFilters: {
          recentVotes: 10,
          votesOffset: 0,
          votesSession: '45-1',
          votesBillCode: null,
        },
        shown: { sponsoredBills: 5, recentVotes: 10 },
        truncated: { sponsoredBills: false, recentVotes: true },
        unavailable: [],
      });
      expect(data.provenance).toContainEqual(
        expect.objectContaining({
          source: 'ourcommons',
          url: memberVotesUrl('2897'),
          cached: false,
        }),
      );
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        namePage,
        `${origin}${actor}`,
        memberVotesUrl('2897'),
        `${origin}/bills/?limit=100&offset=0&sponsor_politician=%2Fpoliticians%2Friver-example%2F`,
        ...Array.from({ length: 5 }, (_, i) => `${origin}/bills/45-1/C-${i + 1}/`),
        rolesUrl('2897'),
      ]);
    });
    it.each<[number, number[], number | null]>([
      [0, [179, 178, 177, 176, 175, 174, 173, 172, 171, 170], 10],
      [10, [169, 158, 159, 146, 147, 130, 131, 82, 81, 80], 20],
      [20, [79, 78, 77, 75, 53], null],
      [25, [], null],
    ])(
      'orders by date-time then number and pages locally at votesOffset %i',
      async (votesOffset, expected, nextOffset) => {
        officialOnly(tied);
        const data = parity(
          await call({ personId: '2897', sponsoredBills: 0, votesOffset }),
          getMemberTool,
        );
        expect(numbers(data)).toEqual(expected);
        expect(data.recentVotes).toMatchObject({
          status: 'available',
          offset: votesOffset,
          limit: 10,
          total: 25,
          nextOffset,
          hasMore: nextOffset !== null,
          failure: null,
        });
        expect(data).toMatchObject({
          shown: { recentVotes: expected.length },
          truncated: { recentVotes: nextOffset !== null },
        });
        expect(data.notice).toBe(
          expected.length ? officialOnlyNotice : `${officialOnlyNotice} ${votesPastEnd}`,
        );
        expect(http.calls.map((c) => c.request.url)).toEqual([
          rosterUrl,
          namePage,
          surnamePage,
          currentListUrl,
          memberVotesUrl('2897'),
          rolesUrl('2897'),
        ]);
      },
    );
    it.each(['c15', 'bill C-15', 'C 15'])(
      'keeps only C-15 ballots for votesBillCode %j, never unlinked rows',
      async (votesBillCode) => {
        officialOnly();
        const data = parity(
          await call({ personId: '2897', sponsoredBills: 0, votesBillCode }),
          getMemberTool,
        );
        expect(numbers(data)).toEqual([82, 81, 80, 79, 78, 77, 75, 53]);
        expect((data.recentVotes as Section).items.every((row) => row.billCode === 'C-15')).toBe(
          true,
        );
        expect(data).toMatchObject({
          recentVotes: { total: 8, nextOffset: null, hasMore: false },
          appliedFilters: { votesBillCode: 'C-15', votesSession: '45-1' },
        });
      },
    );
    it.each<[string, number, number, string]>([
      ['C-15', 10, 8, `${officialOnlyNotice} ${votesPastEnd}`],
      ['C-9999', 10, 0, `${officialOnlyNotice} ${emptyNotice}`],
      ['C-9999', 0, 0, `${officialOnlyNotice} ${emptyNotice}`],
    ])(
      'states no match only for an empty filtered set: votesBillCode %s at votesOffset %i',
      async (votesBillCode, votesOffset, total, notice) => {
        officialOnly();
        const data = parity(
          await call({ personId: '2897', sponsoredBills: 0, votesBillCode, votesOffset }),
          getMemberTool,
        );
        expect(data).toMatchObject({
          recentVotes: { status: 'available', items: [], total, nextOffset: null, hasMore: false },
          appliedFilters: { votesBillCode, votesOffset },
        });
        expect(data.notice).toBe(notice);
      },
    );
    it('returns an available empty section with recovery when no ballot matches the bill', async () => {
      officialOnly();
      const data = parity(
        await call({ personId: '2897', sponsoredBills: 0, votesBillCode: 'C-9999' }),
        getMemberTool,
      );
      expect(data).toMatchObject({
        recentVotes: { status: 'available', items: [], nextOffset: null, failure: null },
        appliedFilters: { votesBillCode: 'C-9999', votesSession: '45-1' },
        notice: expect.stringContaining(emptyNotice),
      });
      expect(data.notice).not.toContain('OpenParliament page');
    });
    it('keeps a nil official date-time as a null date, ordered after dated ballots', async () => {
      officialOnly(
        realMemberVotes('2897-45-1').replace(
          '<DecisionEventDateTime>2026-10-20T15:15:00</DecisionEventDateTime>',
          '<DecisionEventDateTime xsi:nil="true" />',
        ),
      );
      const data = parity(
        await call({ personId: '2897', sponsoredBills: 0, votesOffset: 20 }),
        getMemberTool,
      );
      expect(numbers(data)).toEqual([78, 77, 75, 53, 179]);
      expect((data.recentVotes as Section).items.at(-1)).toEqual({ ...official179, date: null });
    });
    it('relays a nil official tally as null, never 0', async () => {
      officialOnly(
        realMemberVotes('2897-45-1').replace(
          '<DecisionDivisionNumberOfPaired>14</DecisionDivisionNumberOfPaired>',
          '<DecisionDivisionNumberOfPaired xsi:nil="true" />',
        ),
      );
      const data = parity(
        await call({ personId: '2897', sponsoredBills: 0, recentVotes: 1 }),
        getMemberTool,
      );
      expect((data.recentVotes as Section).items).toEqual([{ ...official179, paired: null }]);
    });
    /** Current member 110572 without a verified crosswalk, with the whole 196-division 45-1 feed. */
    const wholeSession = (session?: string) => {
      roster([rawPerson(110572)]);
      candidates([]);
      memberVotes('110572', realMemberVotes('110572-latest'), session);
    };
    it('pages a whole official session 100 rows at a time with its exact count', async () => {
      wholeSession();
      const first = parity(
        await call({ personId: '110572', sponsoredBills: 0, recentVotes: 100 }),
        getMemberTool,
      );
      expect(first).toMatchObject({
        sponsoredBills: { status: 'not_requested', items: [], total: null },
        recentVotes: {
          status: 'available',
          offset: 0,
          limit: 100,
          total: 196,
          nextOffset: 100,
          hasMore: true,
          failure: null,
        },
        appliedFilters: { recentVotes: 100, votesSession: '45-1' },
        shown: { recentVotes: 100 },
        cap: { recentVotes: 100 },
        truncated: { recentVotes: true },
        notice: officialOnlyNotice,
      });
      const rows = (first.recentVotes as Section).items;
      expect(rows[0]).toEqual({
        session: '45-1',
        number: 196,
        date: '2026-11-19',
        subject: 'Budgetary policy',
        ballot: 'Yes',
        url: division(196),
        source: 'ourcommons',
        officialBallot: 'Yea',
        officialPaired: false,
        billCode: null,
        result: 'Agreed To',
        yeas: 162,
        nays: 151,
        paired: 16,
        documentType: 'Ways and means',
      });
      expect(rows.at(-1)?.number).toBe(97);
      const rest = parity(
        await call({ personId: '110572', sponsoredBills: 0, recentVotes: 100, votesOffset: 100 }),
        getMemberTool,
      );
      expect(rest.recentVotes).toMatchObject({
        offset: 100,
        limit: 100,
        total: 196,
        nextOffset: null,
        hasMore: false,
      });
      expect(numbers(rest)).toHaveLength(96);
      expect(numbers(rest).at(-1)).toBe(1);
      expect(new Set([...numbers(first), ...numbers(rest)]).size).toBe(196);
      expect(http.calls.filter((c) => c.request.url === memberVotesUrl('110572'))).toHaveLength(1);
    });
    it.each([0, 9, 20])(
      'counts the nine C-15 ballots of 45-1 at votesOffset %i',
      async (votesOffset) => {
        sessions();
        wholeSession('45-1');
        const data = parity(
          await call({
            personId: '110572',
            sponsoredBills: 0,
            votesSession: '45-1',
            votesBillCode: 'C-15',
            votesOffset,
          }),
          getMemberTool,
        );
        expect(data.recentVotes).toMatchObject({ total: 9, nextOffset: null, hasMore: false });
        expect(numbers(data)).toEqual(votesOffset ? [] : [82, 81, 80, 79, 78, 77, 76, 75, 53]);
        expect(data.notice).toBe(
          votesOffset ? `${officialOnlyNotice} ${votesPastEnd}` : officialOnlyNotice,
        );
      },
    );
    it('types both activity totals as a nonnegative count or null', () => {
      const { recentVotes, sponsoredBills } = getMemberTool.output.shape;
      expect(recentVotes.shape.total.safeParse(196).success).toBe(true);
      expect(recentVotes.shape.total.safeParse(null).success).toBe(true);
      expect(sponsoredBills.shape.total.safeParse(5).success).toBe(true);
      expect(sponsoredBills.shape.total.safeParse(-1).success).toBe(false);
      expect(sponsoredBills.shape.total.safeParse(null).success).toBe(true);
    });
    it('returns an available empty section and a null session for an empty feed', async () => {
      officialOnly(realMemberVotes('empty'));
      const data = parity(await call({ personId: '2897', sponsoredBills: 0 }), getMemberTool);
      expect(data).toMatchObject({
        recentVotes: { status: 'available', items: [], total: 0, nextOffset: null, hasMore: false },
        appliedFilters: { votesSession: null, votesBillCode: null },
        notice: expect.stringContaining(emptyNotice),
      });
    });
    it.each<[string | { parliament: number; session: number }]>([
      ['44-1'],
      [{ parliament: 44, session: 1 }],
    ])('reads verified votesSession %j', async (votesSession) => {
      sessions();
      officialOnly(realMemberVotes('2897-44-1'), '44-1');
      const data = parity(
        await call({ personId: '2897', sponsoredBills: 0, votesSession }),
        getMemberTool,
      );
      expect(numbers(data)).toEqual([925, 924, 918]);
      expect((data.recentVotes as Section).items[0]).toEqual({
        session: '44-1',
        number: 925,
        date: '2024-12-12',
        subject: 'Ninth report of the Standing Committee on Veterans',
        ballot: 'Yes',
        url: 'https://www.ourcommons.ca/Members/en/votes/44/1/925',
        source: 'ourcommons',
        officialBallot: 'Yea',
        officialPaired: false,
        billCode: null,
        result: 'Agreed To',
        yeas: 328,
        nays: 0,
        paired: 0,
        documentType: 'Routine Proceedings',
      });
      expect(data).toMatchObject({ appliedFilters: { votesSession: '44-1' } });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        namePage,
        surnamePage,
        currentListUrl,
        votePicker,
        memberVotesUrl('2897', '44-1'),
        rolesUrl('2897'),
      ]);
    });
    it('relays official Paired ballots unchanged in both vocabularies', async () => {
      sessions();
      roster([rawPerson(88721)]);
      candidates([]);
      memberVotes('88721', realMemberVotes('88721-45-1'), '45-1');
      const data = parity(
        await call({ personId: '88721', sponsoredBills: 0, votesSession: '45-1' }),
        getMemberTool,
      );
      expect(
        (data.recentVotes as Section).items.map(
          ({ number, ballot, officialBallot, officialPaired, billCode }) => ({
            number,
            ballot,
            officialBallot,
            officialPaired,
            billCode,
          }),
        ),
      ).toEqual([
        {
          number: 54,
          ballot: 'Paired',
          officialBallot: 'Paired',
          officialPaired: true,
          billCode: null,
        },
        {
          number: 53,
          ballot: 'Paired',
          officialBallot: 'Paired',
          officialPaired: true,
          billCode: 'C-15',
        },
        {
          number: 52,
          ballot: 'Yes',
          officialBallot: 'Yea',
          officialPaired: false,
          billCode: 'C-241',
        },
      ]);
    });
    it('reads a member who voted while paired as the ballot cast with officialPaired true', async () => {
      sessions();
      roster([rawPerson(89139)]);
      candidates([]);
      memberVotes('89139', realMemberVotes('89139-44-1'), '44-1');
      const data = parity(
        await call({ personId: '89139', sponsoredBills: 0, votesSession: '44-1', recentVotes: 5 }),
        getMemberTool,
      );
      expect(data.recentVotes).toMatchObject({
        status: 'available',
        total: 5,
        nextOffset: null,
        hasMore: false,
        failure: null,
      });
      const items = (data.recentVotes as Section).items;
      expect(
        items.map(({ number, ballot, officialBallot, officialPaired }) => [
          number,
          ballot,
          officialBallot,
          officialPaired,
        ]),
      ).toEqual([
        [324, 'No', 'Nay', false],
        [323, 'Yes', 'Yea', true],
        [322, 'Yes', 'Yea', true],
        [321, 'No', 'Nay', true],
        [320, 'Paired', 'Paired', true],
      ]);
      expect(items[1]).toEqual({
        session: '44-1',
        number: 323,
        date: '2023-05-15',
        subject:
          '3rd reading and adoption of Bill C-13, An Act to amend the Official Languages Act, to enact the Use of French in Federally Regulated Private Businesses Act and to make related amendments to other Acts',
        ballot: 'Yes',
        url: 'https://www.ourcommons.ca/Members/en/votes/44/1/323',
        source: 'ourcommons',
        officialBallot: 'Yea',
        officialPaired: true,
        billCode: 'C-13',
        result: 'Agreed To',
        yeas: 301,
        nays: 1,
        paired: 14,
        documentType: 'Legislative Process',
      });
      expect(data).toMatchObject({ appliedFilters: { votesSession: '44-1' } });
    });
    it('reads an official Yea row that omits its paired flag as officialPaired null', async () => {
      officialOnly(realMemberVotes('2897-45-1').replace('<IsVotePaired>false</IsVotePaired>', ''));
      const data = parity(
        await call({ personId: '2897', sponsoredBills: 0, recentVotes: 1 }),
        getMemberTool,
      );
      expect((data.recentVotes as Section).items).toEqual([
        { ...official179, officialPaired: null },
      ]);
    });
    it('fails a votesSession absent from the divisions picker before reading ballots', async () => {
      sessions();
      roster([rawPerson(2897)]);
      candidates([]);
      const result = await call({ personId: '2897', sponsoredBills: 0, votesSession: '39-1' });
      failure(result, reason('unsupported_vote_session'));
      assertFilterRejection(result, {
        field: 'votesSession',
        rejected: '39-1',
        allowed: ['45-1', '44-1'],
        shape: 'Expected a session in the official House division session index',
      });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        namePage,
        surnamePage,
        currentListUrl,
        votePicker,
      ]);
    });
    it('rejects an impossible votesSession before any request', async () => {
      const result = await call({ personId: '2897', votesSession: '45-0' });
      failure(result, reason('unsupported_vote_session'));
      assertFilterRejection(result, {
        field: 'votesSession',
        rejected: '',
        shape: 'Expected a parliament-session token',
      });
      expect(http.calls).toHaveLength(0);
    });
    it.each<[Record<string, string>, string]>([
      [
        { votesSession: '45/1' },
        'votesSession: Expected a parliament-session token such as 45-1, with positive parliament and session numbers.',
      ],
      [
        { votesBillCode: 'C-015' },
        'votesBillCode: Expected a House or Senate bill code such as C-15, C-15A, or S-1001: C or S, an optional single dash or space, a number without leading zeros, then an optional suffix letter.',
      ],
    ])('rejects %j by its advertised format before any request', async (input, line) => {
      const result = await call({ personId: '2897', ...input });
      assertArgumentRejection(result, { lines: [line], rejected: Object.values(input)[0] ?? '' });
      expect(http.calls).toHaveLength(0);
    });
    it('declares no reason for a votesBillCode shape the schema refuses', () => {
      expect(getMemberTool.errors?.map((entry) => entry.reason)).not.toContain(
        'invalid_vote_filter',
      );
    });
    it("reads a former member's latest session through a slug with one parl_mp_id", async () => {
      json(http, actor, profile({ other_info: { parl_mp_id: ['35933'] }, image: null }));
      roster([rawPerson(2897)]);
      memberVotes('35933', realMemberVotes('35933-latest'));
      const data = parity(await call({ slug: actor, sponsoredBills: 0 }), getMemberTool);
      expect(data).toMatchObject({
        // The slug path reads no all-Parliaments row, so it has no official membership span.
        member: {
          personId: '35933',
          slug: 'river-example',
          current: false,
          from: null,
          to: null,
        },
        appliedFilters: { slug: 'river-example', personId: null, votesSession: '41-2' },
        unavailable: [],
      });
      expect(numbers(data)).toEqual([467, 466, 465]);
      expect((data.recentVotes as Section).items[0]).toMatchObject({
        session: '41-2',
        date: '2015-06-18',
        ballot: 'Yes',
        billCode: 'S-2',
        url: 'https://www.ourcommons.ca/Members/en/votes/41/2/467',
      });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        `${origin}${actor}`,
        rosterUrl,
        memberVotesUrl('35933'),
        rolesUrl('35933'),
      ]);
    });
    it('marks only recentVotes unavailable when the official feed is malformed', async () => {
      roster([rawPerson(2897)]);
      candidates([{ name: 'River Example', url: actor }]);
      json(http, actor, profile({ other_info: { parl_mp_id: ['2897'] }, image: null }));
      page(http, '/bills/', { limit: 100, offset: 0, sponsor_politician: actor }, [bill(1)]);
      json(http, '/bills/45-1/C-1/', bill(1, true));
      memberVotes('2897', realMemberVotes('2897-45-1').replace('<PersonId>2897', '<PersonId>2898'));
      const data = parity(await call({ personId: '2897', sponsoredBills: 1 }), getMemberTool);
      expect(data).toMatchObject({
        member: { personId: '2897', slug: 'river-example', current: true },
        openParliament: { status: 'available' },
        sponsoredBills: { status: 'available', items: [{ billCode: 'C-1' }] },
        recentVotes: {
          status: 'unavailable',
          items: [],
          offset: 0,
          limit: 10,
          total: null,
          nextOffset: null,
          hasMore: false,
          failure: {
            code: 'SerializationError',
            reason: 'enrichment_unavailable',
            retryable: false,
            recovery: expect.stringContaining('canparl_search_votes'),
          },
        },
        unavailable: [
          {
            section: 'recentVotes',
            failure: expect.objectContaining({ code: 'SerializationError' }),
          },
        ],
        appliedFilters: { votesSession: null },
      });
      expect(http.calls.filter((c) => c.request.url === memberVotesUrl('2897'))).toHaveLength(1);
    });
    it('propagates caller cancellation during the official request', async () => {
      const controller = new AbortController();
      roster([rawPerson(2897)]);
      candidates([]);
      http.route({
        match: memberVotesUrl('2897'),
        respond: (request) =>
          new Promise((_resolve, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason), {
              once: true,
            });
            controller.abort();
          }),
      });
      const result = await call({ personId: '2897' }, controller.signal);
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { error: { code: JsonRpcErrorCode.RequestCancelled } },
      });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        rosterUrl,
        namePage,
        surnamePage,
        currentListUrl,
        memberVotesUrl('2897'),
      ]);
    });
    it('labels OpenParliament ballots for a member without one official personId', async () => {
      json(http, actor, profile({ other_info: {}, image: null }));
      page(http, '/votes/ballots/', { limit: 10, offset: 0, politician: actor }, [ballot(1)]);
      // OpenParliament's own tallies for 45-1 division 196 (2026-11-23), which carry no document type.
      json(http, '/votes/45-1/1/', {
        ...vote(1),
        result: 'Passed',
        yea_total: 162,
        nay_total: 151,
        paired_total: 16,
      });
      const data = parity(await call({ slug: actor, sponsoredBills: 0 }), getMemberTool);
      expect((data.recentVotes as Section).items).toEqual([
        {
          session: '45-1',
          number: 1,
          date: '2026-10-19',
          subject: 'Motion\n[subject]',
          ballot: 'Yes',
          url: 'https://openparliament.ca/votes/45-1/1/',
          source: 'openparliament',
          officialBallot: null,
          officialPaired: null,
          billCode: null,
          result: 'Passed',
          yeas: 162,
          nays: 151,
          paired: 16,
          documentType: null,
        },
      ]);
      expect(data).toMatchObject({
        recentVotes: { total: null, nextOffset: null },
        appliedFilters: { votesSession: null, votesBillCode: null },
      });
    });
    it.each([
      [{ votesSession: '45-1' }, { votesSession: '45-1', votesBillCode: null }],
      [{ votesBillCode: 'c15' }, { votesSession: null, votesBillCode: 'C-15' }],
    ])(
      'marks recentVotes unavailable for official filters %j without one official personId',
      async (input, applied) => {
        json(http, actor, profile({ other_info: { parl_mp_id: ['1', '2'] }, image: null }));
        roster([]);
        const data = parity(
          await call({ slug: actor, sponsoredBills: 0, ...input }),
          getMemberTool,
        );
        expect(data).toMatchObject({
          member: { personId: null },
          recentVotes: {
            status: 'unavailable',
            items: [],
            failure: {
              code: 'ServiceUnavailable',
              reason: 'official_identity_unavailable',
              retryable: false,
            },
          },
          appliedFilters: applied,
          notice: expect.stringContaining(
            'votesSession and votesBillCode filter official ballots, which need one official personId; this member has none, so remove them to read OpenParliament ballots.',
          ),
        });
        expect(http.calls.map((c) => c.request.url)).toEqual([`${origin}${actor}`, rosterUrl]);
      },
    );
  });
  describe('former members by official personId', () => {
    const everyone = parliamentRosterUrl('*');
    const urls = () => http.calls.map((c) => c.request.url);
    /** Real current roster (72029, 89156) and all-Parliaments roster (adds 1463, 35933, 58733, 192, 71341). */
    const rosters = () =>
      http.route(
        { match: rosterUrl, respond: () => new Response(realRoster('current')) },
        { match: everyone, respond: () => new Response(realRoster('all')) },
      );
    const named = (name: string, rows: unknown[]) =>
      page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name }, rows);
    it('resolves a former personId on the all-Parliaments roster with official ballots and no guessed slug', async () => {
      rosters();
      const abbott = '/politicians/jim-abbott/';
      const namePage = named('Jim Abbott', [{ name: 'Jim Abbott', url: abbott }]);
      // OpenParliament's jim-abbott profile publishes no parl_mp_id, so it cannot verify 1463.
      json(
        http,
        abbott,
        profile({ url: abbott, name: 'Jim Abbott', other_info: {}, memberships: [], image: null }),
      );
      http.route({
        match: votePicker,
        respond: () =>
          new Response(
            ['45-1', '38-1']
              .map((value) => `<a data-input="s" data-value="${value}">${value}</a>`)
              .join(''),
          ),
      });
      memberVotes('1463', realMemberVotes('1463-38-1'), '38-1');
      const data = parity(
        await call({ personId: '1463', votesSession: '38-1', sponsoredBills: 0 }),
        getMemberTool,
      );
      expect(data).toMatchObject({
        member: {
          personId: '1463',
          slug: null,
          name: 'Jim Abbott',
          party: 'Conservative',
          riding: 'Kootenay—Columbia',
          province: 'British Columbia',
          current: false,
          from: '2008-10-14T00:00:00',
          to: '2011-05-01T23:59:59',
          url: 'https://www.ourcommons.ca/Members/en/1463',
          detailLookup: { personId: '1463' },
        },
        memberships: null,
        openParliament: { status: 'unavailable', reason: 'profile_not_verified' },
        recentVotes: { status: 'available', total: 3, nextOffset: null, hasMore: false },
        appliedFilters: { personId: '1463', slug: null, votesSession: '38-1' },
        unavailable: [{ section: 'openParliament', failure: { reason: 'profile_not_verified' } }],
      });
      expect((data.recentVotes as { items: unknown[] }).items).toEqual([
        {
          session: '38-1',
          number: 190,
          date: '2005-11-28',
          subject: 'Opposition Motion (Confidence in the Government)',
          ballot: 'Yes',
          url: 'https://www.ourcommons.ca/Members/en/votes/38/1/190',
          source: 'ourcommons',
          officialBallot: 'Yea',
          officialPaired: false,
          billCode: null,
          result: 'Agreed To',
          yeas: 171,
          nays: 133,
          paired: 0,
          documentType: 'Supply',
        },
        expect.objectContaining({ number: 189, officialBallot: 'Yea' }),
        expect.objectContaining({ number: 188, ballot: 'No', officialBallot: 'Nay' }),
      ]);
      expect(urls()).toEqual([
        rosterUrl,
        everyone,
        namePage,
        `${origin}${abbott}`,
        votePicker,
        memberVotesUrl('1463', '38-1'),
        rolesUrl('1463'),
      ]);
    });
    it('verifies a former member through the unchanged crosswalk', async () => {
      rosters();
      const cannan = '/politicians/ron-cannan/';
      const namePage = named('Ron Cannan', [{ name: 'Ron Cannan', url: cannan }]);
      json(
        http,
        cannan,
        profile({
          url: cannan,
          name: 'Ron Cannan',
          other_info: { parl_mp_id: ['35933'] },
          memberships: [],
          image: null,
        }),
      );
      memberVotes('35933', realMemberVotes('35933-latest'));
      const data = parity(await call({ personId: '35933', sponsoredBills: 0 }), getMemberTool);
      expect(data).toMatchObject({
        member: {
          personId: '35933',
          slug: 'ron-cannan',
          name: 'Ron Cannan',
          riding: 'Kelowna—Lake Country',
          current: false,
          from: '2011-05-02T00:00:00',
          to: '2015-10-18T23:59:59',
          detailLookup: { personId: '35933' },
        },
        openParliament: { status: 'available', reason: null },
        appliedFilters: { personId: '35933', votesSession: '41-2' },
        unavailable: [],
      });
      expect(
        (data.recentVotes as { items: { number: number }[] }).items.map((row) => row.number),
      ).toEqual([467, 466, 465]);
      expect(urls()).toEqual([
        rosterUrl,
        everyone,
        namePage,
        `${origin}${cannan}`,
        memberVotesUrl('35933'),
        rolesUrl('35933'),
      ]);
    });
    it('keeps member_not_found for a personId in neither roster, after reading both', async () => {
      rosters();
      failure(await call({ personId: '99' }), getMemberTool.errors![1]!);
      expect(urls()).toEqual([rosterUrl, everyone]);
    });
    it('reads a current personId from the current roster alone, with its sitting membership span', async () => {
      rosters();
      const namePage = named('Dan Albas', []);
      const surname = page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', family_name: 'Albas' },
        [],
      );
      // A sitting member's empty name tiers read the current list; this one lists no one.
      http.route({
        match: currentListUrl,
        respond: () =>
          Response.json({ objects: [], pagination: { offset: 0, limit: 500, next_url: null } }),
      });
      const data = parity(await call({ personId: '72029', ...disabled }), getMemberTool);
      expect(data).toMatchObject({
        member: {
          personId: '72029',
          current: true,
          riding: 'Okanagan Lake West—South Kelowna',
          from: '2025-04-28T00:00:00',
          to: null,
        },
      });
      expect(urls()).toEqual([rosterUrl, namePage, surname, currentListUrl, rolesUrl('72029')]);
    });
    it('keeps a digit-only slug equal to a former personId as an OpenParliament ID', async () => {
      rosters();
      json(http, '/politicians/192/', numericProfile('192', { name: 'Unrelated Numeric' }));
      const data = parity(await call({ slug: '192', ...disabled }), getMemberTool);
      expect(data).toMatchObject({
        member: { personId: null, slug: '192', name: 'Unrelated Numeric', current: null },
        appliedFilters: { slug: '192', personId: null },
      });
      expect(urls()).toEqual([rosterUrl, `${origin}/politicians/192/`, everyone]);
      expect(data.notice).toBe(
        `192 was read as OpenParliament's Unrelated Numeric; it is also the official personId of former MP Denis Coderre. For that member, call canparl_get_member with personId 192. ${someUnavailable}`,
      );
    });
    it.each<[string, () => Response]>([
      ['HTTP 404', () => new Response('', { status: 404 })],
      ['HTTP 429 on every attempt', () => new Response('', { status: 429 })],
      [
        'a bot-check HTML page served with 200 on every attempt',
        () =>
          new Response(
            '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>',
          ),
      ],
      [
        'a body that ends after the former member’s row',
        () => {
          const all = realRoster('all');
          const close = '</MemberOfParliament>';
          const end = all.indexOf(close, all.indexOf('<PersonId>192</PersonId>')) + close.length;
          return new Response(all.slice(0, end));
        },
      ],
    ])(
      'answers a digit-only slug equal to a former personId without the disclosure when the all-Parliaments read fails with %s',
      async (_case, respond) => {
        http.route(
          { match: rosterUrl, respond: () => new Response(realRoster('current')) },
          { match: everyone, respond },
        );
        json(http, '/politicians/192/', numericProfile('192', { name: 'Unrelated Numeric' }));
        const data = parity(await call({ slug: '192', ...disabled }), getMemberTool);
        expect(data).toMatchObject({
          member: { personId: null, slug: '192', name: 'Unrelated Numeric', current: null },
          appliedFilters: { slug: '192', personId: null },
        });
        expect(data.notice).toBe(someUnavailable);
        expect(urls()).toContain(everyone);
        expect((data.provenance as { url: string }[]).map((source) => source.url)).not.toContain(
          everyone,
        );
      },
    );
    it("keeps the slug profile's own personId for official ballots beside the disclosure", async () => {
      rosters();
      // 192 is Denis Coderre's personId; this OpenParliament profile records Ron Cannan's 35933.
      json(
        http,
        '/politicians/192/',
        numericProfile('192', { other_info: { parl_mp_id: ['35933'] } }),
      );
      memberVotes('35933', realMemberVotes('35933-latest'));
      const data = parity(
        await call({ slug: '192', sponsoredBills: 0, recentVotes: 150 }),
        getMemberTool,
      );
      expect(data).toMatchObject({
        member: { personId: '35933', slug: '192', current: false, from: null, to: null },
        recentVotes: { status: 'available', limit: 100, total: 3 },
        appliedFilters: { slug: '192', personId: null, votesSession: '41-2' },
        unavailable: [],
      });
      expect(data.notice).toBe(
        "192 was read as OpenParliament's Numeric Example; it is also the official personId of former MP Denis Coderre. For that member, call canparl_get_member with personId 192. recentVotes 150 exceeds the per-call maximum of 100; returned up to 100.",
      );
      expect(urls()).toEqual([
        rosterUrl,
        `${origin}/politicians/192/`,
        everyone,
        memberVotesUrl('35933'),
        rolesUrl('35933'),
      ]);
    });
    it('routes a digit-only slug holding no profile but a former personId to its personId', async () => {
      rosters();
      http.route({
        match: `${origin}/politicians/1463/`,
        respond: new Response('', { status: 404 }),
      });
      failure(await call({ slug: '1463', ...disabled }), {
        ...getMemberTool.errors![1]!,
        recovery:
          "The slug value matches no OpenParliament profile, but its digits are a former MP's official personId; call canparl_get_member with those digits as personId.",
      });
      expect(urls()).toEqual([rosterUrl, `${origin}/politicians/1463/`, everyone]);
    });
    it('fails an empty all-Parliaments roster as unavailable instead of member_not_found', async () => {
      http.route(
        { match: rosterUrl, respond: () => new Response(realRoster('current')) },
        { match: everyone, respond: () => new Response(realRoster('empty')) },
      );
      const result = await call({ personId: '1463', ...disabled });
      failure(
        result,
        getMemberTool.errors!.find((entry) => entry.reason === 'roster_unavailable')!,
      );
      expect(urls()).toEqual([rosterUrl, everyone, everyone, everyone]);
    });
    it('describes former personIds on the tool, the input, and member_not_found', () => {
      expect(getMemberTool.description).toContain('official personId, current or former');
      expect(getMemberTool.input.shape.personId.description).toContain('former member');
      expect(getMemberTool.errors![1]!.when).toContain('all-Parliaments roster');
    });
  });
});
