/** @fileoverview Shared slug-input resolution through the verified current-member crosswalk, and the former-member disclosure. @module tests/tools/member-identity.test */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CallBudget, createRequestContext } from '@/domain/request-context.js';
import type { Source } from '@/domain/schemas.js';
import {
  crosswalkProfile,
  findFormerMember,
  formerMemberNotice,
  formerMemberRecovery,
  resolvePolitician,
} from '@/mcp-server/tools/definitions/_member-identity.js';
import type { PoliticianProfile } from '@/services/openparliament/index.js';
import type { RosterMember } from '@/services/ourcommons/index.js';
import {
  type CapturedPersonId,
  capturedMembers,
  currentListUrl,
  realCrosswalkRoster,
  realCurrentList,
  routeCapturedMember,
} from '../fixtures/member-tools/crosswalk.js';
import {
  actor,
  collection,
  json,
  origin,
  page,
  parliamentRosterUrl,
  profile,
  rawPerson,
  realRoster,
  rosterUrl,
  settle,
  setup,
  teardown,
} from '../fixtures/member-tools/harness.js';

const namePage = `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`;
const everyoneUrl = parliamentRosterUrl('*');

describe('resolvePolitician', () => {
  let http: ReturnType<typeof setup>;
  let budget: CallBudget;
  beforeEach(() => {
    http = setup();
    budget = createRequestContext(createMockContext());
  });
  afterEach(() => {
    budget.dispose();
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
  /** The captured current list, which holds no row for the synthetic riding. */
  const capturedList = () =>
    http.route({ match: currentListUrl, respond: () => Response.json(realCurrentList()) });
  const candidate = (personIds: string[]) => {
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, [
      { name: 'River Example', url: actor },
    ]);
    json(http, actor, profile({ other_info: { parl_mp_id: personIds } }));
  };
  const resolve = async (slug: string) => {
    const provenance: Source[] = [];
    const resolution = await settle(resolvePolitician(slug, budget, provenance));
    return {
      resolved: resolution.profile,
      former: resolution.formerMember,
      provenance: provenance.map((source) => source.url),
    };
  };
  /** The captured all-Parliaments roster: former 192 Coderre and 1463 Abbott, sitting 72029 Albas. */
  const everyone = () =>
    http.route({ match: everyoneUrl, respond: new Response(realRoster('all')) });
  const urls = () => http.calls.map((c) => c.request.url);

  it('preserves a unique exact recorded-name and ID match before broadened profile matches', async () => {
    roster(2897);
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, [
      { name: 'River Example', url: actor },
      { name: 'River Example', url: '/politicians/variant-example/' },
    ]);
    json(http, actor, profile({ other_info: { parl_mp_id: ['2897'] } }));
    json(
      http,
      '/politicians/variant-example/',
      profile({
        url: '/politicians/variant-example/',
        name: 'River A. Example',
        other_info: { parl_mp_id: ['2897'] },
      }),
    );
    expect((await resolve('2897')).resolved?.slug).toBe('river-example');
    expect(urls()).toHaveLength(4);
  });

  it('preserves a successful exact-name crosswalk when the same page contains an accent/initial variant', async () => {
    roster(2897);
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, [
      { name: 'River Example', url: actor },
      { name: 'Rivér A. Example', url: '/politicians/variant-example/' },
    ]);
    json(http, actor, profile({ other_info: { parl_mp_id: ['2897'] } }));
    expect((await resolve('2897')).resolved?.slug).toBe('river-example');
    expect(urls()).toEqual([rosterUrl, namePage, `${origin}${actor}`]);
  });

  it.each([`André${' A.'.repeat(10_000)}`, 'André\nA.\nB.'])(
    'compares long and linebreak names without mutating published values',
    async (first) => {
      const name = `${first} Example`;
      http.route({
        match: rosterUrl,
        respond: new Response(
          collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [
            rawPerson(2897, { PersonOfficialFirstName: first }),
          ]),
        ),
      });
      page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name }, [
        { name, url: actor },
      ]);
      json(http, actor, profile({ name, other_info: { parl_mp_id: ['2897'] } }));
      const { resolved } = await resolve('2897');
      expect(resolved?.name).toBe(name);
      expect(new URL(urls()[1]!).searchParams.get('name')).toBe(name);
      expect(urls()).toHaveLength(3);
    },
  );

  it.each([
    'empty',
    'four',
    'continuation',
    'single',
    'ambiguous',
    'wrong-id',
    'unrelated',
    'duplicate',
  ] as const)(
    'keeps surname discovery complete, unique, and ID-verified for %s',
    async (scenario) => {
      roster(2897);
      page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', name: 'River Example' },
        [],
      );
      const count =
        scenario === 'empty' ? 0 : scenario === 'four' ? 4 : scenario === 'ambiguous' ? 2 : 1;
      const rows = Array.from({ length: count }, (_, i) => ({
        name: 'River Example',
        url: `/politicians/candidate-${i}/`,
      }));
      if (scenario === 'duplicate') rows.push(...rows);
      page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', family_name: 'Example' },
        rows,
        scenario === 'continuation' ? 4 : null,
      );
      if (!['four', 'continuation', 'empty'].includes(scenario))
        for (let i = 0; i < count; i++)
          json(
            http,
            `/politicians/candidate-${i}/`,
            profile({
              url: `/politicians/candidate-${i}/`,
              name: scenario === 'unrelated' ? 'Different Person' : 'River Example',
              other_info: { parl_mp_id: [scenario === 'wrong-id' ? '1' : '2897'] },
            }),
          );
      capturedList();
      const { resolved } = await resolve('2897');
      expect(resolved?.slug ?? null).toBe(
        ['duplicate', 'single'].includes(scenario) ? 'candidate-0' : null,
      );
      // No verified name candidate reads the current list, which has no row for this riding.
      const listRead = !['duplicate', 'single', 'ambiguous'].includes(scenario);
      expect(urls()).toHaveLength(
        3 + (['four', 'continuation', 'empty'].includes(scenario) ? 0 : count) + Number(listRead),
      );
      expect(urls().includes(currentListUrl)).toBe(listRead);
    },
  );

  it('stops before profile verification when two complete surname pages exceed three unique candidates', async () => {
    http.route({
      match: rosterUrl,
      respond: new Response(
        collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [
          rawPerson(2897, { PersonOfficialLastName: 'Éxample' }),
        ]),
      ),
    });
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Éxample' }, []);
    for (const [family_name, start] of [
      ['Éxample', 0],
      ['Example', 2],
    ] as const)
      page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', family_name },
        [start, start + 1].map((i) => ({
          name: 'River Example',
          url: `/politicians/candidate-${i}/`,
        })),
      );
    capturedList();
    expect((await resolve('2897')).resolved).toBeNull();
    expect(urls()).toHaveLength(5);
    expect(urls()[4]).toBe(currentListUrl);
  });

  it('propagates cancellation in surname discovery without starting profile verification', async () => {
    budget.dispose();
    const caller = new AbortController();
    budget = createRequestContext(createMockContext({ signal: caller.signal }));
    roster(2897);
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, []);
    http.route({
      match: `${origin}/politicians/?limit=4&offset=0&include=all&family_name=Example`,
      respond: () => {
        caller.abort();
        return Response.json({ objects: [], pagination: { offset: 0, limit: 4, next_url: null } });
      },
    });
    await expect(resolve('2897')).rejects.toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    expect(urls()).toHaveLength(3);
  });

  it.each<[string, string, string, string[], boolean]>([
    ['Judy A.', 'Sgro', 'Judy Sgro', ['judy a. sgro'], true],
    ['Alex', 'Tremblay', 'Alexandre Tremblay', ['Alex Tremblay'], true],
    ['Andre\u0301', 'Be\u0301langer', 'André Belanger', [], true],
    ['André', 'Bélanger', 'Andre Belanger', [], false],
  ])(
    'discovers and verifies %s %s through bounded surname pages',
    async (first, last, name, aliases, originalHasRow) => {
      http.route({
        match: rosterUrl,
        respond: new Response(
          collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [
            rawPerson(1787, { PersonOfficialFirstName: first, PersonOfficialLastName: last }),
          ]),
        ),
      });
      page(
        http,
        '/politicians/',
        { limit: 4, offset: 0, include: 'all', name: `${first} ${last}` },
        [],
      );
      const params = { limit: 4, offset: 0, include: 'all' };
      const surname = last;
      page(
        http,
        '/politicians/',
        { ...params, family_name: surname },
        originalHasRow ? [{ name, url: actor }] : [],
      );
      if (surname !== 'Sgro' && surname !== 'Tremblay')
        page(http, '/politicians/', { ...params, family_name: 'Belanger' }, [{ name, url: actor }]);
      json(
        http,
        actor,
        profile({ name, other_info: { parl_mp_id: ['1787'], alternate_name: aliases } }),
      );
      const { resolved } = await resolve('1787');
      expect(resolved).toMatchObject({ name, slug: 'river-example', personIds: ['1787'] });
      expect(urls().filter((url) => url === `${origin}${actor}`)).toHaveLength(1);
      expect(urls()).toHaveLength(['Be\u0301langer', 'Bélanger'].includes(surname) ? 5 : 4);
    },
  );

  /**
   * Case, input, routes, resolved slug, former member named, requested URLs, and the retrieved ones.
   * A digit-only value read as an OpenParliament ID reads the all-Parliaments roster unless the
   * resolved profile lists those digits; current personIds and slugs never do.
   */
  it.each<[string, string, () => void, string | null, string | null, string[], string[]]>([
    [
      'a current personId verified by the crosswalk',
      '2897',
      () => {
        roster(2897);
        candidate(['2897']);
      },
      'river-example',
      null,
      [rosterUrl, namePage, `${origin}${actor}`],
      [rosterUrl, namePage, `${origin}${actor}`],
    ],
    [
      'a current personId with no verified profile',
      '2897',
      () => {
        roster(2897);
        candidate(['1']);
        capturedList();
      },
      null,
      null,
      [rosterUrl, namePage, `${origin}${actor}`, currentListUrl],
      [rosterUrl, namePage, `${origin}${actor}`, currentListUrl],
    ],
    [
      'a numeric OpenParliament ID absent from both rosters',
      '5724',
      () => {
        roster(1);
        everyone();
        json(http, '/politicians/5724/', profile({ url: '/politicians/5724/' }));
      },
      '5724',
      null,
      [rosterUrl, `${origin}/politicians/5724/`, everyoneUrl],
      [rosterUrl, `${origin}/politicians/5724/`, everyoneUrl],
    ],
    [
      'a numeric OpenParliament ID whose profile lists its own digits',
      '5724',
      () => {
        roster(1);
        json(
          http,
          '/politicians/5724/',
          profile({ url: '/politicians/5724/', other_info: { parl_mp_id: ['5724'] } }),
        );
      },
      '5724',
      null,
      [rosterUrl, `${origin}/politicians/5724/`],
      [rosterUrl, `${origin}/politicians/5724/`],
    ],
    [
      // Denis Coderre's official personId 192 is another politician's numeric OpenParliament ID.
      'a former personId, which keeps its OpenParliament meaning and names the former member',
      '192',
      () => {
        roster(1);
        everyone();
        json(http, '/politicians/192/', profile({ url: '/politicians/192/' }));
      },
      '192',
      'Denis Coderre',
      [rosterUrl, `${origin}/politicians/192/`, everyoneUrl],
      [rosterUrl, `${origin}/politicians/192/`, everyoneUrl],
    ],
    [
      'a former personId OpenParliament does not have',
      '1463',
      () => {
        roster(1);
        everyone();
        http.route({
          match: `${origin}/politicians/1463/`,
          respond: new Response('', { status: 404 }),
        });
      },
      null,
      'Jim Abbott',
      [rosterUrl, `${origin}/politicians/1463/`, everyoneUrl],
      [rosterUrl, everyoneUrl],
    ],
    [
      // Dan Albas sits; the synthetic current roster lacks him, so the two rosters disagree.
      'a value whose all-Parliaments row still reads as sitting, naming no one',
      '72029',
      () => {
        roster(1);
        everyone();
        json(http, '/politicians/72029/', profile({ url: '/politicians/72029/' }));
      },
      '72029',
      null,
      [rosterUrl, `${origin}/politicians/72029/`, everyoneUrl],
      [rosterUrl, `${origin}/politicians/72029/`, everyoneUrl],
    ],
    [
      'a numeric value answered by another canonical profile',
      '413',
      () => {
        roster(1);
        everyone();
        json(http, '/politicians/413/', profile({ url: '/politicians/other-example/' }));
      },
      null,
      null,
      [rosterUrl, `${origin}/politicians/413/`, everyoneUrl],
      [rosterUrl, everyoneUrl],
    ],
    [
      'a numeric value OpenParliament does not have',
      '99999999',
      () => {
        roster(1);
        everyone();
        http.route({
          match: `${origin}/politicians/99999999/`,
          respond: new Response('', { status: 404 }),
        });
      },
      null,
      null,
      [rosterUrl, `${origin}/politicians/99999999/`, everyoneUrl],
      [rosterUrl, everyoneUrl],
    ],
    [
      'a slug, without the roster',
      'river-example',
      () => json(http, actor, profile()),
      'river-example',
      null,
      [`${origin}${actor}`],
      [`${origin}${actor}`],
    ],
    [
      'a missing slug, without the roster',
      'river-example',
      () => http.route({ match: `${origin}${actor}`, respond: new Response('', { status: 404 }) }),
      null,
      null,
      [`${origin}${actor}`],
      [],
    ],
  ])('resolves %s', async (_case, slug, routes, expected, former, requested, retrieved) => {
    routes();
    const resolution = await resolve(slug);
    expect(resolution.resolved?.slug ?? null).toBe(expected);
    expect(resolution.former?.name ?? null).toBe(former);
    expect(urls()).toEqual(requested);
    expect(resolution.provenance).toEqual(retrieved);
  });
  it('fails on an unavailable roster before any OpenParliament request', async () => {
    http.route({ match: rosterUrl, respond: new Response('<broken/>') });
    await expect(resolve('2897')).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
    });
    expect(urls()).toEqual([rosterUrl]);
  });
  it('propagates a malformed crosswalk page instead of reporting no profile', async () => {
    roster(2897);
    http.route({ match: namePage, respond: Response.json({}) });
    await expect(resolve('2897')).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
    });
    expect(urls()).toEqual([rosterUrl, namePage]);
  });
  it('propagates caller cancellation during a slug lookup instead of reporting no profile', async () => {
    budget.dispose();
    const caller = new AbortController();
    budget = createRequestContext(createMockContext({ signal: caller.signal }));
    http.route({
      match: `${origin}${actor}`,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    const outcome = resolvePolitician('river-example', budget, []).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(urls()).toEqual([`${origin}${actor}`]);
  });
});

