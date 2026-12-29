/**
 * @fileoverview Exact parliamentary identifier and vocabulary normalization tests.
 * @module tests/domain/normalization.test
 */
import {
  JsonRpcErrorCode,
  McpError,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  assertRepresentableText,
  clampCount,
  filterFailure,
  foldText,
  normalizeBillCode,
  normalizeChamber,
  normalizeDate,
  normalizeFilter,
  normalizeNameQuery,
  normalizePostalCode,
  normalizeProvince,
  normalizeSession,
  normalizeSlug,
  normalizeText,
  normalizeVocabulary,
  PROVINCES,
  paginate,
  rejectFilter,
  stripAccents,
  textMatcher,
  validateDateRange,
  vocabularyKey,
} from '@/domain/normalization.js';
import {
  BALLOTS,
  BILL_STATUSES,
  BILL_TYPES,
  extendVocabulary,
  OFFICIAL_BALLOT_ALIASES,
  OFFICIAL_PARTY_ALIASES,
  PARTIES,
  VOTE_DOCUMENT_TYPES,
  VOTE_RESULT_ALIASES,
  VOTE_RESULTS,
} from '@/domain/reference-catalog.js';
import { expectLinearCpu } from '../fixtures/cpu-timing.js';

/** The McpError a synchronous call throws; fails the test when nothing is thrown. */
function rejection(run: () => unknown): McpError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(McpError);
    return error as McpError;
  }
  throw new Error('Expected a rejection.');
}
const quoted = (values: readonly string[]) => values.map((value) => `"${value}"`).join(', ');
/** Text from code points, so combining marks read unambiguously in source. */
const cp = (...points: number[]) => String.fromCodePoint(...points);
/** Whether {@link textMatcher} for `query` accepts `value`. */
const matches = (value: string | null, query: string) => textMatcher('contains', query)(value);
const BILL_SHAPE =
  'Expected a House or Senate bill code such as C-15, C-15A, or S-1001: C or S, an optional single dash or space, a number without leading zeros, then an optional suffix letter.';
const SLUG_SHAPE =
  "Expected an OpenParliament politician slug of lowercase letters, digits, and single hyphens, its /politicians/ path, or its OpenParliament profile URL: member.slug from canparl_get_member, a slug from an includeFormer canparl_search_members row, or a current MP's official personId.";
const POSTAL_SHAPE =
  'Expected a six-character Canadian postal code such as K1A 0A6: letter, digit, letter, an optional single space or dash, then digit, letter, digit.';
/** Every apostrophe variant the local filters and the historical name query read as `'`, by code point. */
const APOSTROPHE_VARIANTS = [0x2018, 0x2019, 0x201b, 0x02bc, 0x0060, 0x00b4, 0x2032, 0xff07].map(
  (point) => [point.toString(16).toUpperCase().padStart(4, '0'), cp(point)] as const,
);
/** Every dash the local filters and the historical name query read as `-`, by code point. */
const DASH_VARIANTS = [0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212].map(
  (point) => [point.toString(16).toUpperCase().padStart(4, '0'), cp(point)] as const,
);

describe('identifier normalization', () => {
  it.each(['45-1', ' 045-01 ', { parliament: 45, session: 1 }])(
    'canonicalizes session %j without inferring a current session',
    (input) => expect(normalizeSession(input)).toBe('45-1'),
  );
  it('leaves omitted sessions unresolved', () => {
    expect(normalizeSession(undefined)).toBeUndefined();
  });
  it.each(['0-1', '45-0', '-1-1', '45-1-2', '4e1-1', '9007199254740992-1'])(
    'rejects invalid session %s',
    (input) => expect(() => normalizeSession(input)).toThrow(),
  );
  it.each([
    ['bill s321', 'S-321'],
    [' c1 ', 'C-1'],
    ['S-99', 'S-99'],
  ])('normalizes bill %s', (input, expected) => expect(normalizeBillCode(input)).toBe(expected));
  it.each(['C-0', 'C-01', 'C--1', 'C-1 extra', 'X-1', 'C-1\nC-2'])(
    'rejects invalid bill %s',
    (input) => expect(() => normalizeBillCode(input)).toThrow(),
  );
  it.each([
    'C 15',
    'c 15',
    'C–15',
    'C‑15',
    'C‐15',
    'C—15',
    'C―15',
    'C−15',
    'C 15',
    'C 15',
    'Bill C 15',
    'bill c–15',
    ' BILL   C-15 ',
  ])('accepts one whitespace or dash separator in %j', (input) =>
    expect(normalizeBillCode(input)).toBe('C-15'),
  );
  it.each(['C - 15', 'C -15', 'C- 15', '15', 'C-015', 'C\n15', 'C\r\n15', 'C––15', 'C_15'])(
    'rejects %j, naming the expected shape without the value',
    (input) => {
      const error = rejection(() => normalizeBillCode(input));
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toBe(BILL_SHAPE);
      expect(error.data ?? {}).toEqual({});
    },
  );
  it.each([
    ['C-15A', 'C-15A'],
    ['c-15a', 'C-15A'],
    ['c15a', 'C-15A'],
    ['C 15A', 'C-15A'],
    ['Bill C–15B', 'C-15B'],
    [' bill c 333a ', 'C-333A'],
    ['C-10B', 'C-10B'],
    ['S-1001', 'S-1001'],
  ])('accepts split-bill suffix letter in %j', (input, expected) =>
    expect(normalizeBillCode(input)).toBe(expected),
  );
  it.each(['C-15AB', 'C-15A1', 'C-15 A', 'C-15-A', 'C-A', 'C-15Á', 'C-15K', 'ſ-15'])(
    'rejects split-bill near-miss %j, stating the optional suffix letter',
    (input) => {
      const error = rejection(() => normalizeBillCode(input));
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toBe(BILL_SHAPE);
    },
  );
  it.each([
    'alex-example',
    '/politicians/alex-example/',
    'https://openparliament.ca/politicians/alex-example/',
    'https://api.openparliament.ca/politicians/alex-example/',
  ])('accepts exact politician reference %s', (input) =>
    expect(normalizeSlug(input)).toBe('alex-example'),
  );
  it.each(['5724', ' 5724 ', '/politicians/5724/', 'https://openparliament.ca/politicians/5724/'])(
    'accepts a numeric OpenParliament politician reference %j',
    (input) => expect(normalizeSlug(input)).toBe('5724'),
  );
  it.each([
    'Alex Example',
    'Alex-Example',
    'https://openparliament.ca.evil.test/politicians/alex-example/',
    'http://openparliament.ca/politicians/alex-example/',
    'https://user@openparliament.ca/politicians/alex-example/',
    'https://openparliament.ca/politicians/alex-example/?x=1',
    '/politicians/alex-example/extra/',
  ])('rejects noncanonical politician reference %s', (input) =>
    expect(() => normalizeSlug(input)).toThrow(),
  );
  it.each(['https://', 'https://[bad]/politicians/alex-example/', 'http:alex'])(
    'rejects an unparseable politician URL %j as a validation failure',
    (input) =>
      expect(rejection(() => normalizeSlug(input)).code).toBe(JsonRpcErrorCode.ValidationError),
  );
});

