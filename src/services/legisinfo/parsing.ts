/**
 * @fileoverview Strict official JSON and session-picker parsing without executable HTML.
 * @module services/legisinfo/parsing
 */
import { notFound, serializationError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { parseHTML } from 'linkedom';
import { htmlToText } from '@/domain/html-to-text.js';
import { assertRepresentableText, compareBillCodes } from '@/domain/normalization.js';
import {
  type BilingualText,
  type JsonRecord,
  JsonRecordSchema,
  type JsonValue,
} from '@/domain/schemas.js';
import type {
  BillDossier,
  BillSummary,
  Chamber,
  LegisinfoSession,
  ListedBill,
  Publication,
  ReinstatementLink,
  SpeakerRuling,
  Stage,
} from './types.js';

/** Deterministic malformed-source failure; retries cannot repair schema drift. */
export function invalidResponse(): never {
  throw serializationError('LEGISinfo returned an invalid official record.', {
    reason: 'upstream_response_invalid',
    retryable: false,
  });
}
function record(value: unknown): JsonRecord {
  const result = JsonRecordSchema.safeParse(value);
  if (!result.success) invalidResponse();
  checkText(result.data);
  return result.data;
}
function checkText(value: JsonValue): void {
  if (typeof value === 'string') assertRepresentableText(value);
  else if (Array.isArray(value)) for (const entry of value) checkText(entry);
  else if (value !== null && typeof value === 'object')
    for (const [key, entry] of Object.entries(value)) {
      assertRepresentableText(key);
      checkText(entry);
    }
}
function text(value: JsonValue | undefined): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') invalidResponse();
  return value.trim() ? value : null;
}
function integer(value: JsonValue | undefined): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) invalidResponse();
  return value;
}
function requiredInteger(value: JsonValue | undefined): number {
  const result = integer(value);
  if (result === null || result <= 0) invalidResponse();
  return result;
}
function bilingual(row: JsonRecord, prefix: string): BilingualText {
  return { en: text(row[`${prefix}En`]), fr: text(row[`${prefix}Fr`]) };
}
/** Dossier HTML as plain text with link targets kept; markup without text is unavailable. */
function bilingualHtml(row: JsonRecord, prefix: string): BilingualText {
  const plain = (html: string | null) => {
    const result = html === null ? null : htmlToText(html, { linkTargets: true });
    return result?.trim() ? result : null;
  };
  const { en, fr } = bilingual(row, prefix);
  return { en: plain(en), fr: plain(fr) };
}
function records(value: JsonValue | undefined): JsonRecord[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) invalidResponse();
  return value.map(record);
}
function scalar(value: JsonValue | undefined): string | null {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) invalidResponse();
    return String(value);
  }
  return text(value);
}
function bool(value: JsonValue | undefined): boolean | null {
  if (value == null) return null;
  if (typeof value !== 'boolean') invalidResponse();
  return value;
}
/** Which official feed a row came from; their date-time conventions differ. */
type Feed = 'list' | 'dossier';
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|([+-])([01]\d|2[0-3]):([0-5]\d))?$/;
const HOUR = 3_600_000;
/**
 * Canada's daylight-saving rules, which America/Toronto has followed since 1974, newest first:
 * `[first year, start month, start Sunday, end month, end Sunday]` with 0-based months and Sunday
 * `n` counted from the month's start, or -1 for its last. Daylight time (UTC-4) runs from 02:00
 * standard time on the start Sunday to 02:00 daylight time on the end Sunday; otherwise UTC-5.
 */
const OTTAWA_RULES = [
  [2007, 2, 2, 10, 1],
  [1987, 3, 1, 9, -1],
  [1974, 3, -1, 9, -1],
] as const;
/** Day of the month of a month's `n`th Sunday, or of its last Sunday for -1. */
function sunday(year: number, month: number, n: number): number {
  if (n < 0) {
    const last = new Date(Date.UTC(year, month + 1, 0));
    return last.getUTCDate() - last.getUTCDay();
  }
  return 1 + ((7 - new Date(Date.UTC(year, month, 1)).getUTCDay()) % 7) + 7 * (n - 1);
}
/**
 * The UTC epoch milliseconds of an Ottawa wall clock, given as its digits read as UTC, or null
 * before 1974. A clock in the spring-forward gap takes standard time, the offset in force before
 * the change; one in the repeated fall-back hour takes the earlier, daylight-time instant.
 */
