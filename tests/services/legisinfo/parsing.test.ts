/**
 * @fileoverview Official nested and sparse LEGISinfo parsing contracts.
 * @module tests/services/legisinfo/parsing.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonRecord } from '@/domain/schemas.js';
import {
  parseBillDossier,
  parseBillPublicationIndex,
  parseBillRecords,
  parseBillSummary,
  parseCurrentSession,
  parseListedBill,
  parseSessions,
} from '@/services/legisinfo/parsing.js';
import { realDossier } from '../../fixtures/bill-tools/harness.js';

const identity = { ParliamentNumber: 45, SessionNumber: 1, NumberCode: 'C-901' };
/** The official session index as the picker advertises it, through the production parser. */
const picker = (...values: string[]) =>
  parseSessions(
    values.map((value) => `<a data-input="parlsession" data-value="${value}"></a>`).join(''),
  );
/** Every session the captured dossiers and their reinstatement counterparts name. */
const officialIndex = picker(
  '45-1',
  '44-1',
  '43-2',
  '43-1',
  '42-1',
  '41-2',
  '41-1',
  '37-1',
  '35-2',
  '35-1',
);
const dossier = (row: JsonRecord) => parseBillDossier([row], '45-1', 'C-901', officialIndex);
const invalid = expect.objectContaining({
  data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
});
type RealDossier = Parameters<typeof realDossier>[0];
const realRow = (name: RealDossier) => parseBillRecords(realDossier(name))[0] as JsonRecord;
const real = (name: RealDossier) => {
  const row = realRow(name);
  return parseBillDossier(
    [row],
    `${row.ParliamentNumber}-${row.SessionNumber}`,
    String(row.NumberCode),
    officialIndex,
  );
};