describe('postal codes', () => {
  it.each([
    'K1A0A6',
    'k1a0a6',
    'K1A 0A6',
    'K1A-0A6',
    ` K1A 0A6 `,
    `K1A${cp(0xa0)}0A6`,
    `K1A${cp(0x2013)}0A6`,
    `K1A${cp(0x2212)}0A6`,
    `K1A${cp(0x3000)}0A6`,
    `${cp(0xa0)}k1A-0a6\n`,
  ])('normalizes %j to K1A0A6', (input) => expect(normalizePostalCode(input)).toBe('K1A0A6'));
  it.each([
    ['z9z 9z9', 'Z9Z9Z9'],
    ['X0A 0H0', 'X0A0H0'],
    ['w1a1a1', 'W1A1A1'],
  ])('keeps letters Canada Post leaves unused: %j as %s', (input, expected) =>
    expect(normalizePostalCode(input)).toBe(expected),
  );
  it.each([
    '',
    'K1A',
    'K1A0A',
    'K1A0A67',
    'K1A  0A6',
    'K1A - 0A6',
    'K1A--0A6',
    '1A1A1A',
    'KK10A6',
    'K1A\t0A6',
    'K1A\n0A6',
    'K1A_0A6',
    'K1A.0A6',
    'K1A0A6 extra',
    'K1A 0A6 K1A 0A6',
    `${cp(0x212a)}1A0A6`,
    `K${cp(0x0661)}A0A6`,
    `${cp(0xff2b)}1A0A6`,
    `K1A${cp(0x200b)}0A6`,
  ])('rejects %j, naming the expected shape without the value', (input) => {
    const error = rejection(() => normalizePostalCode(input));
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe(POSTAL_SHAPE);
    expect(error.data ?? {}).toEqual({});
  });
});

describe('field-named filter rejection', () => {
  it('passes absent and accepted values through unchanged', () => {
    expect(normalizeFilter('billCode', undefined, normalizeBillCode)).toBeUndefined();
    expect(normalizeFilter('billCode', 'c 15', normalizeBillCode)).toBe('C-15');
    expect(
      normalizeFilter('party', ' bloc ', (v) =>
        normalizeVocabulary(v, PARTIES, OFFICIAL_PARTY_ALIASES),
      ),
    ).toBe('Bloc Québécois');
    expect(
      normalizeFilter('result', 'FAILED', (v) =>
        normalizeVocabulary(v, VOTE_RESULTS, VOTE_RESULT_ALIASES),
      ),
    ).toBe('Negatived');
  });
  it.each([
    ['status', (v: string) => normalizeVocabulary(v, BILL_STATUSES), [...BILL_STATUSES]],
    [
      'party',
      (v: string) => normalizeVocabulary(v, PARTIES, OFFICIAL_PARTY_ALIASES),
      [...PARTIES, 'Bloc', 'Green'],
    ],
    [
      'result',
      (v: string) => normalizeVocabulary(v, VOTE_RESULTS, VOTE_RESULT_ALIASES),
      ['Agreed To', 'Negatived', 'Tie', 'Passed', 'Failed'],
    ],
    ['province', normalizeProvince, [...Object.values(PROVINCES), ...Object.keys(PROVINCES)]],
    ['originatingChamber', normalizeChamber, ['House', 'House of Commons', 'Senate']],
  ] as const)('names %s and every accepted value', (field, normalize, allowed) => {
    const error = rejection(() => normalizeFilter(field, 'zz-rejected-zz', normalize));
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe(`${field}: Expected one of ${quoted(allowed)}.`);
    expect(error.data).toEqual({ field, allowed });
    expect(error.cause).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { allowed },
    });
    expect(
      JSON.stringify([error.message, error.data, (error.cause as McpError).data]),
    ).not.toContain('zz-rejected');
  });
  it.each([
    ['billCode', 'Q-77777', normalizeBillCode, BILL_SHAPE],
    ['sponsor', 'Zz Rejected', normalizeSlug, SLUG_SHAPE],
    ['sponsor', 'https://zz.rejected.test/x', normalizeSlug, SLUG_SHAPE],
    ['dateFrom', '2026-02-30', normalizeDate, 'Expected a real calendar date written YYYY-MM-DD.'],
    [
      'billDebated.session',
      '45-0',
      normalizeSession,
      'Expected a parliament-session token such as 45-1, with positive parliament and session numbers.',
    ],
  ] as const)('names %s and its expected shape for %j', (field, rejected, normalize, shape) => {
    const error = rejection(() => normalizeFilter(field, rejected, normalize));
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe(`${field}: ${shape}`);
    expect(error.data).toEqual({ field });
    expect(JSON.stringify([error.message, (error.cause as McpError).data ?? null])).not.toContain(
      rejected,
    );
  });
  it('points a rejected slug at sources that return one, including a current personId', () => {
    const error = rejection(() => normalizeFilter('sponsor', 'Zz Rejected', normalizeSlug));
    expect(error.message).toBe(
      "sponsor: Expected an OpenParliament politician slug of lowercase letters, digits, and single hyphens, its /politicians/ path, or its OpenParliament profile URL: member.slug from canparl_get_member, a slug from an includeFormer canparl_search_members row, or a current MP's official personId.",
    );
  });
  it('names the lower bound when date bounds are reversed', () => {
    const error = rejection(() =>
      normalizeFilter('dateFrom', '2026-10-20', (from) => validateDateRange(from, '2026-10-19')),
    );
    expect(error.message).toBe('dateFrom: Expected a date no later than dateTo.');
    expect(error.data).toEqual({ field: 'dateFrom' });
  });
  it('builds a rejection for a rule no normalizer owns, keeping extra data', () => {
    const error = rejectFilter('slug|personId', 'Expected exactly one of slug or personId.', {
      reason: 'invalid_member_identifier',
    });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'slug|personId: Expected exactly one of slug or personId.',
      data: { reason: 'invalid_member_identifier', field: 'slug|personId' },
    });
  });
  it('never prefixes a field-named rejection twice', () => {
    const inner = rejectFilter('billDebated.code', 'Expected a bill code.');
    expect(
      rejection(() =>
        normalizeFilter('billDebated', 'x', () => {
          throw inner;
        }),
      ),
    ).toBe(inner);
  });
  it('lets failures other than validation pass unchanged', () => {
    const outage = serviceUnavailable('Upstream unavailable.');
    expect(
      rejection(() =>
        normalizeFilter('status', 'x', () => {
          throw outage;
        }),
      ),
    ).toBe(outage);
  });
  it('converts only field-named rejections into typed failure arguments', () => {
    const named = rejection(() =>
      normalizeFilter('status', 'x', (v) => normalizeVocabulary(v, ['Listed'])),
    );
    expect(filterFailure(named)).toEqual([
      'status: Expected one of "Listed".',
      { field: 'status', allowed: ['Listed'] },
      { cause: named },
    ]);
    const shape = rejectFilter('personId', 'Expected digits.', { reason: 'service_reason' });
    expect(filterFailure(shape)).toEqual([shape.message, { field: 'personId' }, { cause: shape }]);
    for (const other of [validationError('Expected nothing.'), new TypeError('boom'), 'text']) {
      let thrown: unknown;
      try {
        filterFailure(other);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(other);
    }
  });
});