function fromOttawa(wall: number): number | null {
  const year = new Date(wall).getUTCFullYear();
  const rule = OTTAWA_RULES.find(([from]) => year >= from);
  if (!rule) return null;
  const [, startMonth, startSunday, endMonth, endSunday] = rule;
  const daylightFrom = Date.UTC(year, startMonth, sunday(year, startMonth, startSunday), 3);
  const daylightUntil = Date.UTC(year, endMonth, sunday(year, endMonth, endSunday), 2);
  return wall + (wall >= daylightFrom && wall < daylightUntil ? 4 : 5) * HOUR;
}
/** An official date-time as its UTC instant beside the calendar date of its Ottawa clock. */
interface OttawaDateTime {
  /** `YYYY-MM-DDTHH:MM:SS[.fraction]Z`, or the value as published when it cannot be read. */
  instant: string | null;
  /** `YYYY-MM-DD` day of the Ottawa clock; null when `instant` is null or relayed. */
  ottawaDate: string | null;
}
/**
 * Express an official date-time as the UTC instant `YYYY-MM-DDTHH:MM:SS[.fraction]Z`, keeping
 * fraction digits as published, beside the day of its Ottawa clock. LEGISinfo's clocks are Ottawa
 * wall time: the dossier publishes the digits without an offset, and the list feed renders the
 * same digits as if they were UTC in Toronto's offset, so an offset-bearing value's UTC rendering
 * recovers them. That clock's own day is the Ottawa date, in a skipped or repeated hour too; the
 * instant's date part misses it from 20:00 daylight or 19:00 standard time, and the list's
 * published date before 04:00 daylight or 05:00 standard time, Ottawa midnight included. An
 * offset-less list value, a value in neither shape, an impossible date, and a clock before 1974
 * are relayed as published, without a date.
 */
