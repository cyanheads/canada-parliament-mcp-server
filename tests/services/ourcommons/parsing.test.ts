/** @fileoverview Strict House source parsing contracts. @module tests/services/ourcommons/parsing.test */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  parseMemberRoles,
  parseMembers,
  parseMemberVotes,
  parseOfficeHolders,
  parseRoster,
  parseRosterParliaments,
  parseVoteParticipants,
  parseVoteSessions,
  parseVotes,
} from '@/services/ourcommons/parsing.js';
import {
  realMemberVotes,
  realPostalLookup,
  realRoster,
  rolesXml,
} from '../../fixtures/member-tools/harness.js';
import { realParticipants } from '../../fixtures/vote-tools/harness.js';

const person =
  '<PersonId>9001</PersonId><PersonOfficialFirstName>River</PersonOfficialFirstName><PersonOfficialLastName>Example</PersonOfficialLastName>';
const identity =
  '<ParliamentNumber>45</ParliamentNumber><SessionNumber>1</SessionNumber><DecisionDivisionNumber>901</DecisionDivisionNumber>';
const members = (row = person) =>
  `<ArrayOfMemberOfParliament><MemberOfParliament>${row}</MemberOfParliament></ArrayOfMemberOfParliament>`;
const votes = (row = identity) => `<ArrayOfVote><Vote>${row}</Vote></ArrayOfVote>`;
const ballots = (extra = '<VoteValueName>Yea</VoteValueName>') =>
  `<ArrayOfVoteParticipant><VoteParticipant>${person}${identity}${extra}</VoteParticipant></ArrayOfVoteParticipant>`;