describe('source vocabulary and literal matching', () => {
  it.each(Object.entries(PROVINCES))(
    'accepts province abbreviation %s and its full name',
    (code, name) => {
      expect(normalizeProvince(` ${code.toLowerCase()} `)).toBe(name);
      expect(normalizeProvince(name.toUpperCase())).toBe(name);
    },
  );
  it.each(['PQ', 'B.C.', 'Newfoundland', 'Ontari'])('rejects geographic guess %s', (input) => {
    expect(() => normalizeProvince(input)).toThrow();
  });
  it('matches composition, apostrophes, case, and repeated whitespace only', () => {
    expect(normalizeVocabulary(" private  MEMBER'S bill ", BILL_TYPES)).toBe(
      'Private Member’s Bill',
    );
    expect(normalizeVocabulary('BLOC QUE\u0301BE\u0301COIS', PARTIES)).toBe('Bloc Québécois');
    expect(normalizeChamber(' HOUSE OF COMMONS ')).toBe('House');
    expect(normalizeChamber(' senate ')).toBe('Senate');
    expect(() => normalizeChamber('Commons')).toThrow();
    expect(() => normalizeVocabulary('Royal assent', BILL_STATUSES)).toThrow();
  });
  it.each(APOSTROPHE_VARIANTS)(
    'resolves vocabulary values written with apostrophe variant U+%s',
    (_code, apostrophe) => {
      expect(vocabularyKey(` Private  Member${apostrophe}s Bill `)).toBe("private member's bill");
      expect(normalizeVocabulary(`private member${apostrophe}s bill`, BILL_TYPES)).toBe(
        'Private Member’s Bill',
      );
      expect(normalizeVocabulary(`PRIVATE MEMBERS${apostrophe} MOTIONS`, VOTE_DOCUMENT_TYPES)).toBe(
        "Private Members' Motions",
      );
    },
  );
  it.each([
    ['an ʻokina', 0x02bb],
    ['a modifier prime', 0x02b9],
  ])('keeps %s distinct from an apostrophe in vocabulary values', (_case, point) => {
    expect(vocabularyKey(`Member${cp(point)}s`)).toBe(`member${cp(point)}s`);
    expect(() => normalizeVocabulary(`Private Member${cp(point)}s Bill`, BILL_TYPES)).toThrow();
  });
  it('extends observed vocabulary without rewriting canonical or raw source labels', () => {
    const catalog = ['Private Member’s Bill', 'Agreed To'];
    expect(
      extendVocabulary(catalog, [
        null,
        '',
        '  ',
        "PRIVATE MEMBER'S BILL",
        '  New status  ',
        'new STATUS',
      ]),
    ).toEqual([...catalog, 'New status']);
    expect(catalog).toEqual(['Private Member’s Bill', 'Agreed To']);
    expect(VOTE_RESULTS).toEqual(['Agreed To', 'Negatived', 'Tie']);
    expect(OFFICIAL_PARTY_ALIASES).toEqual({ Bloc: 'Bloc Québécois', Green: 'Green Party' });
  });
  it('uses literal Unicode substrings rather than query syntax or fuzzy matches', () => {
    expect(matches('Que\u0301bec [a.*]', 'QUÉBEC')).toBe(true);
    expect(matches('Quebec abc', 'a.*')).toBe(false);
    expect(matches(null, '')).toBe(false);
  });
  it('tests many values against one query, never matching a null value', () => {
    const matcher = textMatcher('contains', 'Loi  sur L’UNITÉ');
    expect(
      [
        "Loi sur l'unité de l'économie canadienne",
        null,
        'Loi sur le cadre national',
        'loi\tsur\r\nl‛unite',
        '',
      ].map(matcher),
    ).toEqual([true, false, false, true, false]);
    const empty = textMatcher('contains', '');
    expect(['', 'anything', null].map(empty)).toEqual([true, true, false]);
  });
});