function utcInstant(value: string | null, feed: Feed): OttawaDateTime {
  const relayed = { instant: value, ottawaDate: null };
  const match = value === null ? null : DATE_TIME.exec(value);
  if (!match || (match[3] === undefined && feed === 'list')) return relayed;
  const [, clock = '', fraction = '', , sign, hours = '0', minutes = '0'] = match;
  const digits = Date.parse(`${clock}Z`);
  if (Number.isNaN(digits) || new Date(digits).toISOString().slice(0, 19) !== clock) return relayed;
  const offset = (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
  const wall = digits - offset;
  const instant = fromOttawa(wall);
  if (instant === null) return relayed;
  return {
    instant: `${new Date(instant).toISOString().slice(0, 19)}${fraction}Z`,
    ottawaDate: new Date(wall).toISOString().slice(0, 10),
  };
}
/**
 * A dossier reading date-time as `<name>`, in the same UTC representation as royal assent, beside
 * `<name>OttawaDate`.
 */
function reading<Name extends string>(name: Name, value: JsonValue | undefined) {
  const { instant, ottawaDate } = utcInstant(text(value), 'dossier');
  return { [name]: instant, [`${name}OttawaDate`]: ottawaDate } as Record<
    Name | `${Name}OttawaDate`,
    string | null
  >;
}
/** Parse a complete official JSON array; HTML outages remain transient. */
export function parseBillRecords(body: string): JsonRecord[] {
  if (/^\s*<(?:!doctype\s+html|html\b)/i.test(body))
    throw serviceUnavailable('LEGISinfo returned HTML instead of its JSON feed.');
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    invalidResponse();
  }
  if (!Array.isArray(value)) invalidResponse();
  return value.map(record);
}
/** Canonical House or Senate bill code with an optional split-bill suffix letter. */
const BILL_CODE = /^[CS]-[1-9]\d*[A-Z]?$/;
/** Verified identity, never inferred from requested URL alone. */
function billIdentity(row: JsonRecord): { session: string; billCode: string } {
  const parliament = requiredInteger(row.ParliamentNumber);
  const session = requiredInteger(row.SessionNumber);
  const billCode = text(row.NumberCode);
  if (!billCode || !BILL_CODE.test(billCode)) invalidResponse();
  return { session: `${parliament}-${session}`, billCode };
}
/** Parse actual picker options, excluding the all-sessions choice. */
export function parseSessions(body: string): LegisinfoSession[] {
  const { document } = parseHTML(body);
  const seen = new Set<string>();
  const sessions: LegisinfoSession[] = [];
  for (const option of document.querySelectorAll('[data-input="parlsession"][data-value]')) {
    const value = option.getAttribute('data-value');
    if (value === 'all') continue;
    if (!value || !/^[1-9]\d*-[1-9]\d*$/.test(value)) invalidResponse();
    const [parliament, sessionNumber] = value.split('-').map(Number);
    if (
      !parliament ||
      !sessionNumber ||
      !Number.isSafeInteger(parliament) ||
      !Number.isSafeInteger(sessionNumber)
    )
      invalidResponse();
    if (!seen.has(value)) {
      seen.add(value);
      sessions.push({
        session: value,
        parliament,
        sessionNumber,
        coverage: parliament < 37 ? 'basic' : 'full',
      });
    }
  }
  if (!sessions.length) invalidResponse();
  return sessions;
}
/** Require the default feed to identify exactly one ongoing session. */
export function parseCurrentSession(rows: JsonRecord[]): string {
  const [session, ...others] = new Set(
    rows.map((row) => {
      const identity = billIdentity(row);
      if (row.IsSessionOngoing !== true) invalidResponse();
      return identity.session;
    }),
  );
  if (session === undefined || others.length) invalidResponse();
  return session;
}
/**
 * Reconcile `<prefix>NameEn` (`House of Commons`, `House`, `Senate`), `<prefix>OrganizationId`
 * (1 House, 2 Senate), and any positive chamber flags into one chamber. Disagreeing evidence, an
 * unknown value, or a false flag for the identified chamber is an invalid record; no evidence is
 * null.
 */