describe('official bill records', () => {
  it('retains second reading in both chambers when the source has no speaker identity', () => {
    const { house, senate } = real('37-1-c-15a').stages;
    expect(house?.find((stage) => stage.name.en === 'Second reading')?.sittings?.[0]?.number).toBe(
      '91',
    );
    expect(senate?.find((stage) => stage.name.en === 'Second reading')?.sittings?.[0]?.number).toBe(
      '66',
    );
    const speeches = house?.find((stage) => stage.name.en === 'Second reading')?.speeches;
    expect(speeches).toHaveLength(5);
    expect(speeches?.[0]).toEqual({
      role: { en: 'Sponsor’s speech', fr: 'Discours du parrain' },
      name: null,
      personId: null,
      chamber: 'House',
      caucus: { en: null, fr: null },
      sittingNumber: '54',
      dateTime: '2001-05-03T00:00:00',
      url: 'https://www.ourcommons.ca/DocumentViewer/en/37-1/house/sitting-54/hansard#LINK235',
    });
  });
  it('preserves absent, empty and sparse speech collections without assuming the stage chamber', () => {
    const { house } = dossier({
      ...identity,
      BillStages: {
        HouseBillStages: [
          { BillStageId: 1 },
          { BillStageId: 2, Speeches: null },
          { BillStageId: 3, Speeches: [] },
          { BillStageId: 4, Speeches: [{ Url: '  ' }] },
        ],
      },
    }).stages;
    expect(house?.map((stage) => stage.speeches)).toEqual([
      null,
      null,
      [],
      [
        {
          role: { en: null, fr: null },
          name: null,
          personId: null,
          chamber: null,
          caucus: { en: null, fr: null },
          sittingNumber: null,
          dateTime: null,
          url: null,
        },
      ],
    ]);
  });
  it.each([42, false, 'not a date', '2026-02-29T12:30:00-05:00'])(
    'preserves usable list rows with an unconvertible reading %j',
    (value) => {
      const bill = parseListedBill({ ...identity, PassedSenateThirdReadingDateTime: value });
      expect(bill.milestones.senateThirdReadingOttawaDate).toBeNull();
    },
  );
  it('converts offset list readings independently and keeps unknown days null', () => {
    const row = {
      ...identity,
      PassedHouseFirstReadingDateTime: '1997-12-17T19:00:00.1-05:00',
      PassedHouseSecondReadingDateTime: '2026-10-21T16:20:00.12-04:00',
      PassedHouseThirdReadingDateTime: '2026-10-20T20:12:03.737-04:00',
      PassedSenateFirstReadingDateTime: '2026-10-21T06:05:00',
      PassedSenateSecondReadingDateTime: null,
    };
    expect(parseListedBill(row).milestones).toEqual({
      houseFirstReadingOttawaDate: '1997-12-18',
      houseSecondReadingOttawaDate: '2026-10-21',
      houseThirdReadingOttawaDate: '2026-10-21',
      senateFirstReadingOttawaDate: null,
      senateSecondReadingOttawaDate: null,
      senateThirdReadingOttawaDate: null,
    });
    expect(parseBillSummary(row)).not.toHaveProperty('milestones');
    expect(dossier(row).milestones.senateFirstReadingOttawaDate).toBe('2026-10-21');
  });
  it.each([
    [{ IsHouseBill: true, IsSenateBill: false, OriginatingChamberOrganizationId: 1 }, 'House'],
    [{ IsHouseBill: false, IsSenateBill: true, OriginatingChamberOrganizationId: 2 }, 'Senate'],
    [{ OriginatingChamberNameEn: 'House of Commons' }, 'House'],
    [{ OriginatingChamberNameEn: 'House' }, 'House'],
    [{ OriginatingChamberNameEn: 'Senate', OriginatingChamberOrganizationId: 2 }, 'Senate'],
    [{ OriginatingChamberOrganizationId: 1 }, 'House'],
    [{ IsSenateBill: true }, 'Senate'],
    [{ IsHouseBill: false, IsSenateBill: false }, null],
    [{}, null],
  ])('reconciles explicit originating chamber %j', (fields, chamber) => {
    expect(parseBillSummary({ ...identity, ...fields }).originatingChamber).toBe(chamber);
    expect(dossier({ ...identity, ...fields }).bill.originatingChamber).toBe(chamber);
  });
  it.each([
    { OriginatingChamberNameEn: 'Senate', IsHouseBill: true },
    { IsHouseBill: true, IsSenateBill: true },
    { OriginatingChamberOrganizationId: 1, IsHouseBill: false },
    { OriginatingChamberNameEn: 'Senate', IsSenateBill: false },
    { OriginatingChamberNameEn: 'House of Commons', OriginatingChamberOrganizationId: 2 },
    { OriginatingChamberNameEn: 'Parliament' },
    { OriginatingChamberOrganizationId: 0 },
    { OriginatingChamberOrganizationId: '1' },
  ])('rejects contradictory chamber evidence %j', (fields) => {
    expect(() => parseBillSummary({ ...identity, ...fields })).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
      }),
    );
  });
  const major = (name: string | null, organization: number | null, extra: JsonRecord = {}) => ({
    ...identity,
    LatestCompletedMajorStageNameEn: 'Royal assent',
    LatestCompletedMajorStageChamberNameEn: name,
    LatestCompletedMajorStageChamberOrganizationId: organization,
    ...extra,
  });
  it.each([
    ['organization ID 1 only', major(null, 1), 'House'],
    ['organization ID 2 only', major(null, 2), 'Senate'],
    ['House of Commons only', major('House of Commons', null), 'House'],
    ['House only', major('House', null), 'House'],
    ['Senate only', major('Senate', null), 'Senate'],
    ['agreeing House of Commons and 1', major('House of Commons', 1), 'House'],
    ['agreeing Senate and 2', major('Senate', 2), 'Senate'],
    ['neither', major(null, null), null],
    [
      'originating flags that do not apply',
      major(null, 1, { IsHouseBill: false, IsSenateBill: true }),
      'House',
    ],
  ])('reconciles the latest major stage chamber from %s', (_case, row, chamber) => {
    for (const bill of [parseBillSummary(row), dossier(row).bill])
      expect(bill.latestMajorStage).toEqual({ name: 'Royal assent', chamber });
  });
  it.each([
    ['contradictory name and ID', major('House of Commons', 2)],
    ['contradictory Senate and 1', major('Senate', 1)],
    ['an unknown name', major('Parliament', null)],
    ['an unknown organization ID', major(null, 3)],
    ['a placeholder organization ID', major(null, 0)],
  ])('rejects a latest major stage chamber with %s on both feeds', (_case, row) => {
    for (const parse of [() => parseBillSummary(row), () => dossier(row)])
      expect(parse).toThrow(
        expect.objectContaining({
          data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
        }),
      );
  });
  const assent = (value: string | null) => ({ ...identity, ReceivedRoyalAssentDateTime: value });
  it.each([
    [
      'an Ottawa daylight clock',
      '2026-03-26T06:50:00-04:00',
      '2026-03-26T10:50:00',
      '2026-03-26T14:50:00Z',
      '2026-03-26',
    ],
    [
      'a summer date-only midnight',
      '2018-06-20T20:00:00-04:00',
      '2018-06-21T00:00:00',
      '2018-06-21T04:00:00Z',
      '2018-06-21',
    ],
    [
      'a winter date-only midnight',
      '2012-12-13T19:00:00-05:00',
      '2012-12-14T00:00:00',
      '2012-12-14T05:00:00Z',
      '2012-12-14',
    ],
    [
      'fractional seconds',
      '2017-10-06T08:28:30.38-04:00',
      '2017-10-06T12:28:30.38',
      '2017-10-06T16:28:30.38Z',
      '2017-10-06',
    ],
    [
      'a positive offset',
      '2026-03-27T00:20:00+05:30',
      '2026-03-26T18:50:00Z',
      '2026-03-26T22:50:00Z',
      '2026-03-26',
    ],
    [
      'an explicit UTC designator',
      '2026-03-26T10:50:00Z',
      '2026-03-26T06:50:00-04:00',
      '2026-03-26T14:50:00Z',
      '2026-03-26',
    ],
  ])(
    'reports royal assent from %s as the UTC instant of its Ottawa clock and that clock’s day on both feeds',
    (_case, list, detail, instant, ottawaDate) => {
      for (const bill of [parseBillSummary(assent(list)), dossier(assent(detail)).bill])
        expect(bill).toMatchObject({ royalAssentDate: instant, royalAssentOttawaDate: ottawaDate });
    },
  );
  it.each([
    ['a date without a time', '2026-01-03'],
    ['free text', 'pending'],
    ['an impossible calendar date', '2026-02-30T00:00:00-05:00'],
    ['hour 24', '2026-03-26T24:00:00-04:00'],
    ['an out-of-range offset', '2026-03-26T06:50:00-25:00'],
    ['an Ottawa clock before 1974', '1973-07-01T12:00:00'],
    ['an offset rendering of a clock before 1974', '1973-07-01T08:00:00-04:00'],
  ])(
    'relays royal assent with %s as published, without an Ottawa date, on both feeds',
    (_case, value) => {
      for (const bill of [parseBillSummary(assent(value)), dossier(assent(value)).bill])
        expect(bill).toMatchObject({ royalAssentDate: value, royalAssentOttawaDate: null });
    },
  );
  it('relays an offset-less list clock, whose zone the list never states, and keeps absence null', () => {
    expect(parseBillSummary(assent('2026-03-26T10:50:00'))).toMatchObject({
      royalAssentDate: '2026-03-26T10:50:00',
      royalAssentOttawaDate: null,
    });
    for (const value of [null, '  '])
      for (const bill of [parseBillSummary(assent(value)), dossier(assent(value)).bill])
        expect(bill).toMatchObject({ royalAssentDate: null, royalAssentOttawaDate: null });
  });
  it('keeps the latest major stage null only when both its name and chamber are absent', () => {
    expect(parseBillSummary(identity).latestMajorStage).toBeNull();
    expect(
      parseBillSummary({ ...identity, LatestCompletedMajorStageChamberOrganizationId: 2 })
        .latestMajorStage,
    ).toEqual({ name: null, chamber: 'Senate' });
    expect(
      parseBillSummary({ ...identity, LatestCompletedMajorStageNameEn: 'First reading' })
        .latestMajorStage,
    ).toEqual({ name: 'First reading', chamber: null });
  });
  it.each(['C-15A', 'C-10B', 'C-333A', 'S-1001'])(
    'reads split-bill or plain code %s as the bill identity',
    (code) => {
      const row = { ...identity, NumberCode: code };
      expect(parseBillSummary(row)).toMatchObject({
        billCode: code,
        url: `https://www.parl.ca/legisinfo/en/bill/45-1/${code.toLowerCase()}`,
      });
      expect(parseBillDossier([row], '45-1', code, officialIndex).bill.billCode).toBe(code);
    },
  );
  it.each(['C-15AB', 'C-15A1', 'C-15a', 'C-015', 'C 15A', 'C-A'])(
    'rejects malformed upstream bill code %s',
    (code) => {
      expect(() => parseBillSummary({ ...identity, NumberCode: code })).toThrow(
        expect.objectContaining({
          data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
        }),
      );
    },
  );
  it('reads nested chamber stages and retains variable event depth', () => {
    const event = {
      EventNameEn: 'Synthetic event',
      details: { steps: [null, false, { text: 'a\r\nb' }] },
    };
    const stage = {
      BillStageId: 901,
      BillStageNameEn: 'Synthetic stage',
      BillStageNameFr: 'Étape fictive',
      State: 2,
      StateNameEn: 'Not reached',
      StateAsOfDate: null,
      ChamberOrganizationId: 0,
      Committee: {
        CommitteeOrganizationId: 902,
        CommitteeAcronym: 'TEST',
        CommitteeNameEn: 'Synthetic committee',
      },
      Sittings: [
        { Number: 3, Date: '2026-01-02', NameEn: 'Synthetic sitting', IsPublished: false },
      ],
      CommitteeMeetings: [{ Number: '04', CommitteeOrganizationId: 902, CommitteeAcronym: 'TEST' }],
      Decisions: [event],
      SignificantEvents: [event],
      EndOfStageEvent: event,
    };
    const result = dossier({
      ...identity,
      HouseBillStages: [{ BillStageId: 999 }],
      BillStages: {
        HouseBillStages: [stage, { BillStageId: 903, Sittings: [] }],
        SenateBillStages: [stage],
        RoyalAssent: [{ BillStageId: 904, State: null }],
      },
      SponsorPersonName: 'Alex Example',
      SponsorPersonId: 905,
      SponsorConstituencyNameEn: 'Example North',
      HouseVoteDetails: [
        {
          DivisionNumber: 906,
          DivisionSubjectEn: 'Synthetic division',
          DivisionVotesYeas: 0,
          DivisionVotesNays: 5,
          DivisionVotePaired: 2,
          DivisionVoteTotal: 7,
        },
      ],
      SenateVoteDetails: [event],
      Publications: [
        {
          PublicationId: 907,
          PublicationTypeId: 1,
          PublicationTypeNameEn: 'Synthetic publication',
        },
      ],
      StatuteYear: 2026,
      StatuteChapter: 12,
    });
    expect(result.stages.house).toHaveLength(2);
    expect(result.stages.house?.[0]).toMatchObject({
      id: 901,
      chamber: 'House',
      committee: { id: 902 },
      sittings: [{ number: '3', published: false }],
      committeeMeetings: [{ number: '04', committeeId: 902 }],
      decisions: [event],
      significantEvents: [event],
      endOfStageEvent: event,
    });
    expect(result.stages.house?.[1]?.sittings).toEqual([]);
    expect(result.stages.senate?.[0]?.chamber).toBe('Senate');
    expect(result.stages.royalAssent?.[0]).toMatchObject({ chamber: null, state: { id: null } });
    expect(result.sponsor).toEqual({
      chamber: 'House',
      name: 'Alex Example',
      personId: '905',
      riding: 'Example North',
      title: { en: null, fr: null },
    });
    expect(result.divisions?.[0]).toMatchObject({
      session: '45-1',
      number: 906,
      yeas: 0,
      nays: 5,
      paired: 2,
      total: 7,
      url: 'https://www.ourcommons.ca/Members/en/votes/45/1/906',
    });
    expect(result.senateVoteDetails).toEqual([event]);
    expect(result.publications?.[0]?.url).toBe('https://www.parl.ca/DocumentViewer/en/907');
    expect(result.statute).toEqual({ year: 2026, chapter: '12', citation: 'S.C. 2026, c. 12' });
  });

  it.each([35, 36])(
    'preserves sparse parliament %i records without invented data',
    (parliament) => {
      const result = parseBillDossier(
        [{ ...identity, ParliamentNumber: parliament, SponsorPersonName: '  ' }],
        `${parliament}-1`,
        'C-901',
        officialIndex,
      );
      expect(result).toMatchObject({
        sponsor: { name: null, personId: null, riding: null },
        stages: { house: null, senate: null, royalAssent: null },
        publications: null,
        divisions: null,
        senateVoteDetails: null,
        statute: null,
      });
    },
  );

  it('distinguishes omitted, null and explicitly empty collections', () => {
    expect(dossier({ ...identity, BillStages: null }).stages).toEqual({
      house: null,
      senate: null,
      royalAssent: null,
    });
    expect(
      dossier({
        ...identity,
        BillStages: { HouseBillStages: [], SenateBillStages: null, RoyalAssent: [] },
        HouseVoteDetails: [],
        Publications: [],
        SenateVoteDetails: [],
      }),
    ).toMatchObject({
      stages: { house: [], senate: null, royalAssent: [] },
      divisions: [],
      publications: [],
      senateVoteDetails: [],
    });
    expect(
      dossier({ ...identity, StatuteYear: 2026, StatuteChapter: 'A-2' }).statute?.chapter,
    ).toBe('A-2');
    expect(dossier({ ...identity, StatuteYear: 2026 }).statute).toBeNull();
  });

  it('uses major stage and canonical chamber while preserving bilingual whitespace', () => {
    expect(
      parseBillSummary({
        ...identity,
        LongTitleEn: '  Example\n',
        OriginatingChamberNameEn: 'House of Commons',
        LatestCompletedMajorStageNameEn: 'Major',
        LatestCompletedMajorStageChamberNameEn: 'House',
        LatestEventNameEn: 'Minor',
      }),
    ).toMatchObject({
      longTitle: { en: '  Example\n', fr: null },
      originatingChamber: 'House',
      latestMajorStage: { name: 'Major', chamber: 'House' },
    });
  });

  it.each([
    { rows: [] },
    { rows: [{ ...identity, NumberCode: 'S-901' }] },
    { rows: [{ ...identity, SessionNumber: 2 }] },
  ])('requires the exact dossier identity: $rows', ({ rows }) => {
    expect(() => parseBillDossier(rows, '45-1', 'C-901', officialIndex)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'bill_not_found', retryable: false }),
      }),
    );
  });
  it('rejects duplicated and mixed dossier records', () => {
    for (const rows of [
      [identity, identity],
      [identity, { ...identity, NumberCode: 'S-901' }],
    ]) {
      expect(() => parseBillDossier(rows, '45-1', 'C-901', officialIndex)).toThrow(
        expect.objectContaining({
          data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
        }),
      );
    }
  });
  it.each(['{', '{}', '[null]'])('rejects malformed JSON %s', (body) => {
    expect(() => parseBillRecords(body)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_response_invalid', retryable: false }),
      }),
    );
  });
  it.each(['[{"text":"\\u0000"}]', '[{"text":"\\ud800"}]'])(
    'rejects unrepresentable source text without lossy replacement %s',
    (body) => {
      expect(() => parseBillRecords(body)).toThrow(
        expect.objectContaining({
          code: JsonRpcErrorCode.SerializationError,
          message: 'Upstream text contains characters that cannot be represented losslessly.',
          data: expect.objectContaining({ retryable: false }),
        }),
      );
    },
  );
  it.each([
    { ...identity, ParliamentNumber: '45' },
    { ...identity, BillStages: { RoyalAssent: {} } },
    { ...identity, BillStages: { RoyalAssent: [{ BillStageId: 1, Speeches: {} }] } },
    { ...identity, Publications: [{ PublicationId: 0 }] },
    {
      ...identity,
      BillStages: { HouseBillStages: [{ BillStageId: 1, Sittings: [{ IsPublished: 'false' }] }] },
    },
  ])('rejects invalid required and nested scalar shapes', (row) => {
    expect(() => dossier(row)).toThrow();
  });
});