describe('vocabulary matching on combining-mark runs', () => {
  const CHAMBER_VALUES = ['House', 'House of Commons', 'Senate'];
  /** Reference outcome: every value keyed in full with {@link vocabularyKey}. */
  function plainVocabulary(
    value: string,
    vocabulary: readonly string[],
    aliases: Readonly<Record<string, string>>,
  ): string {
    const key = vocabularyKey(value);
    const target = Object.entries(aliases).find(([alias]) => vocabularyKey(alias) === key)?.[1];
    const targetKey = target === undefined ? key : vocabularyKey(target);
    const match = vocabulary.find((entry) => vocabularyKey(entry) === targetKey);
    const allowed = [...vocabulary, ...Object.keys(aliases)];
    if (!match) throw validationError(`Expected one of ${quoted(allowed)}.`, { allowed });
    return match;
  }
  function plainChamber(value: string): string {
    const key = vocabularyKey(value);
    if (key === 'house' || key === 'house of commons') return 'House';
    if (key === 'senate') return 'Senate';
    throw validationError(`Expected one of ${quoted(CHAMBER_VALUES)}.`, {
      allowed: CHAMBER_VALUES,
    });
  }
  /** The resolved value, or the rejection's code, message, and data, serialized for comparison. */
  const outcome = (resolve: () => string): string => {
    try {
      return JSON.stringify({ match: resolve() });
    } catch (error) {
      const { code, message, data } = error as McpError;
      return JSON.stringify({ code, message, data });
    }
  };
  /** Every filter vocabulary, plus upstream-shaped labels whose keys keep combining-mark runs. */
  const CATALOGS: [readonly string[], Readonly<Record<string, string>>][] = [
    [PARTIES, OFFICIAL_PARTY_ALIASES],
    [Object.values(PROVINCES), PROVINCES],
    [BILL_TYPES, {}],
    [BILL_STATUSES, {}],
    [VOTE_RESULTS, VOTE_RESULT_ALIASES],
    [VOTE_DOCUMENT_TYPES, {}],
    [BALLOTS, OFFICIAL_BALLOT_ALIASES],
    [
      extendVocabulary(PARTIES, [
        `Parti x${cp(0x0323, 0x0302, 0x0304, 0x0306)}`,
        `Stack ${cp(0x0f73).repeat(6)}`,
        `Κόμμα ${cp(0x1f82)}`,
      ]),
      {},
    ],
  ];
  const POOLS = [
    cp(0x0301),
    cp(0x0327, 0x0301),
    cp(0x0f73),
    cp(0x0f71, 0x0f72),
    cp(0x0bbe),
    cp(0x064b, 0x0323, 0x0591, 0x0302, 0x0304, 0x0306, 0x0342, 0x0483, 0x0345, 0x0903, 0x20dd),
  ];
  let seed = 7;
  const random = (bound: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed % bound;
  };
  const marks = (length: number, pool: string) => {
    const units = [...pool];
    return Array.from({ length }, (_, index) => units[(index + random(2)) % units.length]).join('');
  };
  const variants = (value: string) => [
    value,
    value.normalize('NFD'),
    value.toUpperCase(),
    value.toUpperCase().normalize('NFD'),
    ` ${value.replaceAll(' ', ' \t ')}\n`,
    value.replace(/['’]/g, (quote) => (quote === "'" ? '’' : "'")),
  ];
  /** Each variant as written and with a mark run of each length and pool inserted at a random point. */
  const candidates = (values: readonly string[], lengths: readonly number[]) =>
    values.flatMap((value) =>
      variants(value).flatMap((variant) => {
        const units = [...variant];
        return [
          variant,
          ...lengths.flatMap((length) =>
            POOLS.map((pool) => {
              const at = random(units.length + 1);
              return [...units.slice(0, at), marks(length, pool), ...units.slice(at)].join('');
            }),
          ),
        ];
      }),
    );
  /** Run lengths either side of eight marks, of the twelve-mark entry run, and of its bound. */
  const LENGTHS = [1, 3, 8, 9, 12, 13, 56, 57];

  /**
   * A synchronous sweep: a wall-clock timeout cannot stop it early and only fails a loaded host
   * after every comparison passed, so it runs with timeout 0, as the timing suites do.
   */
  it('resolves every catalog value, variant, and mark-run insertion as a full keying does', {
    timeout: 0,
  }, () => {
    let compared = 0;
    let matched = 0;
    const differences: string[] = [];
    const compare = (value: string, plain: () => string, resolve: () => string) => {
      const expected = outcome(plain);
      if (outcome(resolve) !== expected) differences.push(JSON.stringify(value));
      compared++;
      if (expected.startsWith('{"match"')) matched++;
    };
    for (const [vocabulary, aliases] of CATALOGS)
      for (const value of candidates([...vocabulary, ...Object.keys(aliases)], LENGTHS))
        compare(
          value,
          () => plainVocabulary(value, vocabulary, aliases),
          () => normalizeVocabulary(value, vocabulary, aliases),
        );
    for (const value of candidates(CHAMBER_VALUES, LENGTHS))
      compare(
        value,
        () => plainChamber(value),
        () => normalizeChamber(value),
      );
    expect(differences).toEqual([]);
    expect(compared).toBeGreaterThan(20_000);
    expect(matched).toBeGreaterThan(450);
  });

  it('matches a value whose combining-mark run is as long as the run its entry keeps', () => {
    const entry = `Stack ${cp(0x0f73).repeat(6)}`;
    // Twelve marks in one run: more than eight, within the bound the entry's twelve-mark key sets.
    expect(normalizeVocabulary(`STACK ${cp(0x0f71, 0x0f72).repeat(6)}`, ['Liberal', entry])).toBe(
      entry,
    );
    expect(normalizeVocabulary(`stack ${cp(0x0f73).repeat(6)}`, ['Liberal', entry])).toBe(entry);
  });

  it.each([
    [
      'party',
      `Liberal${cp(0x0327, 0x0301).repeat(5_000)}`,
      (value: string) => normalizeVocabulary(value, PARTIES, OFFICIAL_PARTY_ALIASES),
      [...PARTIES, 'Bloc', 'Green'],
    ],
    ['originatingChamber', `Senate${cp(0x0f73).repeat(5_000)}`, normalizeChamber, CHAMBER_VALUES],
  ] as const)(
    'rejects %s holding a long combining-mark run with its field and accepted values',
    (field, value, normalize, allowed) => {
      const error = rejection(() => normalizeFilter(field, value, normalize));
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toBe(`${field}: Expected one of ${quoted(allowed)}.`);
      expect(error.data).toEqual({ field, allowed });
    },
  );
});

/**
 * Several cases here are synchronous sweeps: a wall-clock timeout cannot stop one early and only
 * fails a loaded host after every comparison passed, so the block runs with timeout 0, as the
 * timing suites do.
 */
describe('accent-, dash-, quote-, and whitespace-insensitive substring filters', {
  timeout: 0,
}, () => {
  /** The comparison every local text filter made before the fold: NFC and en-CA lowercase. */
  const plainMatch = (value: string, query: string) =>
    normalizeText(value).includes(normalizeText(query));
  /**
   * Values as published by the House roster, the 44-1 and 45-1 LEGISinfo list feeds, the 45-1 House
   * divisions feed, and OpenParliament Hansard text (captured 2026-10-31).
   */
  const REAL = [
    'Mélanie Joly',
    'Dominic LeBlanc',
    'Yves-François Blanchet',
    'Élisabeth Brière',
    'Beauséjour',
    'Regina—Lewvan',
    'Saint-Maurice—Champlain',
    'Scarborough—Guildwood—Rouge Park',
    "Loi sur l'unité de l'économie canadienne",
    'Loi modifiant la Loi sur l’efficacité énergétique',
    'Loi sur le cadre national sur les troubles du spectre de l’alcoolisation fœtale',
    'Federal Law–Civil Law Harmonization Act, No. 4',
    'Loi modifiant le Code criminel (méfait — biens religieux)',
    '2nd reading of Bill C-264, An Act to repeal certain restrictions on shipping',
    'one motion in amendment standing on the Notice Paper for the report stage of Bill C‑8. The Chair has received a request from the member for Beauharnois—Salaberry—Soulanges—',
    'he meets with people who have been freed after overseas ordeals. “I always try to defer to meeting with more people rather than fewer people.... ',
    'the Final Self-Government Agreement for the Tlegohli Got’ine and to make consequential amendments',
  ];

  it.each([
    ['an unaccented name', 'Mélanie Joly', 'Melanie Joly'],
    ['an unaccented riding', 'Beauséjour', 'Beausejour'],
    ['a hyphen for an em dash', 'Regina—Lewvan', 'Regina-Lewvan'],
    ['a spaced riding', 'Rosemont—La Petite-Patrie', 'Rosemont La Petite Patrie'],
    ['a literal left edge', 'Rosemont—La Petite-Patrie', '-La Petite Patrie'],
    ['a literal right edge', 'Rosemont—La Petite-Patrie', 'Rosemont La Petite-'],
    ['a space in the source', 'Rosemont—La Petite-Patrie', '-La-Petite-Patrie'],
    ['both edges after a miss', 'a b c d—a—b c—d', '-b-c-'],
    ['mixed separators', 'ÉCOLE  — -\n123', 'ecole 123'],
    ['astral letters and digits', '𐐀—９', '𐐀 ９'],
    ['mixed punctuation', 'No. (C-) Bill C‑4', '(C-) Bill C 4'],
    ['an unaccented title word', "Loi sur l'unité de l'économie canadienne", 'economie'],
    ['a curly apostrophe for a straight one', "Loi sur l'unité", 'Loi sur l’unité'],
    ['a straight apostrophe for a curly one', 'Canada’s', "Canada's"],
    ['oe for the œ ligature', 'l’œuvre', 'oeuvre'],
    ['OE for the uppercase ligature', 'ŒUVRE', 'oeuvre'],
    ['a doubled space', 'Loi sur', 'Loi  sur'],
    ['a tab, no-break space, and line break', 'Loi sur les Indiens', 'Loi\tsur les\r\nIndiens'],
    ['a hyphen for a non-breaking hyphen', 'Bill C‑4, An Act', 'Bill C-4, An Act'],
    ['a non-breaking hyphen for a hyphen', 'Bill C-4, An Act', 'Bill C‑4, An Act'],
    ['a hyphen for an en dash and a minus sign', 'Law–Civil −1', 'Law-Civil -1'],
    ['straight double quotes for curly ones', '“I always try”', '"I always try"'],
    ['stacked combining marks', 'ȩ́té', 'ETE'],
    ['a dotted capital I', 'İstanbul', 'istanbul'],
  ])('matches %s that the plain comparison missed', (_case, value, query) => {
    expect(plainMatch(value, query)).toBe(false);
    expect(matches(value, query)).toBe(true);
  });

  it.each(APOSTROPHE_VARIANTS)(
    'matches a straight apostrophe and apostrophe variant U+%s in either direction',
    (_code, apostrophe) => {
      const pasted = `d${apostrophe}Entremont`;
      expect(plainMatch("Chris d'Entremont", pasted)).toBe(false);
      expect(matches("Chris d'Entremont", pasted)).toBe(true);
      expect(matches(`Chris ${pasted}`, "d'entremont")).toBe(true);
      expect(matches(`Chris ${pasted}`, 'd’Entremont')).toBe(true);
    },
  );

  it.each([
    ['guillemets for straight quotes', '«flotte»', '"flotte"'],
    ['ae for æ', 'æ', 'ae'],
    ['ss for ß', 'ß', 'ss'],
    ['fi for the ﬁ compatibility ligature', 'ﬁscal', 'fiscal'],
    ['2 for a superscript two', 'x²', 'x2'],
    ['an apostrophe for an ʻokina or a modifier prime', 'Hawaiʻi Canadaʹs', "'"],
    ['a hyphen for an underscore, tilde, or period', 'C_4 C~4 C.4', 'C-4'],
    ['a different base letter', 'Beauséjour', 'Beausijour'],
    ['a trailing dash', 'Québec Centre', 'Québec-'],
    ['a missing separator', 'Regina—Lewvan', 'ReginaLewvan'],
    ['a punctuation-adjacent dash', 'No. (C ) Bill C‑4', '(C-) Bill C 4'],
    ['a mixed right edge', 'Rosemont—La Petite Patrie', 'Rosemont La Petite-'],
    ['a mixed left edge', 'Rosemont La Petite-Patrie', '-La Petite Patrie'],
  ])('keeps %s distinct', (_case, value, query) => {
    expect(matches(value, query)).toBe(false);
  });

  it('strips combining marks after canonical decomposition, leaving bases decomposed', () => {
    expect(stripAccents('Élisabeth Brière')).toBe('Elisabeth Briere');
    expect(stripAccents(`e${'̧́'.repeat(3)}`)).toBe('e');
    expect(stripAccents('한')).toBe('한');
  });

  it('keeps vocabulary filters accent-sensitive', () => {
    expect(() => normalizeVocabulary('Bloc Quebecois', PARTIES)).toThrow();
    expect(normalizeVocabulary('bloc québécois', PARTIES)).toBe('Bloc Québécois');
  });

  /** A decomposed slice can isolate only marks, which used to match every value. */
  function rejectsMarkSlice(query: string) {
    if (!query.trim() || previousFold(query).trim()) return false;
    expect(() => textMatcher('contains', query)).toThrow('contains: Expected searchable text');
    return true;
  }

  /** Queries drawn from `sources`, as written, uppercased, and decomposed, at the given lengths. */
  function supersetMisses(
    sources: readonly string[],
    values: readonly string[],
    lengths: number[],
  ) {
    const plainValues = values.map(normalizeText);
    const misses: string[] = [];
    let accepted = 0;
    for (const source of sources)
      for (const variant of [source, source.toUpperCase(), source.normalize('NFD')])
        for (let start = 0; start < variant.length; start++)
          for (const length of lengths) {
            if (start + length > variant.length) break;
            const query = variant.slice(start, start + length);
            if (rejectsMarkSlice(query)) continue;
            const plainQuery = normalizeText(query);
            for (const [index, value] of values.entries()) {
              if (!plainValues[index]?.includes(plainQuery)) continue;
              accepted++;
              if (!matches(value, query)) misses.push(`${JSON.stringify(query)} in ${value}`);
            }
          }
    return { accepted, misses };
  }

  it.each([
    ['accented and decomposed letters', 'Élisabeth Brière Çóte ȩ́te İstanbul'],
    ['ligatures', 'l’Œuvre de l’œuvre, oeuvre'],
    ['dashes', 'Regina—Lewvan C‑4 a‐b‒c–d―e−f-g'],
    ['single quotes', "Canada’s ‘own’ Canada's"],
    ['double quotes', '“shadow fleet” "shadow fleet"'],
    ['whitespace', 'Loi \t sur\r\nles Indiens et  　 la'],
  ])('still matches every %s substring the plain comparison matched', (_class, sample) => {
    const lengths = Array.from({ length: sample.length }, (_, index) => index + 1);
    const { accepted, misses } = supersetMisses([sample], [sample], lengths);
    expect(misses).toEqual([]);
    expect(accepted).toBeGreaterThan(sample.length * 10);
  });

  it('still matches every real-value substring the plain comparison matched', () => {
    const { accepted, misses } = supersetMisses(REAL, REAL, [1, 3, 8, 21]);
    expect(misses).toEqual([]);
    expect(accepted).toBeGreaterThan(10_000);
  });

  /** The fold before every apostrophe variant read as `'`: only U+2018 and U+2019 did. */
  const previousFold = (value: string) =>
    stripAccents(value.toLocaleLowerCase('en-CA'))
      .replace(/œ/g, 'oe')
      .replace(/[‐-―−]/g, '-')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s+/gu, ' ');
  /** Values and queries of the cases above, plus a name and title holding each apostrophe variant. */
  const FOLD_CASES = [
    ...REAL,
    'Mélanie Joly Regina—Lewvan l’œuvre Loi sur  les Indiens Bill C‑4, An Act Law–Civil −1',
    '“I always try” ȩ́té İstanbul «flotte» æ ß ﬁscal x² Hawaiʻi Canadaʹs C_4 C~4 C.4',
    ...APOSTROPHE_VARIANTS.flatMap(([, apostrophe]) => [
      `Chris d${apostrophe}Entremont`,
      `Loi sur l${apostrophe}unité de l${apostrophe}ÉCONOMIE`,
    ]),
  ];

  it('folds as before except that every apostrophe variant reads as a straight one', () => {
    const variants = new RegExp(`[${APOSTROPHE_VARIANTS.map(([, a]) => a).join('')}]`, 'g');
    for (const value of FOLD_CASES)
      for (const form of [value, value.toUpperCase(), value.normalize('NFD')])
        expect(foldText(form)).toBe(previousFold(form).replace(variants, "'"));
  });

  it('still matches every substring of the fold cases the previous fold matched', () => {
    const before = FOLD_CASES.map(previousFold);
    const misses: string[] = [];
    let accepted = 0;
    for (const source of FOLD_CASES)
      for (const variant of [source, source.toUpperCase(), source.normalize('NFD')])
        for (let start = 0; start < variant.length; start++)
          for (const length of [1, 2, 5, 13]) {
            if (start + length > variant.length) break;
            const query = variant.slice(start, start + length);
            if (rejectsMarkSlice(query)) continue;
            const folded = previousFold(query);
            for (const [index, value] of FOLD_CASES.entries()) {
              if (!before[index]?.includes(folded)) continue;
              accepted++;
              if (!matches(value, query)) misses.push(`${JSON.stringify(query)} in ${value}`);
            }
          }
    expect(misses).toEqual([]);
    expect(accepted).toBeGreaterThan(50_000);
  });

  it('matches short slices as literal text with interchangeable internal separators', () => {
    const differences: string[] = [];
    let compared = 0;
    let matched = 0;
    for (const source of FOLD_CASES)
      for (const variant of [source, source.toUpperCase(), source.normalize('NFD')])
        for (let start = 0; start < variant.length; start += 5) {
          const query = variant.slice(start, start + 9);
          const matcher = textMatcher('contains', query);
          // Independent oracle for these short slices. Escape all the literal parts.
          const pattern = foldText(query)
            .split(/(?<=[\p{L}\p{Nd}])[- ]+(?=[\p{L}\p{Nd}])/u)
            .map((part) => RegExp.escape(part))
            .join('[- ]+');
          const expectedMatch = new RegExp(pattern);
          for (const value of [...FOLD_CASES, null]) {
            const expected = value !== null && expectedMatch.test(foldText(value));
            if (matcher(value) !== expected)
              differences.push(`${JSON.stringify(query)} in ${value}`);
            compared++;
            if (expected) matched++;
          }
        }
    expect(differences).toEqual([]);
    expect(compared).toBeGreaterThan(30_000);
    expect(matched).toBeGreaterThan(3_000);
  });

  it.each([
    [`u${cp(0x0903)}Σ`, 'Σ'],
    [`uΣ${cp(0x0903)}a`, 'ς'],
  ])('still matches %j for %j, as the plain comparison did', (value, query) => {
    expect(plainMatch(value, query)).toBe(true);
    expect(matches(value, query)).toBe(true);
  });
});

describe('historical name queries', () => {
  it.each(APOSTROPHE_VARIANTS)('reads apostrophe variant U+%s as a straight one', (_code, a) =>
    expect(normalizeNameQuery(`d${a}Entremont`)).toBe("d'Entremont"),
  );
  it.each(DASH_VARIANTS)('reads dash U+%s as a hyphen-minus', (_code, dash) =>
    expect(normalizeNameQuery(`Fancy${dash}Landry`)).toBe('Fancy-Landry'),
  );
  it.each([
    ['two spaces', 'Stephen  Harper'],
    ['a tab', 'Stephen\tHarper'],
    ['a no-break space', `Stephen${cp(0xa0)}Harper`],
    ['an em space beside a narrow no-break space', `Stephen${cp(0x2003, 0x202f)}Harper`],
    ['an ideographic space', `Stephen${cp(0x3000)}Harper`],
    ['a line break', 'Stephen\r\nHarper'],
    ['surrounding whitespace', `${cp(0xa0)} Stephen Harper\t${cp(0xfeff)}`],
  ])('reads %s as one space, trimmed', (_case, input) =>
    expect(normalizeNameQuery(input)).toBe('Stephen Harper'),
  );
  it('composes decomposed accents into the recorded form', () => {
    expect(normalizeNameQuery(`Jean Chre${cp(0x0301)}tien`)).toBe('Jean Chrétien');
    expect(normalizeNameQuery(`O${cp(0x0301)}’Neill${cp(0x2011)}Gordon`)).toBe("Ó'Neill-Gordon");
  });
  it.each([
    ['lowercase', 'harper'],
    ['an unaccented spelling', 'Chretien'],
    ['an ʻokina and a modifier prime', `Ka${cp(0x02bb)}iu Canada${cp(0x02b9)}s`],
    ['curly and straight double quotes', '“Bud” "Bud" Bradley'],
    ['a zero-width space', `Har${cp(0x200b)}per`],
    ['an underscore, tilde, and period', 'J._Doe~X'],
  ])('keeps %s as written', (_case, input) => expect(normalizeNameQuery(input)).toBe(input));
  it('composes combining-mark runs of up to eight and leaves a longer run uncomposed', () => {
    const acute = cp(0x0301);
    expect(normalizeNameQuery(`Le${acute.repeat(8)}’s${cp(0xa0)}Name`)).toBe(
      `Lé${acute.repeat(7)}'s Name`,
    );
    expect(normalizeNameQuery(`Le${acute.repeat(9)}’s${cp(0xa0)}Name`)).toBe(
      `Le${acute.repeat(9)}'s Name`,
    );
  });
});

describe('civil dates and exact pagination', () => {
  it.each(['2024-02-29', '2000-02-29', ' 2026-10-20 ', '0001-01-01'])(
    'accepts Gregorian date %s',
    (input) => {
      expect(normalizeDate(input)).toBe(input.trim());
    },
  );
  it.each([
    '2025-02-29',
    '1900-02-29',
    '2026-04-31',
    '0000-01-01',
    '2026-1-01',
    '2026-01-01T00:00:00Z',
  ])('rejects invalid date %s', (input) => {
    expect(() => normalizeDate(input)).toThrow();
  });
  it('allows independent bounds and rejects reversed bounds', () => {
    expect(() => validateDateRange('2026-01-01')).not.toThrow();
    expect(() => validateDateRange(undefined, '2026-01-01')).not.toThrow();
    expect(() => validateDateRange('2026-01-01', '2026-01-01')).not.toThrow();
    expect(() => validateDateRange('2026-01-02', '2026-01-01')).toThrow();
  });
  it.each([
    { rows: [], offset: 0, limit: 2, items: [], nextOffset: null, hasMore: false },
    { rows: [1], offset: 0, limit: 2, items: [1], nextOffset: null, hasMore: false },
    { rows: [1, 2], offset: 0, limit: 2, items: [1, 2], nextOffset: null, hasMore: false },
    { rows: [1, 2, 3], offset: 0, limit: 2, items: [1, 2], nextOffset: 2, hasMore: true },
    { rows: [1, 2, 3], offset: 2, limit: 2, items: [3], nextOffset: null, hasMore: false },
    { rows: [1, 2, 3], offset: 99, limit: 2, items: [], nextOffset: null, hasMore: false },
  ])(
    'preserves exact total and continuation for $rows at $offset',
    ({ rows, offset, limit, items, nextOffset, hasMore }) => {
      expect(paginate(rows, offset, limit)).toEqual({
        items,
        total: rows.length,
        pagination: { offset, limit, nextOffset, hasMore },
      });
    },
  );
  it.each([
    { field: 'limit', requested: 1, cap: 100, value: 1 },
    { field: 'limit', requested: 99, cap: 100, value: 99 },
    { field: 'limit', requested: 100, cap: 100, value: 100 },
    { field: 'recentVotes', requested: 0, cap: 10, value: 0 },
    { field: 'sponsoredBills', requested: 5, cap: 5, value: 5 },
  ])(
    'keeps $field $requested at or below cap $cap without a notice',
    ({ field, requested, cap, value }) => {
      expect(clampCount(field, requested, cap)).toStrictEqual({ value });
    },
  );
  it.each([
    {
      field: 'limit',
      requested: 101,
      cap: 100,
      notice: 'limit 101 exceeds the per-call maximum of 100; returned up to 100.',
    },
    {
      field: 'limit',
      requested: 401,
      cap: 400,
      notice: 'limit 401 exceeds the per-call maximum of 400; returned up to 400.',
    },
    {
      field: 'limit',
      requested: 11,
      cap: 10,
      notice: 'limit 11 exceeds the per-call maximum of 10; returned up to 10.',
    },
    {
      field: 'sponsoredBills',
      requested: 10_000,
      cap: 5,
      notice: 'sponsoredBills 10000 exceeds the per-call maximum of 5; returned up to 5.',
    },
    {
      field: 'recentVotes',
      requested: 10_000,
      cap: 10,
      notice: 'recentVotes 10000 exceeds the per-call maximum of 10; returned up to 10.',
    },
  ])(
    'clamps $field $requested to cap $cap and names both values',
    ({ field, requested, cap, notice }) => {
      expect(clampCount(field, requested, cap)).toStrictEqual({ value: cap, notice });
    },
  );
  it.each(['\0', '\ud800', '\udfff', 'prefix\ud800suffix'])(
    'rejects unrepresentable text %j',
    (input) => {
      expect(() => assertRepresentableText(input)).toThrow(
        expect.objectContaining({
          code: JsonRpcErrorCode.SerializationError,
          data: expect.objectContaining({ retryable: false }),
        }),
      );
    },
  );
});

/** Input sizes for the timing suites, which set `timeout: 0` (see `cpu-timing.ts`). */
const sizes = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];
/** One of each apostrophe variant. */
const APOSTROPHE_RUN = APOSTROPHE_VARIANTS.map(([, apostrophe]) => apostrophe).join('');