function reconcileChamber(
  row: JsonRecord,
  prefix: string,
  flags: Record<Chamber, boolean | null> = { House: null, Senate: null },
): Chamber | null {
  const name = text(row[`${prefix}NameEn`]);
  if (name !== null && !['House of Commons', 'House', 'Senate'].includes(name)) invalidResponse();
  const organization = integer(row[`${prefix}OrganizationId`]);
  if (organization !== null && organization !== 1 && organization !== 2) invalidResponse();
  const evidence = new Set<Chamber>();
  if (name !== null) evidence.add(name === 'Senate' ? 'Senate' : 'House');
  if (organization !== null) evidence.add(organization === 1 ? 'House' : 'Senate');
  for (const chamber of ['House', 'Senate'] as const)
    if (flags[chamber] === true) evidence.add(chamber);
  if (evidence.size > 1) invalidResponse();
  const [chamber = null] = evidence;
  if (chamber !== null && flags[chamber] === false) invalidResponse();
  return chamber;
}
/** Normalize a list or dossier row's summary without substituting the latest minor event. */
export function parseBillSummary(row: JsonRecord, feed: Feed = 'list'): BillSummary {
  const identity = billIdentity(row);
  const name = text(row.LatestCompletedMajorStageNameEn);
  const chamber = reconcileChamber(row, 'LatestCompletedMajorStageChamber');
  const assent = utcInstant(text(row.ReceivedRoyalAssentDateTime), feed);
  return {
    ...identity,
    sessionOngoing: bool(row.IsSessionOngoing),
    longTitle: bilingual(row, 'LongTitle'),
    shortTitle: bilingual(row, 'ShortTitle'),
    billType: text(row.BillDocumentTypeNameEn),
    originatingChamber: reconcileChamber(row, 'OriginatingChamber', {
      House: bool(row.IsHouseBill),
      Senate: bool(row.IsSenateBill),
    }),
    status: text(row.StatusNameEn),
    latestMajorStage: name === null && chamber === null ? null : { name, chamber },
    royalAssentDate: assent.instant,
    royalAssentOttawaDate: assent.ottawaDate,
    url: `https://www.parl.ca/legisinfo/en/bill/${identity.session}/${identity.billCode.toLowerCase()}`,
  };
}
/** Only offset-bearing list clocks establish reading days. Dossiers also accept local clocks. */
export function parseListedBill(row: JsonRecord): ListedBill {
  const day = (value: JsonValue | undefined) =>
    typeof value === 'string' ? utcInstant(value, 'list').ottawaDate : null;
  return {
    ...parseBillSummary(row),
    milestones: {
      houseFirstReadingOttawaDate: day(row.PassedHouseFirstReadingDateTime),
      houseSecondReadingOttawaDate: day(row.PassedHouseSecondReadingDateTime),
      houseThirdReadingOttawaDate: day(row.PassedHouseThirdReadingDateTime),
      senateFirstReadingOttawaDate: day(row.PassedSenateFirstReadingDateTime),
      senateSecondReadingOttawaDate: day(row.PassedSenateSecondReadingDateTime),
      senateThirdReadingOttawaDate: day(row.PassedSenateThirdReadingDateTime),
    },
  };
}
function parseStage(row: JsonRecord, chamber: Stage['chamber']): Stage {
  const committee = row.Committee == null ? null : record(row.Committee);
  return {
    id: requiredInteger(row.BillStageId),
    name: bilingual(row, 'BillStageName'),
    chamber,
    state: { id: integer(row.State), ...bilingual(row, 'StateName') },
    stateAsOf: text(row.StateAsOfDate),
    committee:
      committee === null
        ? null
        : {
            id: integer(committee.CommitteeOrganizationId),
            acronym: text(committee.CommitteeAcronym),
            name: bilingual(committee, 'CommitteeName'),
          },
    sittings:
      records(row.Sittings)?.map((sitting) => ({
        number: scalar(sitting.Number),
        date: text(sitting.Date),
        name: bilingual(sitting, 'Name'),
        published: bool(sitting.IsPublished),
      })) ?? null,
    speeches:
      records(row.Speeches)?.map((speech) => {
        // Early dossiers use zero for unidentified speakers, even on linked speeches.
        const personId = integer(speech.PersonId);
        const organization = integer(speech.ChamberOrganizationId);
        return {
          role: bilingual(speech, 'EventTypeName'),
          name: text(speech.PersonName),
          personId: personId !== null && personId > 0 ? String(personId) : null,
          chamber: organization === 1 ? 'House' : organization === 2 ? 'Senate' : null,
          caucus: bilingual(speech, 'CaucusShortName'),
          sittingNumber: scalar(speech.MeetingNumber),
          dateTime: text(speech.SpeechDateTime),
          url: text(speech.Url),
        };
      }) ?? null,
    committeeMeetings:
      records(row.CommitteeMeetings)?.map((meeting) => ({
        number: scalar(meeting.Number),
        date: text(meeting.Date),
        committeeId: integer(meeting.CommitteeOrganizationId),
        acronym: text(meeting.CommitteeAcronym),
        name: bilingual(meeting, 'CommitteeName'),
      })) ?? null,
    decisions: records(row.Decisions),
    significantEvents: records(row.SignificantEvents),
    endOfStageEvent: row.EndOfStageEvent == null ? null : record(row.EndOfStageEvent),
  };
}
/** Similar-bill records as list summaries, newest session first, then by bill code. */
function parseSimilarBills(value: JsonValue | undefined): BillSummary[] | null {
  return (
    records(value)
      ?.map((row) => ({
        summary: parseBillSummary(row, 'dossier'),
        parliament: requiredInteger(row.ParliamentNumber),
        session: requiredInteger(row.SessionNumber),
      }))
      .sort(
        (a, b) =>
          b.parliament - a.parliament ||
          b.session - a.session ||
          compareBillCodes(a.summary.billCode, b.summary.billCode),
      )
      .map(({ summary }) => summary) ?? null
  );
}
/**
 * One reinstatement direction from its flag and bill code. A code the flag denies is contradictory
 * evidence; a flag without a code keeps the code null. Undefined denotes malformed evidence:
 * invalid for a full dossier, never permission to accept a different XML identity.
 */
