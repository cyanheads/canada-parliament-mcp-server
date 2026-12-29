---
name: canada-parliament-guide
description: Use canparl_* tools to research Canadian federal bills by subject or sponsor, trace versions and divisions, check an MP’s ballot, offices or committee work, find MPs by postal code, or investigate historical Hansard evidence. Covers official IDs, source coverage and missing activity.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.7"
---

## Scope

Use this guide when a parliamentary question needs evidence from more than one record: a bill's progress and votes, an MP's ballot on a particular motion, or speeches associated with legislation. Bills cover both chambers; member, division, and speech tools cover the House. Standalone Senate proceedings, committee proceedings, and provincial legislatures require other sources.

## Identifiers

Keep a bill's returned session and billCode together throughout the investigation, including any suffix letter. Carry that session with each division number obtained from canparl_get_bill or canparl_search_votes; a number alone does not identify the historical division.

For a member profile, pass the returned canparl_search_members detailLookup to canparl_get_member. For a historical division participant, the ballot row's personId can filter canparl_get_vote directly and, for members of the 36th Parliament onward, also opens their profile in canparl_get_member. A personId is never an OpenParliament slug: canparl_search_bills sponsor, canparl_search_speeches politician, and canparl_get_member slug read a personId only for a current MP. Any other digit-only value is an OpenParliament ID, so an answer for a former MP's personId can silently be another politician's. For a former MP’s speeches, call canparl_get_member with the official personId and use member.slug as politician if available. A null slug means the server could not verify an OpenParliament profile. Check unavailable before drawing conclusions about coverage.

Use sponsor.personId from canparl_get_bill as sponsorPersonId in canparl_search_bills for either chamber. A former MP’s official personId works even without a slug. Only a House sponsor can be looked up in canparl_get_member. Keep the official ID in its own field even if it looks like a slug. In session 38-1, sponsorPersonId 1463 finds Jim Abbott’s C-357, while sponsor 1463 identifies Wendy Walker.

For a name-only miss on the current roster, check the notice for nearby names and their personIds, then verify the intended person.

## Gates

- Before researching an older bill, resolve its session with canparl_list_reference and inspect the relevant source coverage. A missing field in basic bill coverage is not evidence that the event never occurred.
- Before reporting a stage as pending, check sessionOngoing on that bill. False means the session ended, and null leaves its state unknown. For a sponsored bill from canparl_get_member, pass the row's session and billCode to canparl_get_bill first. A missing assent date alone cannot tell you why proceedings stopped.
- Before reporting how an MP voted on a bill, inspect the selected division's subject and its relationship to the bill. Identify the motion or stage in the answer; do not treat every division attached to a bill as its final passage vote.
- Before quoting a bill's wording, check the version read: the publication's type, stage, and stageDate. A provision in the first-reading text may not survive to the version that passed or received Royal Assent.
- Before dating a reading or royal assent, or counting days between stages, use the `OttawaDate` fields (`royalAssentOttawaDate`, `milestones.<reading>OttawaDate`), not the date part of the UTC instant, which falls on the next day for an evening Ottawa time.
- Before stating that a bill became law, inspect its dossier's status, royal-assent information, and statute citation. An agreed House division alone does not establish enactment.
- Before interpreting missing member activity, inspect the section's status. Unavailable or unrequested activity cannot support an empty-history conclusion.
- Use speakerRulings and bibliographicNotices to find indexed debates and publications. The collections describe what LEGISinfo indexed. An empty collection cannot establish that no ruling occurred or no work was published.
- Before attributing a historical speech to a caucus or riding, use the returned speech-date affiliation. Leave unavailable affiliation unknown rather than filling it from the current roster.

## Workflows

### Find a bill by subject

Try keywords in canparl_search_bills when the subject may be absent from the title. Search French wording with language fr and English wording with en. Use quotes for phrases and uppercase OR for alternatives. For example, try `"affordable housing"` when housing also finds house. Keep the session and filters fixed while paging. A fresh search can reorder hits, so compare session and billCode before combining pages or language searches.