describe('bill-code grammar timing', { timeout: 0 }, () => {
  it.each([
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ['repeated bill prefix without a code', (n: number) => 'bill '.repeat(n / 5)],
    ['prefix then separators without a number', (n: number) => `bill c${' '.repeat(n)}x`],
    ['chamber then dashes', (n: number) => `C${'-'.repeat(n)}15`],
    ['digit run near-miss', (n: number) => `C-${'1'.repeat(n)}!`],
    ['nested chamber openers', (n: number) => `${'c '.repeat(n / 2)}1`],
    ['suffix-letter run', (n: number) => `C-1${'a'.repeat(n)}`],
    ['alternating digit and suffix letter', (n: number) => `C-${'1a'.repeat(n / 2)}`],
  ])('stays linear on %s', (_shape, build) => {
    expectLinearCpu(
      (input) => {
        try {
          normalizeBillCode(input);
        } catch {
          // Rejection is the expected outcome; only its cost is measured.
        }
      },
      build,
      sizes,
    );
  });
});

describe('postal-code grammar timing', { timeout: 0 }, () => {
  it.each([
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ['padding then a code then a stray letter', (n: number) => `${' '.repeat(n)}K1A0A6x`],
    ['first half then separators', (n: number) => `K1A${' '.repeat(n)}0A6`],
    ['first half then dashes', (n: number) => `K1A${'-'.repeat(n)}0A6`],
    ['repeated first halves', (n: number) => 'K1A'.repeat(n / 3)],
    ['repeated halves with separators', (n: number) => 'K1A 0A6 '.repeat(n / 8)],
    ['digit run near-miss', (n: number) => `K1A 0A${'6'.repeat(n)}`],
  ])('stays linear on %s', (_shape, build) => {
    expectLinearCpu(
      (input) => {
        try {
          normalizePostalCode(input);
        } catch {
          // Rejection is the expected outcome; only its cost is measured.
        }
      },
      build,
      sizes,
    );
  });
});