function reinstatementLink(
  row: JsonRecord,
  index: readonly LegisinfoSession[],
  step: -1 | 1,
): ReinstatementLink | null | undefined {
  const flag = step === -1 ? row.DidReinstateFromPreviousSession : row.DidReinstateInNextSession;
  const code = step === -1 ? row.ReinstatedFromBillNumberCode : row.ReinstatedAsBillNumberCode;
  if (flag != null && typeof flag !== 'boolean') return;
  if (code != null && typeof code !== 'string') return;
  const billCode = text(code);
  if (billCode !== null && (!BILL_CODE.test(billCode) || flag === false)) return;
  if (!flag && billCode === null) return null;
  const adjacent = requiredInteger(row.SessionNumber) + step;
  const session =
    index.find(
      (entry) => entry.parliament === row.ParliamentNumber && entry.sessionNumber === adjacent,
    )?.session ?? null;
  return { session, billCode };
}
/** Require one exact bill record, without accepting additional dossier records. */
function requireBillRecord(rows: JsonRecord[], session: string, billCode: string): JsonRecord {
  const matching = rows.filter((row) => {
    const identity = billIdentity(row);
    return identity.session === session && identity.billCode === billCode;
  });
  const [row] = matching;
  if (!row)
    throw notFound('The official bill dossier was not found.', {
      reason: 'bill_not_found',
      retryable: false,
    });
  if (matching.length !== 1 || rows.length !== 1) invalidResponse();
  return row;
}

function parsePublications(row: JsonRecord): Publication[] | null {
  return (
    records(row.Publications)?.map((publication) => {
      const id = requiredInteger(publication.PublicationId);
      return {
        id,
        typeId: integer(publication.PublicationTypeId),
        type: bilingual(publication, 'PublicationTypeName'),
        url: `https://www.parl.ca/DocumentViewer/en/${id}`,
      };
    }) ?? null
  );
}

/** Match one dossier and read the official bill and publication identities needed for XML reads. */
export function parseBillPublicationIndex(
  rows: JsonRecord[],
  session: string,
  billCode: string,
  index: readonly LegisinfoSession[],
) {
  const row = requireBillRecord(rows, session, billCode);
  return {
    bill: parseBillSummary(row, 'dossier'),
    publications: parsePublications(row),
    reinstatement: { from: reinstatementLink(row, index, -1) ?? null },
  };
}