/** The America/Toronto calendar date of a UTC instant, from the tz database through ICU. */
function torontoDate(instant: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/**
 * LEGISinfo's clocks are Ottawa wall time: the dossier publishes the digits, the list feed renders
 * them read as UTC with Toronto's offset. Each list rendering and instant below comes from the
 * America/Toronto rules in the tz database. The host zone must not matter, so the table runs under
 * UTC and under Toronto itself. A clock's Ottawa calendar date is its own day, which ICU's
 * America/Toronto date of the instant confirms row by row.
 */
describe.each(['UTC', 'America/Toronto'])('Ottawa clock conversion with the host in %s', (zone) => {
  beforeEach(() => {
    vi.stubEnv('TZ', zone);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const assent = (value: string) => ({ ...identity, ReceivedRoyalAssentDateTime: value });
  it('runs with the host zone switched', () => {
    expect(new Date(Date.UTC(2026, 0, 15)).getTimezoneOffset()).toBe(zone === 'UTC' ? 0 : 300);
  });
  it.each([
    [
      '45-1 C-15 royal assent (EDT)',
      '2026-03-26T10:50:00',
      '2026-03-26T06:50:00-04:00',
      '2026-03-26T14:50:00Z',
    ],
    [
      '45-1 C-15 House first reading (EST)',
      '2025-11-18T15:12:48.157',
      '2025-11-18T10:12:48.157-05:00',
      '2025-11-18T20:12:48.157Z',
    ],
    [
      '45-1 C-15 House third reading (EST)',
      '2026-02-26T16:29:18.793',
      '2026-02-26T11:29:18.793-05:00',
      '2026-02-26T21:29:18.793Z',
    ],
    [
      '45-1 C-5 House first reading (EDT)',
      '2025-06-06T12:11:36.473',
      '2025-06-06T08:11:36.473-04:00',
      '2025-06-06T16:11:36.473Z',
    ],
    [
      '45-1 C-5 House third reading (EDT)',
      '2025-06-20T18:00:08',
      '2025-06-20T14:00:08-04:00',
      '2025-06-20T22:00:08Z',
    ],
    [
      '45-1 C-12 royal assent in the evening, the next day in UTC (EDT)',
      '2026-03-26T20:00:00',
      '2026-03-26T16:00:00-04:00',
      '2026-03-27T00:00:00Z',
    ],
    [
      '45-1 C-12 Senate first reading at 23:59, the next day in UTC (EST)',
      '2025-12-11T23:59:00',
      '2025-12-11T18:59:00-05:00',
      '2025-12-12T04:59:00Z',
    ],
    [
      '36-1 C-2 royal assent at Ottawa midnight (EST)',
      '1997-12-18T00:00:00',
      '1997-12-17T19:00:00-05:00',
      '1997-12-18T05:00:00Z',
    ],
    [
      '42-1 C-45 royal assent at Ottawa midnight (EDT)',
      '2018-06-21T00:00:00',
      '2018-06-20T20:00:00-04:00',
      '2018-06-21T04:00:00Z',
    ],
    [
      'the day before the 1998 change (EST)',
      '1998-04-04T12:00:00',
      '1998-04-04T07:00:00-05:00',
      '1998-04-04T17:00:00Z',
    ],
    [
      'the first Sunday of April 1998 (EDT)',
      '1998-04-05T12:00:00',
      '1998-04-05T08:00:00-04:00',
      '1998-04-05T16:00:00Z',
    ],
    [
      'the last standard second before spring forward',
      '2026-03-08T01:59:59',
      '2026-03-07T20:59:59-05:00',
      '2026-03-08T06:59:59Z',
    ],
    [
      'a skipped spring-forward clock, at the offset before the change',
      '2026-03-08T02:30:00',
      '2026-03-07T21:30:00-05:00',
      '2026-03-08T07:30:00Z',
    ],
    [
      'the first daylight clock after spring forward',
      '2026-03-08T03:00:00',
      '2026-03-07T22:00:00-05:00',
      '2026-03-08T07:00:00Z',
    ],
    [
      'the last daylight second before the repeated hour',
      '2025-11-02T00:59:59',
      '2025-11-01T20:59:59-04:00',
      '2025-11-02T04:59:59Z',
    ],
    [
      'a repeated fall-back clock, at its earlier instant',
      '2025-11-02T01:30:00',
      '2025-11-01T21:30:00-04:00',
      '2025-11-02T05:30:00Z',
    ],
    [
      'the first standard clock after fall back',
      '2025-11-02T02:00:00',
      '2025-11-01T22:00:00-04:00',
      '2025-11-02T07:00:00Z',
    ],
    [
      'the 2026 repeated fall-back hour, at its earlier instant',
      '2026-11-01T01:30:00',
      '2026-10-31T21:30:00-04:00',
      '2026-11-01T05:30:00Z',
    ],
    [
      'the 1974 change on the last Sunday of April',
      '1974-04-28T03:00:00',
      '1974-04-27T22:00:00-05:00',
      '1974-04-28T07:00:00Z',
    ],
    [
      'the 1986 repeated hour on the last Sunday of October',
      '1986-10-26T01:30:00',
      '1986-10-25T21:30:00-04:00',
      '1986-10-26T05:30:00Z',
    ],
    [
      'the 2006 change on the first Sunday of April',
      '2006-04-02T03:00:00',
      '2006-04-01T22:00:00-05:00',
      '2006-04-02T07:00:00Z',
    ],
    [
      'November 2006, already standard',
      '2006-11-01T12:00:00',
      '2006-11-01T07:00:00-05:00',
      '2006-11-01T17:00:00Z',
    ],
    [
      'the 2007 change on the second Sunday of March',
      '2007-03-11T03:00:00',
      '2007-03-10T22:00:00-05:00',
      '2007-03-11T07:00:00Z',
    ],
    [
      'November 2007, still daylight',
      '2007-11-01T12:00:00',
      '2007-11-01T08:00:00-04:00',
      '2007-11-01T16:00:00Z',
    ],
  ])('reads %s as Ottawa time on both feeds', (_case, clock, list, instant) => {
    const ottawaDate = clock.slice(0, 10);
    expect(torontoDate(instant)).toBe(ottawaDate);
    for (const bill of [dossier(assent(clock)).bill, parseBillSummary(assent(list))])
      expect(bill).toMatchObject({ royalAssentDate: instant, royalAssentOttawaDate: ottawaDate });
  });
});

describe('dossier summary, notes, web references, and reading milestones', () => {
  it('keeps the split-bill suffix in both Library summary links', () => {
    expect(real('37-1-c-15a').legislativeSummaryUrl).toEqual({
      en: 'https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=C-15A&lang=en_CA&parlSession=371',
      fr: 'https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=C-15A&lang=fr_CA&parlSession=371',
    });
  });
  it.each([
    {},
    { IsFullLegislativeSummaryAvailable: false },
    { IsFullLegislativeSummaryAvailable: null },
  ])('does not infer a Library link from the short text with flag %j', (flag) => {
    const result = dossier({ ...identity, ...flag, ShortLegislativeSummaryEn: 'Short text' });
    expect(result.legislativeSummaryUrl).toBeNull();
    expect(result.summary.en).toBe('Short text');
  });
  it('surfaces the sponsor title, all six reading milestones, and every web reference of 45-1 C-15', () => {
    const row = realRow('45-1-c-15');
    const result = real('45-1-c-15');
    expect(result.sponsor.title).toEqual({
      en: 'Minister of Finance and National Revenue',
      fr: 'ministre des Finances et du Revenu national',
    });
    expect(result.milestones).toEqual({
      houseFirstReading: '2025-11-18T20:12:48.157Z',
      houseFirstReadingOttawaDate: '2025-11-18',
      houseSecondReading: '2025-12-10T21:01:20Z',
      houseSecondReadingOttawaDate: '2025-12-10',
      houseThirdReading: '2026-02-26T21:29:18.793Z',
      houseThirdReadingOttawaDate: '2026-02-26',
      senateFirstReading: '2026-02-26T15:15:00Z',
      senateFirstReadingOttawaDate: '2026-02-26',
      senateSecondReading: '2026-03-10T14:10:00Z',
      senateSecondReadingOttawaDate: '2026-03-10',
      senateThirdReading: '2026-03-26T14:10:00Z',
      senateThirdReadingOttawaDate: '2026-03-26',
    });
    expect(result.bill).toMatchObject({
      royalAssentDate: '2026-03-26T14:50:00Z',
      royalAssentOttawaDate: '2026-03-26',
    });
    const refs = row.WebReferences as JsonRecord[];
    expect(result.webReferences).toHaveLength(21);
    expect(result.webReferences).toEqual(
      refs.map((ref) => ({
        title: { en: ref.TitleEn, fr: ref.TitleFr },
        typeId: ref.WebReferenceTypeId,
        type: { en: ref.WebReferenceTypeNameEn, fr: ref.WebReferenceTypeNameFr },
        url: { en: ref.UrlEn, fr: ref.UrlFr },
      })),
    );
    expect(result.webReferences?.[0]).toEqual({
      title: {
        en: 'Legislative Costing Note - Enhancing the Scientific Research and Experimental Development Tax Incentives (Published 2026-02-12)',
        fr: "Note sur l'évaluation du coût d'une mesure législative - Bonifier les encouragements fiscaux pour la recherche scientifique et le développement expérimental (Publié 2026-02-12)",
      },
      typeId: 13,
      type: {
        en: 'Legislative Costing Note',
        fr: 'Note sur l’évaluation du coût d’une mesure législative',
      },
      url: {
        en: 'https://www.pbo-dpb.ca/en/publications/LEG-2526-011-S--enhancing-scientific-research-experimental-development-tax-incentives--bonifier-encouragements-fiscaux-recherche-scientifique-developpement-experimental?utm_source=posto&utm_medium=email&utm_campaign=LEG-2526-011-S',
        fr: 'https://www.pbo-dpb.ca/fr/publications/LEG-2526-011-S--enhancing-scientific-research-experimental-development-tax-incentives--bonifier-encouragements-fiscaux-recherche-scientifique-developpement-experimental',
      },
    });
    expect(result.webReferences?.[20]?.url).toEqual({
      en: 'Parlement du Canada. « 7. Section 8 : Projets de loi de finances ». La procédure du Sénat en pratique, 2015.',
      fr: 'https://sencanada.ca/fr/a-propos/references-procedures/procedure-du-senat-en-pratique/',
    });
  });

  it('relays http, blank, padded, and prose reference URLs as published', () => {
    expect(real('41-1-c-38').webReferences?.[0]).toMatchObject({
      typeId: 5,
      type: { en: 'Press Release', fr: 'Communiqué de presse' },
      url: {
        en: 'http://www.fin.gc.ca/n12/12-050-eng.asp',
        fr: 'http://www.fin.gc.ca/n12/12-050-fra.asp',
      },
    });
    const reference = {
      BillDocumentId: 0,
      TitleEn: 'Minister of Finance Introduces the Jobs and Economic Growth Act',
      TitleFr: 'Le ministre des Finances dépose la Loi sur l’emploi et la croissance économique',
      Title: 'Minister of Finance Introduces the Jobs and Economic Growth Act',
      WebReferenceTypeId: 5,
      WebReferenceTypeNameEn: 'Press Release',
      WebReferenceTypeNameFr: 'Communiqué de presse',
      WebReferenceTypeName: 'Press Release',
      UrlEn: '',
      UrlFr: '',
      Url: '',
    };
    expect(
      dossier({
        ...identity,
        WebReferences: [reference, { ...reference, UrlEn: ' https://x.test/a ', UrlFr: null }],
      }).webReferences,
    ).toEqual([
      {
        title: { en: reference.TitleEn, fr: reference.TitleFr },
        typeId: 5,
        type: { en: 'Press Release', fr: 'Communiqué de presse' },
        url: { en: null, fr: null },
      },
      {
        title: { en: reference.TitleEn, fr: reference.TitleFr },
        typeId: 5,
        type: { en: 'Press Release', fr: 'Communiqué de presse' },
        url: { en: ' https://x.test/a ', fr: null },
      },
    ]);
  });

  it('returns null summary, notes, and title leaves and no web references for 35-1 C-1', () => {
    expect(real('35-1-c-1')).toMatchObject({
      sponsor: { name: null, personId: null, riding: null, title: { en: null, fr: null } },
      summary: { en: null, fr: null },
      notes: { en: null, fr: null },
      webReferences: [],
    });
    expect(real('35-1-c-1').milestones).toEqual({
      houseFirstReading: '1994-01-18T05:00:00Z',
      houseFirstReadingOttawaDate: '1994-01-18',
      houseSecondReading: null,
      houseSecondReadingOttawaDate: null,
      houseThirdReading: null,
      houseThirdReadingOttawaDate: null,
      senateFirstReading: null,
      senateFirstReadingOttawaDate: null,
      senateSecondReading: null,
      senateSecondReadingOttawaDate: null,
      senateThirdReading: null,
      senateThirdReadingOttawaDate: null,
    });
  });

  it('keeps real sparse collections and classifies sponsors from affiliation evidence', () => {
    expect(real('35-2-c-2')).toMatchObject({
      sponsor: { chamber: null },
      speakerRulings: null,
      bibliographicNotices: [],
    });
    expect(real('43-2-c-218')).toMatchObject({
      sponsor: { chamber: 'House' },
      speakerRulings: [
        {
          chamber: 'House',
          dateTime: '2021-02-18T15:15:09',
          sittingNumber: '61',
          hansardNumber: 11138272,
          url: { en: null, fr: null },
        },
      ],
    });
    expect(real('37-1-c-15a').bibliographicNotices?.[0]?.publicationDate).toBe('Summer 2001');
    expect(dossier({ ...identity, SponsorAffiliationRoleId: 3 }).sponsor.chamber).toBe('Senate');
    expect(dossier({ ...identity, SponsorAffiliationRoleId: 2 }).sponsor.chamber).toBe('House');
    expect(
      dossier({
        ...identity,
        SponsorAffiliationRoleId: 4,
        SponsorAffiliationTitleEn: 'Minister of Example',
      }).sponsor.chamber,
    ).toBeNull();
  });

  it.each([
    ['44-1-c-69', 10, 9],
    ['45-1-c-15', 11, 11],
  ] as const)(
    'keeps every notes link of %s as text (href) in source order without markup',
    (name, en, fr) => {
      const row = realRow(name);
      const { notes, summary } = real(name);
      for (const [language, count] of [
        ['En', en],
        ['Fr', fr],
      ] as const) {
        const { document } = parseHTML(`<div id="root">${row[`Notes${language}`]}</div>`);
        const anchors = [...document.querySelectorAll('#root a')];
        expect(anchors).toHaveLength(count);
        const text = notes[language === 'En' ? 'en' : 'fr'] ?? '';
        let cursor = 0;
        for (const anchor of anchors) {
          const rendered = `${anchor.textContent} (${anchor.getAttribute('href')?.trim()})`;
          const at = text.indexOf(rendered, cursor);
          expect(at, rendered).toBeGreaterThanOrEqual(cursor);
          cursor = at + rendered.length;
        }
        for (const value of [text, summary.en, summary.fr])
          expect(value ?? '').not.toMatch(/<\/?[a-z][^>]*>/i);
      }
      if (name === '45-1-c-15')
        expect(notes.en).toContain(
          'the Standing Senate Committee on National Finance (https://sencanada.ca/en/committees/nffn/45-1)be authorized',
        );
    },
  );

  it('converts the heaviest sampled summary, 44-1 C-69, to plain text in each language', () => {
    const { summary } = real('44-1-c-69');
    expect(summary.en).toMatch(
      /^A legislative summary is currently being prepared for this bill by the Library of Parliament\. Meanwhile, the following executive summary is available\.\n\nOn 2 May 2024, /,
    );
    expect(Buffer.byteLength(summary.en ?? '')).toBe(28_143);
    expect(Buffer.byteLength(summary.fr ?? '')).toBe(34_118);
    for (const value of [summary.en, summary.fr]) {
      expect(value).not.toMatch(/<\/?[a-z][^>]*>/i);
      expect(value).toContain('\n');
    }
  });

  it('joins summary and notes table cells with " | ", keeping a cell link target', () => {
    const table =
      '<table>\n  <tr><th>Year</th><th>Amount</th></tr>\n  <tr><td>2025</td><td><a href="https://x.test/t">100</a></td></tr>\n</table>';
    expect(
      dossier({
        ...identity,
        ShortLegislativeSummaryEn: `<div>Totals:${table}</div>`,
        NotesFr: table,
      }),
    ).toMatchObject({
      summary: { en: 'Totals:\n\nYear | Amount\n\n2025 | 100 (https://x.test/t)\n\n', fr: null },
      notes: { en: null, fr: 'Year | Amount\n\n2025 | 100 (https://x.test/t)\n\n' },
    });
  });

  it('keeps absent, blank, and markup-only text null and preserves null versus empty references', () => {
    expect(dossier(identity)).toMatchObject({
      sponsor: { title: { en: null, fr: null } },
      summary: { en: null, fr: null },
      notes: { en: null, fr: null },
      webReferences: null,
    });
    expect(Object.values(dossier(identity).milestones)).toEqual(Array(12).fill(null));
    expect(
      dossier({
        ...identity,
        SponsorAffiliationTitleEn: '  ',
        SponsorAffiliationTitleFr: 'député',
        ShortLegislativeSummaryEn: '',
        ShortLegislativeSummaryFr: '<div><br></div>',
        NotesEn: '<p></p>',
        NotesFr: '<div>Texte <b>gras</b></div>',
        WebReferences: [],
      }),
    ).toMatchObject({
      sponsor: { title: { en: null, fr: 'député' } },
      summary: { en: null, fr: null },
      notes: { en: null, fr: 'Texte gras' },
      webReferences: [],
    });
    expect(dossier({ ...identity, WebReferences: null }).webReferences).toBeNull();
  });

  it('maps each reading milestone from its own field and converts or relays it like royal assent', () => {
    expect(
      dossier({
        ...identity,
        PassedHouseFirstReadingDateTime: '2026-01-01T00:00:00',
        PassedHouseSecondReadingDateTime: '2026-01-02T00:00:00.5',
        PassedHouseThirdReadingDateTime: '2026-01-03T06:50:00-05:00',
        PassedSenateFirstReadingDateTime: '2026-01-04T00:00:00Z',
        PassedSenateSecondReadingDateTime: 'pending',
        PassedSenateThirdReadingDateTime: '  ',
        ReceivedRoyalAssentDateTime: '2026-01-07T00:00:00',
      }).milestones,
    ).toEqual({
      houseFirstReading: '2026-01-01T05:00:00Z',
      houseFirstReadingOttawaDate: '2026-01-01',
      houseSecondReading: '2026-01-02T05:00:00.5Z',
      houseSecondReadingOttawaDate: '2026-01-02',
      houseThirdReading: '2026-01-03T16:50:00Z',
      houseThirdReadingOttawaDate: '2026-01-03',
      senateFirstReading: '2026-01-04T05:00:00Z',
      senateFirstReadingOttawaDate: '2026-01-04',
      senateSecondReading: 'pending',
      senateSecondReadingOttawaDate: null,
      senateThirdReading: null,
      senateThirdReadingOttawaDate: null,
    });
  });

  it('dates each reading by its own Ottawa clock when the UTC instant falls on the next day', () => {
    expect(
      dossier({
        ...identity,
        PassedHouseFirstReadingDateTime: '2025-10-08T23:00:00',
        PassedHouseSecondReadingDateTime: '2025-10-23T20:00:00',
        PassedHouseThirdReadingDateTime: '2025-12-11T16:06:57.797',
        PassedSenateFirstReadingDateTime: '2025-12-11T23:59:00',
        PassedSenateSecondReadingDateTime: '2026-03-08T02:30:00',
        PassedSenateThirdReadingDateTime: '2026-11-01T01:30:00',
      }).milestones,
    ).toEqual({
      houseFirstReading: '2025-10-09T03:00:00Z',
      houseFirstReadingOttawaDate: '2025-10-08',
      houseSecondReading: '2025-10-24T00:00:00Z',
      houseSecondReadingOttawaDate: '2025-10-23',
      houseThirdReading: '2025-12-11T21:06:57.797Z',
      houseThirdReadingOttawaDate: '2025-12-11',
      senateFirstReading: '2025-12-12T04:59:00Z',
      senateFirstReadingOttawaDate: '2025-12-11',
      senateSecondReading: '2026-03-08T07:30:00Z',
      senateSecondReadingOttawaDate: '2026-03-08',
      senateThirdReading: '2026-11-01T05:30:00Z',
      senateThirdReadingOttawaDate: '2026-11-01',
    });
  });

  it.each([
    { WebReferences: {} },
    { WebReferences: ['https://x.test/'] },
    { WebReferences: [{ WebReferenceTypeId: '8' }] },
    { WebReferences: [{ UrlEn: 7 }] },
    { WebReferences: [{ TitleFr: false }] },
    { NotesEn: 1 },
    { ShortLegislativeSummaryFr: ['<div></div>'] },
    { SponsorAffiliationTitleEn: {} },
    { PassedSenateThirdReadingDateTime: 20260326 },
  ])('rejects a malformed new dossier field %j', (fields) => {
    expect(() => dossier({ ...identity, ...fields })).toThrow(invalid);
  });
});

describe('dossier similar bills, reinstatement, and inter-chamber messages', () => {
  it.each([
    [{ DidReinstateFromPreviousSession: true }, '45-2', { session: '45-2', billCode: null }],
    [{ ReinstatedFromBillNumberCode: 'S-9A' }, '45-2', { session: '45-2', billCode: 'S-9A' }],
    [{ ReinstatedFromBillNumberCode: 'S-9A' }, '45-1', { session: null, billCode: 'S-9A' }],
    [
      { DidReinstateFromPreviousSession: false, ReinstatedFromBillNumberCode: 'S-9A' },
      '45-2',
      null,
    ],
    [{ DidReinstateFromPreviousSession: 'true' }, '45-2', null],
    [{ ReinstatedFromBillNumberCode: 'S 9A' }, '45-2', null],
    [{ DidReinstateInNextSession: true }, '45-2', null],
  ] as const)(
    'limits publication lineage to evidence %j alongside %s',
    (fields, adjacent, from) => {
      const row = { ...identity, SessionNumber: 3, ...fields, SimilarBills: 'bad' };
      const result = parseBillPublicationIndex([row], '45-3', 'C-901', picker('45-3', adjacent));
      expect(result.reinstatement.from).toEqual(from);
    },
  );

  const lineage = (rows: readonly { session: string; billCode: string }[] | null) =>
    rows?.map(({ session, billCode }) => `${session} ${billCode}`) ?? null;
  it('orders the six similar bills of 41-2 C-201 newest session first and links its predecessor', () => {
    const result = real('41-2-c-201');
    expect(lineage(result.similarBills)).toEqual([
      '41-1 C-201',
      '40-3 C-227',
      '40-2 C-227',
      '40-1 C-227',
      '39-2 C-390',
      '39-1 C-390',
    ]);
    expect(result.similarBills?.map(({ url }) => url)).toEqual([
      'https://www.parl.ca/legisinfo/en/bill/41-1/c-201',
      'https://www.parl.ca/legisinfo/en/bill/40-3/c-227',
      'https://www.parl.ca/legisinfo/en/bill/40-2/c-227',
      'https://www.parl.ca/legisinfo/en/bill/40-1/c-227',
      'https://www.parl.ca/legisinfo/en/bill/39-2/c-390',
      'https://www.parl.ca/legisinfo/en/bill/39-1/c-390',
    ]);
    expect(result.similarBills?.[0]).toEqual({
      session: '41-1',
      sessionOngoing: false,
      billCode: 'C-201',
      longTitle: {
        en: 'An Act to amend the Income Tax Act (travel and accommodation deduction for tradespersons)',
        fr: 'Loi modifiant la Loi de l’impôt sur le revenu (déduction des frais de déplacement et de logement pour les gens de métier)',
      },
      shortTitle: { en: null, fr: null },
      billType: 'Private Member’s Bill',
      originatingChamber: 'House',
      status: 'At second reading in the House of Commons',
      latestMajorStage: { name: 'First reading', chamber: 'House' },
      royalAssentDate: null,
      royalAssentOttawaDate: null,
      url: 'https://www.parl.ca/legisinfo/en/bill/41-1/c-201',
    });
    expect(result.reinstatement).toEqual({
      from: { session: '41-1', billCode: 'C-201' },
      as: null,
    });
    expect(result.interChamberMessages).toEqual([]);
  });
  it('links 41-1 C-201 forward to its 41-2 successor, which its similar bills omit', () => {
    const result = real('41-1-c-201');
    expect(result.reinstatement).toEqual({
      from: null,
      as: { session: '41-2', billCode: 'C-201' },
    });
    expect(lineage(result.similarBills)).toEqual([
      '40-3 C-227',
      '40-2 C-227',
      '40-1 C-227',
      '39-2 C-390',
      '39-1 C-390',
    ]);
  });
  it('links 43-2 C-218 back to 43-1 and reads each similar bill as its own summary', () => {
    const result = real('43-2-c-218');
    expect(result.reinstatement).toEqual({
      from: { session: '43-1', billCode: 'C-218' },
      as: null,
    });
    expect(
      result.similarBills?.map(({ session, billCode, shortTitle, status, latestMajorStage }) => ({
        bill: `${session} ${billCode}`,
        shortTitle: shortTitle.en,
        status,
        latestMajorStage,
      })),
    ).toEqual([
      {
        bill: '43-1 C-218',
        shortTitle: 'Safe and Regulated Sports Betting Act',
        status: 'At second reading in the House of Commons',
        latestMajorStage: { name: 'First reading', chamber: 'House' },
      },
      {
        bill: '42-1 C-221',
        shortTitle: 'Safe and Regulated Sports Betting Act',
        status: 'Bill defeated',
        latestMajorStage: { name: 'First reading', chamber: 'House' },
      },
      {
        bill: '41-2 C-290',
        shortTitle: null,
        status: 'At consideration in committee in the Senate',
        latestMajorStage: { name: 'Second reading', chamber: 'Senate' },
      },
      {
        bill: '40-3 C-627',
        shortTitle: null,
        status: 'Outside the Order of Precedence',
        latestMajorStage: { name: 'First reading', chamber: 'House' },
      },
    ]);
  });
  it('reads the six 45-1 C-9 messages in source order with their clocks as published', () => {
    const result = real('45-1-c-9');
    expect(result.interChamberMessages).toHaveLength(6);
    expect(result.interChamberMessages?.[0]).toEqual({
      name: {
        en: 'Message sent to the House of Commons',
        fr: 'Message envoyé à la Chambre des communes',
      },
      dateTime: '2026-06-04T22:30:00',
      chamber: 'Senate',
      sittingNumber: '79',
    });
    expect(result.interChamberMessages?.[5]).toEqual({
      name: {
        en: 'Concurrence in the motion respecting Senate amendments',
        fr: 'Adoption de la motion relative aux amendements du Sénat',
      },
      dateTime: '2026-06-17T15:30:00',
      chamber: 'House',
      sittingNumber: '138',
    });
    expect(
      result.interChamberMessages?.map(({ dateTime, chamber, sittingNumber }) => [
        dateTime,
        chamber,
        sittingNumber,
      ]),
    ).toEqual([
      ['2026-06-04T22:30:00', 'Senate', '79'],
      ['2026-06-11T21:08:49.91', 'House', '134'],
      ['2026-06-15T22:30:47.477', 'House', '136'],
      ['2026-06-16T16:55:29.607', 'House', '137'],
      ['2026-06-17T15:15:00', 'House', '138'],
      ['2026-06-17T15:30:00', 'House', '138'],
    ]);
    expect(result.similarBills).toBeNull();
    expect(result.reinstatement).toEqual({ from: null, as: null });
  });
  it('lists the same-session split parent of 37-1 C-15A and its twelve messages across both chambers', () => {
    const result = real('37-1-c-15a');
    expect(lineage(result.similarBills)).toEqual(['37-1 C-15']);
    expect(result.similarBills?.[0]).toMatchObject({
      billType: 'House Government Bill',
      shortTitle: { en: 'Criminal Law Amendment Act, 2001' },
      latestMajorStage: { name: 'Second reading', chamber: 'House' },
    });
    expect(
      result.interChamberMessages?.map(
        ({ chamber, sittingNumber }) => `${chamber} ${sittingNumber}`,
      ),
    ).toEqual([
      'Senate 98',
      'House 171',
      'House 173',
      'House 174',
      'House 174',
      'House 174',
      'Senate 108',
      'Senate 109',
      'Senate 110',
      'Senate 112',
      'Senate 113',
      'Senate 115',
    ]);
  });
  it('keeps 43-2 S-230 messages empty and 35-2 C-2 messages unavailable', () => {
    expect(real('43-2-s-230')).toMatchObject({ interChamberMessages: [], similarBills: null });
    expect(real('35-2-c-2')).toMatchObject({
      interChamberMessages: null,
      similarBills: null,
      reinstatement: { from: null, as: null },
    });
  });
  it.each([
    ['absent', {}, null],
    ['null', { SimilarBills: null }, null],
    ['empty', { SimilarBills: [] }, []],
  ])('keeps %s similar bills as the source sends them', (_case, fields, expected) => {
    expect(dossier({ ...identity, ...fields }).similarBills).toEqual(expected);
  });
  it('sorts similar bills by numeric parliament and session, then chamber prefix, number, and suffix', () => {
    const similar = (parliament: number, session: number, code: string) => ({
      ParliamentNumber: parliament,
      SessionNumber: session,
      NumberCode: code,
    });
    const result = dossier({
      ...identity,
      SimilarBills: [
        similar(9, 1, 'C-3'),
        similar(44, 1, 'S-245'),
        similar(43, 2, 'S-230'),
        similar(44, 1, 'C-71'),
        similar(44, 10, 'C-2'),
        similar(44, 1, 'C-15A'),
        similar(44, 1, 'C-7'),
        similar(44, 2, 'C-1'),
        similar(44, 1, 'C-15'),
        similar(10, 1, 'C-3'),
      ],
    });
    expect(lineage(result.similarBills)).toEqual([
      '44-10 C-2',
      '44-2 C-1',
      '44-1 C-7',
      '44-1 C-15',
      '44-1 C-15A',
      '44-1 C-71',
      '44-1 S-245',
      '43-2 S-230',
      '10-1 C-3',
      '9-1 C-3',
    ]);
  });
  const link = (fields: JsonRecord, session = '45-2', index = picker('45-3', '45-2', '45-1')) =>
    parseBillDossier(
      [
        {
          ...identity,
          ParliamentNumber: 45,
          SessionNumber: Number(session.split('-')[1]),
          ...fields,
        },
      ],
      session,
      'C-901',
      index,
    ).reinstatement;
  it.each([
    [
      'a flagged predecessor in the previous session',
      { DidReinstateFromPreviousSession: true, ReinstatedFromBillNumberCode: 'C-5' },
      { from: { session: '45-1', billCode: 'C-5' }, as: null },
    ],
    [
      'a flagged successor in the next session',
      { DidReinstateInNextSession: true, ReinstatedAsBillNumberCode: 'S-12A' },
      { from: null, as: { session: '45-3', billCode: 'S-12A' } },
    ],
    [
      'both directions at once',
      {
        DidReinstateFromPreviousSession: true,
        ReinstatedFromBillNumberCode: 'C-5',
        DidReinstateInNextSession: true,
        ReinstatedAsBillNumberCode: 'C-6',
      },
      { from: { session: '45-1', billCode: 'C-5' }, as: { session: '45-3', billCode: 'C-6' } },
    ],
    [
      'a flag without a published code',
      { DidReinstateFromPreviousSession: true, ReinstatedFromBillNumberCode: '  ' },
      { from: { session: '45-1', billCode: null }, as: null },
    ],
    [
      'a code without a flag',
      { ReinstatedAsBillNumberCode: 'C-6' },
      { from: null, as: { session: '45-3', billCode: 'C-6' } },
    ],
    [
      'false flags and no codes',
      { DidReinstateFromPreviousSession: false, DidReinstateInNextSession: false },
      { from: null, as: null },
    ],
    ['no reinstatement fields', {}, { from: null, as: null }],
  ])('reads %s against the official session index', (_case, fields, expected) => {
    expect(link(fields)).toEqual(expected);
  });
  it.each([
    ['a next session the index does not list', '45-2', picker('45-2', '45-1'), 'as', null],
    ['a previous session before the first', '45-1', picker('45-2', '45-1', '44-2'), 'from', null],
    ['a previous session across a gap in the index', '45-3', picker('45-3', '45-1'), 'from', null],
    [
      'an adjacent session in another Parliament',
      '45-1',
      picker('46-1', '45-1', '44-2'),
      'from',
      null,
    ],
    ['a listed previous session', '45-3', picker('45-3', '45-2'), 'from', '45-2'],
  ])(
    'resolves %s to its session or null, never a guess',
    (_case, session, index, side, expected) => {
      const fields =
        side === 'from'
          ? { DidReinstateFromPreviousSession: true, ReinstatedFromBillNumberCode: 'C-5' }
          : { DidReinstateInNextSession: true, ReinstatedAsBillNumberCode: 'C-5' };
      expect(link(fields, session, index)[side as 'from' | 'as']).toEqual({
        session: expected,
        billCode: 'C-5',
      });
    },
  );
  it.each([
    ['a non-array similar bills value', { SimilarBills: {} }],
    ['a similar bill without its identity', { SimilarBills: [{ NumberCode: 'C-5' }] }],
    ['a malformed similar bill code', { SimilarBills: [{ ...identity, NumberCode: 'bad' }] }],
    [
      'contradictory similar-bill chamber evidence',
      { SimilarBills: [{ ...identity, IsHouseBill: true, IsSenateBill: true }] },
    ],
    ['a non-array message list', { BillStages: { InterChamberMessages: {} } }],
    [
      'a message chamber ID of 3',
      { BillStages: { InterChamberMessages: [{ ChamberOrganizationId: 3 }] } },
    ],
    [
      'a message chamber ID of 0',
      { BillStages: { InterChamberMessages: [{ ChamberOrganizationId: 0 }] } },
    ],
    [
      'a string message chamber ID',
      { BillStages: { InterChamberMessages: [{ ChamberOrganizationId: '1' }] } },
    ],
    [
      'a message chamber name contradicting its ID',
      {
        BillStages: {
          InterChamberMessages: [{ ChamberNameEn: 'Senate', ChamberOrganizationId: 1 }],
        },
      },
    ],
    ['a non-text message date', { BillStages: { InterChamberMessages: [{ Date: 20260604 }] } }],
    ['an object sitting number', { BillStages: { InterChamberMessages: [{ MeetingNumber: {} }] } }],
    ['a malformed reinstatement code', { ReinstatedFromBillNumberCode: 'C 5' }],
    ['a non-boolean reinstatement flag', { DidReinstateInNextSession: 'true' }],
    [
      'a code its flag denies',
      { DidReinstateFromPreviousSession: false, ReinstatedFromBillNumberCode: 'C-5' },
    ],
  ])('rejects %s as an invalid upstream response', (_case, fields) => {
    expect(() => dossier({ ...identity, ...fields })).toThrow(invalid);
  });
  it('keeps an absent message chamber and sitting null', () => {
    expect(
      dossier({ ...identity, BillStages: { InterChamberMessages: [{ EventNameEn: 'Message' }] } })
        .interChamberMessages,
    ).toEqual([
      { name: { en: 'Message', fr: null }, dateTime: null, chamber: null, sittingNumber: null },
    ]);
  });
});

describe('session evidence', () => {
  it.each([
    [{ IsSessionOngoing: true }, true],
    [{ IsSessionOngoing: false }, false],
    [{ IsSessionOngoing: null }, null],
    [{}, null],
  ] as const)('reads session evidence %j independently of the identity', (fields, expected) => {
    expect(parseBillSummary({ ...identity, ...fields }).sessionOngoing).toBe(expected);
  });
  it.each(['true', 'false', 1, 0, {}, [[]]])('rejects non-boolean session evidence %j', (value) => {
    const row = { ...identity, IsSessionOngoing: value };
    expect(() => parseBillSummary(row)).toThrow(invalid);
    expect(() => dossier({ ...identity, SimilarBills: [row] })).toThrow(invalid);
  });
  it('uses exact picker selectors, excludes all, deduplicates and identifies basic coverage', () => {
    const html =
      '<a data-input="parlsession" data-value="all"></a><a data-input="other" data-value="99-1"></a>' +
      ['35-1', '36-2', '45-1', '45-1']
        .map((s) => `<a data-input="parlsession" data-value="${s}"></a>`)
        .join('');
    expect(parseSessions(html).map(({ session, coverage }) => ({ session, coverage }))).toEqual([
      { session: '35-1', coverage: 'basic' },
      { session: '36-2', coverage: 'basic' },
      { session: '45-1', coverage: 'full' },
    ]);
  });
  it.each([
    '',
    '<a data-input="parlsession" data-value="all"></a>',
    '<a data-input="parlsession" data-value="45-0"></a>',
  ])('rejects an absent or invalid picker', (body) => expect(() => parseSessions(body)).toThrow());
  it('requires consistent ongoing default-feed identities', () => {
    expect(
      parseCurrentSession([
        { ...identity, IsSessionOngoing: true },
        { ...identity, NumberCode: 'S-902', IsSessionOngoing: true },
      ]),
    ).toBe('45-1');
    for (const rows of [
      [],
      [identity],
      [{ ...identity, IsSessionOngoing: false }],
      [{ ...identity, IsSessionOngoing: null }],
      [{ ...identity, IsSessionOngoing: 'true' }],
      [
        { ...identity, IsSessionOngoing: true },
        { ...identity, ParliamentNumber: 46, IsSessionOngoing: true },
      ],
    ])
      expect(() => parseCurrentSession(rows)).toThrow();
  });
});
