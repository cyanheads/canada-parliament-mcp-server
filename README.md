<div align="center">
  <h1>@cyanheads/canada-parliament-mcp-server</h1>
  <p><b>Track Canadian federal bills, MPs, House votes, and Hansard speeches via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.4-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/canada-parliament-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/canada-parliament-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/canada-parliament-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/canada-parliament-mcp-server/releases/latest/download/canada-parliament-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22canada-parliament-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fcanada-parliament-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://canada-parliament.caseyjhand.com/mcp](https://canada-parliament.caseyjhand.com/mcp)

</div>

---

## Overview

Canadian federal parliamentary records from [LEGISinfo](https://www.parl.ca/legisinfo/en/bills), the [House of Commons](https://www.ourcommons.ca/en/open-data), and [OpenParliament](https://openparliament.ca/api/). Follow House and Senate bills through their stages and read each version's text, find current and former MPs, inspect recorded House divisions, and read indexed House Hansard speeches. Public sources require no API key.

### Tools

| Tool | Description |
|:---|:---|
| `canparl_search_bills` | Search House and Senate bills by keyword, title, number, chamber, type, status, reading or assent date, or sponsor |
| `canparl_get_bill` | Read an official bill dossier: sponsor and chamber, stages with designated speeches, inter-chamber messages, Speaker's rulings and statements, bibliographic notices, reading milestones, divisions, publications, legislative summary, notes, web references, enacted statute citation, and links to earlier versions |
| `canparl_get_bill_text` | Read one version of a bill as plain text from its official XML: introduction, headings, numbered sections, and schedules |
| `canparl_search_members` | Search the current House roster by name, riding, province, party, office, or postal code, a past Parliament's official roster, or OpenParliament's historical name index |
| `canparl_get_member` | Read a member profile, offices, committee roles, seats, caucus history, dated memberships, sponsored bills, and recent ballots with their division tallies |
| `canparl_search_votes` | Search recorded House divisions by bill, result, document type, date, or subject |
| `canparl_get_vote` | Read a division's official tally, party totals, recorded ballots, and members without a recorded ballot |
| `canparl_search_speeches` | Find indexed House speeches by speaker, bill debated or mentioned, date, and literal English or French text |
| `canparl_list_reference` | Discover actual session coverage and source-specific filter vocabulary |

## Capability reference

### `canparl_search_bills` <sub>tool</sub>

- `keywords` searches beyond titles in LEGISinfo. Choose `language` (`en` by default, `fr` for French). Words combine with AND. Use uppercase `OR` for alternatives or double quotes for a phrase. A broad term such as `housing` can match `house`. Try `"affordable housing"` to narrow it. A hit need not appear in the latest version’s body.
- `titleContains` (alias `query`) checks both languages of the long and short titles. Combine it with `keywords`, `billCode`, `originatingChamber`, `billType`, `status` and a sponsor filter. All filters must match. Keyword results keep the source order, which can change when the cache refreshes. Other results use bill-code order. Page with `offset` and `limit` (default 10, maximum 100, values through 10,000 clamp with a notice).
- Combine any of those filters with `activityFrom` and `activityTo`, inclusive Ottawa dates (`YYYY-MM-DD`). A bill matches once if any House or Senate reading or royal assent falls in the interval. Either end can stay open. A bill without a known event date cannot match a date filter.
- `includeMilestones: true` adds the six nullable reading dates in `milestones`, such as `houseThirdReadingOttawaDate`. Filtering works with or without this option. For example, `{"session":"45-1","activityFrom":"2026-10-21","activityTo":"2026-10-21","includeMilestones":true}` returns C-38 once even though both chambers recorded a reading that day.
- Rows carry bilingual titles, `sessionOngoing`, status, latest major stage, and royal assent with its Ottawa calendar date (`royalAssentOttawaDate`). The page includes the exact filtered `total` and `pagination.nextOffset`.
- Pass `sponsorPersonId` from a bill’s `sponsor.personId` to search LEGISinfo for an MP, former MP, or Senator. For example, `{"session":"45-1","sponsorPersonId":"58945"}` finds Senator Salma Ataullahjan’s bills. The feed returns no rows both for an unknown ID and for a person with no bills in that session.
- Alternatively, `sponsor` takes an OpenParliament slug, `/politicians/` path, profile URL, or current MP’s `personId`. A current MP’s ID or a named profile with one official ID uses LEGISinfo (`sponsorCoverage: "official"`). Other numeric values are OpenParliament IDs, even when they coincide with a former MP’s official ID. These and profiles without a unique official ID use `openparliament_index`, which can lag and excludes Senators. An incomplete scan after ten 100-row pages fails with `sponsor_scan_incomplete`. Check `appliedFilters.sponsorName` and any identity notice.

---

### `canparl_get_bill` <sub>tool</sub>

- `billCode` and its `session` from `canparl_search_bills`; returns the `sponsor` with affiliation `title` and `chamber`, House/Senate/royal-assent stages, House divisions (`dateTime` is the LEGISinfo sitting date-time, not when the division was recorded), Senate vote records, publications, and `statute`. Use `sponsor.personId` for `canparl_get_member` when `sponsor.chamber` is `House`.
- Read `speeches` on each stage for designated sponsor and response speeches in either chamber. The rows identify speakers and roles, with links where available. `null` means the source supplied no list, `[]` means it supplied an empty one. Only House speakers can be looked up with `canparl_get_member`.
- Check `bill.sessionOngoing` before reporting a pending stage. `false` means the session ended and `null` means the source supplied no flag. A bill without recorded assent in an ended session gets a notice. Each `similarBills` row carries its own session flag.
- `summary` contains LEGISinfo’s short text. `legislativeSummaryUrl` links to the Library of Parliament’s separate English and French summaries when flagged, even if the short text is missing. For a version’s own printed summary, use `canparl_get_bill_text` with `segment: "introduction"` and the desired `language` where XML is available.
- Dossier `notes` keep each link as `text (href)`. The six reading `milestones` give UTC instants and Ottawa dates (`<reading>OttawaDate`, plus `bill.royalAssentOttawaDate` for assent). `webReferences` preserve published URLs for press releases, background documents and costing notes without fetching them.
- `interChamberMessages` lists the messages and amendment exchanges between the House and Senate, the record of whether the Senate amended the bill and how the House answered. `similarBills` lists earlier versions and related bills as `canparl_search_bills` rows, newest session first, and `reinstatement` links the bill to the previous or next session's version when LEGISinfo records one (a bill reinstated by government motion carries no link; `similarBills` still lists its earlier version). Pass a returned `session` and `billCode` back to `canparl_get_bill`; each `publications` entry's `id` is the `publicationId` for `canparl_get_bill_text`
- `speakerRulings` and `bibliographicNotices` return the rulings, statements, and bibliography indexed in LEGISinfo. Rulings include their chamber, sitting, Hansard number, Ottawa date-time, and any published links. Notices preserve the source citation, date wording, classification, and language ID.
- Above a 24,000-byte serialized size, returns `kind: "outline"` with `sponsor`, `statute`, `milestones`, `legislativeSummaryUrl`, and `reinstatement` inline, listing the 19 sections `sponsor`, `stages.house`, `stages.senate`, `stages.royalAssent`, `interChamberMessages`, `divisions`, `senateVoteDetails`, `publications`, `statute`, `summary.en`, `summary.fr`, `notes.en`, `notes.fr`, `milestones`, `webReferences`, `reinstatement`, `similarBills`, `speakerRulings`, and `bibliographicNotices`; re-call with `section`, paging collections by `offset` and `limit` (1–100, default 20; values up to 10,000 clamp to 100 with a notice) through `pagination.nextOffset`
- A selected page holds exactly `limit` whole records (or what remains); `reinstatement` and the other scalar sections take no `offset` or `limit`, and null, empty, and past-end sections stay distinct

---

### `canparl_get_bill_text` <sub>tool</sub>

- Reads one version of a bill as plain text from its official XML: the `introduction` (royal recommendation, summary, preamble, enacting clause), `headings`, numbered `body` sections, and `schedules`. `publicationId` is a `canparl_get_bill` `publications` entry's `id` and defaults to the last-listed version; `language` is `en` (default) or `fr`; an omitted `session` resolves from the current official bill feed
- A text of at most 24,000 bytes returns whole. A larger one returns `kind: "outline"` with the segment counts and the outermost headings, each with the body `offset` and `count` of the sections it spans and their `characters`; re-call with `segment` set to `introduction`, `headings`, `body`, or `schedules`, paging the last three by `offset` and `limit` (1–100; default 50 headings, 5 sections or schedules; values up to 10,000 clamp to 100 with a notice) through `pagination.nextOffset`
- Pages hold whole sections, never a split one, so a single section can be very large: one section of 45-1 C-15 is 129,702 characters. Read a heading's `characters` before paging its sections, and request a small `limit` for a large part
- `contains`, with `segment: body` only, keeps the body sections whose `text`, `marginalNote`, or `explanatoryNotes` in the selected language contain a literal phrase (matching ignores case, accents, dash and quote styles, and repeated whitespace), never a label or heading path; `offset`, `limit`, and `pagination` then count the matching sections. Each body row's `offset` is its position in the whole body, so an unfiltered `segment: body` call at that `offset` reads its neighbours
- `markAmendedText: true` prefixes inserted wording with `> ` per level of `<AmendedText>` in body and schedule text. Search with `contains` still matches the original text. Try `{"session":"45-1","billCode":"C-12","publicationId":13998454,"segment":"body","offset":1,"limit":1,"markAmendedText":true}` to read section 2.
- A reinstated bill can reuse its predecessor's first reading. The bill and publication identify the requested version, while the stage and date reflect the printed text.
- Explanatory notes on existing text are kept in `explanatoryNotes`, apart from the enacted `text`. Table cells are joined by ` | `, and a cell's own lines join with a space
- A version exported only as a PDF or a table-of-contents cover, as in many sessions before 42-1, has no text here and fails as `bill_text_unavailable`; read it on its `publications` `url`
- If `bill_text_timeout` occurs, retry shortly with the same publication and language. Parliament's viewer can take longer to prepare a version on the first request.

---

### `canparl_search_members` <sub>tool</sub>

- Filter sitting MPs by `name`, `riding`, `province` (two-letter abbreviation such as `ON`, or full name), and `party`. `limit` defaults to 25 and caps at 100, with a notice for values through 10,000.
- `office` matches part of a current English office title. Each MP appears once with all matching `offices`, in order of first match across ministers, parliamentary secretaries, party leaders and House officers, then presiding officers. A partial result identifies the missing feed and warns that the count is incomplete. If no matches remain and a feed failed, the error names the missing feeds. For committee appointments, look up the MP in `canparl_get_member`.
- A name-only miss on the current roster includes up to three close names with their `personId` values in the notice when available. The result stays empty.
- `postalCode` finds the sitting MPs who represent a complete Canadian postal code (`K1A 0A6`, any case, with or without one space or dash): every one when the code spans ridings, combined with the other filters by AND. A code with no sitting MP, whether unassigned or in a vacant riding, returns an empty page with a notice. It reads the current roster only and is rejected with `includeFormer` or `parliament`
- `parliament` (36th onward) searches that Parliament's official roster by name, riding, province or party: everyone who sat in it, one row each with the caucus and riding last held there, the membership `from` and `to` dates, and `current`. An unoffered Parliament fails listing the ones offered; it is rejected with `includeFormer`, `office` or `postalCode`
- `includeFormer: true` searches OpenParliament's historical name index instead: one token matches a surname, several match a full recorded name, exactly and case- and accent-sensitively (dash and apostrophe styles and repeated whitespace are ignored); use `parliament` for a case- and accent-insensitive substring search. Parliament, geographic, party, office, and postal code filters are rejected there, rows may carry only a name and slug, and `total` is `null`. The default is 25 names. Request up to 500 per page and follow `pagination.nextOffset` with the same filters. Larger limits through 10,000 clamp to 500 with a notice.
- Pass `detailLookup` unchanged to `canparl_get_member`: official roster rows carry an official `personId`, historical rows an OpenParliament `slug`

---

### `canparl_get_member` <sub>tool</sub>

- Exactly one `personId` or `slug` from `detailLookup`; returns the profile and dated `memberships`. A digit-only `slug` equal to a current `personId`, or its `/politicians/<digits>/` path or URL, is read as that `personId`. A former member's `personId` (36th Parliament onward, as on `canparl_get_vote` ballots) resolves on the all-Parliaments roster with `current: false`, carrying their latest Parliament's caucus and riding; slug inputs stay current-roster only, so any other digit-only `slug` is an OpenParliament ID, and when it is also a former MP's `personId` a notice names both people
- `personId` crosswalks verify the official ID and a recorded name or published alias; a bounded surname lookup after an empty exact-name page accommodates accents and middle initials without guessing a slug. For a sitting member the name lookups verify no profile for, the member's riding and province narrow OpenParliament's current list to at most three candidates verified the same way, and only a single verified profile is used
- With one official ID, the House supplies `offices`, `committees`, `terms` and `caucuses` independently of OpenParliament. Some office titles are blank and return `null`. Committee and caucus histories can cover only part of a career. `terms[].lastCaucus` is the affiliation at the end of that row’s span. Check `unavailable` when the arrays are `null`.
- `profile_not_verified` means the lookup completed without a unique OpenParliament match. An immediate retry won’t resolve it. Check official `recentVotes` and use `sponsorPersonId` in `canparl_search_bills` for a session’s official bills.
- `sponsoredBills` (0–5, default 5) and `recentVotes` (default 10) page independently through `billsOffset` and `votesOffset`; `0` skips a section, and values up to 10,000 clamp to the cap with a notice. `recentVotes` takes 0–100 per call for official ballots and 0–10 for a member without one official `personId`
- Sponsored bills come from the complete OpenParliament sponsor index, ordered by `introduced` date newest first, with undated bills last. `sponsoredBills.total` gives the exact index count for an available section and is null when unavailable or unrequested. Only bills on the requested page have their details fetched. For session state, pass the row's `session` and `billCode` to `canparl_get_bill`.
- With one official `personId`, ballots come newest first from the official member-votes feed in one request, for the member's latest session or `votesSession`, optionally narrowed by `votesBillCode`; `recentVotes.total` is the exact count of the session's ballots after `votesBillCode`, before paging (`null` for OpenParliament ballots, whose pages carry no count). Each ballot carries its division's `yeas`, `nays`, `paired`, and, on official rows, `documentType`, each `null` when the source omits it. `ballot` reads `Yes`/`No`/`Paired`, `officialBallot` keeps the ballot cast as `Yea`/`Nay`/`Paired`, `officialPaired` is the House's paired flag (also true for a `Yea` or `Nay` cast while paired), and `source` names the feed; other members keep OpenParliament ballots
- Each activity section reports `available`, `unavailable`, or `not_requested`, with `failure` metadata; unavailable history is never reported as empty
- Profile `links` are never fetched: an absolute `http` or `https` URL is relayed as published, and a relative value is resolved against `https://openparliament.ca`

---

### `canparl_search_votes` <sub>tool</sub>

- `billCode`, `result` (`Agreed To`, `Negatived`, `Tie`), `documentType`, inclusive Ottawa-date `dateFrom` and `dateTo`, and `subjectContains` (matching ignores case, accents, dash and quote styles, and repeated whitespace); `limit` 1–100 (default 25; values up to 10,000 clamp to 100 with a notice) with offset pagination
- Newest first, with official tallies and the exact filtered `total`; pass `session` and `number` to `canparl_get_vote`

---

### `canparl_get_vote` <sub>tool</sub>

- `number` and its `session`; `ballot` (`Yea`, `Nay`, `Paired`, `Didn't vote`; `Yes`/`No` accepted; `Paired` matches every ballot with `paired` true, including a `Yea` or `Nay` cast while paired), `personId`, `party`, and `province` filter only the ballot page; `limit` 1–400 (default 30; values up to 10,000 clamp to 400 with a notice) with offset pagination
- `tally`, `byParty`, and `ballotsTotal` cover the whole division and `ballotsMatched` the filtered set; `byParty` counts yea and nay by the ballot cast and paired by the flag, so yea + nay + paired can exceed `total`; `tallyMatchesBallots` flags a disagreement without changing either count
- By default only recorded participants appear. Use `ballot: "Didn't vote"` to find MPs whose recorded seat spans the Ottawa division time and who have no participant row. Their `paired` flag is `null`. This can include the Speaker and newly elected MPs. It tells you nothing about attendance or why someone did not vote. The roster gives the last seat and caucus held in that Parliament, so earlier service after a departure and return may be missing.
- A page holds up to `limit` ballots, with `truncated` and `nextOffset` while more match

---

### `canparl_search_speeches` <sub>tool</sub>

- Needs a scope: `politician`, `billDebated` or `mentionedBill` (`{ session, code }`), `dateFrom`, or `dateTo`; `contains` is a literal substring of the selected `language` (`en` default, or `fr`; matching ignores case, accents, dash and quote styles, and repeated whitespace) and never a scope on its own. `limit` 1–10 (default 5; values up to 10,000 clamp to 10 with a notice)
- `politician` takes the same slug, path, URL, or current `personId` values as `canparl_search_bills` `sponsor`, resolved the same way, including the notice for a digit-only value that is also a former MP's `personId`; `appliedFilters.politicianName` names the profile used
- Scans at most 100 candidates per call, in descending Ottawa timestamp then ascending speech URL. Follow `nextOffset` with identical filters until `exhausted` before concluding there is no match. The result covers OpenParliament's index.
- Complete `content`, `speaker`, `h1`, and `h2` in the selected `language` (`null` where that language has none, never the other language's text; older records carry no French), with speech-date party and riding in English (`null` when unavailable); `substantiveOnly` (default `true`) drops procedural remarks, and committee records are excluded and counted in `excludedCommittees`

---

### `canparl_list_reference` <sub>tool</sub>

- `topic`: `sessions`, `bill_types`, `bill_statuses`, `vote_results`, `vote_document_types`, or `parties`; returns the complete set without pagination
- `sessions` takes no `session` and reports `basic` or `full` bill coverage and House division coverage per session; other topics take a session and mark each value `observed` in its feed; `parties` takes only the current session
- Known caucuses, bill statuses and vote document types remain valid filters where `observed` is false. For example, `party: "PC"` can return an empty roster. Use `canparl_get_vote` for the caucuses on a historical division.

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

Canadian Parliament-specific:

- Official bill coverage from session `35-1` (1994), full dossiers from `37-1` (2001), and House divisions from `38-1` (2004); OpenParliament's historical name index reaches 1994
- Bills cover both chambers; member, division, and speech tools cover the House of Commons. Missing historical fields stay `null`
- Blank optional fields are ignored. A nonblank substring filter that leaves only whitespace or nothing after accent folding fails with `empty_text_filter`. Supply searchable text or omit the field.
- Local substring searches in titles, names, ridings, offices, vote subjects, speeches and bill text treat dashes and spaces alike between letters or digits. `Jean Yves` finds `Jean-Yves`. Leading, trailing and punctuation-adjacent dashes stay literal. Historical exact names and LEGISinfo `keywords` use their own matching rules.
- Sessions accept `"45-1"` or `{ "parliament": 45, "session": 1 }`; an omitted session resolves from the current official bill feed, except in speech bill scopes
- Shared source pacing, short-lived in-memory caches, retries, and one 50-second tool deadline. OpenParliament requests are serialized with a two-second start gap. A full sponsored-bill index, ballot hydration, or recovery of a tied speech group can require additional paced requests.
- Official-source HTTP 403 refusals fail with `upstream_blocked`, the source name, and guidance to retry that source later; response HTML is excluded, and official data is never replaced with another source

Agent-friendly output:

- Provenance: `source`, `url`, original `retrievedAt`, and `cached` on every successful retrieval
- Explicit coverage: normalized `appliedFilters`, continuation fields, notices, and typed failure reasons separate no matches from unavailable or incomplete data
- Advertised input formats: dates, sessions, person IDs, bill codes, postal codes, bill sections, and bill-text segments carry a `pattern` in the tool schema that accepts what the tool accepts, padded values included. A value outside the format fails at argument validation (`-32602`, `invalid_arguments`) naming the field and the expected form; impossible dates, reversed bounds, out-of-range session numbers, and unknown vocabulary values keep their typed tool reasons
- Both surfaces: every `structuredContent` value, complete source text included, also renders in Markdown `content[]`

The [Canadian Parliament research guide](./skills/canada-parliament-guide/SKILL.md) connects bill, division, member, and Hansard records and explains the evidence needed for historical conclusions. It ships with plugin installs, npm, Docker, and the desktop bundle, and is available over MCP as `skill://canada-parliament-guide/SKILL.md`.

## Getting started

Connect to the hosted server in Claude Code:

```sh
claude mcp add --transport http canada-parliament-mcp-server https://canada-parliament.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add canada-parliament-mcp-server -- npx -y @cyanheads/canada-parliament-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "canada-parliament-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/canada-parliament-mcp-server"]
    }
  }
}
```

No API key is required. Optionally set `CANPARL_USER_AGENT` to identify your deployment to the upstream sources. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `CANPARL_USER_AGENT` | HTTP User-Agent sent to the upstream sources. Blank uses the default; CR and LF are rejected. | `canada-parliament-mcp-server (casey@caseyjhand.com; https://github.com/cyanheads/canada-parliament-mcp-server)` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). Relative paths resolve against the server package directory. | `<app-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | Opt in to daily summaries of tool-call counts, failure types, and latency. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

### Usage reports

Usage reports are **off by default**. Set `MCP_USAGE_REPORTING=true` to opt in. Any `DO_NOT_TRACK` value other than `0`, `false`, `no`, or `off` keeps reports off.

When enabled, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown. It includes tool-call counts, failure types, latency, server and runtime versions, OS, and CPU architecture. Reports identify the installation by a keyed hash of a random ID and exclude argument values, results, error messages, environment values, and hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+), and Internet access to parl.ca, ourcommons.ca, and openparliament.ca.

```sh
git clone https://github.com/cyanheads/canada-parliament-mcp-server.git
cd canada-parliament-mcp-server
bun install
cp .env.example .env
```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/canada-parliament-mcp-server:latest
```

The image defaults to HTTP transport, stateless sessions, and logs in `/var/log/canada-parliament-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/canada-parliament-mcp-server:latest"]`. Build locally with `docker build -t canada-parliament-mcp-server .`; OpenTelemetry peers are installed by default, or omitted with `--build-arg OTEL_ENABLED=false`.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`), the shared Markdown renderer, and the shared member-identity crosswalk. |
| `src/services/legisinfo` | LEGISinfo service — session discovery, official bill lists, dossiers, and bill-version text. |
| `src/services/ourcommons` | House of Commons service — current and per-Parliament rosters, postal-code lookup, division, and member-vote XML. |
| `src/services/openparliament` | OpenParliament service — historical identities, activity, speeches, and memberships. |
| `src/domain` | Shared schemas, normalization, reference vocabulary, and request budgets. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `skills/` | Published parliamentary research guide for agents calling the tools. |
| `tests/` | Parser, service, tool, and integration tests over synthetic upstream fixtures. |

See [`docs/tree.md`](./docs/tree.md) for the full tree.

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches; catch only to translate a known source failure or keep optional enrichment
- Use `ctx.log` for logging and `ctx.enrich` for applied filters, totals, and notices
- Register new tools in the `createApp()` arrays in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Code is licensed under [Apache 2.0](./LICENSE). Parliamentary data is an unofficial reproduction credited to Parliament and, where used, OpenParliament; Parliament retains copyright. Reuse is governed separately by the [Parliament notices](https://www.parl.ca/ImportantNotices-e.html), the [Speaker's Permission](https://www.ourcommons.ca/en/important-notices#SpeakersPermission), the [Senate terms](https://sencanada.ca/en/intellectual-property/), and the [OpenParliament API terms](https://openparliament.ca/api/). This free, noncommercial relay does not imply government endorsement or an open-data licence.