/** Reinstatement sessions stay within the same Parliament and must exist in its session index. */
export function parseBillDossier(
  rows: JsonRecord[],
  session: string,
  billCode: string,
  index: readonly LegisinfoSession[],
): BillDossier {
  const row = requireBillRecord(rows, session, billCode);
  const stages = row.BillStages == null ? null : record(row.BillStages);
  const year = integer(row.StatuteYear);
  const chapter = scalar(row.StatuteChapter);
  const riding = text(row.SponsorConstituencyNameEn);
  const roleId = integer(row.SponsorAffiliationRoleId);
  const senateAffiliationId = integer(row.SponsorSenateSystemAffiliationId);
  const personId =
    row.SponsorPersonId == null ? null : String(requiredInteger(row.SponsorPersonId));
  const from = reinstatementLink(row, index, -1);
  const as = reinstatementLink(row, index, 1);
  if (from === undefined || as === undefined) invalidResponse();
  const summaryUrl = (language: 'en' | 'fr') =>
    `https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=${billCode}&lang=${language}_CA&parlSession=${session.replaceAll('-', '')}`;
  return {
    bill: parseBillSummary(row, 'dossier'),
    sponsor: {
      chamber:
        roleId === 3 || senateAffiliationId !== null
          ? 'Senate'
          : roleId === 2 || riding !== null || text(row.SponsorConstituencyNameFr) !== null
            ? 'House'
            : null,
      name: text(row.SponsorPersonName),
      personId,
      riding,
      title: bilingual(row, 'SponsorAffiliationTitle'),
    },
    speakerRulings: parseSpeakerRulings(row),
    bibliographicNotices:
      records(row.BibliographicNotices)?.map((notice) => ({
        title: text(notice.Title),
        author: text(notice.Author),
        publication: text(notice.Publication),
        volumePage: text(notice.VolumePage),
        publicationDate: text(notice.PublicationDate),
        classification: text(notice.Classification),
        languageId: integer(notice.LanguageId),
      })) ?? null,
    stages: {
      house: records(stages?.HouseBillStages)?.map((stage) => parseStage(stage, 'House')) ?? null,
      senate:
        records(stages?.SenateBillStages)?.map((stage) => parseStage(stage, 'Senate')) ?? null,
      royalAssent: records(stages?.RoyalAssent)?.map((stage) => parseStage(stage, null)) ?? null,
    },
    interChamberMessages:
      records(stages?.InterChamberMessages)?.map((message) => ({
        name: bilingual(message, 'EventName'),
        dateTime: text(message.Date),
        chamber: reconcileChamber(message, 'Chamber'),
        sittingNumber: scalar(message.MeetingNumber),
      })) ?? null,
    divisions:
      records(row.HouseVoteDetails)?.map((division) => {
        const number = requiredInteger(division.DivisionNumber);
        return {
          session,
          number,
          subject: bilingual(division, 'DivisionSubject'),
          dateTime: text(division.DecisionDateTime),
          result: text(division.DecisionResultNameEn),
          yeas: integer(division.DivisionVotesYeas),
          nays: integer(division.DivisionVotesNays),
          paired: integer(division.DivisionVotePaired),
          total: integer(division.DivisionVoteTotal),
          url: `https://www.ourcommons.ca/Members/en/votes/${session.replace('-', '/')}/${number}`,
        };
      }) ?? null,
    senateVoteDetails: records(row.SenateVoteDetails),
    publications: parsePublications(row),
    statute:
      year !== null && chapter !== null
        ? { year, chapter, citation: `S.C. ${year}, c. ${chapter}` }
        : null,
    legislativeSummaryUrl:
      row.IsFullLegislativeSummaryAvailable === true
        ? { en: summaryUrl('en'), fr: summaryUrl('fr') }
        : null,
    summary: bilingualHtml(row, 'ShortLegislativeSummary'),
    notes: bilingualHtml(row, 'Notes'),
    milestones: {
      ...reading('houseFirstReading', row.PassedHouseFirstReadingDateTime),
      ...reading('houseSecondReading', row.PassedHouseSecondReadingDateTime),
      ...reading('houseThirdReading', row.PassedHouseThirdReadingDateTime),
      ...reading('senateFirstReading', row.PassedSenateFirstReadingDateTime),
      ...reading('senateSecondReading', row.PassedSenateSecondReadingDateTime),
      ...reading('senateThirdReading', row.PassedSenateThirdReadingDateTime),
    },
    webReferences:
      records(row.WebReferences)?.map((reference) => ({
        title: bilingual(reference, 'Title'),
        typeId: integer(reference.WebReferenceTypeId),
        type: bilingual(reference, 'WebReferenceTypeName'),
        url: bilingual(reference, 'Url'),
      })) ?? null,
    reinstatement: { from, as },
    similarBills: parseSimilarBills(row.SimilarBills),
  };
}

/** The two source collections establish chamber and preserve their own order. */
function parseSpeakerRulings(row: JsonRecord): SpeakerRuling[] | null {
  const house = records(row.HouseRulingAndStatements);
  const senate = records(row.SenateRulingAndStatements);
  if (house === null && senate === null) return null;
  const parse = (entry: JsonRecord, chamber: Chamber): SpeakerRuling => ({
    name: bilingual(entry, 'EventTypeName'),
    chamber,
    sittingNumber: scalar(entry.MeetingNumber),
    hansardNumber: integer(entry.HansardNumber),
    dateTime: text(entry.RulingStatementDateTime),
    url: bilingual(entry, 'Url'),
  });
  return [
    ...(house ?? []).map((entry) => parse(entry, 'House')),
    ...(senate ?? []).map((entry) => parse(entry, 'Senate')),
  ];
}
