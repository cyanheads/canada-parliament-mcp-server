/** @fileoverview House HTTP transport, cache and budget contracts. @module tests/services/ourcommons/ourcommons-service.test */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CallBudget, createRequestContext } from '@/domain/request-context.js';
import { OurCommonsService } from '@/services/ourcommons/ourcommons-service.js';
import {
  parliamentRosterUrl,
  realMemberVotes,
  realPostalLookup,
  realRoster,
  rolesUrl,
  rolesXml,
  rosterPicker,
} from '../../fixtures/member-tools/harness.js';

const base = 'https://www.ourcommons.ca/Members/en';
const picker = `${base}/votes`;
const roster = `${base}/search/xml`;
const listing = `${base}/votes/xml?s=45-1`;
const detail = `${base}/votes/45/1/901/xml`;
const html =
  '<!-- synthetic --!><a data-input="s" data-value="all">All</a><a data-input="s" data-value="45-1">Synthetic session</a>';
const person =
  '<PersonId>9001</PersonId><PersonOfficialFirstName>River</PersonOfficialFirstName><PersonOfficialLastName>Example</PersonOfficialLastName>';
const identity =
  '<ParliamentNumber>45</ParliamentNumber><SessionNumber>1</SessionNumber><DecisionDivisionNumber>901</DecisionDivisionNumber>';
const xmlMembers = `<ArrayOfMemberOfParliament><MemberOfParliament>${person}</MemberOfParliament></ArrayOfMemberOfParliament>`;
const xmlVotes = `<ArrayOfVote><Vote>${identity}</Vote></ArrayOfVote>`;
const xmlParticipants = `<ArrayOfVoteParticipant><VoteParticipant>${identity}${person}<VoteValueName>Yea</VoteValueName></VoteParticipant></ArrayOfVoteParticipant>`;

