# canada-parliament-mcp-server - Directory Structure

Generated on: 2026-12-29 04:14:19

```text
canada-parliament-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── canada-parliament-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── domain/
│   │   ├── html-to-text.ts
│   │   ├── normalization.ts
│   │   ├── reference-catalog.ts
│   │   ├── request-context.ts
│   │   ├── retained-bytes.ts
│   │   ├── schemas.ts
│   │   └── xml-entities.ts
│   ├── mcp-server/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── _format.ts
│   │           ├── _member-identity.ts
│   │           ├── get-bill-text.tool.ts
│   │           ├── get-bill.tool.ts
│   │           ├── get-member.tool.ts
│   │           ├── get-vote.tool.ts
│   │           ├── list-reference.tool.ts
│   │           ├── search-bills.tool.ts
│   │           ├── search-members.tool.ts
│   │           ├── search-speeches.tool.ts
│   │           └── search-votes.tool.ts
│   ├── services/
│   │   ├── legisinfo/
│   │   │   ├── bill-text.ts
│   │   │   ├── index.ts
│   │   │   ├── legisinfo-service.ts
│   │   │   ├── parsing.ts
│   │   │   └── types.ts
│   │   ├── openparliament/
│   │   │   ├── index.ts
│   │   │   ├── openparliament-service.ts
│   │   │   ├── parsing.ts
│   │   │   ├── speech-order.ts
│   │   │   └── types.ts
│   │   └── ourcommons/
│   │       ├── index.ts
│   │       ├── ourcommons-service.ts
│   │       ├── parsing.ts
│   │       └── types.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── domain/
│   │   ├── html-to-text.test.ts
│   │   ├── normalization.test.ts
│   │   ├── request-context.test.ts
│   │   ├── schemas.test.ts
│   │   └── xml-entities.test.ts
│   ├── fixtures/
│   │   ├── bill-tools/
│   │   │   ├── dossiers/
│   │   │   │   ├── 35-1-c-1.json
│   │   │   │   ├── 35-2-c-2.json
│   │   │   │   ├── 37-1-c-15a.json
│   │   │   │   ├── 41-1-c-201.json
│   │   │   │   ├── 41-1-c-38.json
│   │   │   │   ├── 41-2-c-201.json
│   │   │   │   ├── 42-1-c-86.json
│   │   │   │   ├── 43-2-c-218.json
│   │   │   │   ├── 43-2-s-230.json
│   │   │   │   ├── 44-1-c-69.json
│   │   │   │   ├── 45-1-c-15.json
│   │   │   │   └── 45-1-c-9.json
│   │   │   ├── text/
│   │   │   │   ├── C-15_1_E.xml
│   │   │   │   ├── C-202_4_E.xml
│   │   │   │   ├── S-2_1_E.xml
│   │   │   │   ├── S-2_1_F.xml
│   │   │   │   ├── viewer-37-1-C-15A-pdf-only.html
│   │   │   │   ├── viewer-41-2-C-8-toc.html
│   │   │   │   ├── viewer-C-202-royal-assent.html
│   │   │   │   ├── viewer-S-2-first-reading.html
│   │   │   │   └── viewer-S-2-premiere-lecture.html
│   │   │   ├── bill-text.ts
│   │   │   ├── harness.ts
│   │   │   └── mixed-content.ts
│   │   ├── integration/
│   │   │   └── upstream-preload.ts
│   │   ├── member-tools/
│   │   │   ├── crosswalk/
│   │   │   │   ├── profiles/
│   │   │   │   │   ├── amanpreet-gill.json
│   │   │   │   │   ├── jessica-fancy-landry.json
│   │   │   │   │   ├── michelle-rempel.json
│   │   │   │   │   └── viviane-lapointe.json
│   │   │   │   ├── current-politicians.json
│   │   │   │   ├── family-gill.json
│   │   │   │   └── roster.xml
│   │   │   ├── member-votes/
│   │   │   │   ├── 110572-latest.xml
│   │   │   │   ├── 1463-38-1.xml
│   │   │   │   ├── 2897-44-1.xml
│   │   │   │   ├── 2897-45-1.xml
│   │   │   │   ├── 35933-latest.xml
│   │   │   │   ├── 88721-45-1.xml
│   │   │   │   ├── 89139-44-1.xml
│   │   │   │   └── empty.xml
│   │   │   ├── postal/
│   │   │   │   ├── k0a1l0.xml
│   │   │   │   ├── k1a0a6.xml
│   │   │   │   └── z9z9z9.xml
│   │   │   ├── roles/
│   │   │   │   ├── 1463.xml
│   │   │   │   ├── 49344.xml
│   │   │   │   ├── 7904.xml
│   │   │   │   ├── 89408.xml
│   │   │   │   └── 89449.xml
│   │   │   ├── rosters/
│   │   │   │   ├── all.xml
│   │   │   │   ├── current.xml
│   │   │   │   ├── empty.xml
│   │   │   │   ├── p36.xml
│   │   │   │   ├── p38.xml
│   │   │   │   ├── p41.xml
│   │   │   │   ├── p45.xml
│   │   │   │   └── picker.html
│   │   │   ├── crosswalk.ts
│   │   │   ├── harness.ts
│   │   │   └── lawrence-cannon.json
│   │   ├── speech-tools/
│   │   │   ├── hansard-rows.json
│   │   │   └── harness.ts
│   │   ├── vote-tools/
│   │   │   ├── participants/
│   │   │   │   ├── 44-1-321.xml
│   │   │   │   └── 44-1-323.xml
│   │   │   ├── sessions/
│   │   │   │   └── 44-1.xml
│   │   │   └── harness.ts
│   │   ├── cpu-timing.test.ts
│   │   ├── cpu-timing.ts
│   │   ├── filter-rejection.ts
│   │   └── markdown-decode.ts
│   ├── fuzz/
│   │   └── domain/
│   │       └── normalization.test.ts
│   ├── integration/
│   │   └── parliament-server.test.ts
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   └── bundle-runtime-paths.test.ts
│   ├── services/
│   │   ├── legisinfo/
│   │   │   ├── bill-text.test.ts
│   │   │   ├── legisinfo-service.test.ts
│   │   │   └── parsing.test.ts
│   │   ├── openparliament/
│   │   │   ├── openparliament-service.test.ts
│   │   │   └── parsing.test.ts
│   │   └── ourcommons/
│   │       ├── ourcommons-service.test.ts
│   │       └── parsing.test.ts
│   ├── smoke/
│   └── tools/
│       ├── format.test.ts
│       ├── get-bill-text.test.ts
│       ├── get-bill.test.ts
│       ├── get-member.test.ts
│       ├── get-vote.test.ts
│       ├── list-reference.test.ts
│       ├── member-identity.test.ts
│       ├── official-source-errors.test.ts
│       ├── search-bills.test.ts
│       ├── search-members.test.ts
│       ├── search-speeches.test.ts
│       └── search-votes.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
