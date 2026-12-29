/** @fileoverview Strict House XML and session picker mapping. @module services/ourcommons/parsing */
import { serializationError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { XMLParser } from 'fast-xml-parser';
import { parseHTML } from 'linkedom';
import { OttawaTimeSchema } from '@/domain/schemas.js';
import { decodeXmlEntities } from '@/domain/xml-entities.js';
import type {
  Division,
  MemberVote,
  OurCommonsMember,
  PairedFlag,
  RecordedBallot,
  RosterMember,
  VoteParticipant,
  VoteSession,
} from './types.js';
import { OFFICE_FEEDS, type OfficeFeed } from './types.js';

type RecordValue = Record<string, unknown>;
const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: false,
  htmlEntities: false,
});
/** Deterministic malformed-source failure, never retried. */
function malformed(field: string): never {
  throw serializationError('House source response does not match its expected schema.', {
    reason: 'upstream_response_invalid',
    field,
    retryable: false,
  });
}
function object(value: unknown, field: string): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return malformed(field);
  return value as RecordValue;
}
function decode(value: string): string {
  return decodeXmlEntities(value, () => malformed('XML character reference'));
}
function text(row: RecordValue, key: string): string | null {
  const value = row[key];
  if (value === undefined || value === null) return null;
  if (typeof value === 'object') {
    const node = object(value, key);
    if (node['@_xsi:nil'] === 'true' || node['@_xsi:nil'] === '1') return null;
    return malformed(key);
  }
  if (typeof value !== 'string') return malformed(key);
  return decode(value);
}
/** Optional text whose blank source value means no value. */
function filled(row: RecordValue, key: string): string | null {
  const value = text(row, key);
  return value?.trim() ? value : null;
}
function required(row: RecordValue, key: string): string {
  const value = text(row, key);
  if (value === null || !value.trim()) return malformed(key);
  return value;
}
function integer(row: RecordValue, key: string, nullable = false): number | null {
  const value = text(row, key);
  if (value === null && nullable) return null;
  if (value === null || !/^\d+$/.test(value)) return malformed(key);
  const number = Number(value);
  if (!Number.isSafeInteger(number)) return malformed(key);
  return number;
}
function positive(row: RecordValue, key: string): number {
  const value = integer(row, key);
  if (value === null || value < 1) return malformed(key);
  return value;
}
function documentRoot(xml: string): RecordValue {
  if (/^\s*(?:<!doctype\s+html|<html[\s>])/i.test(xml))
    throw serviceUnavailable('House source returned HTML instead of XML.');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return malformed('XML');
  let document: unknown;
  try {
    document = parser.parse(xml, true);
  } catch {
    return malformed('XML');
  }
  return object(document, 'XML');
}
function records(xml: string, root: string, child: string): RecordValue[] {
  return children(documentRoot(xml), root, child);
}
function children(parsed: RecordValue, root: string, child: string): RecordValue[] {
  if (!Object.hasOwn(parsed, root)) return malformed(root);
  const value = parsed[root];
  if (value === '') return [];
  const container = object(value, root);
  if (container['@_xsi:nil'] === 'true' || container['@_xsi:nil'] === '1') return malformed(root);
  const rows = container[child];
  if (rows === undefined) {
    if (Object.keys(container).some((key) => !key.startsWith('@_'))) return malformed(child);
    return [];
  }
  return (Array.isArray(rows) ? rows : [rows]).map((row) => object(row, child));
}
function person(row: RecordValue) {
  const personId = String(positive(row, 'PersonId'));
  const firstName = required(row, 'PersonOfficialFirstName');
  const lastName = required(row, 'PersonOfficialLastName');
  return {
    personId,
    firstName,
    lastName,
    name: `${firstName} ${lastName}`,
    party: text(row, 'CaucusShortName'),
    riding: text(row, 'ConstituencyName'),
    province: text(row, 'ConstituencyProvinceTerritoryName'),
    url: `https://www.ourcommons.ca/Members/en/${personId}`,
  };
}
function rowSession(row: RecordValue): string {
  return `${positive(row, 'ParliamentNumber')}-${positive(row, 'SessionNumber')}`;
}
/** A published blank is different from a missing field in a truncated role. */
function nullableField(row: RecordValue, key: string) {
  if (!Object.hasOwn(row, key)) malformed(key);
  return filled(row, key);
}
function interval(row: RecordValue) {
  const from = required(row, 'FromDateTime');
  const to = nullableField(row, 'ToDateTime');
  if (
    !OttawaTimeSchema.safeParse(from).success ||
    (to !== null && (!OttawaTimeSchema.safeParse(to).success || to < from))
  )
    malformed('role dates');
  return { from, to };
}
/** Only membership rows carry identity. Check all of them before trusting sibling role groups. */
export function parseMemberRoles(xml: string, personId: string) {
  const profile = object(documentRoot(xml).Profile, 'Profile');
  const terms = children(profile, 'MemberOfParliamentRoles', 'MemberOfParliamentRole').map(
    (row) => {
      if (String(positive(row, 'PersonId')) !== personId) malformed('person identity');
      return {
        riding: required(row, 'ConstituencyName'),
        province: required(row, 'ConstituencyProvinceTerritoryName'),
        lastCaucus: nullableField(row, 'CaucusShortName'),
        ...interval(row),
      };
    },
  );
  if (!terms.length) malformed('MemberOfParliamentRoles');
  return {
    terms,
    offices: children(profile, 'ParliamentaryPositionRoles', 'ParliamentaryPositionRole')
      .map((row) => ({ title: nullableField(row, 'Title'), ...interval(row) }))
      .sort((a, b) => b.from.localeCompare(a.from)),
    committees: children(profile, 'CommitteeMemberRoles', 'CommitteeMemberRole').map((row) => ({
      name: required(row, 'CommitteeName'),
      role: required(row, 'AffiliationRoleName'),
      session: rowSession(row),
      ...interval(row),
    })),
    caucuses: children(profile, 'CaucusMemberRoles', 'CaucusMemberRole').map((row) => ({
      party: nullableField(row, 'CaucusShortName'),
      parliament: positive(row, 'ParliamentNumber'),
      ...interval(row),
    })),
  };
}
/** Keep feed order, including more than one title per person. Secretaries have no dated interval. */
export function parseOfficeHolders(xml: string, feed: OfficeFeed) {
  const tag = OFFICE_FEEDS[feed];
  return records(xml, `ArrayOf${tag}`, tag).flatMap((row) => {
    const dates = feed === 'parliamentary-secretaries' ? null : interval(row);
    if (dates?.to) return [];
    return [
      {
        personId: String(positive(row, 'PersonId')),
        title: required(row, 'Title'),
        from: dates?.from ?? null,
      },
    ];
  });
}
function identity(row: RecordValue, session: string): void {
  if (rowSession(row) !== session) malformed('session identity');
}
function unique<T>(rows: T[], key: (row: T) => string): T[] {
  if (new Set(rows.map(key)).size !== rows.length) malformed('duplicate identity');
  return rows;
}
function billCode(row: RecordValue): string | null {
  const code = text(row, 'BillNumberCode');
  if (code && !/^[CS]-[1-9]\d*[A-Z]?$/.test(code)) malformed('BillNumberCode');
  return code || null;
}
function divisionUrl(session: string, number: number): string {
  return `https://www.ourcommons.ca/Members/en/votes/${session.replace('-', '/')}/${number}`;
}
/** An optional `IsVote*` boolean: `true`/`1` or `false`/`0`, null when absent or nil. */
function flag(row: RecordValue, value: RecordedBallot): boolean | null {
  const key = `IsVote${value}`;
  const token = text(row, key);
  if (token === null) return null;
  if (token === 'true' || token === '1') return true;
  if (token === 'false' || token === '0') return false;
  return malformed(key);
}
/**
 * The ballot cast (`VoteValueName`) and the House's paired flag. `IsVoteYea`/`IsVoteNay`, when
 * present, agree with the ballot. A member who voted while paired is a `Yea` or `Nay` with
 * `IsVotePaired` true, and the House counts that row in both tallies; a `Paired` ballot is always
 * paired, so its flag may not be false.
 */