describe('OurCommonsService network boundary', () => {
  let http: ReturnType<typeof createFetchMock>;
  let service: OurCommonsService;
  let budget: CallBudget;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-20T00:00:00Z'));
    http = createFetchMock();
    http.install();
    service = new OurCommonsService({ userAgent: 'synthetic-test-agent' });
    budget = createRequestContext(createMockContext());
  });
  afterEach(() => {
    budget.dispose();
    service.dispose();
    http.restore();
    vi.useRealTimers();
  });
  const settle = async <T>(promise: Promise<T>) => {
    const outcome = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(20_001);
    const result = await outcome;
    if ('error' in result) throw result.error;
    return result.value;
  };
  const sessions = () => http.route({ match: picker, respond: new Response(html) });
  it('keys successful role reads by member and leaves malformed profiles uncached', async () => {
    http.route(
      { match: rolesUrl('1'), once: true, respond: new Response(rolesXml('2')) },
      { match: rolesUrl('1'), respond: new Response(rolesXml('1')) },
      { match: rolesUrl('2'), respond: new Response(rolesXml('2')) },
    );
    await expect(settle(service.listMemberRoles('1', budget))).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
    });
    for (const id of ['1', '2']) {
      const pending = service.listMemberRoles(id, budget);
      await vi.advanceTimersByTimeAsync(500);
      expect((await pending).provenance).toMatchObject([{ url: rolesUrl(id), cached: false }]);
      expect((await service.listMemberRoles(id, budget)).provenance).toMatchObject([
        { url: rolesUrl(id), cached: true },
      ]);
    }
    expect(http.calls).toHaveLength(3);
    expect(() => service.listMemberRoles('1/2', budget)).toThrow();
  });

  it('does not retry an official 403 or cache the failure', async () => {
    http.route(
      {
        match: roster,
        once: true,
        respond: new Response('<html>Access denied</html>', { status: 403 }),
      },
      { match: roster, respond: new Response(xmlMembers) },
    );
    await expect(settle(service.listMembers(budget))).rejects.toMatchObject({
      data: { status: 403 },
    });
    expect(http.calls).toHaveLength(1);
    expect((await settle(service.listMembers(budget))).data).toHaveLength(1);
    expect((await service.listMembers(budget)).provenance[0]?.cached).toBe(true);
    expect(http.calls).toHaveLength(2);
  });

  it('classifies a source refusal without exposing the upstream body', async () => {
    http.route({
      match: roster,
      respond: new Response('<html>private refusal marker</html>', { status: 403 }),
    });
    const error = await settle(service.listMembers(budget)).catch((error: unknown) => error);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'OurCommons refused the official data request.',
      data: {
        reason: 'upstream_blocked',
        source: 'ourcommons',
        status: 403,
        retryable: false,
        recovery: { hint: 'Retry OurCommons later for official parliamentary data.' },
      },
    });
    expect(error).not.toHaveProperty('data.body');
    expect(error).not.toHaveProperty('data.responseBody');
    expect(JSON.stringify(error)).not.toContain('private refusal marker');
    expect(http.calls).toHaveLength(1);
  });
  it('bounds cached participant arrays and refetches evicted records', async () => {
    sessions();
    http.route({
      match: (request) => /\/votes\/45\/1\/\d+\/xml$/.test(request.url),
      respond: (request) =>
        new Response(xmlParticipants.replaceAll('901', request.url.split('/').at(-2)!)),
    });
    const load = async (number: number) => {
      budget.dispose();
      budget = createRequestContext(createMockContext());
      const pending = service.getVoteParticipants('45-1', number, budget);
      await vi.advanceTimersByTimeAsync(500);
      return pending;
    };
    for (let number = 1; number <= 257; number++) await load(number);
    const cached = await load(257);
    expect(cached.provenance.at(-1)?.cached).toBe(true);
    const refetched = await load(1);
    expect(refetched.provenance.at(-1)?.cached).toBe(false);
    expect(http.calls.filter((call) => call.request.url.endsWith('/45/1/1/xml'))).toHaveLength(2);
  });

  it('cleans expired participant entries before inserting without evicting the live picker', async () => {
    sessions();
    http.route(
      { match: roster, respond: new Response(xmlMembers) },
      {
        match: (request) => /\/votes\/45\/1\/\d+\/xml$/.test(request.url),
        respond: (request) =>
          new Response(xmlParticipants.replaceAll('901', request.url.split('/').at(-2)!)),
      },
    );
    for (let number = 1; number <= 255; number++) {
      budget.dispose();
      budget = createRequestContext(createMockContext());
      const pending = service.getVoteParticipants('45-1', number, budget);
      await vi.advanceTimersByTimeAsync(500);
      await pending;
    }
    budget.dispose();
    await vi.advanceTimersByTimeAsync(300_001);
    budget = createRequestContext(createMockContext());
    await settle(service.listMembers(budget));
    expect((await service.getVoteSessions(budget)).provenance[0]?.cached).toBe(true);
    expect(http.calls.filter((call) => call.request.url === picker)).toHaveLength(1);
    expect(
      (await settle(service.getVoteParticipants('45-1', 1, budget))).provenance.at(-1)?.cached,
    ).toBe(false);
  });

  it('uses all four fixed canonical routes, complete parsing, headers and manual redirects', async () => {
    sessions();
    http.route(
      { match: roster, respond: new Response(xmlMembers) },
      { match: listing, respond: new Response(xmlVotes) },
      { match: detail, respond: new Response(xmlParticipants) },
    );
    const result = await settle(
      Promise.all([
        service.getVoteSessions(budget),
        service.listMembers(budget),
        service.listVotes('45-1', budget),
        service.getVoteParticipants('45-1', 901, budget),
      ]),
    );
    expect(result[0].data[0]?.session).toBe('45-1');
    expect(result[1].data[0]?.personId).toBe('9001');
    expect(result[2].data[0]?.number).toBe(901);
    expect(result[3].data[0]?.ballot).toBe('Yea');
    expect(new Set(http.calls.map((call) => call.request.url))).toEqual(
      new Set([picker, roster, listing, detail]),
    );
    for (const { request } of http.calls) {
      expect(request.redirect).toBe('manual');
      expect(request.headers.get('user-agent')).toBe('synthetic-test-agent');
      expect(request.headers.get('accept')).toBe(
        request.url === picker ? 'text/html' : 'application/xml',
      );
    }
  });
  it('distinguishes known empty sessions from unsupported ones without guessing URLs', async () => {
    sessions();
    http.route({ match: listing, respond: new Response('<ArrayOfVote/>') });
    expect((await settle(service.listVotes('45-1', budget))).data).toEqual([]);
    const unsupported = service.listVotes('46-1', budget);
    await expect(unsupported).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'session: Expected a session in the official House division session index: "45-1".',
      data: {
        reason: 'unsupported_vote_session',
        retryable: false,
        field: 'session',
        allowed: ['45-1'],
      },
    });
    await expect(unsupported).rejects.not.toHaveProperty('data.session');
    expect(http.calls.map((call) => call.request.url)).toEqual([picker, listing]);
  });
  describe('member votes', () => {
    const latest = `${base}/2897/votes/xml`;
    const pinned = `${base}/2897/votes/xml?s=45-1`;
    const feed = realMemberVotes('2897-45-1');
    it('reads the latest session without a session query and serves the repeat from cache', async () => {
      http.route({ match: latest, respond: () => new Response(feed) });
      const first = await settle(service.listMemberVotes('2897', undefined, budget));
      expect(first.data).toHaveLength(25);
      expect(first.provenance).toEqual([
        { source: 'ourcommons', url: latest, retrievedAt: expect.any(String), cached: false },
      ]);
      const second = await service.listMemberVotes('2897', undefined, budget);
      expect(second.data).toEqual(first.data);
      expect(second.provenance[0]).toMatchObject({
        cached: true,
        retrievedAt: first.provenance[0]?.retrievedAt,
      });
      expect(http.calls.map((call) => call.request.url)).toEqual([latest]);
      expect(http.calls[0]?.request.headers.get('accept')).toBe('application/xml');
      expect(http.calls[0]?.request.redirect).toBe('manual');
    });
    it('verifies a requested session on the picker before reading that session', async () => {
      sessions();
      http.route({ match: pinned, respond: () => new Response(feed) });
      const result = await settle(service.listMemberVotes('2897', '45-1', budget));
      expect(result.data[0]?.session).toBe('45-1');
      expect(result.provenance.map((source) => source.url)).toEqual([picker, pinned]);
      expect(http.calls.map((call) => call.request.url)).toEqual([picker, pinned]);
    });
    it('rejects a session absent from the picker under votesSession without reading ballots', async () => {
      sessions();
      await expect(settle(service.listMemberVotes('2897', '44-1', budget))).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message:
          'votesSession: Expected a session in the official House division session index: "45-1".',
        data: {
          reason: 'unsupported_vote_session',
          retryable: false,
          field: 'votesSession',
          allowed: ['45-1'],
        },
      });
      expect(http.calls.map((call) => call.request.url)).toEqual([picker]);
    });
    it.each(['0', '02897', '2897/../search', '-1', ''])(
      'rejects person ID %j before any HTTP',
      async (personId) => {
        await expect(service.listMemberVotes(personId, undefined, budget)).rejects.toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
        });
        expect(http.calls).toHaveLength(0);
      },
    );
    it('does not cache a feed that answers for another person', async () => {
      http.route(
        { match: latest, once: true, respond: () => new Response(realMemberVotes('35933-latest')) },
        { match: latest, respond: () => new Response(feed) },
      );
      await expect(
        settle(service.listMemberVotes('2897', undefined, budget)),
      ).rejects.toMatchObject({
        data: { reason: 'upstream_response_invalid', field: 'person identity', retryable: false },
      });
      expect((await settle(service.listMemberVotes('2897', undefined, budget))).data).toHaveLength(
        25,
      );
      expect(http.calls).toHaveLength(2);
    });
  });
  describe('Parliament rosters', () => {
    const offered = ['45', '44', '43', '42', '41', '40', '39', '38', '37', '36'];
    const picked = () =>
      http.route({ match: rosterPicker, respond: () => new Response(realRoster('picker')) });
    const urls = () => http.calls.map((call) => call.request.url);
    it('verifies the Parliament on the roster picker, then reads that roster', async () => {
      picked();
      http.route({
        match: parliamentRosterUrl(38),
        respond: () => new Response(realRoster('p38')),
      });
      const result = await settle(service.listParliamentMembers(38, budget));
      expect(result.data).toHaveLength(7);
      expect(result.data.find((row) => row.personId === '25458')).toMatchObject({
        name: 'Belinda Stronach',
        party: 'Liberal',
        from: '2004-06-28T00:00:00',
        to: '2006-01-22T23:59:00',
      });
      expect(result.provenance.map((source) => source.url)).toEqual([
        rosterPicker,
        parliamentRosterUrl(38),
      ]);
      expect(urls()).toEqual([rosterPicker, parliamentRosterUrl(38)]);
      for (const { request } of http.calls)
        expect(request.headers.get('accept')).toBe(
          request.url === rosterPicker ? 'text/html' : 'application/xml',
        );
    });
    it('rejects a Parliament the picker does not offer, listing the offered ones, before any roster request', async () => {
      picked();
      const outcome = settle(service.listParliamentMembers(35, budget));
      await expect(outcome).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message: `parliament: Expected a Parliament the official House roster offers: ${offered.map((value) => `"${value}"`).join(', ')}.`,
        data: { field: 'parliament', allowed: offered },
      });
      expect(urls()).toEqual([rosterPicker]);
    });
    it('keeps the picker six hours and each roster five minutes under its own URL', async () => {
      picked();
      for (const parliament of [38, 41] as const)
        http.route({
          match: parliamentRosterUrl(parliament),
          respond: () => new Response(realRoster(`p${parliament}`)),
        });
      http.route({ match: roster, respond: () => new Response(realRoster('current')) });
      await settle(service.listParliamentMembers(38, budget));
      const p41 = await settle(service.listParliamentMembers(41, budget));
      const current = await settle(service.listMembers(budget));
      expect(p41.data.map((row) => row.personId)).toContain('58733');
      expect(current.data.map((row) => row.personId)).toEqual(['89156', '72029']);
      expect(p41.provenance.map((source) => source.cached)).toEqual([true, false]);
      budget.dispose();
      await vi.advanceTimersByTimeAsync(300_001);
      budget = createRequestContext(createMockContext());
      const again = await settle(service.listParliamentMembers(38, budget));
      expect(again.provenance.map((source) => source.cached)).toEqual([true, false]);
      expect(urls()).toEqual([
        rosterPicker,
        parliamentRosterUrl(38),
        parliamentRosterUrl(41),
        roster,
        parliamentRosterUrl(38),
      ]);
    });
    it('reads every Parliament from a literal p=* without the picker', async () => {
      http.route({
        match: 'https://www.ourcommons.ca/Members/en/search/xml?p=*',
        respond: () => new Response(realRoster('all')),
      });
      const result = await settle(service.listAllMembers(budget));
      expect(result.data.find((row) => row.personId === '1463')).toMatchObject({
        name: 'Jim Abbott',
        riding: 'Kootenay—Columbia',
        party: 'Conservative',
        from: '2008-10-14T00:00:00',
        to: '2011-05-01T23:59:59',
      });
      expect(urls()).toEqual(['https://www.ourcommons.ca/Members/en/search/xml?p=*']);
    });
    it.each([
      ['Parliament', () => service.listParliamentMembers(41, budget), parliamentRosterUrl(41)],
      ['all-Parliaments', () => service.listAllMembers(budget), parliamentRosterUrl('*')],
    ] as const)(
      'fails an empty %s roster as retried unavailable data, never zero members, and caches nothing',
      async (_name, read, url) => {
        picked();
        const empty = { match: url, once: true, respond: () => new Response(realRoster('empty')) };
        http.route(
          empty,
          { ...empty },
          { ...empty },
          {
            match: url,
            respond: () => new Response(realRoster(url.endsWith('*') ? 'all' : 'p41')),
          },
        );
        await expect(settle(read())).rejects.toMatchObject({
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason: 'roster_unavailable', retryable: true },
        });
        expect(urls().filter((entry) => entry === url)).toHaveLength(3);
        expect((await settle(read())).data.length).toBeGreaterThan(0);
        expect(urls().filter((entry) => entry === url)).toHaveLength(4);
      },
    );
    it.each([
      ['the picker', 38, rosterPicker, [rosterPicker]],
      ['a Parliament roster', 38, parliamentRosterUrl(38), [rosterPicker, parliamentRosterUrl(38)]],
      ['the all-Parliaments roster', '*', parliamentRosterUrl('*'), [parliamentRosterUrl('*')]],
    ] as const)(
      'classifies a 403 from %s as upstream_blocked without retry',
      async (_name, parliament, refused, requested) => {
        http.route(
          { match: refused, respond: new Response('<html>refusal</html>', { status: 403 }) },
          { match: rosterPicker, respond: () => new Response(realRoster('picker')) },
        );
        const read =
          parliament === '*'
            ? service.listAllMembers(budget)
            : service.listParliamentMembers(parliament, budget);
        await expect(settle(read)).rejects.toMatchObject({
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { reason: 'upstream_blocked', source: 'ourcommons', status: 403, retryable: false },
        });
        expect(urls()).toEqual(requested);
      },
    );
  });
  describe('postal-code lookup', () => {
    const lookup = (code: string) => `${base}/search/xml?q=${code}`;
    const urls = () => http.calls.map((call) => call.request.url);
    it('reads the current members a complete code names, cached five minutes under its URL', async () => {
      http.route({
        match: lookup('K1A0A6'),
        respond: () => new Response(realPostalLookup('k1a0a6')),
      });
      const first = await settle(service.listPostalCodeMembers('K1A0A6', budget));
      expect(first.data).toEqual([
        expect.objectContaining({ personId: '110572', riding: 'Ottawa Centre', to: null }),
      ]);
      expect(first.provenance).toEqual([
        {
          source: 'ourcommons',
          url: lookup('K1A0A6'),
          retrievedAt: expect.any(String),
          cached: false,
        },
      ]);
      const second = await service.listPostalCodeMembers('K1A0A6', budget);
      expect(second.data).toEqual(first.data);
      expect(second.provenance[0]).toMatchObject({
        cached: true,
        retrievedAt: first.provenance[0]?.retrievedAt,
      });
      budget.dispose();
      await vi.advanceTimersByTimeAsync(300_001);
      budget = createRequestContext(createMockContext());
      const expired = await settle(service.listPostalCodeMembers('K1A0A6', budget));
      expect(expired.provenance[0]?.cached).toBe(false);
      expect(urls()).toEqual([lookup('K1A0A6'), lookup('K1A0A6')]);
      expect(http.calls[0]?.request.headers.get('accept')).toBe('application/xml');
      expect(http.calls[0]?.request.redirect).toBe('manual');
    });
    it('returns every sitting member of a code that spans ridings', async () => {
      http.route({
        match: lookup('K0A1L0'),
        respond: () => new Response(realPostalLookup('k0a1l0')),
      });
      const result = await settle(service.listPostalCodeMembers('K0A1L0', budget));
      expect(result.data.map(({ personId, riding }) => [personId, riding])).toEqual([
        ['122850', 'Carleton'],
        ['110459', 'Kanata'],
      ]);
    });
    it('answers a code no sitting member represents with no rows, from one request, and caches it', async () => {
      http.route({
        match: lookup('Z9Z9Z9'),
        respond: () => new Response(realPostalLookup('z9z9z9')),
      });
      expect((await settle(service.listPostalCodeMembers('Z9Z9Z9', budget))).data).toEqual([]);
      const again = await service.listPostalCodeMembers('Z9Z9Z9', budget);
      expect(again).toMatchObject({ data: [], provenance: [{ cached: true }] });
      expect(urls()).toEqual([lookup('Z9Z9Z9')]);
    });
    it.each([
      'K1A 0A6',
      'k1a0a6',
      'K1A',
      'K1A0A',
      'K1A0A67',
      '1A1A1A',
      '',
      'K1A0A6&p=*',
      'K1A0A6/../votes',
    ])('rejects non-canonical code %j before any HTTP', async (code) => {
      await expect(service.listPostalCodeMembers(code, budget)).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
      });
      expect(http.calls).toHaveLength(0);
    });
    it('fails a 403 as upstream_blocked without retry, a cached failure, or the unfiltered roster', async () => {
      http.route(
        {
          match: lookup('K1A0A6'),
          once: true,
          respond: new Response('<html>refusal</html>', { status: 403 }),
        },
        { match: lookup('K1A0A6'), respond: () => new Response(realPostalLookup('k1a0a6')) },
      );
      await expect(settle(service.listPostalCodeMembers('K1A0A6', budget))).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'upstream_blocked', source: 'ourcommons', status: 403, retryable: false },
      });
      expect(urls()).toEqual([lookup('K1A0A6')]);
      const retried = await settle(service.listPostalCodeMembers('K1A0A6', budget));
      expect(retried.provenance[0]?.cached).toBe(false);
      expect(urls()).toEqual([lookup('K1A0A6'), lookup('K1A0A6')]);
    });
    it.each([
      [
        'an exhausted 5xx',
        () => new Response('', { status: 503 }),
        { code: JsonRpcErrorCode.ServiceUnavailable, data: { status: 503 } },
        [3, 3],
      ],
      [
        'an exhausted 429',
        () => new Response('', { status: 429 }),
        { code: JsonRpcErrorCode.RateLimited, data: { status: 429 } },
        [3, 3],
      ],
      [
        'a bot-check HTML page served with 200 on every attempt',
        () =>
          new Response(
            '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>',
          ),
        {
          code: JsonRpcErrorCode.ServiceUnavailable,
          message: 'House source returned HTML instead of XML. (failed after 3 attempts)',
        },
        [3, 3],
      ],
      [
        'a 404',
        () => new Response('', { status: 404 }),
        { code: JsonRpcErrorCode.NotFound, data: { status: 404 } },
        [1, 1],
      ],
      [
        'a malformed body',
        () => new Response('<ArrayOfMemberOfParliament><MemberOfParliament/>'),
        {
          code: JsonRpcErrorCode.SerializationError,
          data: { reason: 'upstream_response_invalid', retryable: false },
        },
        [1, 1],
      ],
      [
        'a stalled body',
        (request: Request) =>
          new Response(
            new ReadableStream({
              start(controller) {
                request.signal.addEventListener(
                  'abort',
                  () => controller.error(request.signal.reason),
                  { once: true },
                );
              },
            }),
          ),
        { code: JsonRpcErrorCode.Timeout },
        [1, 3],
      ],
    ] as const)(
      'fails %s with its baseline code and only lookup requests',
      async (_name, respond, error, [fewest, most]) => {
        http.route({ match: lookup('K1A0A6'), respond });
        await expect(settle(service.listPostalCodeMembers('K1A0A6', budget))).rejects.toMatchObject(
          error,
        );
        expect(new Set(urls())).toEqual(new Set([lookup('K1A0A6')]));
        expect(urls().length).toBeGreaterThanOrEqual(fewest);
        expect(urls().length).toBeLessThanOrEqual(most);
      },
    );
  });
  it('spaces distinct HTTP starts by at least 250ms', async () => {
    const starts: number[] = [];
    http.route(
      {
        match: roster,
        respond: () => {
          starts.push(Date.now());
          return new Response(xmlMembers);
        },
      },
      {
        match: picker,
        respond: () => {
          starts.push(Date.now());
          return new Response(html);
        },
      },
    );
    await settle(Promise.all([service.listMembers(budget), service.getVoteSessions(budget)]));
    expect(starts).toHaveLength(2);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(250);
  });
  it('keeps the picker for six hours and refetches it after expiry', async () => {
    sessions();
    await settle(service.getVoteSessions(budget));
    budget.dispose();
    await vi.advanceTimersByTimeAsync(300_001);
    budget = createRequestContext(createMockContext());
    expect((await service.getVoteSessions(budget)).provenance[0]?.cached).toBe(true);
    expect(http.calls).toHaveLength(1);
    budget.dispose();
    await vi.advanceTimersByTimeAsync(21_600_001);
    budget = createRequestContext(createMockContext());
    expect((await settle(service.getVoteSessions(budget))).provenance[0]?.cached).toBe(false);
    expect(http.calls).toHaveLength(2);
  });
  it.each(['045-01', '45-1/../../secret', 'https://evil.test'])(
    'rejects noncanonical session %s before any HTTP',
    async (session) => {
      await expect(service.listVotes(session, budget)).rejects.toThrow();
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid division number %s without a detail request',
    async (number) => {
      sessions();
      await expect(settle(service.getVoteParticipants('45-1', number, budget))).rejects.toThrow();
      expect(http.calls.map((call) => call.request.url)).toEqual([picker]);
    },
  );
  it('returns typed detail 404 and does not cache it', async () => {
    sessions();
    http.route(
      { match: detail, once: true, respond: new Response('', { status: 404 }) },
      { match: detail, respond: new Response(xmlParticipants) },
    );
    await expect(settle(service.getVoteParticipants('45-1', 901, budget))).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'vote_not_found' },
    });
    expect((await settle(service.getVoteParticipants('45-1', 901, budget))).data).toHaveLength(1);
    expect(http.calls).toHaveLength(3);
  });
  it('retries unavailable empty detail and reports it without fabricating ballots', async () => {
    sessions();
    http.route({ match: detail, respond: new Response('<ArrayOfVoteParticipant/>') });
    await expect(settle(service.getVoteParticipants('45-1', 901, budget))).rejects.toMatchObject({
      data: { reason: 'vote_detail_unavailable', retryable: true },
    });
    expect(http.calls.filter((call) => call.request.url === detail)).toHaveLength(3);
  });
  it('retains retrieval timestamps and isolates successful cached records', async () => {
    http.route({ match: roster, respond: new Response(xmlMembers) });
    const first = await settle(service.listMembers(budget));
    const timestamp = first.provenance[0]?.retrievedAt;
    first.data[0]!.name = 'Mutated';
    first.data[0]!.detailLookup.personId = 'Mutated';
    first.provenance[0]!.url = 'https://synthetic.test/mutated';
    const second = await service.listMembers(budget);
    expect(second.data[0]).toMatchObject({
      name: 'River Example',
      detailLookup: { personId: '9001' },
    });
    expect(second.provenance[0]).toMatchObject({
      retrievedAt: timestamp,
      cached: true,
      url: roster,
    });
    expect(http.calls).toHaveLength(1);
  });
  it('does not cache malformed responses or substitute expired success', async () => {
    http.route(
      { match: roster, once: true, respond: new Response('<bad/>') },
      { match: roster, once: true, respond: new Response(xmlMembers) },
      { match: roster, respond: new Response('<bad/>') },
    );
    await expect(settle(service.listMembers(budget))).rejects.toThrow();
    expect((await settle(service.listMembers(budget))).data).toHaveLength(1);
    budget.dispose();
    await vi.advanceTimersByTimeAsync(300_001);
    budget = createRequestContext(createMockContext());
    await expect(settle(service.listMembers(budget))).rejects.toMatchObject({
      data: { reason: 'upstream_response_invalid', retryable: false },
    });
    expect(http.calls).toHaveLength(3);
  });
  it('retries transient HTML through the production parser', async () => {
    http.route(
      { match: roster, once: true, respond: new Response('<html>Temporary outage</html>') },
      { match: roster, respond: new Response(xmlMembers) },
    );
    expect((await settle(service.listMembers(budget))).data).toHaveLength(1);
    expect(http.calls).toHaveLength(2);
  });
  it('honors Retry-After and exhausts only three 5xx attempts', async () => {
    const starts: number[] = [];
    http.route(
      {
        match: roster,
        once: true,
        respond: () => {
          starts.push(Date.now());
          return new Response('', { status: 429, headers: { 'retry-after': '4' } });
        },
      },
      {
        match: roster,
        respond: () => {
          starts.push(Date.now());
          return new Response(xmlMembers);
        },
      },
    );
    await settle(service.listMembers(budget));
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(4000);
    http.route({ match: picker, respond: new Response('', { status: 503 }) });
    await expect(settle(service.getVoteSessions(budget))).rejects.toThrow();
    expect(http.calls.filter((call) => call.request.url === picker)).toHaveLength(3);
  });
  it('rejects redirects without following a foreign or loopback destination', async () => {
    http.route({
      match: roster,
      respond: new Response('', { status: 302, headers: { location: 'http://127.0.0.1/private' } }),
    });
    await expect(settle(service.listMembers(budget))).rejects.toThrow();
    expect(http.calls.every((call) => call.request.url === roster)).toBe(true);
  });
  it('cancels outstanding and queued work without more network starts', async () => {
    budget.dispose();
    const caller = new AbortController();
    budget = createRequestContext(createMockContext({ signal: caller.signal }));
    http.route({
      match: roster,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) =>
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          }),
        ),
    });
    const outcome = service.listMembers(budget).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(http.calls).toHaveLength(1);
  });
  it('shares the remaining upstream budget instead of restarting its clock', async () => {
    await vi.advanceTimersByTimeAsync(44_900);
    http.route({
      match: roster,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) =>
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          }),
        ),
    });
    const outcome = service.listMembers(budget).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(101);
    expect(await outcome).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(http.calls).toHaveLength(1);
  });
  it('sheds excess waiters without retrying or dispatching them later', async () => {
    budget.dispose();
    const caller = new AbortController();
    budget = createRequestContext(createMockContext({ signal: caller.signal }));
    http.route({
      match: roster,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    const active = service.listMembers(budget).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(250);
    const second = service.listMembers(budget).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(250);
    const queued = Array.from({ length: 20 }, () =>
      service.listMembers(budget).catch((error: unknown) => error),
    );
    const rejected: unknown[] = [];
    const overflow = service.listMembers(budget).catch((error: unknown) => {
      rejected.push(error);
      return error;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: {
        reason: 'pacer_shed',
        shedKind: 'queue_full',
        queueDepth: 20,
        retryAfter: expect.any(Number),
      },
    });
    expect(http.calls).toHaveLength(2);
    caller.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    for (const error of await Promise.all([active, second, ...queued]))
      expect(error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(await overflow).toMatchObject({ code: JsonRpcErrorCode.RateLimited });
    expect(http.calls).toHaveLength(2);
  });
  it('times out stalled response bodies within the operation deadline', async () => {
    http.route({
      match: roster,
      respond: (request) =>
        new Response(
          new ReadableStream({
            start(controller) {
              request.signal.addEventListener(
                'abort',
                () => controller.error(request.signal.reason),
                { once: true },
              );
            },
          }),
        ),
    });
    await expect(settle(service.listMembers(budget))).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
    });
    expect(http.calls.length).toBeLessThanOrEqual(3);
  });
});