/** The substring filter runs in time linear in its values' and query's length on every shape below. */
describe('substring fold timing', { timeout: 0 }, () => {
  it.each([
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ['a single long interior run', (n: number) => `x${'- '.repeat(n / 2)}x`],
    ['a run without a closing word', (n: number) => `x${'-'.repeat(n)}!`],
  ])('scans word separators linearly on %s', (_shape, build) => {
    expectLinearCpu((value) => matches(value, 'x x'), build, sizes);
  });
  it('stays linear across overlapping matches with wrong literal edges', () => {
    expectLinearCpu(
      ({ value, query }: { value: string; query: string }) => {
        matches(value, query);
      },
      (n) => ({ value: 'a '.repeat(n / 2), query: `-${'a-'.repeat(n / 4)}` }),
      sizes,
    );
  });
  it.each([
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ['one combining mark repeated', (n: number) => `e${'́'.repeat(n - 1)}`],
    [
      'combining marks in descending class order',
      (n: number) => `e${'́'.repeat(n / 2)}${'̧'.repeat(n / 2)}`,
    ],
    ['alternating combining-mark classes', (n: number) => `e${'̧́'.repeat(n / 2)}`],
    ['a mixed whitespace run', (n: number) => `a${' \t '.repeat(n / 3)}b`],
    ['a dash run', (n: number) => '—-‑−'.repeat(n / 4)],
    ['an apostrophe run', (n: number) => APOSTROPHE_RUN.repeat(n / 8)],
    ['decomposing letters', (n: number) => 'ǖÉœ'.repeat(n / 3)],
  ])('stays linear on %s', (_shape, build) => {
    expectLinearCpu((input) => matches(input, 'x'), build, sizes);
  });
  it('stays linear in the rows and the query', () => {
    expectLinearCpu(
      ({ rows, query }: { rows: string[]; query: string }) =>
        rows.filter(textMatcher('contains', query)),
      (n: number) => ({
        rows: Array.from({ length: n / 64 }, () => 'Loi sur l’unité'),
        query: 'Loi sur l’unité '.repeat(n / 16),
      }),
      sizes,
    );
  });
});