describe('House source parsing', () => {
  /** House Profile captures (2026-12-28) through CommitteeMemberRoles, excluding associations and election records. */
  const roles = (id: string) =>
    parseMemberRoles(
      readFileSync(new URL(`../../fixtures/member-tools/roles/${id}.xml`, import.meta.url), 'utf8'),
      id,
    );
  it('keeps tied appointments, separate Chair and Member roles and repeat intervals', () => {
    const { offices } = roles('89449');
    expect(offices[0]).toEqual({
      title: 'Minister of Public Safety',
      from: '2025-05-13T10:45:00',
      to: null,
    });
    expect(offices.filter((row) => row.from === '2025-03-14T11:31:00')).toHaveLength(3);
    expect(offices.some((row) => row.title?.startsWith('Parliamentary Secretary'))).toBe(true);
    expect(
      roles('89408').committees.filter((row) => row.name === 'Public Safety and National Security'),
    ).toMatchObject([
      { role: 'Chair', session: '45-1', to: null },
      { role: 'Member', session: '45-1', to: null },
    ]);
    const chris = roles('49344');
    expect(chris.committees.filter((row) => row.name === 'Fisheries and Oceans')).toMatchObject([
      { to: null },
      { to: '2025-11-05T15:38:00' },
    ]);
    expect(chris.terms[0]).toMatchObject({ from: '2025-04-28T00:00:00', lastCaucus: 'Liberal' });
    expect(chris.caucuses.slice(0, 2)).toMatchObject([
      { party: 'Liberal', parliament: 45, from: '2025-11-04T18:56:01', to: null },
      { party: 'Conservative', parliament: 45, to: '2025-11-04T18:56:00' },
    ]);
    expect(chris.offices.map((o) => o.from)).toEqual([
      '2021-11-24T15:30:30',
      '2021-11-24T15:30:00',
      '2021-11-24T00:00:00',
    ]);
  });
  it('keeps early House rows without extrapolating caucus membership and handles empty role lists', () => {
    const former = roles('1463');
    expect(former.terms.at(-1)?.from).toBe('1997-06-02T00:00:00');
    expect(former.caucuses.map((c) => c.parliament)).toEqual([40, 39, 38]);
    expect(new Set(former.committees.map((c) => c.session))).toEqual(new Set(['40-2', '40-3']));
    expect(roles('7904')).toMatchObject({
      terms: [{ from: '2026-12-07T00:00:00' }],
      offices: [],
      committees: [],
    });
  });
  it.each([
    ['2025-02-31T00:00:00', '<ToDateTime/>'],
    ['2024-02-29T00:00:00', '<ToDateTime>2024-02-28T23:59:59</ToDateTime>'],
    ['2024-02-29T00:00:00', '<ToDateTime>2025-02-29T00:00:00</ToDateTime>'],
    ['2024-02-29T00:00:00', ''],
  ])('rejects an invalid profile term or office interval %s %s', (from, end) => {
    const xml = rolesXml('88369')
      .replace('2025-04-28T00:00:00', from)
      .replace('<ToDateTime xsi:nil="true"/>', end);
    const office = `<ArrayOfMinister><Minister><PersonId>1</PersonId><Title>Minister</Title><FromDateTime>${from}</FromDateTime>${end}</Minister></ArrayOfMinister>`;
    expect(() => parseMemberRoles(xml, '88369')).toThrow();
    expect(() => parseOfficeHolders(office, 'ministry')).toThrow();
  });
  it('accepts a leap-day appointment with identical endpoints and a published blank end', () => {
    const from = '2024-02-29T00:00:00';
    const xml = rolesXml('88369').replace('2025-04-28T00:00:00', from);
    expect(
      parseMemberRoles(
        xml.replace('<ToDateTime xsi:nil="true"/>', `<ToDateTime>${from}</ToDateTime>`),
        '88369',
      ).terms,
    ).toMatchObject([{ from, to: from }]);
    const office = `<ArrayOfMinister><Minister><PersonId>1</PersonId><Title>Minister</Title><FromDateTime>${from}</FromDateTime><ToDateTime/></Minister></ArrayOfMinister>`;
    expect(parseOfficeHolders(office, 'ministry')).toEqual([
      { personId: '1', title: 'Minister', from },
    ]);
  });
  it('distinguishes a published blank title from a truncated appointment', () => {
    const xml = rolesXml('88369').replace(
      '<ParliamentaryPositionRoles/>',
      '<ParliamentaryPositionRoles><ParliamentaryPositionRole><Title /><FromDateTime>2025-11-17T14:43:27</FromDateTime><ToDateTime xsi:nil="true" /></ParliamentaryPositionRole></ParliamentaryPositionRoles>',
    );
    expect(parseMemberRoles(xml, '88369').offices).toEqual([
      { title: null, from: '2025-11-17T14:43:27', to: null },
    ]);
    for (const invalid of [
      xml.replace('<Title />', ''),
      xml.replace('<CommitteeMemberRoles/>', ''),
      xml.replace('2025-11-17', 'invalid'),
      xml.replace('<ToDateTime xsi:nil="true" />', ''),
      xml.replace(
        '</MemberOfParliamentRoles>',
        '<MemberOfParliamentRole><PersonId>4</PersonId></MemberOfParliamentRole></MemberOfParliamentRoles>',
      ),
    ])
      expect(() => parseMemberRoles(invalid, '88369')).toThrow();
    expect(() =>
      parseOfficeHolders(
        '<ArrayOfMinister><Minister><PersonId>1</PersonId><Title>Prime Minister</Title></Minister></ArrayOfMinister>',
        'ministry',
      ),
    ).toThrow();
  });
  it('preserves the legacy picker selector, handles --!> and excludes all', () => {
    expect(
      parseVoteSessions(
        '<!-- comment --!><a data-input="parlSession" data-value="all">All</a><a data-input="parlsession" data-value="99-9">Wrong selector</a><a data-input="parlSession" data-value="45-1">  Example\n Session </a>',
      ),
    ).toEqual([{ session: '45-1', parliament: 45, sessionNumber: 1, label: 'Example Session' }]);
  });
  it('reads current House session choices without admitting other filters', () => {
    expect(
      parseVoteSessions(
        '<a data-input="s" data-value="all">All</a><a role="option" data-value="45-1" data-input="s">45th Parliament, 1st Session</a><a role="option" data-value="44-1" data-input="s">44th Parliament, 1st Session</a><a data-input="S" data-value="99-1">Other filter</a>',
      ),
    ).toEqual([
      { session: '45-1', parliament: 45, sessionNumber: 1, label: '45th Parliament, 1st Session' },
      { session: '44-1', parliament: 44, sessionNumber: 1, label: '44th Parliament, 1st Session' },
    ]);
  });
  it.each([
    '',
    '<a data-input="parlSession" data-value="45-0">Bad</a>',
    '<a data-input="parlSession" data-value="045-1">Bad</a>',
    '<a data-input="parlSession" data-value="45-1">One</a><a data-input="parlSession" data-value="45-1">Duplicate</a>',
    '<a data-input="s" data-value="45-0">Bad</a>',
    '<a data-input="s" data-value="045-1">Bad</a>',
    '<a data-input="s" data-value="45-1">One</a><a data-input="parlSession" data-value="45-1">Duplicate</a>',
  ])('rejects invalid picker %s', (html) => {
    expect(() => parseVoteSessions(html)).toThrow();
  });
  it('normalizes singleton member records without inventing optional facts', () => {
    expect(parseMembers(members())[0]).toEqual({
      personId: '9001',
      firstName: 'River',
      lastName: 'Example',
      name: 'River Example',
      party: null,
      riding: null,
      province: null,
      from: null,
      to: null,
      url: 'https://www.ourcommons.ca/Members/en/9001',
      current: true,
      slug: null,
      detailLookup: { personId: '9001' },
    });
    expect(
      parseMembers(
        members(`${person}<CaucusShortName xsi:nil="true"/><ConstituencyName xsi:nil="1"/>`),
      )[0]?.party,
    ).toBeNull();
  });
  it.each([
    '<CaucusShortName />',
    '<CaucusShortName></CaucusShortName>',
    '<CaucusShortName> </CaucusShortName>',
  ])('reads a blank caucus %s on the current roster as no caucus', (caucus) =>
    expect(parseMembers(members(`${person}${caucus}`))[0]?.party).toBeNull(),
  );
  it('decodes predefined and numeric references exactly once', () => {
    const xml = members(
      person.replace(
        'River',
        'A &amp;lt; B &lt; C &gt; D &quot;Q&quot; &apos;P&apos; &#65; &#x1F331;',
      ),
    );
    expect(parseMembers(xml)[0]?.firstName).toBe('A &lt; B < C > D "Q" \'P\' A 🌱');
  });
  it.each([
    '<ArrayOfMemberOfParliament/>',
    '<ArrayOfMemberOfParliament></ArrayOfMemberOfParliament>',
    '<ArrayOfMemberOfParliament xmlns:xsi="urn:synthetic"/>',
  ])('accepts empty roster %s', (xml) => expect(parseMembers(xml)).toEqual([]));
  it.each([
    '<!DOCTYPE ArrayOfMemberOfParliament [<!ENTITY x "expanded">]>',
    '<!DOCTYPE ArrayOfMemberOfParliament SYSTEM "file:///synthetic">',
  ])('rejects DTD/entity declarations without resolving them', (prefix) =>
    expect(() => parseMembers(prefix + members())).toThrow(),
  );
  it('rejects undeclared custom entities', () =>
    expect(() => parseMembers(members(person.replace('River', '&custom;')))).toThrow());
  it.each(['', '0', '-1', '1.5', 'NaN', '9007199254740992'])(
    'rejects malformed person identity %s',
    (value) => expect(() => parseMembers(members(person.replace('9001', value)))).toThrow(),
  );
  it.each([
    members(person.replace('<PersonOfficialFirstName>River</PersonOfficialFirstName>', '')),
    '<ArrayOfMemberOfParliament xsi:nil="true"/>',
    '<ArrayOfMemberOfParliament><Unexpected/></ArrayOfMemberOfParliament>',
    members().replace('</ArrayOfMemberOfParliament>', ''),
  ])('rejects missing identities and malformed XML', (xml) =>
    expect(() => parseMembers(xml)).toThrow(),
  );
  it('rejects duplicate member identities', () =>
    expect(() =>
      parseMembers(
        `<ArrayOfMemberOfParliament><MemberOfParliament>${person}</MemberOfParliament><MemberOfParliament>${person}</MemberOfParliament></ArrayOfMemberOfParliament>`,
      ),
    ).toThrow());
  it('maps real Parliament roster rows with their membership span as published', () => {
    const rows = parseRoster(realRoster('p38'));
    expect(rows.map((row) => row.personId)).toEqual([
      '1463',
      '25469',
      '13',
      '192',
      '18',
      '29612',
      '25458',
    ]);
    expect(rows.find((row) => row.personId === '18')).toEqual({
      personId: '18',
      firstName: 'Lawrence',
      lastName: "O'Brien",
      name: "Lawrence O'Brien",
      party: 'Liberal',
      riding: 'Labrador',
      province: 'Newfoundland and Labrador',
      from: '2004-06-28T00:00:00',
      to: '2004-12-16T23:59:59',
      url: 'https://www.ourcommons.ca/Members/en/18',
    });
    expect(rows.find((row) => row.personId === '29612')).toMatchObject({
      riding: 'Labrador',
      from: '2005-05-24T00:00:00',
      to: '2006-01-22T23:59:00',
    });
    expect(parseRoster(realRoster('p36')).find((row) => row.personId === '1463')?.party).toBe(
      'Canadian Alliance',
    );
  });
  it.each<[string, string]>([
    ['p41', '71465'],
    ['p36', '880'],
  ])('reads the real blank caucus in %s row %s as no caucus', (name, personId) => {
    const row = parseRoster(realRoster(name as 'p41' | 'p36')).find(
      (entry) => entry.personId === personId,
    );
    expect(row).toMatchObject({ party: null, from: expect.any(String), to: expect.any(String) });
  });
  it('reads a sitting member nil ToDateTime and omitted optional fields as null', () => {
    const current = parseMembers(realRoster('current'));
    expect(current.map(({ personId, from, to }) => ({ personId, from, to }))).toEqual([
      { personId: '89156', from: '2025-04-28T00:00:00', to: null },
      { personId: '72029', from: '2025-04-28T00:00:00', to: null },
    ]);
    const sparse = realRoster('p45')
      .replace('<ConstituencyName>Scarborough Southwest</ConstituencyName>', '')
      .replace('<CaucusShortName>Liberal</CaucusShortName>', '')
      .replace(
        '<FromDateTime>2025-04-28T00:00:00</FromDateTime><ToDateTime>2026',
        '<ToDateTime>2026',
      );
    expect(parseRoster(sparse).find((row) => row.personId === '88961')).toEqual({
      personId: '88961',
      firstName: 'Bill',
      lastName: 'Blair',
      name: 'Bill Blair',
      party: null,
      riding: null,
      province: 'Ontario',
      from: null,
      to: '2026-02-02T16:00:00',
      url: 'https://www.ourcommons.ca/Members/en/88961',
    });
  });
  it('reads the real empty roster of an unlisted Parliament as no rows', () =>
    expect(parseRoster(realRoster('empty'))).toEqual([]));
  it('reads a real postal-code lookup as current roster rows', () => {
    expect(parseRoster(realPostalLookup('k1a0a6'))).toEqual([
      {
        personId: '110572',
        firstName: 'Yasir',
        lastName: 'Naqvi',
        name: 'Yasir Naqvi',
        party: 'Liberal',
        riding: 'Ottawa Centre',
        province: 'Ontario',
        from: '2025-04-28T00:00:00',
        to: null,
        url: 'https://www.ourcommons.ca/Members/en/110572',
      },
    ]);
    expect(
      parseRoster(realPostalLookup('k0a1l0')).map(({ personId, riding }) => [personId, riding]),
    ).toEqual([
      ['122850', 'Carleton'],
      ['110459', 'Kanata'],
    ]);
    expect(parseRoster(realPostalLookup('z9z9z9'))).toEqual([]);
  });
  it('rejects a duplicate person in a Parliament roster as malformed', () => {
    const xml = realRoster('p38');
    const first = xml.slice(
      xml.indexOf('<MemberOfParliament>'),
      xml.indexOf('</MemberOfParliament>') + 21,
    );
    expect(() =>
      parseRoster(
        xml.replace('</ArrayOfMemberOfParliament>', `${first}</ArrayOfMemberOfParliament>`),
      ),
    ).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({
          reason: 'upstream_response_invalid',
          field: 'duplicate identity',
        }),
      }),
    );
  });
  it('reads the real roster Parliament picker, ignoring All, Current Members, and other dropdowns', () => {
    expect(parseRosterParliaments(realRoster('picker'))).toEqual([
      45, 44, 43, 42, 41, 40, 39, 38, 37, 36,
    ]);
    expect(
      parseRosterParliaments(
        '<!-- comment --!><a data-input="p" data-value="*">All</a><a data-input="P" data-value="99">Other</a><a data-input="p" data-value="7">7th</a>',
      ),
    ).toEqual([7]);
  });
  it.each([
    '',
    realRoster('picker').replaceAll('data-input="p"', 'data-input="q"'),
    '<a data-input="p" data-value="*">All</a><a data-input="p" data-value="cr">Current</a>',
    ...['045', '0', '-1', '4.5', '1e2', ' 45', 'abc', '', '9007199254740992'].map(
      (value) =>
        `<a data-input="p" data-value="45">45</a><a data-input="p" data-value="${value}">x</a>`,
    ),
    '<a data-input="p" data-value="45">45</a><a data-input="p" data-value="45">again</a>',
  ])('rejects an invalid roster picker %#', (html) =>
    expect(() => parseRosterParliaments(html)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
      }),
    ),
  );
  it('retains sparse tallies as null and a real zero as zero', () => {
    expect(
      parseVotes(
        votes(
          `${identity}<DecisionDivisionNumberOfYeas>0</DecisionDivisionNumberOfYeas><DecisionDivisionNumberOfNays xsi:nil="true"/><BillNumberCode/>`,
        ),
        '45-1',
      )[0],
    ).toEqual({
      session: '45-1',
      number: 901,
      dateTime: null,
      subject: null,
      result: null,
      yeas: 0,
      nays: null,
      paired: null,
      documentType: null,
      billCode: null,
      url: 'https://www.ourcommons.ca/Members/en/votes/45/1/901',
    });
    expect(parseVotes('<ArrayOfVote/>', '45-1')).toEqual([]);
  });
  it.each(['C-15A', 'C-23B', 'S-1001'])('reads split-bill or plain bill code %s', (code) =>
    expect(
      parseVotes(votes(`${identity}<BillNumberCode>${code}</BillNumberCode>`), '45-1')[0]?.billCode,
    ).toBe(code),
  );
  it.each(['C-15AB', 'C-15A1', 'C-15a', 'C-015', 'C-A'])('rejects malformed bill code %s', (code) =>
    expect(() =>
      parseVotes(votes(`${identity}<BillNumberCode>${code}</BillNumberCode>`), '45-1'),
    ).toThrow(),
  );
  it.each(['', '-1', '2.3', 'true'])('rejects malformed optional tally %s', (value) =>
    expect(() =>
      parseVotes(
        votes(`${identity}<DecisionDivisionNumberOfYeas>${value}</DecisionDivisionNumberOfYeas>`),
        '45-1',
      ),
    ).toThrow(),
  );
  it('rejects wrong sessions and duplicate division numbers', () => {
    expect(() => parseVotes(votes(), '44-1')).toThrow();
    expect(() =>
      parseVotes(
        `<ArrayOfVote><Vote>${identity}</Vote><Vote>${identity}</Vote></ArrayOfVote>`,
        '45-1',
      ),
    ).toThrow();
  });
  it.each(['Yea', 'Nay', 'Paired'])('maps %s ballots and consistent boolean scalars', (ballot) => {
    const flags = ['Yea', 'Nay', 'Paired']
      .map((value) => `<IsVote${value}>${value === ballot ? '1' : 'false'}</IsVote${value}>`)
      .join('');
    expect(
      parseVoteParticipants(
        ballots(`<VoteValueName>${ballot}</VoteValueName>${flags}`),
        '45-1',
        901,
      )[0]?.ballot,
    ).toBe(ballot);
  });
  it.each([
    '<VoteValueName>Yes</VoteValueName>',
    '<VoteValueName>Yea</VoteValueName><IsVoteNay>true</IsVoteNay>',
    '<VoteValueName>Yea</VoteValueName><IsVoteYea>yes</IsVoteYea>',
  ])('rejects invalid or conflicting ballot flags', (extra) =>
    expect(() => parseVoteParticipants(ballots(extra), '45-1', 901)).toThrow(),
  );
  /** A ballot with each `IsVote*` flag present only when given. */
  const flagged = (ballot: string, flags: Partial<Record<'Yea' | 'Nay' | 'Paired', string>>) =>
    `<VoteValueName>${ballot}</VoteValueName>${Object.entries(flags)
      .map(([name, value]) => `<IsVote${name}>${value}</IsVote${name}>`)
      .join('')}`;
  it.each<[string, string, string]>([
    ['an unknown ballot', flagged('Absent', {}), 'VoteValueName'],
    ['a blank ballot', flagged(' ', {}), 'VoteValueName'],
    ['Yea beside a false Yea flag', flagged('Yea', { Yea: 'false' }), 'IsVoteYea'],
    ['Yea beside a set Nay flag', flagged('Yea', { Yea: 'true', Nay: 'true' }), 'IsVoteNay'],
    ['Nay beside a set Yea flag', flagged('Nay', { Yea: '1', Nay: '1' }), 'IsVoteYea'],
    ['Nay beside a false Nay flag', flagged('Nay', { Nay: '0' }), 'IsVoteNay'],
    [
      'Paired beside a set Yea flag',
      flagged('Paired', { Yea: 'true', Paired: 'true' }),
      'IsVoteYea',
    ],
    ['Paired beside a set Nay flag', flagged('Paired', { Nay: '1' }), 'IsVoteNay'],
    [
      'Paired beside a false Paired flag',
      flagged('Paired', { Yea: 'false', Nay: 'false', Paired: 'false' }),
      'IsVotePaired',
    ],
    ['Paired beside a 0 Paired flag', flagged('Paired', { Paired: '0' }), 'IsVotePaired'],
    ['a yes Yea flag', flagged('Yea', { Yea: 'yes' }), 'IsVoteYea'],
    ['an uppercase Nay flag', flagged('Nay', { Nay: 'TRUE' }), 'IsVoteNay'],
    ['a padded Paired flag', flagged('Yea', { Yea: 'true', Paired: ' true' }), 'IsVotePaired'],
    ['a blank Paired flag', flagged('Nay', { Nay: 'true', Paired: '' }), 'IsVotePaired'],
    ['a yes Paired flag', flagged('Paired', { Paired: 'yes' }), 'IsVotePaired'],
  ])('rejects %s as a malformed response naming the field', (_name, extra, field) =>
    expect(() => parseVoteParticipants(ballots(extra), '45-1', 901)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({
          reason: 'upstream_response_invalid',
          field,
          retryable: false,
        }),
      }),
    ),
  );
  it.each<[string, string, Partial<Record<'Yea' | 'Nay' | 'Paired', string>>, boolean | null]>([
    ['Yea cast while paired', 'Yea', { Yea: 'true', Nay: 'false', Paired: 'true' }, true],
    ['Nay cast while paired, numeric flags', 'Nay', { Yea: '0', Nay: '1', Paired: '1' }, true],
    ['Yea, not paired', 'Yea', { Yea: 'true', Nay: 'false', Paired: 'false' }, false],
    ['Nay, not paired, numeric flag', 'Nay', { Nay: '1', Paired: '0' }, false],
    ['Yea without a Paired flag', 'Yea', { Yea: 'true', Nay: 'false' }, null],
    ['Nay without any flag', 'Nay', {}, null],
    ['Paired', 'Paired', { Yea: 'false', Nay: 'false', Paired: 'true' }, true],
    ['Paired with a numeric flag', 'Paired', { Paired: '1' }, true],
    ['Paired without any flag', 'Paired', {}, true],
  ])('reads %s as the cast ballot and the House paired flag', (_name, ballot, flags, paired) => {
    const [row] = parseVoteParticipants(ballots(flagged(ballot, flags)), '45-1', 901);
    expect({ ballot: row?.ballot, paired: row?.paired }).toEqual({ ballot, paired });
  });
  it('reads a nil Paired flag beside Yea as unknown', () =>
    expect(
      parseVoteParticipants(
        ballots(`${flagged('Yea', { Yea: 'true' })}<IsVotePaired xsi:nil="true"/>`),
        '45-1',
        901,
      )[0]?.paired,
    ).toBeNull());
  it.each<[321 | 323, [number, number, number, number], [string, string][]]>([
    [323, [301, 1, 13, 14], [['89139', 'Yea']]],
    [
      321,
      [168, 142, 10, 12],
      [
        ['63908', 'Nay'],
        ['89139', 'Nay'],
      ],
    ],
  ])(
    'reads every row of real 44-1 division %i, counting a member who voted while paired in both tallies',
    (number, [yea, nay, pairedBallots, pairedFlags], votedWhilePaired) => {
      const rows = parseVoteParticipants(realParticipants(number), '44-1', number);
      const count = (keep: (row: (typeof rows)[number]) => boolean) => rows.filter(keep).length;
      expect([
        count((row) => row.ballot === 'Yea'),
        count((row) => row.ballot === 'Nay'),
        count((row) => row.ballot === 'Paired'),
        count((row) => row.paired === true),
        count((row) => row.paired === false),
      ]).toEqual([yea, nay, pairedBallots, pairedFlags, rows.length - pairedFlags]);
      expect(
        rows
          .filter((row) => row.paired && row.ballot !== 'Paired')
          .map((row) => [row.personId, row.ballot])
          .sort(),
      ).toEqual(votedWhilePaired);
    },
  );
  it("maps Liepert's real 44-1 #323 row as a Yea cast while paired", () =>
    expect(
      parseVoteParticipants(realParticipants(323), '44-1', 323).find(
        (row) => row.personId === '89139',
      ),
    ).toEqual({
      personId: '89139',
      firstName: 'Ron',
      lastName: 'Liepert',
      name: 'Ron Liepert',
      party: 'Conservative',
      riding: 'Calgary Signal Hill',
      province: 'Alberta',
      url: 'https://www.ourcommons.ca/Members/en/89139',
      ballot: 'Yea',
      paired: true,
    }));
  it('rejects wrong ballot session, number, and duplicate people', () => {
    expect(() => parseVoteParticipants(ballots(), '44-1', 901)).toThrow();
    expect(() => parseVoteParticipants(ballots(), '45-1', 902)).toThrow();
    expect(() =>
      parseVoteParticipants(
        ballots().replace(
          '</ArrayOfVoteParticipant>',
          `<VoteParticipant>${person}${identity}<VoteValueName>Nay</VoteValueName></VoteParticipant></ArrayOfVoteParticipant>`,
        ),
        '45-1',
        901,
      ),
    ).toThrow();
    expect(parseVoteParticipants('<ArrayOfVoteParticipant/>', '45-1', 901)).toEqual([]);
  });
});

