/**
 * @fileoverview Real entry-point registration, source setup, stdio contracts, and EOF lifecycle.
 * @module tests/integration/parliament-server.test
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertDomainParity,
  expectExact,
  parseMarkdown,
  trailerFields,
} from '../fixtures/bill-tools/harness.js';

interface ToolResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
  structuredContent: Record<string, unknown>;
}
interface ListedTool {
  annotations: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  name: string;
  outputSchema: Record<string, unknown>;
}
const root = fileURLToPath(new URL('../../', import.meta.url));
const packageVersion = (
  JSON.parse(await readFile(`${root}package.json`, 'utf8')) as { version: string }
).version;

describe.each([
  { mode: 'off by default', usageEnv: {}, sendsReport: false },
  { mode: 'opted in', usageEnv: { MCP_USAGE_REPORTING: 'true' }, sendsReport: true },
  {
    mode: 'opted in with DO_NOT_TRACK',
    usageEnv: { MCP_USAGE_REPORTING: 'true', DO_NOT_TRACK: '1' },
    sendsReport: false,
  },
])('actual parliament application over stdio ($mode)', ({ usageEnv, sendsReport }) => {
  let child: ChildProcessWithoutNullStreams;
  let scratch: string;
  let stderr = '';
  let id = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let exited: Promise<[number | null, NodeJS.Signals | null]>;

  function request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const requestId = ++id;
    return new Promise<T>((resolve, reject) => {
      pending.set(requestId, { resolve: (value) => resolve(value as T), reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`);
    });
  }
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await request<ToolResult>('tools/call', { name, arguments: args });
    if (!result.isError) {
      const { appliedFilters, totalCount, shown, cap, truncated, notice, ...body } =
        result.structuredContent;
      assertDomainParity(body, [result.content[0]!]);
      expectExact(trailerFields(result.content.slice(1)).appliedFilters, appliedFilters);
      const trailer = parseMarkdown(
        result.content
          .slice(1)
          .map((block) => block.text ?? '')
          .join('\n'),
      ).text;
      if (totalCount !== undefined) {
        const fields = trailerFields(result.content.slice(1));
        if ('totalCount' in fields) expectExact(fields.totalCount, totalCount);
        else expect(trailer).toContain(`${String(totalCount)} total`);
      }
      for (const [key, value] of Object.entries({ shown, cap, truncated }))
        if (value !== undefined) expect(trailer).toContain(`${key}: ${String(value)}`);
      if (notice !== undefined) expect(trailer).toContain(String(notice));
    }
    return result;
  };
  const text = (result: ToolResult) =>
    parseMarkdown(result.content.map((block) => block.text ?? '').join('\n')).text;

  beforeAll(async () => {
    scratch = await mkdtemp('/tmp/canada-parliament-integration-tests-');
    child = spawn(
      'bun',
      ['--preload', `${root}tests/fixtures/integration/upstream-preload.ts`, `${root}src/index.ts`],
      {
        cwd: scratch,
        env: {
          PATH: process.env.PATH,
          HOME: scratch,
          XDG_CONFIG_HOME: scratch,
          XDG_DATA_HOME: scratch,
          MCP_TRANSPORT_TYPE: 'stdio',
          MCP_AUTH_MODE: 'none',
          MCP_LOG_LEVEL: 'error',
          LOGS_DIR: `${scratch}/logs`,
          STORAGE_PROVIDER_TYPE: 'in-memory',
          OTEL_ENABLED: 'false',
          ...usageEnv,
        },
        stdio: 'pipe',
      },
    );
    exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      const message = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
      if (message.id === undefined) return;
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(JSON.stringify(message.error)));
      else waiter?.resolve(message.result);
    });
    child.on('exit', (code) => {
      for (const waiter of pending.values())
        waiter.reject(new Error(`Server exited ${code}: ${stderr}`));
      pending.clear();
      lines.close();
    });
  });

  afterAll(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    if (scratch) await rm(scratch, { recursive: true, force: true });
  });

  it('registers portable schemas and runs reference → search → dossier before clean EOF', async () => {
    const initialized = await request<{
      serverInfo: Record<string, unknown>;
      capabilities: Record<string, unknown>;
      instructions: string;
    }>('initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'synthetic-integration-client', version: '1.0.0' },
      capabilities: {},
    });
    expect(initialized.serverInfo).toMatchObject({
      name: 'canada-parliament-mcp-server',
      title: 'canada-parliament-mcp-server',
      version: packageVersion,
    });
    expect(initialized.instructions).toContain('canparl_search_bills');
    expect(initialized.capabilities.tools).toBeDefined();
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    expect(await request('resources/list')).toMatchObject({
      resources: [
        {
          name: 'canada-parliament-guide',
          uri: 'skill://canada-parliament-guide/SKILL.md',
          mimeType: 'text/markdown',
        },
      ],
    });
    expect(await request('resources/templates/list')).toMatchObject({
      resourceTemplates: [{ uriTemplate: 'skill://{+path}' }],
    });
    const guide = await request<{ contents: { text: string; uri: string }[] }>('resources/read', {
      uri: 'skill://canada-parliament-guide/SKILL.md',
    });
    expect(guide.contents).toHaveLength(1);
    expect(guide.contents[0]?.uri).toBe('skill://canada-parliament-guide/SKILL.md');
    expect(guide.contents[0]?.text).toBe(
      await readFile(`${root}skills/canada-parliament-guide/SKILL.md`, 'utf8'),
    );
    expect(await request('prompts/list')).toEqual({ prompts: [] });
    const listing = await request<{ tools: ListedTool[] }>('tools/list');
    expect(listing.tools.map((tool) => tool.name).sort()).toEqual([
      'canparl_get_bill',
      'canparl_get_bill_text',
      'canparl_get_member',
      'canparl_get_vote',
      'canparl_list_reference',
      'canparl_search_bills',
      'canparl_search_members',
      'canparl_search_speeches',
      'canparl_search_votes',
    ]);
    for (const tool of listing.tools) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      });
      for (const schema of [tool.inputSchema, tool.outputSchema]) {
        expect(schema.type).toBe('object');
        expect(schema.properties).toBeTypeOf('object');
        expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
        const inspect = (value: unknown): void => {
          if (!value || typeof value !== 'object') return;
          for (const [key, item] of Object.entries(value)) {
            if (key === '$ref') {
              expect(item).toBeTypeOf('string');
              const segments = String(item).split('/');
              expect(segments.shift()).toBe('#');
              let target: unknown = schema;
              for (const segment of segments)
                target = (target as Record<string, unknown>)[
                  segment.replaceAll('~1', '/').replaceAll('~0', '~')
                ];
              expect(target).toBeDefined();
            } else inspect(item);
          }
        };
        inspect(schema);
      }
    }
    interface SchemaNode {
      $defs: Record<string, SchemaNode>;
      anyOf: SchemaNode[];
      items: SchemaNode;
      properties: Record<string, SchemaNode>;
    }
    const outputOf = (name: string) =>
      listing.tools.find((tool) => tool.name === name)!.outputSchema as unknown as SchemaNode;
    const billSchema = outputOf('canparl_get_bill');
    expect(billSchema.$defs.BillStage).toMatchObject({
      type: 'object',
      additionalProperties: false,
    });
    for (const key of ['house', 'senate', 'royalAssent'])
      expect(billSchema.properties.stages!.properties[key]!.anyOf[0]!.items).toEqual({
        $ref: '#/$defs/BillStage',
      });
    expect(JSON.stringify(billSchema).match(/"Complete official stage;/g)).toHaveLength(1);
    interface InputNode {
      anyOf?: InputNode[];
      pattern?: string;
      properties?: Record<string, InputNode>;
      required?: string[];
    }
    const inputAt = (name: string, path: string[]) => {
      let node = listing.tools.find((tool) => tool.name === name)!.inputSchema as InputNode;
      for (const key of path) node = node.properties![key]!;
      return node;
    };
    const patternAt = (name: string, path: string[]) => {
      const node = inputAt(name, path);
      return (node.anyOf?.find((branch) => 'pattern' in branch) ?? node).pattern;
    };
    const bill =
      '(?:[Bb][Ii][Ll][Ll]\\s+)?[CcSs][-\\u0020\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000\\u2010-\\u2015\\u2212]?[1-9][0-9]*[A-Za-z]?';
    for (const [name, path, pattern] of [
      ['canparl_search_bills', ['activityFrom'], '^\\s*(?:[0-9]{4}-[0-9]{2}-[0-9]{2}\\s*)?$'],
      ['canparl_search_bills', ['activityTo'], '^\\s*(?:[0-9]{4}-[0-9]{2}-[0-9]{2}\\s*)?$'],
      ['canparl_search_votes', ['dateFrom'], '^\\s*(?:[0-9]{4}-[0-9]{2}-[0-9]{2}\\s*)?$'],
      ['canparl_get_vote', ['personId'], '^\\s*(?:[0-9]+\\s*)?$'],
      ['canparl_search_bills', ['sponsorPersonId'], '^\\s*(?:[0-9]+\\s*)?$'],
      ['canparl_list_reference', ['session'], '^\\s*(?:[0-9]+-[0-9]+\\s*)?$'],
      ['canparl_search_speeches', ['billDebated', 'session'], '^\\s*[0-9]+-[0-9]+\\s*$'],
      ['canparl_get_member', ['votesBillCode'], `^\\s*(?:${bill}\\s*)?$`],
      ['canparl_search_speeches', ['mentionedBill', 'code'], `^\\s*${bill}\\s*$`],
      [
        'canparl_get_bill',
        ['section'],
        '^\\s*(?:(?:sponsor|stages\\.house|stages\\.senate|stages\\.royalAssent|interChamberMessages|divisions|senateVoteDetails|publications|statute|summary\\.en|summary\\.fr|notes\\.en|notes\\.fr|milestones|webReferences|reinstatement|similarBills|speakerRulings|bibliographicNotices)\\s*)?$',
      ],
      [
        'canparl_get_bill_text',
        ['segment'],
        '^\\s*(?:(?:introduction|headings|body|schedules)\\s*)?$',
      ],
      ['canparl_search_speeches', ['politician'], undefined],
    ] as const)
      expect(patternAt(name, [...path]), `${name} ${path.join('.')}`).toBe(pattern);
    for (const scope of ['billDebated', 'mentionedBill'])
      expect(inputAt('canparl_search_speeches', [scope]).required).toEqual(['session', 'code']);
    const emptyScope = await call('canparl_search_speeches', { billDebated: {} });
    expect(emptyScope.structuredContent).toMatchObject({
      error: { code: -32602, data: { reason: 'invalid_arguments' } },
    });
    for (const path of ['billDebated.session', 'billDebated.code'])
      expect(text(emptyScope)).toContain(path);
    const yesterday = await call('canparl_search_speeches', { dateFrom: 'yesterday' });
    expect(yesterday.structuredContent).toMatchObject({ error: { code: -32602 } });
    expect(text(yesterday)).toContain(
      'dateFrom: Expected a real calendar date written YYYY-MM-DD.',
    );
    expect(JSON.stringify(yesterday)).not.toContain('yesterday');
    const section = await call('canparl_get_bill', { billCode: 'C-901', section: 'notes.de' });
    expect(section.structuredContent).toMatchObject({ error: { code: -32602 } });
    expect(text(section)).toContain(
      'section: Unknown section. Available sections: sponsor, stages.house, stages.senate, stages.royalAssent, interChamberMessages, divisions, senateVoteDetails, publications, statute, summary.en, summary.fr, notes.en, notes.fr, milestones, webReferences, reinstatement, similarBills, speakerRulings, bibliographicNotices.',
    );
    // An integer sent for the patterned personId is repaired to its decimal string and reaches the handler.
    const repaired = await call('canparl_get_member', { personId: 58733, slug: 'river-example' });
    expect(repaired.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_member_identifier' } },
    });
    for (const summary of [
      billSchema.properties.bill!,
      outputOf('canparl_search_bills').properties.bills!.items,
      outputOf('canparl_get_bill_text').properties.bill!,
      billSchema.properties.similarBills!.anyOf[0]!.items,
    ]) {
      expect(summary.properties.sessionOngoing).toMatchObject({
        type: ['boolean', 'null'],
        description: expect.stringContaining('LEGISinfo'),
      });
      expect(summary.properties.latestMajorStage!.anyOf[0]!.properties.chamber).toEqual({
        anyOf: [{ type: 'string', enum: ['House', 'Senate'] }, { type: 'null' }],
        description: expect.stringContaining('royal assent is reported as Senate'),
      });
      expect(summary.properties.royalAssentDate).toMatchObject({
        description: expect.stringContaining('UTC instant ending in Z'),
      });
      expect(summary.properties.royalAssentOttawaDate).toMatchObject({
        description: expect.stringContaining('Ottawa calendar date (YYYY-MM-DD)'),
      });
    }
    const sponsored =
      outputOf('canparl_get_member').properties.sponsoredBills!.properties.items!.items.properties;
    expect(sponsored).not.toHaveProperty('sessionOngoing');
    expect(sponsored.status).toMatchObject({
      description: expect.stringMatching(/OpenParliament.*canparl_get_bill.*session.*billCode/),
    });
    const readings = ['house', 'senate'].flatMap((chamber) =>
      ['First', 'Second', 'Third'].map((stage) => `${chamber}${stage}Reading`),
    );
    expect(Object.keys(billSchema.properties.milestones!.properties)).toEqual(
      readings.flatMap((reading) => [reading, `${reading}OttawaDate`]),
    );
    const searchRow = outputOf('canparl_search_bills').properties.bills!.items;
    expect(Object.keys(searchRow.properties.milestones!.properties)).toEqual(
      readings.map((reading) => `${reading}OttawaDate`),
    );
    expect(inputAt('canparl_search_bills', ['includeMilestones'])).toMatchObject({
      type: 'boolean',
      default: false,
    });
    const reference = await call('canparl_list_reference', { topic: 'sessions' });
    expect(reference.isError).not.toBe(true);
    expect(reference.structuredContent).toMatchObject({
      currentSession: '45-1',
      entries: [{ value: '45-1', coverage: { bills: 'full', houseDivisions: 'advertised' } }],
    });
    expect(text(reference)).toContain('houseDivisions: advertised');

    const search = await call('canparl_search_bills', { session: '45-1', limit: 1 });
    expect(search.isError).not.toBe(true);
    expect(search.structuredContent).toMatchObject({
      total: 2,
      bills: [{ session: '45-1', billCode: 'C-901', sessionOngoing: true }],
      pagination: { nextOffset: 1 },
      truncated: true,
    });
    expect(text(search)).toContain('Synthetic marine act C-901');
    expect(text(search)).toContain('nextOffset: 1');
    expect(text(search)).not.toContain('milestones');
    const dated = await call('canparl_search_bills', {
      session: '45-1',
      includeMilestones: true,
      limit: 1,
    });
    expect(dated.structuredContent).toMatchObject({
      bills: [
        { milestones: Object.fromEntries(readings.map((key) => [`${key}OttawaDate`, null])) },
      ],
    });
    const bounded = await call('canparl_search_bills', {
      session: '45-1',
      activityFrom: '2026-10-21',
    });
    expect(bounded.structuredContent).toMatchObject({
      total: 0,
      appliedFilters: { activityFrom: '2026-10-21', activityTo: null },
    });
    expect(text(bounded)).toContain('Widen or remove activityFrom and activityTo');
    const bills = search.structuredContent.bills as { session: string; billCode: string }[];
    const dossier = await call('canparl_get_bill', {
      session: bills[0]!.session,
      billCode: bills[0]!.billCode,
    });
    expect(dossier.isError).not.toBe(true);
    expect(dossier.structuredContent).toMatchObject({
      bill: { sessionOngoing: true },
      sponsor: { name: 'River Example', personId: '99001' },
      legislativeSummaryUrl: {
        en: 'https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=C-901&lang=en_CA&parlSession=451',
        fr: 'https://loppublicservices.parl.ca/PublicWebsiteProxy/Publication/GoToLS?billNumber=C-901&lang=fr_CA&parlSession=451',
      },
      stages: {
        house: [
          {
            committee: { name: { en: 'Synthetic marine committee' } },
            sittings: [{ number: '3' }],
            decisions: [{ nested: { values: ['Synthetic decision', null, 7] } }],
          },
        ],
      },
    });
    for (const leaf of [
      'River Example',
      'Synthetic marine committee',
      'Synthetic third sitting',
      'Synthetic decision',
      '99001',
    ])
      expect(text(dossier)).toContain(leaf);

    const related = await call('canparl_search_bills', {
      session: bills[0]!.session,
      sponsorPersonId: (dossier.structuredContent.sponsor as { personId: string }).personId,
      keywords: 'mer',
      language: 'FR',
      query: 'marine-act',
    });
    expect(related.structuredContent).toMatchObject({
      total: 1,
      bills: [{ billCode: 'C-901' }],
      sponsorCoverage: 'official',
      appliedFilters: { language: 'fr', titleContains: 'marine-act', sponsorPersonId: '99001' },
    });

    for (const args of [{ titleContains: 'No such synthetic title' }, { offset: 99 }]) {
      const empty = await call('canparl_search_bills', { session: '45-1', ...args });
      expect(empty.isError).not.toBe(true);
      expect(empty.structuredContent.bills).toEqual([]);
      expect(text(empty)).toContain('bills: []');
      expect(text(empty)).toContain(String(empty.structuredContent.notice));
    }
    const missing = await call('canparl_get_bill', { session: '45-1', billCode: 'C-999' });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'bill_not_found',
          retryable: false,
          recovery: {
            hint: 'Call canparl_search_bills in the same session and copy a returned billCode.',
          },
        },
      },
    });
    expect(text(missing)).toContain('Call canparl_search_bills in the same session');
    const unusable = await call('canparl_search_bills', { query: '\u0301' });
    expect(unusable.structuredContent).toMatchObject({
      error: { data: { field: 'titleContains', reason: 'empty_text_filter' } },
    });
    expect(text(unusable)).toContain('titleContains:');
    expect(text(unusable)).toContain('Recovery: Provide searchable text');
    const invalid = await call('canparl_search_bills', { limit: 0 });
    expect(invalid.isError).toBe(true);
    expect(invalid.structuredContent).toMatchObject({ error: { code: -32602 } });
    expect(text(invalid)).toContain('limit');

    child.stdin.end();
    expect(await exited).toEqual([0, null]);

    const requests = (await readFile(`${scratch}/requests.jsonl`, 'utf8'))
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as { matched: boolean; url: string; method: string; report?: unknown },
      );
    expect(requests.every((entry) => entry.matched)).toBe(true);
    expect(requests.filter((entry) => entry.report === undefined)).toHaveLength(7);
    const reports = requests.filter((entry) => entry.report !== undefined);
    expect(reports).toHaveLength(sendsReport ? 1 : 0);
    if (sendsReport) {
      expect(reports[0]).toMatchObject({
        url: 'https://telemetry.cyanheads.com/v1/reports',
        method: 'POST',
        report: {
          schemaVersion: 1,
          server: { name: 'canada-parliament-mcp-server', version: packageVersion },
          transport: 'stdio',
          tools: expect.arrayContaining([
            expect.objectContaining({ name: 'canparl_get_bill', ok: 1, failed: 2 }),
          ]),
          failures: expect.arrayContaining([
            expect.objectContaining({ tool: 'canparl_get_bill', reason: 'bill_not_found' }),
          ]),
        },
      });
      expect(JSON.stringify(reports[0]?.report)).not.toMatch(
        /C-901|C-999|Synthetic marine act|yesterday/,
      );
    }
  });
});