/** The historical name query normalizes in time linear in the value's length on every shape below. */
describe('historical name query timing', { timeout: 0 }, () => {
  it.each([
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ['one combining mark repeated', (n: number) => `e${cp(0x0301).repeat(n - 1)}`],
    [
      'combining marks in descending class order',
      (n: number) => `e${cp(0x0301).repeat(n / 2)}${cp(0x0327).repeat(n / 2)}`,
    ],
    ['alternating combining-mark classes', (n: number) => `e${cp(0x0327, 0x0301).repeat(n / 2)}`],
    [
      'a decomposing combining mark repeated',
      (n: number) => `${cp(0x0f40)}${cp(0x0f73).repeat(n - 1)}`,
    ],
    [
      'eight alternating-class marks between letters',
      (n: number) => `e${cp(0x0327, 0x0301).repeat(4)}`.repeat(n / 9),
    ],
    [
      'eight decomposing marks between letters',
      (n: number) => `${cp(0x0f40)}${cp(0x0f73).repeat(8)}`.repeat(n / 9),
    ],
    ['decomposed accents throughout', (n: number) => `e${cp(0x0301)}`.repeat(n / 2)],
    ['conjoining jamo', (n: number) => cp(0x1100, 0x1161, 0x11a8).repeat(n / 3)],
    ['a mixed whitespace run', (n: number) => `a${` \t${cp(0xa0, 0x3000)}`.repeat(n / 4)}b`],
    ['a dash run', (n: number) => '—-‑−'.repeat(n / 4)],
    ['an apostrophe run', (n: number) => APOSTROPHE_RUN.repeat(n / 8)],
  ])('stays linear on %s', (_shape, build) => {
    expectLinearCpu(normalizeNameQuery, build, sizes);
  });
});

