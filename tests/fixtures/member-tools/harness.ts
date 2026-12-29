/** @fileoverview Synthetic member HTTP boundary and lossless rendering oracle. @module tests/fixtures/member-tools/harness */
import { readFileSync } from 'node:fs';
import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { expect, vi } from 'vitest';
import {
  disposeOpenParliamentService,
  initOpenParliamentService,
} from '@/services/openparliament/index.js';
import { disposeOurCommonsService, initOurCommonsService } from '@/services/ourcommons/index.js';
import { parseMarkdown, trailerFields } from '../bill-tools/harness.js';
import { decodeBun, expectExact } from '../markdown-decode.js';

export { settle } from '../bill-tools/harness.js';
export { collection, failure, rawPerson, rosterUrl, votePicker } from '../vote-tools/harness.js';
export const origin = 'https://api.openparliament.ca';
export const actor = '/politicians/river-example/';
/**
 * Captured OpenParliament `/politicians/lawrence-cannon/` body (2026-10-21), verbatim except the
 * office contact fields (`email`, `voice`, `fax`, `other_info.constituency_offices`), which the
 * profile parser never reads. Its one link is `http://`.
 */
export const lawrenceCannon = (): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL('./lawrence-cannon.json', import.meta.url), 'utf8'));
/**
 * Captured OurCommons `/Members/en/{personId}/votes/xml` bodies (2026-10-21). Rows are verbatim and
 * in feed order; each file keeps a subset: `2897-45-1` divisions 169–179, every C-15 division, and
 * the date-time inversions 159/158, 147/146, 131/130; `2897-44-1`, `35933-latest` (the request
 * without a session query, 41-2), `88721-45-1` (divisions 54–52, 54 and 53 Paired), and
 * `1463-38-1` (former member Jim Abbott, divisions 190–188, captured 2026-10-31) keep three rows;
 * `empty` is the whole body for a session the member did not sit in; `110572-latest` (captured
 * 2026-11-23, the request without a session query) is the whole feed: all 196 divisions of 45-1,
 * 103 Yea, 89 Nay, 4 Paired, C-15 on divisions 82–75 and 53, division 196 at 162/151/16
 * `Ways and means`; `89139-44-1` (former member Ron Liepert, captured 2026-12-07) keeps divisions
 * 324–320: 324 Nay, 323 and 322 Yea flagged paired, 321 Nay flagged paired, 320 Paired.
 */
export const realMemberVotes = (
  name:
    | '2897-45-1'
    | '2897-44-1'
    | '35933-latest'
    | '88721-45-1'
    | '1463-38-1'
    | '110572-latest'
    | '89139-44-1'
    | 'empty',
): string => readFileSync(new URL(`./member-votes/${name}.xml`, import.meta.url), 'utf8');
/**
 * Captured OurCommons roster bodies (2026-10-31), rows verbatim in feed order with the captured root:
 * `current` (no `p`: 72029 Albas, 89156 Aboultaif), `p45` (those two plus departed 88961 Blair),
 * `p41` (58733 Trudeau, 71341 Freeman, 71465 Fortin with a blank caucus, 35933 Cannan, 72029),
 * `p38` (1463 Abbott, 192 Coderre, 25469 André, Labrador's 18 O'Brien and 29612 Russell, 25458
 * Stronach, 13 Byrne), `p36` (1463 as Canadian Alliance, 880 Catterall with a blank caucus, 1519
 * Hayes, 192), `all` (`p=*`: 1463, 35933, 58733, 192, 71341, 72029, 89156), `empty` (the whole `p=35`
 * body), and `picker` (the Parliament and party dropdowns of `/Members/en/search`).
 */
export const realRoster = (
  name: 'current' | 'p45' | 'p41' | 'p38' | 'p36' | 'all' | 'empty' | 'picker',
): string =>
  readFileSync(
    new URL(`./rosters/${name}.${name === 'picker' ? 'html' : 'xml'}`, import.meta.url),
    'utf8',
  );
/**
 * Captured OurCommons `/Members/en/search/xml?q=<code>` bodies (2026-11-23), verbatim: `k1a0a6` one
 * row (110572 Yasir Naqvi, Ottawa Centre), `k0a1l0` two ridings (122850 Bruce Fanjoy, Carleton;
 * 110459 Jenna Sudds, Kanata), `z9z9z9` the empty root.
 */
export const realPostalLookup = (code: 'k1a0a6' | 'k0a1l0' | 'z9z9z9'): string =>
  readFileSync(new URL(`./postal/${code}.xml`, import.meta.url), 'utf8');
/** Official Members search for one canonical postal code. */
export const postalLookupUrl = (code: string) =>
  `https://www.ourcommons.ca/Members/en/search/xml?q=${code}`;
export const rosterPicker = 'https://www.ourcommons.ca/Members/en/search';
/** Official roles request and an otherwise sparse member with a verified term. */
export const rolesUrl = (id: string) => `https://www.ourcommons.ca/Members/en/${id}/roles/xml`;
/** Same nested structure as the House Profile, with explicitly empty optional containers. */
export const rolesXml = (id: string) =>
  `<Profile xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><MemberOfParliamentRoles><MemberOfParliamentRole><PersonId>${id}</PersonId><ConstituencyName>Test riding</ConstituencyName><ConstituencyProvinceTerritoryName>Ontario</ConstituencyProvinceTerritoryName><CaucusShortName/><FromDateTime>2025-04-28T00:00:00</FromDateTime><ToDateTime xsi:nil="true"/></MemberOfParliamentRole></MemberOfParliamentRoles><CaucusMemberRoles/><CommitteeMemberRoles/><ParliamentaryPositionRoles/></Profile>`;