function recordedBallot(row: RecordValue): { ballot: RecordedBallot; paired: PairedFlag } {
  const ballot = required(row, 'VoteValueName');
  if (ballot !== 'Yea' && ballot !== 'Nay' && ballot !== 'Paired')
    return malformed('VoteValueName');
  for (const value of ['Yea', 'Nay'] as const) {
    const set = flag(row, value);
    if (set !== null && set !== (ballot === value)) malformed(`IsVote${value}`);
  }
  const paired = flag(row, 'Paired');
  if (ballot !== 'Paired') return { ballot, paired };
  if (paired === false) malformed('IsVotePaired');
  return { ballot, paired: true };
}
/** Parse the real HTML session picker without executing page scripts. */
export function parseVoteSessions(html: string): VoteSession[] {
  // The live page uses HTML's --!> comment terminator, unsupported by linkedom.
  const { document } = parseHTML(html.replace(/--!>/g, '-->'));
  const sessions = [
    ...document.querySelectorAll(
      '[data-input="s"][data-value], [data-input="parlSession"][data-value]',
    ),
  ].flatMap((element) => {
    const session = element.getAttribute('data-value');
    if (session === 'all') return [];
    if (!session || !/^[1-9]\d*-[1-9]\d*$/.test(session)) return malformed('session picker token');
    const [parliament, sessionNumber] = session.split('-').map(Number);
    if (
      !parliament ||
      !sessionNumber ||
      !Number.isSafeInteger(parliament) ||
      !Number.isSafeInteger(sessionNumber)
    )
      return malformed('session picker token');
    return [
      {
        session,
        parliament,
        sessionNumber,
        label: element.textContent.trim().replace(/\s+/gu, ' '),
      },
    ];
  });
  if (!sessions.length) return malformed('session picker');
  return unique(sessions, (row) => row.session);
}
/**
 * Parse the Members search page's Parliament picker (`data-input="p"`) into the Parliament numbers
 * it offers, without the `*` (All) and `cr` (Current Members) choices.
 */