/** Vocabulary matching runs in time linear in the caller value's length on every shape below. */
describe('vocabulary matching timing', { timeout: 0 }, () => {
  function expectLinear(resolve: (value: string) => unknown, build: (size: number) => string) {
    expectLinearCpu(
      (input) => {
        try {
          resolve(input);
        } catch {
          // Rejection is the expected outcome for most shapes; only its cost is measured.
        }
      },
      build,
      sizes,
    );
  }
  const alternating = (n: number) => `e${cp(0x0327, 0x0301).repeat(n / 2)}`;
  const eightMarkRuns = (n: number) => `${cp(0x0f40)}${cp(0x0f73).repeat(8)}`.repeat(n / 9);
  it.each([
    ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['breaks throughout', (n: number) => '  \r\n'.repeat(n / 4)],
    ['one combining mark repeated', (n: number) => `e${cp(0x0301).repeat(n - 1)}`],
    [
      'combining marks in descending class order',
      (n: number) => `e${cp(0x0301).repeat(n / 2)}${cp(0x0327).repeat(n / 2)}`,
    ],
    ['alternating combining-mark classes', alternating],
    [
      'a decomposing combining mark repeated',
      (n: number) => `${cp(0x0f40)}${cp(0x0f73).repeat(n - 1)}`,
    ],
    ['eight-mark runs between letters', eightMarkRuns],
    ['a mixed whitespace run', (n: number) => `a${' \t '.repeat(n / 3)}b`],
    ['an apostrophe run', (n: number) => APOSTROPHE_RUN.repeat(n / 8)],
  ])('keeps party matching linear on %s', (_shape, build) => {
    expectLinear((value) => normalizeVocabulary(value, PARTIES, OFFICIAL_PARTY_ALIASES), build);
  });
  it.each([
    ['alternating combining-mark classes', alternating],
    ['eight-mark runs between letters', eightMarkRuns],
  ])('keeps chamber matching linear on %s', (_shape, build) => {
    expectLinear(normalizeChamber, build);
  });
});
