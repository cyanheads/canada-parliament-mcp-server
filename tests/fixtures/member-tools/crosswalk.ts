/**
 * @fileoverview Captured identities of the four sitting MPs whose names differ on OpenParliament, the
 * OpenParliament current list their ridings resolve them through, and their crosswalk routes.
 * @module tests/fixtures/member-tools/crosswalk
 */
import { readFileSync } from 'node:fs';
import type { createFetchMock } from '@cyanheads/mcp-ts-core/testing';

/** Any harness's HTTP fake; these helpers only add routes. */
type Http = Pick<ReturnType<typeof createFetchMock>, 'route'>;
const origin = 'https://api.openparliament.ca';
const read = (name: string) =>
  readFileSync(new URL(`./crosswalk/${name}`, import.meta.url), 'utf8');
function answer(http: Http, url: string, body: unknown): string {
  http.route({ match: url, respond: () => Response.json(body) });
  return url;
}
/** A crosswalk name-tier page URL, its parameters in the order the service sets them. */
function namePage(filter: { name: string } | { family_name: string }): string {
  const url = new URL('/politicians/', origin);
  for (const [key, value] of Object.entries({ limit: 4, offset: 0, include: 'all', ...filter }))
    url.searchParams.set(key, String(value));
  return url.href;
}
const pageOf = (objects: unknown[], next: string | null = null) => ({
  objects,
  pagination: { offset: 0, limit: 4, next_url: next },
});

/** The crosswalk's current-list read, the one OpenParliament request it makes beyond the name tiers. */
export const currentListUrl = `${origin}/politicians/?include=current&limit=500&offset=0`;
/**
 * Captured OpenParliament `/politicians/?include=current&limit=500&offset=0` body (2026-12-07),
 * verbatim: 337 rows, `next_url` null, no `parl_mp_id`. Its rows include `michelle-rempel` (Calgary
 * Nose Hill, AB), `amanpreet-gill` (Calgary Skyview, AB), `jessica-fancy-landry` (South Shore—St.
 * Margarets, NS), `viviane-lapointe` (Sudbury, ON), and `lena-metlege-diab` (Halifax West—Peggy’s Cove,
 * NS, written with U+2019 where the official roster writes U+0027).
 */
export const realCurrentList = (): { objects: Record<string, unknown>[]; pagination: unknown } =>
  JSON.parse(read('current-politicians.json'));
/**
 * Captured OurCommons current roster `/Members/en/search/xml` (2026-12-07): the captured root and five
 * rows verbatim in feed order — 109915 Lena Metlege Diab, 122443 Jessica Fancy, 123418 Amanpreet Gill,
 * 110663 Viviane Lapointe, 71902 Michelle Rempel Garner.
 */
export const realCrosswalkRoster = (): string => read('roster.xml');
/** Captured slugs of the four MPs' OpenParliament profiles. */
export type CapturedSlug =
  | 'michelle-rempel'
  | 'amanpreet-gill'
  | 'jessica-fancy-landry'
  | 'viviane-lapointe';
/**
 * Captured OpenParliament `/politicians/<slug>/` body (2026-12-07), verbatim except `voice` and
 * `other_info.constituency_offices`, which the profile parser never reads. Each lists its MP's
 * official personId in `other_info.parl_mp_id` and the official name as a recorded name or alias.
 */
export const realProfile = (slug: CapturedSlug): Record<string, unknown> =>
  JSON.parse(read(`profiles/${slug}.json`));
/** The four MPs, keyed by official personId: their profile slug and official name. */
export const capturedMembers = {
  '71902': { slug: 'michelle-rempel', name: 'Michelle Rempel Garner' },
  '123418': { slug: 'amanpreet-gill', name: 'Amanpreet Gill' },
  '122443': { slug: 'jessica-fancy-landry', name: 'Jessica Fancy' },
  '110663': { slug: 'viviane-lapointe', name: 'Viviane Lapointe' },
} as const satisfies Record<string, { slug: CapturedSlug; name: string }>;
export type CapturedPersonId = keyof typeof capturedMembers;
/**
 * Route one MP's name tiers as OpenParliament answered them on 2026-12-07, and their profile. The
 * exact-name page is empty for all four. The surname page is empty for Rempel Garner and Fancy. For
 * Gill it is the captured `family_name=Gill` answer (read at `limit=20`: seven Gills, Amanpreet S.
 * Gill sixth) cut to the crosswalk's `limit=4` request, its first four rows and a continuation. For
 * Lapointe it holds two other Lapointes, whose rows and profiles are stand-ins verifying neither the
 * personId nor the name. Returns the OpenParliament URLs a cold crosswalk reads, in order, the current
 * list included; the list itself is not routed.
 */
export function routeCapturedMember(http: Http, personId: CapturedPersonId): string[] {
  const { slug, name } = capturedMembers[personId];
  const surname = name.split(' ').slice(1).join(' ');
  const exact = answer(http, namePage({ name }), pageOf([]));
  const surnameUrl = namePage({ family_name: surname });
  const others: string[] = [];
  if (personId === '123418') {
    const { objects } = JSON.parse(read('family-gill.json')) as { objects: unknown[] };
    answer(
      http,
      surnameUrl,
      pageOf(objects.slice(0, 4), surnameUrl.replace('offset=0', 'offset=4')),
    );
  } else if (personId === '110663') {
    const names = ['François Lapointe', 'Linda Lapointe'];
    others.push('/politicians/francois-lapointe/', '/politicians/linda-lapointe/');
    answer(http, surnameUrl, pageOf(others.map((url, i) => ({ url, name: names[i] }))));
    for (const [i, url] of others.entries())
      answer(http, `${origin}${url}`, {
        url,
        name: names[i],
        other_info: { parl_mp_id: [String(90_000 + i)] },
      });
  } else answer(http, surnameUrl, pageOf([]));
  const profileUrl = answer(http, `${origin}/politicians/${slug}/`, realProfile(slug));
  return [exact, surnameUrl, ...others.map((url) => `${origin}${url}`), currentListUrl, profileUrl];
}