export function parseRosterParliaments(html: string): number[] {
  // The live page uses HTML's --!> comment terminator, unsupported by linkedom.
  const { document } = parseHTML(html.replace(/--!>/g, '-->'));
  const parliaments = [...document.querySelectorAll('[data-input="p"][data-value]')].flatMap(
    (element) => {
      const value = element.getAttribute('data-value') ?? '';
      if (value === '*' || value === 'cr') return [];
      const parliament = Number(value);
      if (!Number.isSafeInteger(parliament) || parliament < 1 || String(parliament) !== value)
        return malformed('roster picker token');
      return [parliament];
    },
  );
  if (!parliaments.length) return malformed('roster picker');
  return unique(parliaments, String);
}
/**
 * Parse an official House roster: one row per person, a blank caucus or date read as none. A
 * Parliament roster row carries the caucus and riding last held in that Parliament.
 */
export function parseRoster(xml: string): RosterMember[] {
  return unique(
    records(xml, 'ArrayOfMemberOfParliament', 'MemberOfParliament').map((row) => ({
      ...person(row),
      party: filled(row, 'CaucusShortName'),
      from: filled(row, 'FromDateTime'),
      to: Object.hasOwn(row, 'ToDateTime') ? filled(row, 'ToDateTime') : undefined,
    })),
    (row) => row.personId,
  );
}
/** Parse the complete current roster. */
export function parseMembers(xml: string): OurCommonsMember[] {
  return parseRoster(xml).map((member) => ({
    ...member,
    to: member.to ?? null,
    current: true as const,
    slug: null,
    detailLookup: { personId: member.personId },
  }));
}
/** Parse and verify every division against the requested session. */
export function parseVotes(xml: string, session: string): Division[] {
  return unique(
    records(xml, 'ArrayOfVote', 'Vote').map((row) => {
      identity(row, session);
      const number = positive(row, 'DecisionDivisionNumber');
      return {
        session,
        number,
        dateTime: text(row, 'DecisionEventDateTime'),
        subject: text(row, 'DecisionDivisionSubject'),
        result: text(row, 'DecisionResultName'),
        yeas: integer(row, 'DecisionDivisionNumberOfYeas', true),
        nays: integer(row, 'DecisionDivisionNumberOfNays', true),
        paired: integer(row, 'DecisionDivisionNumberOfPaired', true),
        documentType: text(row, 'DecisionDivisionDocumentTypeName'),
        billCode: billCode(row),
        url: divisionUrl(session, number),
      };
    }),
    (row) => String(row.number),
  );
}
/** Parse recorded ballots and reject conflicting identity or boolean flags. */
export function parseVoteParticipants(
  xml: string,
  session: string,
  number: number,
): VoteParticipant[] {
  return unique(
    records(xml, 'ArrayOfVoteParticipant', 'VoteParticipant').map((row) => {
      identity(row, session);
      if (positive(row, 'DecisionDivisionNumber') !== number) malformed('division identity');
      return { ...person(row), ...recordedBallot(row) };
    }),
    (row) => row.personId,
  );
}
/**
 * Parse one member's recorded ballots: every row is that person's, all rows share one session (the
 * requested one when given; otherwise the member's latest, which the feed chooses), each division
 * appears once, and date-times are source `YYYY-MM-DDTHH:MM:SS` text.
 */
export function parseMemberVotes(xml: string, personId: string, session?: string): MemberVote[] {
  let feedSession = session;
  return unique(
    records(xml, 'ArrayOfMemberVote', 'MemberVote').map((row) => {
      if (String(positive(row, 'PersonId')) !== personId) malformed('person identity');
      const current = rowSession(row);
      feedSession ??= current;
      if (current !== feedSession) malformed('session identity');
      const number = positive(row, 'DecisionDivisionNumber');
      const dateTime = text(row, 'DecisionEventDateTime');
      if (dateTime !== null && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(dateTime))
        malformed('DecisionEventDateTime');
      const { ballot, paired: ballotPaired } = recordedBallot(row);
      return {
        session: current,
        number,
        dateTime,
        subject: text(row, 'DecisionDivisionSubject'),
        result: text(row, 'DecisionResultName'),
        yeas: integer(row, 'DecisionDivisionNumberOfYeas', true),
        nays: integer(row, 'DecisionDivisionNumberOfNays', true),
        paired: integer(row, 'DecisionDivisionNumberOfPaired', true),
        documentType: text(row, 'DecisionDivisionDocumentTypeName'),
        billCode: billCode(row),
        ballot,
        ballotPaired,
        url: divisionUrl(current, number),
      };
    }),
    (row) => String(row.number),
  );
}