Before quoting a hit, choose a publication in canparl_get_bill and check it with canparl_get_bill_text. A keyword hit need not occur in that version. Distinguish the short dossier text in summary, the Library’s separate analysis linked by legislativeSummaryUrl, and the printed bill’s own summary in the introduction segment.

### Trace a bill and an MP's ballot

Resolve the intended session, find the bill, and retain its complete identity. Read canparl_get_bill; if it returns an outline, retrieve the sections needed for the question before describing the bill's progress. Use its divisions or canparl_search_votes to discover candidate House votes, then inspect the relevant division with canparl_get_vote.

Resolve the MP independently and filter that division's ballots using the official personId. The filtered ballot page answers the individual question; the division's tally and party totals describe the full vote. If the page is empty, repeat with the same personId and ballot `Didn't vote`. A match means the roster places the MP in a seat at division time with no recorded participation. That can include the Speaker or someone recently elected. Never infer attendance, abstention or motive. A miss can reflect a gap in the roster when an MP left and returned in the same Parliament. A member who voted while paired reads Yea or Nay with paired (canparl_get_vote) or officialPaired (canparl_get_member) true, and appears under ballot Paired; such members count in both a division's yea or nay and its paired, so do not add yea, nay, and paired to reach a total.

For a member-centred question spanning several divisions, canparl_get_member's official ballot activity can be scoped to a session and bill. Official ballots page up to 100 per call, and recentVotes.total is the exact count of the session's ballots after the bill filter, so one call sizes a session's record. Each ballot carries its division's yeas, nays, and paired tallies, which tell a unanimous division from a split one without a canparl_get_vote call per row. Follow nextOffset until hasMore is false before summarizing. A member without one official personId reads OpenParliament ballots instead: 10 per call, with no total and no division type. Inspect each returned division's subject before grouping the ballots into a claim about legislative support.

### Compare progress across bills

For a weekly tally, call canparl_search_bills for one session with activityFrom and activityTo set to the first and last Ottawa dates of the week. Set includeMilestones to true and page the whole result. A bill appears once even if it passed several readings that week. Count events by checking each reading date and royalAssentOttawaDate against the same interval. Leave undated events out of the tally. Use the dossier for other activity such as committee sittings.

### Follow a bill's earlier versions

