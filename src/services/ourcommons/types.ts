/** @fileoverview Parsed official House records. @module services/ourcommons/types */

/** A session advertised by the House divisions picker. */
export interface VoteSession {
  label: string;
  parliament: number;
  session: string;
  sessionNumber: number;
}
/**
 * One person's row in an official House roster, with source names retained for stable ordering.
 * A roster holds one row per person: for a Parliament, the caucus and riding last held there and
 * the span of that membership; in the all-Parliaments roster, the person's latest Parliament.
 */
export interface RosterMember {
  firstName: string;
  /** Membership start, `FromDateTime` as published; null when nil or blank. */
  from: string | null;
  lastName: string;
  name: string;
  /** Caucus; a blank source value is null. */
  party: string | null;
  personId: string;
  province: string | null;
  riding: string | null;
  /** A nil or blank ToDateTime is open. An omitted element leaves the interval unknown. */
  to: string | null | undefined;
  url: string;
}
/** Current official member. */
export interface OurCommonsMember extends RosterMember {
  current: true;
  detailLookup: { personId: string };
  slug: null;
  to: string | null;
}
/** In priority order. Each feed has a different XML record name. */
export const OFFICE_FEEDS = {
  ministry: 'Minister',
  'parliamentary-secretaries': 'ParliamentarySecretary',
  'party-leaders-and-house-officers': 'HouseOfficer',
  'speaker-and-other-presiding-officers': 'ChairOccupant',
} as const;
/** Current House office list, distinct from one member's dated role history. */
export type OfficeFeed = keyof typeof OFFICE_FEEDS;
/** Official division metadata; counts remain independent of participant filtering. */
export interface Division {
  billCode: string | null;
  dateTime: string | null;
  documentType: string | null;
  nays: number | null;
  number: number;
  paired: number | null;
  result: string | null;
  session: string;
  subject: string | null;
  url: string;
  yeas: number | null;
}
/** Official recorded ballot vocabulary; nonvoters have no ballot. */
export type RecordedBallot = 'Yea' | 'Nay' | 'Paired';
/**
 * Whether the House lists the member as paired in the division (`IsVotePaired`): true on every
 * `Paired` ballot and on a `Yea` or `Nay` cast while paired, false when the flag is false, null
 * when a `Yea` or `Nay` row omits the flag.
 */
export type PairedFlag = boolean | null;
/** One recorded ballot; nonvoters are not inferred. */
export interface VoteParticipant {
  /** The ballot cast, from `VoteValueName`. */
  ballot: RecordedBallot;
  firstName: string;
  lastName: string;
  name: string;
  paired: PairedFlag;
  party: string | null;
  personId: string;
  province: string | null;
  riding: string | null;
  url: string;
}
/**
 * One member's recorded ballot in a division, from that member's official votes feed, with the
 * division's whole-House tallies and document type as {@link Division} carries them.
 */
export interface MemberVote {
  /** The ballot cast, from `VoteValueName`. */
  ballot: RecordedBallot;
  /** The member's own paired flag; `paired` is the division's paired tally. */
  ballotPaired: PairedFlag;
  billCode: string | null;
  dateTime: string | null;
  documentType: string | null;
  /** Nay count; null when the feed omits it or marks it nil, never 0. */
  nays: number | null;
  number: number;
  /** Paired count; null when the feed omits it or marks it nil, never 0. */
  paired: number | null;
  result: string | null;
  session: string;
  subject: string | null;
  url: string;
  /** Yea count; null when the feed omits it or marks it nil, never 0. */
  yeas: number | null;
}