describe('member votes feed parsing', () => {
  const may = realMemberVotes('2897-45-1');
  /** The real feed with its first occurrence of `from` replaced. */
  const edit = (from: string, to: string) => may.replace(from, to);
  const firstRow = may.slice(may.indexOf('<MemberVote>'), may.indexOf('</MemberVote>') + 13);
  it('maps every real 2897 45-1 row in feed order with its division metadata', () => {
    const rows = parseMemberVotes(may, '2897');
    expect(rows).toHaveLength(25);
    expect(rows.map((row) => row.number).slice(0, 12)).toEqual([
      179, 178, 177, 176, 175, 174, 173, 172, 171, 170, 169, 159,
    ]);
    expect(rows[0]).toEqual({
      session: '45-1',
      number: 179,
      dateTime: '2026-10-20T15:15:00',
      subject: 'Opposition Motion (Affordability crisis)',
      result: 'Negatived',
      yeas: 153,
      nays: 165,
      paired: 14,
      documentType: 'Supply',
      billCode: null,
      ballot: 'Yea',
      ballotPaired: false,
      url: 'https://www.ourcommons.ca/Members/en/votes/45/1/179',
    });
    expect(rows[1]).toMatchObject({
      number: 178,
      billCode: 'C-39',
      ballot: 'Nay',
      result: 'Agreed To',
    });
    expect(rows.filter((row) => row.billCode === 'C-15').map((row) => row.number)).toEqual([
      82, 81, 80, 79, 78, 77, 75, 53,
    ]);
    expect(new Set(rows.map((row) => row.session))).toEqual(new Set(['45-1']));
    expect(parseMemberVotes(may, '2897', '45-1')).toEqual(rows);
  });
  it("maps the tallies and document type of every row in a real session's whole feed", () => {
    const rows = parseMemberVotes(realMemberVotes('110572-latest'), '110572');
    expect(rows).toHaveLength(196);
    expect(rows[0]).toEqual({
      session: '45-1',
      number: 196,
      dateTime: '2026-11-19T17:45:00',
      subject: 'Budgetary policy',
      result: 'Agreed To',
      yeas: 162,
      nays: 151,
      paired: 16,
      documentType: 'Ways and means',
      billCode: null,
      ballot: 'Yea',
      ballotPaired: false,
      url: 'https://www.ourcommons.ca/Members/en/votes/45/1/196',
    });
    expect(rows.at(-1)).toMatchObject({
      number: 1,
      yeas: 337,
      nays: 0,
      paired: 0,
      documentType: 'Address in Reply',
    });
    expect(
      rows.filter(
        (row) => ![row.yeas, row.nays, row.paired].every(Number.isSafeInteger) || !row.documentType,
      ),
    ).toEqual([]);
    expect(rows.filter((row) => row.paired === 0)).toHaveLength(22);
    // No 45-1 row of this feed was cast while paired: the flag follows the ballot exactly.
    expect(rows.filter((row) => row.ballotPaired !== (row.ballot === 'Paired'))).toEqual([]);
    expect(rows.filter((row) => row.billCode === 'C-15').map((row) => row.number)).toEqual([
      82, 81, 80, 79, 78, 77, 76, 75, 53,
    ]);
  });
  it('reads a nil or absent tally and an absent document type as null, never 0', () => {
    const sparse = edit(
      '<DecisionDivisionNumberOfYeas>153</DecisionDivisionNumberOfYeas>',
      '<DecisionDivisionNumberOfYeas xsi:nil="true" />',
    )
      .replace('<DecisionDivisionNumberOfNays>165</DecisionDivisionNumberOfNays>', '')
      .replace('<DecisionDivisionDocumentTypeName>Supply</DecisionDivisionDocumentTypeName>', '');
    expect(parseMemberVotes(sparse, '2897')[0]).toMatchObject({
      number: 179,
      yeas: null,
      nays: null,
      paired: 14,
      documentType: null,
    });
  });
  it('reads the session the feed chooses when none is requested', () => {
    const rows = parseMemberVotes(realMemberVotes('35933-latest'), '35933');
    expect(rows.map(({ session, number, billCode }) => ({ session, number, billCode }))).toEqual([
      { session: '41-2', number: 467, billCode: 'S-2' },
      { session: '41-2', number: 466, billCode: 'S-4' },
      { session: '41-2', number: 465, billCode: 'S-4' },
    ]);
  });
  it('reads real Paired ballots with consistent flags', () => {
    expect(
      parseMemberVotes(realMemberVotes('88721-45-1'), '88721', '45-1').map((row) => row.ballot),
    ).toEqual(['Paired', 'Paired', 'Yea']);
  });
  it('reads a real member who voted while paired with the ballot cast and the House paired flag', () => {
    const rows = parseMemberVotes(realMemberVotes('89139-44-1'), '89139', '44-1');
    expect(rows.map(({ number, ballot, ballotPaired }) => [number, ballot, ballotPaired])).toEqual([
      [324, 'Nay', false],
      [323, 'Yea', true],
      [322, 'Yea', true],
      [321, 'Nay', true],
      [320, 'Paired', true],
    ]);
    expect(rows[1]).toEqual({
      session: '44-1',
      number: 323,
      dateTime: '2023-05-15T15:25:00',
      subject:
        '3rd reading and adoption of Bill C-13, An Act to amend the Official Languages Act, to enact the Use of French in Federally Regulated Private Businesses Act and to make related amendments to other Acts',
      result: 'Agreed To',
      yeas: 301,
      nays: 1,
      paired: 14,
      documentType: 'Legislative Process',
      billCode: 'C-13',
      ballot: 'Yea',
      ballotPaired: true,
      url: 'https://www.ourcommons.ca/Members/en/votes/44/1/323',
    });
  });
  it('reads an omitted Paired flag beside Yea as unknown', () =>
    expect(
      parseMemberVotes(edit('<IsVotePaired>false</IsVotePaired>', ''), '2897')[0]?.ballotPaired,
    ).toBeNull());
  it('reads the real empty body for a session the member did not sit in', () => {
    expect(parseMemberVotes(realMemberVotes('empty'), '2897', '39-1')).toEqual([]);
  });
  it('keeps a nil date-time and an absent subject as null', () => {
    const sparse = edit(
      '<DecisionEventDateTime>2026-10-20T15:15:00</DecisionEventDateTime>',
      '<DecisionEventDateTime xsi:nil="true" />',
    ).replace(
      '<DecisionDivisionSubject>Opposition Motion (Affordability crisis)</DecisionDivisionSubject>',
      '',
    );
    expect(parseMemberVotes(sparse, '2897')[0]).toMatchObject({
      number: 179,
      dateTime: null,
      subject: null,
    });
  });
  it.each<[string, string, string, string | undefined]>([
    ['another person', may, '2898', undefined],
    ['a different requested session', may, '2897', '44-1'],
    ['two sessions in one feed', edit('<SessionNumber>1<', '<SessionNumber>2<'), '2897', undefined],
    ['an unknown ballot', edit('>Yea</VoteValueName>', '>Yes</VoteValueName>'), '2897', undefined],
    ['a conflicting flag', edit('<IsVoteNay>false<', '<IsVoteNay>true<'), '2897', undefined],
    [
      'a Paired ballot the feed marks unpaired',
      realMemberVotes('88721-45-1').replace('<IsVotePaired>true<', '<IsVotePaired>false<'),
      '88721',
      undefined,
    ],
    [
      'a duplicate division',
      edit('</ArrayOfMemberVote>', `${firstRow}</ArrayOfMemberVote>`),
      '2897',
      undefined,
    ],
    [
      'a malformed bill code',
      edit('>C-39</BillNumberCode>', '>C-039</BillNumberCode>'),
      '2897',
      undefined,
    ],
    ['a malformed date-time', edit('2026-10-20T15:15:00', '20 Oct 2026 15:15'), '2897', undefined],
    [
      'an empty tally',
      edit('>153</DecisionDivisionNumberOfYeas>', '></DecisionDivisionNumberOfYeas>'),
      '2897',
      undefined,
    ],
    [
      'a negative tally',
      edit('>165</DecisionDivisionNumberOfNays>', '>-1</DecisionDivisionNumberOfNays>'),
      '2897',
      undefined,
    ],
    [
      'a fractional tally',
      edit('>14</DecisionDivisionNumberOfPaired>', '>1.5</DecisionDivisionNumberOfPaired>'),
      '2897',
      undefined,
    ],
    [
      'a missing division number',
      edit('<DecisionDivisionNumber>179</DecisionDivisionNumber>', ''),
      '2897',
      undefined,
    ],
  ])('rejects %s as a malformed response without retry', (_name, xml, personId, session) => {
    expect(() => parseMemberVotes(xml, personId, session)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
      }),
    );
  });
});