describe('former-member disclosure', () => {
  let http: ReturnType<typeof setup>;
  let budget: CallBudget;
  let caller: AbortController;
  beforeEach(() => {
    http = setup();
    caller = new AbortController();
    budget = createRequestContext(createMockContext({ signal: caller.signal }));
  });
  afterEach(() => {
    budget.dispose();
    teardown(http);
  });
  const numericProfile = '/politicians/192/';
  /** Current roster without 192, and 192 answered by an unrelated numeric OpenParliament profile. */
  const primary = () => {
    http.route({
      match: rosterUrl,
      respond: new Response(
        collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [rawPerson(1)]),
      ),
    });
    json(http, numericProfile, profile({ url: numericProfile }));
  };
  const reads = () => http.calls.filter((c) => c.request.url === everyoneUrl).length;
  const resolve192 = async () => {
    const provenance: Source[] = [];
    const resolution = await settle(resolvePolitician('192', budget, provenance));
    return { ...resolution, provenance: provenance.map((source) => source.url) };
  };

  /** The captured all-Parliaments roster through Denis Coderre's whole row, ending between rows. */
  const head = () => {
    const all = realRoster('all');
    const close = '</MemberOfParliament>';
    return all.slice(0, all.indexOf(close, all.indexOf('<PersonId>192</PersonId>')) + close.length);
  };
  /** That head, then a connection reset before the rest of the body. */
  const reset = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(head()));
          controller.error(new TypeError('terminated'));
        },
      }),
    );
  it.each<[string, () => Response | Promise<Response>]>([
    ['HTTP 403', () => new Response('<html>refused</html>', { status: 403 })],
    ['HTTP 404', () => new Response('', { status: 404 })],
    ['HTTP 429 on every attempt', () => new Response('', { status: 429 })],
    ['HTTP 500', () => new Response('', { status: 500 })],
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
    [
      'a bot-check HTML page served with 200 on every attempt',
      () =>
        new Response(
          '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>',
        ),
    ],
    ['a body that ends mid-document', () => new Response(head())],
    ['a body reset mid-stream on every attempt', reset],
    ['malformed XML', () => new Response('<broken/>')],
    ['an empty roster', () => new Response(realRoster('empty'))],
  ])('keeps the primary answer without the disclosure on %s', async (_case, respond) => {
    primary();
    http.route({ match: everyoneUrl, respond });
    const resolution = await resolve192();
    expect(resolution.profile?.slug).toBe('192');
    expect(resolution.formerMember).toBeNull();
    expect(reads()).toBeGreaterThan(0);
    expect(resolution.provenance).toEqual([rosterUrl, `${origin}${numericProfile}`]);
  });

  it('stops a stalled read at its five-second ceiling, well inside the call budget', async () => {
    primary();
    http.route({
      match: everyoneUrl,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    let settled = false;
    const started = Date.now();
    const outcome = resolvePolitician('192', budget, []).finally(() => {
      settled = true;
    });
    // The current roster and profile answer without fake time passing, so the ceiling starts at 0.
    await vi.advanceTimersByTimeAsync(4_999);
    expect(reads()).toBe(1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const resolution = await outcome;
    expect(Date.now() - started).toBe(5_000);
    expect(resolution).toMatchObject({ profile: { slug: '192' }, formerMember: null });
  });

  it('fails the call when the caller cancels during the read', async () => {
    primary();
    http.route({
      match: everyoneUrl,
      respond: () => {
        caller.abort();
        return new Response(realRoster('all'));
      },
    });
    await expect(resolve192()).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(reads()).toBe(1);
  });

  it.each([
    [45_000, null],
    [50_000, JsonRpcErrorCode.Timeout],
  ])(
    'after %ims, degrades on the upstream subdeadline but fails on the call deadline',
    async (elapsed, code) => {
      await vi.advanceTimersByTimeAsync(elapsed);
      const outcome = findFormerMember('192', null, budget, []).then(
        (row) => ({ row }),
        (error: unknown) => ({ error }),
      );
      if (code === null) expect(await outcome).toEqual({ row: null });
      else
        expect(await outcome).toMatchObject({
          error: { code, message: expect.stringContaining('50 second') },
        });
      expect(reads()).toBe(0);
    },
  );

  it('rethrows a programmer error raised inside the read instead of degrading', async () => {
    http.route({ match: everyoneUrl, respond: new Response(realRoster('all')) });
    const frozen: Source[] = Object.freeze<Source[]>([]) as Source[];
    await expect(settle(findFormerMember('192', null, budget, frozen))).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it.each(['river-example', '19a2'])(
    'makes no request for the non-numeric value %j',
    async (value) => {
      expect(await findFormerMember(value, null, budget, [])).toBeNull();
      expect(http.calls).toHaveLength(0);
    },
  );

  it('words the notice and the not-found recovery for each slug input', async () => {
    primary();
    http.route({ match: everyoneUrl, respond: new Response(realRoster('all')) });
    const { profile: read, formerMember } = await resolve192();
    const answered: PoliticianProfile = read!;
    const former = formerMember!;
    expect(formerMemberNotice('192', answered, former, 'politician')).toBe(
      "192 was read as OpenParliament's River Example; it is also the official personId of former MP Denis Coderre. For that member, call canparl_get_member with personId 192 and pass its member.slug as politician; a null member.slug means OpenParliament holds no verified profile.",
    );
    expect(formerMemberNotice('192', answered, former, 'sponsor')).toBe(
      "192 was read as OpenParliament's River Example; it is also the official personId of former MP Denis Coderre. For that member, call canparl_get_member with personId 192 and pass its member.slug as sponsor; a null member.slug means OpenParliament holds no verified profile.",
    );
    expect(formerMemberNotice('192', answered, former, 'slug')).toBe(
      "192 was read as OpenParliament's River Example; it is also the official personId of former MP Denis Coderre. For that member, call canparl_get_member with personId 192.",
    );
    expect(formerMemberRecovery('politician')).toEqual({
      recovery: {
        hint: "The politician value matches no OpenParliament profile, but its digits are a former MP's official personId; call canparl_get_member with those digits as personId and pass its member.slug as politician; a null member.slug means OpenParliament holds no verified profile.",
      },
    });
    expect(formerMemberRecovery('sponsor').recovery.hint).toBe(
      "The sponsor value matches no OpenParliament profile, but its digits are a former MP's official personId; call canparl_get_member with those digits as personId and pass its member.slug as sponsor; a null member.slug means OpenParliament holds no verified profile.",
    );
    expect(formerMemberRecovery('slug').recovery.hint).toBe(
      "The slug value matches no OpenParliament profile, but its digits are a former MP's official personId; call canparl_get_member with those digits as personId.",
    );
  });
});

describe('current-list fallback after the name tiers verify no profile', () => {
  let http: ReturnType<typeof setup>;
  let budget: CallBudget;
  let caller: AbortController;
  const fresh = () => {
    budget?.dispose();
    caller = new AbortController();
    budget = createRequestContext(createMockContext({ signal: caller.signal }));
  };
  beforeEach(() => {
    http = setup();
    fresh();
  });
  afterEach(() => {
    budget.dispose();
    teardown(http);
  });
  const urls = () => http.calls.map((c) => c.request.url);
  /** Resolve under the current budget, advancing fake time past every pacer gap the call needs. */
  const resolve = async (slug: string, advanceMs = 44_000) => {
    const provenance: Source[] = [];
    const pending = resolvePolitician(slug, budget, provenance).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await vi.advanceTimersByTimeAsync(advanceMs);
    const outcome = await pending;
    if ('error' in outcome) throw outcome.error;
    return { resolved: outcome.value.profile, provenance };
  };
  const capturedRoster = () =>
    http.route({ match: rosterUrl, respond: () => new Response(realCrosswalkRoster()) });
  const capturedList = () =>
    http.route({ match: currentListUrl, respond: () => Response.json(realCurrentList()) });

  it.each(Object.entries(capturedMembers))(
    'resolves %s, whose name tiers verify no profile, through its riding on the captured list',
    async (personId, { slug }) => {
      capturedRoster();
      capturedList();
      const sequence = routeCapturedMember(http, personId as CapturedPersonId);
      const { resolved, provenance } = await resolve(personId);
      expect(resolved).toMatchObject({ slug, personIds: [personId] });
      expect(urls()).toEqual([rosterUrl, ...sequence]);
      expect(provenance.map((source) => source.url)).toEqual([rosterUrl, ...sequence]);
    },
  );

  it('serves every crosswalk from one list read for fifteen minutes, then reads it again', async () => {
    capturedRoster();
    capturedList();
    for (const personId of ['71902', '122443', '123418'] as const)
      routeCapturedMember(http, personId);
    expect((await resolve('71902')).resolved?.slug).toBe('michelle-rempel');
    fresh();
    const second = await resolve('122443');
    expect(second.resolved?.slug).toBe('jessica-fancy-landry');
    expect(second.provenance).toContainEqual(
      expect.objectContaining({ url: currentListUrl, cached: true }),
    );
    expect(urls().filter((url) => url === currentListUrl)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    fresh();
    expect((await resolve('123418')).resolved?.slug).toBe('amanpreet-gill');
    expect(urls().filter((url) => url === currentListUrl)).toHaveLength(2);
  });

  it("matches the roster's Halifax West—Peggy's Cove to the list's Halifax West—Peggy’s Cove", async () => {
    const roster = realCrosswalkRoster();
    const list = realCurrentList();
    // The captured pair differs only in its apostrophe, so a byte comparison finds no row.
    expect(roster).toContain("<ConstituencyName>Halifax West—Peggy's Cove</ConstituencyName>");
    expect(JSON.stringify(list)).toContain('"Halifax West—Peggy’s Cove"');
    capturedRoster();
    capturedList();
    // Synthetic misses on both name tiers, so only the riding can reach the profile.
    const params = { limit: 4, offset: 0, include: 'all' };
    page(http, '/politicians/', { ...params, name: 'Lena Metlege Diab' }, []);
    page(http, '/politicians/', { ...params, family_name: 'Diab' }, []);
    const diab = '/politicians/lena-metlege-diab/';
    json(http, diab, {
      url: diab,
      name: 'Lena Metlege Diab',
      other_info: { parl_mp_id: ['109915'] },
    });
    expect((await resolve('109915')).resolved?.slug).toBe('lena-metlege-diab');
    expect(urls().slice(-2)).toEqual([currentListUrl, `${origin}${diab}`]);
  });

  /** Synthetic current member 2897, River Example of Synthetic [riding], Ontario, missed by both name tiers. */
  const missedByName = () => {
    roster2897();
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, []);
    page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', family_name: 'Example' },
      [],
    );
  };
  const roster2897 = () =>
    http.route({
      match: rosterUrl,
      respond: () =>
        new Response(
          collection('ArrayOfMemberOfParliament', 'MemberOfParliament', [rawPerson(2897)]),
        ),
    });
  const namePageUrl = `${origin}/politicians/?limit=4&offset=0&include=all&name=River+Example`;
  const surnameUrl = `${origin}/politicians/?limit=4&offset=0&include=all&family_name=Example`;
  const row = (slug: string, riding = 'Synthetic [riding]', province = 'ON') => ({
    name: 'Listed Name',
    url: `/politicians/${slug}/`,
    current_riding: { name: { en: riding }, province },
  });
  const list = (rows: unknown[], next: string | null = null) =>
    http.route({
      match: currentListUrl,
      respond: () =>
        Response.json({ objects: rows, pagination: { offset: 0, limit: 500, next_url: next } }),
    });
  const listed = (slug: string, personId = '2897', name = 'River Example') =>
    json(http, `/politicians/${slug}/`, {
      url: `/politicians/${slug}/`,
      name,
      other_info: { parl_mp_id: [personId] },
    });

  /** Case, list rows, continuation, profiles routed, resolved slug, and the profiles read after the list. */
  it.each<[string, unknown[], string | null, () => void, string | null, string[]]>([
    ['one verifying riding row', [row('a')], null, () => listed('a'), 'a', ['a']],
    [
      'three riding rows, the last verifying',
      [row('a'), row('b'), row('c')],
      null,
      () => {
        listed('a', '1');
        listed('b', '2897', 'Different Person');
        listed('c');
      },
      'c',
      ['a', 'b', 'c'],
    ],
    ['no riding match', [row('a', 'Other riding')], null, () => listed('a'), null, []],
    ['a riding match in another province', [row('a', undefined, 'QC')], null, () => {}, null, []],
    ['four riding rows', [row('a'), row('b'), row('c'), row('d')], null, () => {}, null, []],
    [
      'a list continuation',
      [row('a')],
      `${currentListUrl.replace('offset=0', 'offset=500')}`,
      () => listed('a'),
      null,
      [],
    ],
    [
      'a riding row whose profile lists another personId',
      [row('a')],
      null,
      () => listed('a', '1'),
      null,
      ['a'],
    ],
    [
      'a riding row whose profile records neither the name nor an alias',
      [row('a')],
      null,
      () => listed('a', '2897', 'Different Person'),
      null,
      ['a'],
    ],
    [
      'two riding rows that both verify',
      [row('a'), row('b')],
      null,
      () => {
        listed('a');
        listed('b');
      },
      null,
      ['a', 'b'],
    ],
  ])(
    'resolves %s to its one verified row or to no profile',
    async (_case, rows, next, profiles, expected, read) => {
      missedByName();
      list(rows, next);
      profiles();
      const { resolved } = await resolve('2897');
      expect(resolved?.slug ?? null).toBe(expected);
      expect(urls()).toEqual([
        rosterUrl,
        namePageUrl,
        surnameUrl,
        currentListUrl,
        ...read.map((slug) => `${origin}/politicians/${slug}/`),
      ]);
    },
  );

  it('reads the list after a continued exact-name page', async () => {
    roster2897();
    page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', name: 'River Example' },
      [{ name: 'River Example', url: '/politicians/candidate-0/' }],
      4,
    );
    list([row('a')]);
    listed('a');
    expect((await resolve('2897')).resolved?.slug).toBe('a');
    expect(urls()).toEqual([rosterUrl, namePageUrl, currentListUrl, `${origin}/politicians/a/`]);
  });

  /** A read that never answers until its request is aborted. */
  const stalled = (request: Request) =>
    new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), {
        once: true,
      });
    });
  /** A read whose headers arrive and whose body then stops until its request is aborted. */
  const stalledBody = (request: Request) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"objects": ['));
          request.signal.addEventListener('abort', () => controller.error(request.signal.reason), {
            once: true,
          });
        },
      }),
    );
  /** River Example (2897) as `missedByName` routes his roster row: sitting, so the tier runs. */
  const sitting: RosterMember = {
    personId: '2897',
    name: 'River Example',
    firstName: 'River',
    lastName: 'Example',
    party: 'Liberal',
    riding: 'Synthetic [riding]',
    province: 'Ontario',
    from: '2025-04-28T00:00:00',
    to: null,
    url: 'https://www.ourcommons.ca/Members/en/2897',
  };
  /** The failure `crosswalkProfile` rejects with, as the fields a caller reads from it. */
  const crosswalkFailure = async (advanceMs = 44_000) => {
    const pending = crosswalkProfile(sitting, budget, []).then(
      (profile) => ({ profile }),
      (error: { code?: number; data?: { reason?: unknown; retryable?: unknown } }) => ({
        code: error.code,
        reason: error.data?.reason,
        retryable: error.data?.retryable,
      }),
    );
    await vi.advanceTimersByTimeAsync(advanceMs);
    return pending;
  };
  const nameTierPages = () => {
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, []);
    page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', family_name: 'Example' },
      [],
    );
  };
  /**
   * Case, response, and the code, `data.reason`, and `data.retryable` it reaches callers with: the
   * failure a name-tier page or profile read of the same response propagates unchanged.
   */
  type SourceFailure = [
    string,
    (request: Request) => Response | Promise<Response>,
    number,
    string | undefined,
    boolean | undefined,
  ];
  const retryDeadline = 'retry_deadline_exceeded';
  const listFailures: SourceFailure[] = [
    [
      'HTTP 403',
      () => new Response('<html>refused</html>', { status: 403 }),
      JsonRpcErrorCode.Forbidden,
      undefined,
      undefined,
    ],
    [
      'HTTP 404',
      () => new Response('', { status: 404 }),
      JsonRpcErrorCode.NotFound,
      undefined,
      undefined,
    ],
    [
      'HTTP 429 on every attempt',
      () => new Response('', { status: 429 }),
      JsonRpcErrorCode.RateLimited,
      undefined,
      undefined,
    ],
    [
      'HTTP 500 on every attempt',
      () => new Response('', { status: 500 }),
      JsonRpcErrorCode.ServiceUnavailable,
      undefined,
      undefined,
    ],
    [
      'HTTP 503 on every attempt',
      () => new Response('', { status: 503 }),
      JsonRpcErrorCode.ServiceUnavailable,
      undefined,
      undefined,
    ],
    ['a read that never answers', stalled, JsonRpcErrorCode.Timeout, retryDeadline, undefined],
    [
      'a body that stalls after its headers',
      stalledBody,
      JsonRpcErrorCode.Timeout,
      retryDeadline,
      undefined,
    ],
    [
      'malformed JSON',
      () => new Response('{'),
      JsonRpcErrorCode.SerializationError,
      undefined,
      false,
    ],
  ];
  it.each(listFailures)(
    'propagates a name-tier read of the same response failing with %s from the list read',
    async (_case, respond, code, reason, retryable) => {
      nameTierPages();
      http.route({ match: currentListUrl, respond });
      expect(await crosswalkFailure()).toEqual({ code, reason, retryable });
      expect(urls().slice(0, 3)).toEqual([namePageUrl, surnameUrl, currentListUrl]);
      expect(
        urls()
          .slice(3)
          .every((url) => url === currentListUrl),
      ).toBe(true);
    },
  );
  it.each(listFailures)(
    'fails as a name-tier page failing with %s does',
    async (_case, respond, code, reason, retryable) => {
      http.route({ match: namePageUrl, respond });
      expect(await crosswalkFailure()).toEqual({ code, reason, retryable });
      expect(urls().every((url) => url === namePageUrl)).toBe(true);
    },
  );

  const ridingProfileFailures: SourceFailure[] = [
    [
      'HTTP 404',
      () => new Response('', { status: 404 }),
      JsonRpcErrorCode.NotFound,
      undefined,
      undefined,
    ],
    [
      'HTTP 429 on every attempt',
      () => new Response('', { status: 429 }),
      JsonRpcErrorCode.RateLimited,
      undefined,
      undefined,
    ],
    [
      'HTTP 500 on every attempt',
      () => new Response('', { status: 500 }),
      JsonRpcErrorCode.ServiceUnavailable,
      undefined,
      undefined,
    ],
    ['a read that never answers', stalled, JsonRpcErrorCode.Timeout, retryDeadline, undefined],
  ];
  it.each(ridingProfileFailures)(
    'propagates a riding row’s profile read failing with %s, as a name candidate’s would',
    async (_case, respond, code, reason, retryable) => {
      nameTierPages();
      list([row('a'), row('b')]);
      listed('b');
      http.route({ match: `${origin}/politicians/a/`, respond });
      expect(await crosswalkFailure()).toEqual({ code, reason, retryable });
      // The failed read ends the tier; the second riding row, which would verify, is never read.
      expect(urls().slice(0, 4)).toEqual([
        namePageUrl,
        surnameUrl,
        currentListUrl,
        `${origin}/politicians/a/`,
      ]);
      expect(urls()).not.toContain(`${origin}/politicians/b/`);
    },
  );

  it.each([
    ['the list read', currentListUrl],
    ['a riding row’s profile read', `${origin}/politicians/a/`],
  ])('reads NotFound from %s as no profile, as from a name-tier read', async (_case, failing) => {
    missedByName();
    http.route({ match: failing, respond: () => new Response('', { status: 404 }) });
    list([row('a')]);
    expect((await resolve('2897')).resolved).toBeNull();
    expect(urls().at(-1)).toBe(failing);
  });

  it('fails on the upstream subdeadline during the list read, at that deadline', async () => {
    await vi.advanceTimersByTimeAsync(40_000);
    missedByName();
    http.route({ match: currentListUrl, respond: stalled });
    let settled = false;
    const pending = resolvePolitician('2897', budget, [])
      .then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      )
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        message: 'Upstream work exceeded its 45 second budget.',
      },
    });
    expect(urls()).toEqual([rosterUrl, namePageUrl, surnameUrl, currentListUrl]);
  });

  it('fails the call when the caller cancels during the list read', async () => {
    missedByName();
    http.route({
      match: currentListUrl,
      respond: () => {
        caller.abort();
        return Response.json(realCurrentList());
      },
    });
    await expect(resolve('2897')).rejects.toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
  });

  it('never reads the list for a former member', async () => {
    page(http, '/politicians/', { limit: 4, offset: 0, include: 'all', name: 'River Example' }, []);
    page(
      http,
      '/politicians/',
      { limit: 4, offset: 0, include: 'all', family_name: 'Example' },
      [],
    );
    const former: RosterMember = {
      personId: '2897',
      name: 'River Example',
      firstName: 'River',
      lastName: 'Example',
      party: 'Liberal',
      riding: 'Synthetic [riding]',
      province: 'Ontario',
      from: '2019-10-21T00:00:00',
      to: '2021-08-15T23:59:59',
      url: 'https://www.ourcommons.ca/Members/en/2897',
    };
    expect(await settle(crosswalkProfile(former, budget, []))).toBeNull();
    expect(urls()).toEqual([namePageUrl, surnameUrl]);
  });
});