Bill numbers restart every session, and a bill that dies on the Order Paper usually returns under another number, so an earlier version is not found by number. In canparl_get_bill, read similarBills (earlier versions and related bills, newest session first) and reinstatement (the previous or next session's bill, when LEGISinfo records the reinstatement). A bill reinstated by government motion carries no reinstatement link; similarBills still lists its earlier version. Pass a returned session and billCode back to canparl_get_bill, keeping them together. interChamberMessages records whether the Senate amended the bill and how the House answered.

### Read a bill's text

canparl_get_bill_text reads one version as plain text. Take publicationId from canparl_get_bill publications; omitted, it reads the last-listed (furthest-stage) version, so pass an earlier publicationId to read the bill as introduced. Text over 24,000 bytes returns an outline with segment counts and the outermost headings, each with its body offset, count, and characters. Re-call with segment body and a heading's offset to read that part, and follow pagination.nextOffset; introduction, headings, and schedules are separate segments.

If the printed first reading predates the session, check reinstatement.from in canparl_get_bill. A reinstated bill can reuse an earlier publication. Cite the requested bill and publication with the printed date.

Set markAmendedText to true to distinguish a bill's instructions from the wording inserted into another Act. Each nesting level adds a `> ` prefix. Search without the markers. Switch the option off before quoting so you keep any literal greater-than signs in the original.

To find the provisions that mention a phrase, such as a cross-referenced Act, call with segment body and contains. It matches each section's marginalNote, text, and explanatoryNotes in the selected language, never its label or heading path, and offset, limit, and nextOffset then count matching sections. Each returned row's offset is its place in the whole body: pass it to an unfiltered segment body call to read the neighbouring sections.

Sections are never split, and one section can be very large: a single section of 45-1 C-15 is 129,702 characters, so limit 1 alone returns about 271 KB. Use a heading's characters to size a page before reading a large part, and request a small limit for it. Explanatory notes sit in explanatoryNotes, apart from the enacted text; never quote them as law. Many versions before 42-1 are published only as a PDF and have no text here: the call fails as bill_text_unavailable, so read the version on its publications url and do not conclude that the bill lacked a provision.

On bill_text_timeout, retry shortly with the same publication and language. The viewer may take longer to prepare an uncached version.

### Find a minister or check an MP’s committee role

Use office in canparl_search_members for current House office holders. A title can also match a parliamentary secretary. Check the complete matching titles and any missing-feed notice before naming a holder. Try a distinctive fragment such as `National Defence` if a shorter title misses.

The office feeds exclude committee appointments. To check whether a particular MP chaired a committee, pass their detailLookup to canparl_get_member. Match committees by name, session, role and date. A chair can have a second row as a member. Keep separate intervals. A gap in committees or caucuses may reflect limited coverage. Use terms to establish service and dated caucuses to check a switch within a term.

### Find an MP by postal code

Pass the complete postal code to canparl_search_members postalCode. It returns the sitting MPs whose ridings contain the code, more than one when the code spans ridings, and an empty page with a notice for an unassigned code or a vacant riding. It reads the current roster only and cannot name who represented a code in an earlier Parliament; for that, search that Parliament's roster with parliament and the riding name. Pass the row's detailLookup to canparl_get_member.

### Research what a member said about legislation

To identify a designated sponsor or response speech, read speeches on the relevant stage in canparl_get_bill (section stages.house or stages.senate). Use the recorded role and caucus. A null list leaves coverage unknown. For a Senate speaker, follow the supplied url when available. Several speakers may share a link, so check the name in the debate.

For a House speaker, pass the row's personId to canparl_get_member when present. If it returns member.slug, use that slug as politician in canparl_search_speeches. Set billDebated to the bill's session and code and set dateFrom and dateTo to the date in the speech's dateTime when available. Check the speaker, time and text before quoting. The same MP can also ask questions or intervene that day.

Resolve the member and bill first. In canparl_search_speeches, distinguish speeches indexed under the bill being debated from speeches mentioning that bill. Combining those relationships narrows the query to their intersection; use separate searches when the question asks for either relationship.

Inspect headings and the complete returned speech before attributing a position. For questions about procedural conduct, include procedural remarks rather than relying on the substantive-only default. A completed indexed search establishes only what matched that scope, not that no parliamentary speech occurred.

Follow nextOffset with identical filters until exhausted. Offsets count candidates in descending Ottawa timestamp and ascending speech URL order, including candidates excluded by the local filters.

Speeches come back in English by default. Set language to fr to read and search French Hansard (speaker, headings, content, and the contains scan); party and riding stay English. Older records carry no French: none in sampled 1994–2005 speeches, and no French headings or attribution in samples through late 2011 (they appear by mid-2012). A French scan that finds nothing therefore says nothing about those records. Read the notice reporting scanned candidates with no French text, or repeat the search in English.

### Investigate a former MP

When the Parliament is known (36th onward), use canparl_search_members with parliament: it searches that Parliament's official roster for everyone who sat in it, with official personIds, ridings, caucus, and membership dates. A roster row carries one caucus per member, the last held in that Parliament, so it does not show a mid-term switch or the caucuses at a given division; read those from canparl_get_vote byParty. Otherwise use historical mode (includeFormer) for name discovery. Then inspect the returned member profile and dated memberships. A former member's personId opens a canparl_get_member profile carrying their latest Parliament's caucus and riding. Historical name results are sparse: unknown caucus or riding values do not exclude a candidate. An empty includeFormer page is not evidence that the person is absent: that name match is exact and case- and accent-sensitive, so retry with the recorded capitals and accents, or use parliament for a substring search. Continue into the profile's available activity or a specific historical division; do not reconstruct past affiliation from today's roster.

For a historical caucus, check the division's byParty or the relevant Parliament's roster. The parties topic in canparl_list_reference marks what the current roster contains. An unobserved label such as PC can still work on a past roster.

For a particular session use sponsorPersonId, especially when profile_not_verified prevents an OpenParliament lookup. For the history indexed by OpenParliament, page sponsoredBills newest first by introduced date, with undated bills last. Its total counts that index only.
