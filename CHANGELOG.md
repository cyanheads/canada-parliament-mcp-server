# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.4.4](changelog/0.4.x/0.4.4.md) — 2026-12-28

Search bills by keyword or official sponsor, look up MPs’ appointments and identify seated members without a recorded ballot on a House division.

## [0.4.3](changelog/0.4.x/0.4.3.md) — 2026-12-20

See who gave the designated sponsor and response speeches at each House and Senate bill stage.

## [0.4.2](changelog/0.4.x/0.4.2.md) — 2026-12-12

Find bills by reading or royal assent date and see whether their parliamentary session has ended.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-12-07

A member who voted while paired no longer fails a division, bill summaries and milestones add Ottawa calendar dates, and bill text can be filtered by phrase. Slow bill-text reads no longer hold up other LEGISinfo reads.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-12-03 · ⚠️ Breaking

Read more of the official bill dossier and page sponsored bills and Hansard speeches in a stable order.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-11-23 · ⚠️ Breaking

Read a bill version's text with the new canparl_get_bill_text, find sitting MPs by postal code, follow a bill to its earlier versions, and page and tally an MP's official ballots; pages return the full limit instead of stopping at 24,000 bytes. canparl_get_member recentVotes.total changes from always null to an integer.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-10-31 · 🛡️ Security

Search a past Parliament's House roster and open former members' profiles, read and search French Hansard, get royal assent and reading times as UTC instants, match text filters across accents, dashes, and quotes, and see each fixed input format in the tool schemas; text and vocabulary filters run in time linear in the value's length.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-28

A Canadian Parliament research guide connects bill, member, division, and Hansard evidence, and current House session routes restore division queries and member ballots.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-10-24

Verified member identity variants and bounded search pages with explicit official-source refusals.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-10-21

Bill dossiers gain legislative summaries, notes, web references, and reading milestones; member ballots come from the official feed; vote ballots filter by value and member; bill, vote, and speech replies share one 24,000-byte budget; member-identity, split-bill-code, and rendering bugs fixed.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-10-20

Eight tools for Canadian federal bills, MPs, House votes, and Hansard speeches.