/** Official roster URL for one Parliament, or every Parliament with `*`. */
export const parliamentRosterUrl = (parliament: number | '*') =>
  `https://www.ourcommons.ca/Members/en/search/xml?p=${parliament}`;
/** Official member-votes feed URL, with `s` only when a session is supplied. */
export const memberVotesUrl = (personId: string, session?: string) =>
  `https://www.ourcommons.ca/Members/en/${personId}/votes/xml${session ? `?s=${session}` : ''}`;
export function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-20T00:00:00Z'));
  const unexpected: string[] = [];
  const http = createFetchMock([], {
    onUnhandled: (request) => {
      unexpected.push(request.url);
      throw new Error(`Unexpected HTTP: ${request.url}`);
    },
  });
  http.install();
  initOurCommonsService({ userAgent: 'synthetic-member-contract' });
  initOpenParliamentService({ userAgent: 'synthetic-member-contract' });
  return Object.assign(http, { unexpected });
}
export function teardown(http: ReturnType<typeof setup>) {
  disposeOurCommonsService();
  disposeOpenParliamentService();
  http.restore();
  vi.useRealTimers();
  expect(http.unexpected).toEqual([]);
}
export const profile = (extra: Record<string, unknown> = {}) => ({
  url: actor,
  name: 'River Example',
  other_info: { parl_mp_id: ['1'] },
  gender: 'Nonbinary',
  image: 'https://images.example.test/portrait.png',
  links: [{ url: 'https://example.test/profile?a=1&b=2', note: 'Public [site]\n`reference`' }],
  memberships: [
    {
      url: '/politicians/memberships/11/',
      politician_url: actor,
      party: { name: { en: 'Historical party' }, short_name: { en: 'Past' } },
      riding: { name: { en: 'Old riding' }, province: 'BC' },
      start_date: '2001-01-01',
      end_date: '2002-12-31',
      label: { en: 'Historical\nlabel' },
    },
    {
      url: '/politicians/memberships/12/',
      politician_url: actor,
      party: { name: { en: 'Later party' }, short_name: { en: 'Later' } },
      riding: { name: { en: 'Later riding' }, province: 'ON' },
      start_date: '2003-01-01',
      end_date: null,
      label: null,
    },
  ],
  ...extra,
});
export function page(
  http: ReturnType<typeof setup>,
  path: string,
  params: Record<string, string | number>,
  objects: unknown[],
  next: number | null = null,
) {
  const url = new URL(path, origin);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const nextUrl = new URL(url);
  if (next !== null) nextUrl.searchParams.set('offset', String(next));
  http.route({
    match: url.href,
    respond: Response.json({
      objects,
      pagination: {
        offset: Number(params.offset),
        limit: Number(params.limit),
        next_url: next === null ? null : nextUrl.href,
      },
    }),
  });
  return url.href;
}
export function json(http: ReturnType<typeof setup>, path: string, data: unknown) {
  http.route({ match: `${origin}${path}`, respond: Response.json(data) });
}
export function parity(
  result: {
    isError?: boolean | undefined;
    structuredContent?: unknown;
    content: readonly { type: string; text?: string }[];
  },
  definition: {
    output: { parse(value: unknown): unknown };
    format?: ((value: never) => readonly { type: string; text?: string }[]) | undefined;
    enrichmentTrailer?: Record<string, { render?: unknown } | undefined> | undefined;
  },
) {
  expect(result.isError).not.toBe(true);
  const data = result.structuredContent as Record<string, unknown>;
  const body = definition.output.parse(data);
  const check = (blocks: readonly { type: string; text?: string }[]) => {
    const decoded = decodeBun(
      blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('\n'),
    );
    expectExact(decoded.value, body);
    const links: { text: string; href: string }[] = [];
    const images: { text: string; src: string }[] = [];
    const walk = (node: unknown, key: string): void => {
      if (Array.isArray(node)) for (const [i, v] of node.entries()) walk(v, String(i));
      else if (node !== null && typeof node === 'object')
        for (const [k, v] of Object.entries(node)) walk(v, k);
      else if (typeof node === 'string' && node.startsWith('https://')) {
        if (/image|photo|portrait/i.test(key)) images.push({ text: 'imageUrl', src: node });
        else links.push({ text: node, href: node });
      }
    };
    walk(body, 'value');
    expect(decoded.links).toEqual(links);
    expect(decoded.images).toEqual(images);
  };
  check([result.content[0]!]);
  check(definition.format!(body as never));
  const trailer = result.content.slice(1);
  const fields = trailerFields(trailer);
  const lines = trailer.flatMap((b) => (b.text ?? '').split('\n'));
  for (const key of ['appliedFilters', 'shown', 'cap', 'truncated', 'unavailable']) {
    if (key !== 'unavailable') expect(data).toHaveProperty(key);
    if (!(key in data)) continue;
    // Fields the tool renders itself decode structurally; the rest are the framework's whole `**key:** value` line.
    if (definition.enrichmentTrailer?.[key]?.render) expectExact(fields[key], data[key]);
    else expect(lines).toContain(`**${key}:** ${String(data[key])}`);
  }
  if (data.notice) {
    if (definition.enrichmentTrailer?.notice?.render) expectExact(fields.notice, data.notice);
    else {
      expect(lines).toContain(`> ${data.notice}`);
      expect(parseMarkdown(`> ${data.notice}`).text).toBe(data.notice);
    }
  }
  return data;
}
