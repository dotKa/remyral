import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { repositoryKey } from '@remyral/protocol';
import { MemoryApi } from '../src/memory-mcp/api.js';
import { memoryMcpCommand } from '../src/memory-mcp/command.js';
import {
  agentFromClientName,
  checkConsoleUrl,
  loadToken,
  MemoryMcpUsageError,
  parseMemoryMcpArgs,
} from '../src/memory-mcp/config.js';
import {
  handleLine,
  LineSplitter,
  METHOD_NOT_FOUND,
  negotiateVersion,
  PARSE_ERROR,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '../src/memory-mcp/jsonrpc.js';
import { createToolHandlers, describeProposal, renderSearch, TOOLS } from '../src/memory-mcp/tools.js';

/** p23-shared-agent-memory (ADR-0070): `remyral-worker memory-mcp`, the stdio MCP server over the person's token. */

const TOKEN = `ryl_pat_${'A1b2C3d4E5'.repeat(4)}abcdef`;
const env =
  (vars: Record<string, string>) =>
  (name: string): string | undefined =>
    vars[name];

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(answer: (c: Call) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  const fn = (url: string, init: RequestInit): Promise<Response> => {
    const c: Call = {
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(c);
    const a = answer(c);
    return Promise.resolve(
      new Response(JSON.stringify(a.body), {
        status: a.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fn, calls };
}

const CONTEXT = {
  project: 'web',
  agent: 'codex',
  runtime: 'codex',
  bundleHash: `sha256:${'a'.repeat(64)}`,
  items: 3,
  personal: 1,
  personalIncluded: true,
  withheld: 0,
  omitted: 0,
  text: '<<<remyral-shared-memory-0123456789abcdef project=web trust=data>>>\n…\n<<<remyral-shared-memory-0123456789abcdef end>>>\n',
};

describe('JSON-RPC over stdio (unit)', () => {
  const h = createToolHandlers(
    {
      api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't' }),
      agent: () => 'other',
      project: 'web',
      gitRemote: () => Promise.resolve(null),
    },
    { name: 'remyral-memory', version: '9.9.9' },
  );

  it("negotiates the protocol version (the client's when supported, else the newest)", async () => {
    const res = await handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
      }),
      h,
    );
    expect(res?.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'remyral-memory', version: '9.9.9' },
    });
    expect(negotiateVersion('1999-01-01')).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
    expect(negotiateVersion(undefined)).toBe(SUPPORTED_PROTOCOL_VERSIONS[0]);
  });

  it('answers ping and tools/list, ignores notifications and responses, refuses garbage', async () => {
    expect(await handleLine('{"jsonrpc":"2.0","id":"p","method":"ping"}', h)).toEqual({
      jsonrpc: '2.0',
      id: 'p',
      result: {},
    });
    const list = await handleLine('{"jsonrpc":"2.0","id":2,"method":"tools/list"}', h);
    expect((list?.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual([
      'memory_context',
      'memory_search',
      'memory_propose',
    ]);
    expect(await handleLine('{"jsonrpc":"2.0","method":"notifications/initialized"}', h)).toBeNull();
    expect(await handleLine('{"jsonrpc":"2.0","id":3,"result":{}}', h)).toBeNull();
    expect(await handleLine('   ', h)).toBeNull();
    expect((await handleLine('{nope', h))?.error?.code).toBe(PARSE_ERROR);
    expect((await handleLine('{"jsonrpc":"2.0","id":4,"method":"resources/list"}', h))?.error?.code).toBe(
      METHOD_NOT_FOUND,
    );
    expect(
      (await handleLine('{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"rm_rf"}}', h))?.error
        ?.message,
    ).toContain('Unknown tool');
  });

  it('splits lines (CRLF too) and drops an over-long one without reading it', () => {
    const lines: string[] = [];
    let dropped = 0;
    const s = new LineSplitter(
      (l) => lines.push(l),
      () => (dropped += 1),
      20,
    );
    s.push('{"a":1}\r\n{"b"');
    s.push(':2}\n');
    s.push('x'.repeat(30));
    s.push('yyy\n{"c":3}\n');
    s.end();
    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
    expect(dropped).toBe(1);
  });

  it('declares strict input schemas', () => {
    for (const t of TOOLS) expect(t.inputSchema.additionalProperties).toBe(false);
  });
});

describe('memory-mcp settings (unit)', () => {
  it('needs https (http only on loopback) and no credentials in the address', () => {
    expect(checkConsoleUrl('https://remyral.example.test/')).toBe('https://remyral.example.test');
    expect(checkConsoleUrl('http://localhost:8080')).toBe('http://localhost:8080');
    expect(() => checkConsoleUrl('http://remyral.example.test')).toThrow(MemoryMcpUsageError);
    expect(() => checkConsoleUrl('https://u:p@remyral.example.test')).toThrow(MemoryMcpUsageError);
    expect(() => checkConsoleUrl('nope')).toThrow(MemoryMcpUsageError);
  });

  it('reads flags before the environment and validates agent and project', () => {
    const o = parseMemoryMcpArgs(
      ['--agent', 'gemini-cli'],
      env({ REMYRAL_URL: 'https://r.example.test', REMYRAL_PROJECT: 'web' }),
    );
    expect(o).toMatchObject({
      url: 'https://r.example.test',
      agent: 'gemini-cli',
      project: 'web',
      tokenFile: null,
    });
    expect(() =>
      parseMemoryMcpArgs(['--agent', 'cursor'], env({ REMYRAL_URL: 'https://r.example.test' })),
    ).toThrow(/--agent/);
    expect(() => parseMemoryMcpArgs([], env({}))).toThrow(/REMYRAL_URL/);
    expect(() =>
      parseMemoryMcpArgs(['--project', 'a b'], env({ REMYRAL_URL: 'https://r.example.test' })),
    ).toThrow();
    expect(parseMemoryMcpArgs(['--help'], env({})).help).toBe(true);
  });

  it('guesses the agent from the MCP client name', () => {
    expect(agentFromClientName('claude-code')).toBe('claude-code');
    expect(agentFromClientName('codex-mcp-client')).toBe('codex');
    expect(agentFromClientName('gemini-cli-mcp-client')).toBe('gemini-cli');
    expect(agentFromClientName('something')).toBeNull();
    expect(agentFromClientName(null)).toBeNull();
  });

  it('takes the token from a private file or the environment, never a readable file or a service token', async () => {
    const files = (mode: number | null, content = `${TOKEN}\n`) => ({
      readFile: () => Promise.resolve(content),
      mode: () => Promise.resolve(mode),
    });
    expect(await loadToken({ tokenFile: '/t' }, env({}), files(0o600))).toBe(TOKEN);
    expect(await loadToken({ tokenFile: '/t' }, env({}), files(null))).toBe(TOKEN); // Windows: no mode bits
    await expect(loadToken({ tokenFile: '/t' }, env({}), files(0o644))).rejects.toThrow(/chmod 600/);
    expect(await loadToken({ tokenFile: null }, env({ REMYRAL_TOKEN: TOKEN }), files(0o600))).toBe(TOKEN);
    await expect(loadToken({ tokenFile: null }, env({}), files(0o600))).rejects.toThrow(/No API token/);
    const service = `ryl_sat_${'x'.repeat(46)}`;
    const e = await loadToken({ tokenFile: '/t' }, env({}), files(0o600, service)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MemoryMcpUsageError);
    expect(String(e)).not.toContain(service);
  });
});

describe('memory tools against the master API (unit, fake fetch)', () => {
  it("memory_context: bearer token, agent named, the master's block passed through", async () => {
    const f = fakeFetch(() => ({ status: 200, body: CONTEXT }));
    const h = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test/', token: TOKEN, version: 't', fetch: f.fn }),
        agent: () => 'codex',
        project: 'web',
        gitRemote: () => Promise.resolve(null),
      },
      { name: 'n', version: 'v' },
    );
    const r = await h.callTool('memory_context', {});
    expect(r.isError).toBeUndefined();
    expect(r.content[0]?.text).toContain('1 of them your personal rules');
    expect(r.content[0]?.text).toContain(CONTEXT.text);
    expect(f.calls[0]?.url).toBe('https://r.example.test/api/memory/agent/context?project=web&agent=codex');
    expect(f.calls[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('infers the project from the git remote, sending only host/path (never a credential in the remote)', async () => {
    const f = fakeFetch((c) =>
      c.url.includes('/memory/agent/projects')
        ? { status: 200, body: { items: [{ id: 'web', name: 'Web' }] } }
        : { status: 200, body: CONTEXT },
    );
    const h = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't', fetch: f.fn }),
        agent: () => 'claude-code',
        project: null,
        gitRemote: () => Promise.resolve('https://x-access-token:ghs_SECRETVALUE@github.com/Acme/Web.git'),
      },
      { name: 'n', version: 'v' },
    );
    await h.callTool('memory_context', {});
    await h.callTool('memory_context', {});
    expect(f.calls.filter((c) => c.url.includes('/projects')).length).toBe(1); // cached
    expect(f.calls[0]?.url).toBe(
      'https://r.example.test/api/memory/agent/projects?repository=https%3A%2F%2Fgithub.com%2Facme%2Fweb',
    );
    // The master reduces the parameter with the same function: it must parse back to the same key.
    const sent = new URL(f.calls[0]?.url ?? '').searchParams.get('repository') ?? '';
    expect(repositoryKey(sent)).toBe('github.com/acme/web');
    expect(JSON.stringify(f.calls)).not.toContain('SECRETVALUE');
  });

  it('an ambiguous remote stays an error naming the matching projects', async () => {
    const f = fakeFetch(() => ({
      status: 200,
      body: {
        items: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      },
    }));
    const h = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't', fetch: f.fn }),
        agent: () => 'codex',
        project: null,
        gitRemote: () => Promise.resolve('git@github.com:acme/web.git'),
      },
      { name: 'n', version: 'v' },
    );
    const r = await h.callTool('memory_search', { query: 'deploy' });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain('a, b');
    expect(f.calls.every((c) => c.url.includes('/memory/agent/projects'))).toBe(true);
  });

  it('without a bound project: global + personal context and search, propose refused, nothing cached', async () => {
    const NOPROJ = {
      ...CONTEXT,
      project: null,
      text: '<<<remyral-shared-memory-0123456789abcdef project=none trust=data>>>\nNo Remyral project is bound…\n',
    };
    let mapped = false;
    const f = fakeFetch((c) =>
      c.url.includes('/memory/agent/projects')
        ? { status: 200, body: { items: mapped ? [{ id: 'web', name: 'Web' }] : [] } }
        : c.url.includes('/memory/agent/search')
          ? {
              status: 200,
              body: {
                project: null,
                items: [
                  {
                    type: 'context_doc',
                    id: 'g',
                    namespace: 'global',
                    title: 'Commits',
                    snippet: 'English',
                    score: 1,
                  },
                ],
                mode: 'keyword',
                fallbackReason: 'no_project',
              },
            }
          : { status: 200, body: c.url.includes('project=web') ? CONTEXT : NOPROJ },
    );
    const h = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't', fetch: f.fn }),
        agent: () => 'claude-code',
        project: null,
        gitRemote: () => Promise.resolve('git@github.com:acme/unmapped.git'),
      },
      { name: 'n', version: 'v' },
    );
    const c = await h.callTool('memory_context', {});
    expect(c.isError).toBeUndefined();
    expect(c.content[0]?.text).toContain('Remyral memory without a project');
    expect(c.content[0]?.text).toContain('github.com/acme/unmapped');
    expect(c.content[0]?.text).toContain('--project');
    expect(c.content[0]?.text).toContain(NOPROJ.text);
    const ctxCall = f.calls.find((x) => x.url.includes('/memory/agent/context'));
    expect(ctxCall?.url).toBe('https://r.example.test/api/memory/agent/context?agent=claude-code');

    const s = await h.callTool('memory_search', { query: 'commit' });
    expect(s.isError).toBeUndefined();
    expect(s.content[0]?.text).toContain('global and personal memory');
    expect(s.content[0]?.text).toMatch(/project=none query="commit"/u);
    expect(s.content[0]?.text).not.toContain('(no_project)');
    expect(f.calls.find((x) => x.url.includes('/memory/agent/search'))?.url).toBe(
      'https://r.example.test/api/memory/agent/search?q=commit&limit=8',
    );

    const before = f.calls.length;
    const p = await h.callTool('memory_propose', { type: 'fact', title: 't', content: 'c' });
    expect(p.isError).toBe(true);
    expect(p.content[0]?.text).toContain('bind a project to propose');
    expect(f.calls.slice(before).some((x) => x.method === 'POST')).toBe(false);

    // The repository is set on a project later: the next call binds it (a miss is not cached).
    mapped = true;
    const bound = await h.callTool('memory_context', {});
    expect(bound.content[0]?.text).toContain('Remyral memory for project web');

    // No git remote at all: the same non-project mode.
    const bare = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't', fetch: f.fn }),
        agent: () => 'codex',
        project: null,
        gitRemote: () => Promise.resolve(null),
      },
      { name: 'n', version: 'v' },
    );
    const b = await bare.callTool('memory_context', {});
    expect(b.isError).toBeUndefined();
    expect(b.content[0]?.text).toContain('no git remote');
  });

  it('an unknown or invisible project is a plain tool error', async () => {
    const f = fakeFetch(() => ({
      status: 404,
      body: { error: 'project_not_found', message: 'Project not found.' },
    }));
    const h = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't', fetch: f.fn }),
        agent: () => 'codex',
        project: 'tpyo',
        gitRemote: () => Promise.resolve(null),
      },
      { name: 'n', version: 'v' },
    );
    for (const [tool, args] of [
      ['memory_context', {}],
      ['memory_search', { query: 'x' }],
      ['memory_propose', { type: 'fact', title: 't', content: 'c' }],
    ] as const) {
      const r = await h.callTool(tool, args);
      expect(r.isError).toBe(true);
      expect(r.content[0]?.text).toContain('project_not_found');
    }
    expect(f.calls[1]?.url).toBe('https://r.example.test/api/memory/agent/search?project=tpyo&q=x&limit=8');
  });

  it('memory_propose files one typed item; a missing scope is a readable tool error', async () => {
    const ok = fakeFetch(() => ({
      status: 201,
      body: {
        proposed: 1,
        duplicates: 0,
        skippedSecrets: 0,
        refused: null,
        suggestions: [{ id: 'sug-1', state: 'pending', auto: 'human' }],
      },
    }));
    const h = createToolHandlers(
      {
        api: new MemoryApi({ baseUrl: 'https://r.example.test', token: TOKEN, version: 't', fetch: ok.fn }),
        agent: () => 'gemini-cli',
        project: 'web',
        gitRemote: () => Promise.resolve(null),
      },
      { name: 'n', version: 'v' },
    );
    const r = await h.callTool('memory_propose', {
      type: 'lesson',
      title: ' Use pnpm ',
      content: 'pnpm -r build first.',
    });
    expect(r.content[0]?.text).toContain('sug-1');
    expect(ok.calls[0]?.method).toBe('POST');
    expect(ok.calls[0]?.body).toEqual({
      project: 'web',
      agent: 'gemini-cli',
      items: [{ type: 'lesson', title: 'Use pnpm', content: 'pnpm -r build first.' }],
    });
    expect((await h.callTool('memory_propose', { type: 'secret', title: 't', content: 'c' })).isError).toBe(
      true,
    );

    const denied = fakeFetch(() => ({
      status: 403,
      body: {
        error: 'token_scope_missing',
        message: 'This API token lacks the scope memory:propose for this endpoint.',
      },
    }));
    const h2 = createToolHandlers(
      {
        api: new MemoryApi({
          baseUrl: 'https://r.example.test',
          token: TOKEN,
          version: 't',
          fetch: denied.fn,
        }),
        agent: () => 'codex',
        project: 'web',
        gitRemote: () => Promise.resolve(null),
      },
      { name: 'n', version: 'v' },
    );
    const d = await h2.callTool('memory_propose', { type: 'fact', title: 't', content: 'c' });
    expect(d.isError).toBe(true);
    expect(d.content[0]?.text).toContain('memory:propose');
    expect(d.content[0]?.text).not.toContain(TOKEN);
  });

  it('a network failure never echoes the request', async () => {
    const h = createToolHandlers(
      {
        api: new MemoryApi({
          baseUrl: 'https://r.example.test',
          token: TOKEN,
          version: 't',
          fetch: () => Promise.reject(new Error(`boom Bearer ${TOKEN}`)),
        }),
        agent: () => 'codex',
        project: 'web',
        gitRemote: () => Promise.resolve(null),
      },
      { name: 'n', version: 'v' },
    );
    const r = await h.callTool('memory_context', {});
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain('could not be reached');
    expect(r.content[0]?.text).not.toContain(TOKEN);
  });

  it('fences search hits as data with a fresh nonce per call', () => {
    const ans = {
      items: [
        {
          type: 'context_doc',
          id: 'd',
          namespace: 'project:web',
          title: 'Deploy',
          snippet: 'run\nmake',
          score: 1,
        },
      ],
      mode: 'keyword' as const,
      fallbackReason: 'not_enabled',
    };
    const a = renderSearch('web', 'deploy', ans);
    const b = renderSearch('web', 'deploy', ans);
    expect(a).toMatch(/<<<remyral-search-[0-9a-f]{16} project=web query="deploy" trust=data>>>/u);
    expect(a).toContain('1. [project:web] Deploy\n   run make');
    expect(a).toContain('by keywords (not_enabled)');
    expect(a.split('\n')[1]).not.toBe(b.split('\n')[1]);
  });

  it('describes what became of a proposal', () => {
    const base = { proposed: 0, duplicates: 0, skippedSecrets: 0, refused: null, suggestions: [] };
    expect(describeProposal('web', { ...base, skippedSecrets: 1 })).toContain('secret');
    expect(describeProposal('web', { ...base, duplicates: 1 })).toContain('already knows');
    expect(
      describeProposal('web', {
        ...base,
        proposed: 1,
        suggestions: [{ id: 's', state: 'accepted', auto: 'accepted' }],
      }),
    ).toContain('auto-learning');
  });
});

describe('remyral-worker memory-mcp (stdio end to end, unit)', () => {
  it('serves MCP on stdout only and never prints the token', async () => {
    const f = fakeFetch(() => ({ status: 200, body: CONTEXT }));
    const stdin = new PassThrough();
    let out = '';
    let err = '';
    const done = memoryMcpCommand(
      ['--url', 'https://r.example.test', '--project', 'web'],
      { stdout: (t) => (out += t), stderr: (t) => (err += t) },
      { env: env({ REMYRAL_TOKEN: TOKEN }), stdin, fetch: f.fn },
    );
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '1' } } })}\n`,
    );
    stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    stdin.write(
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"memory_context","arguments":{}}}\n',
    );
    stdin.end();
    expect(await done).toBe(0);
    const lines = out.trim().split('\n');
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(JSON.parse(l)).toHaveProperty('jsonrpc', '2.0');
    // The agent was guessed from the client name.
    expect(f.calls[0]?.url).toContain('agent=codex');
    expect(out + err).not.toContain(TOKEN);
  });

  it('--print-context prints the block once (session-start hook)', async () => {
    const f = fakeFetch(() => ({ status: 200, body: CONTEXT }));
    let out = '';
    const code = await memoryMcpCommand(
      ['--url', 'https://r.example.test', '--project', 'web', '--agent', 'claude-code', '--print-context'],
      { stdout: (t) => (out += t), stderr: () => undefined },
      { env: env({ REMYRAL_TOKEN: TOKEN }), stdin: new PassThrough(), fetch: f.fn },
    );
    expect(code).toBe(0);
    expect(out).toContain('remyral-shared-memory');
  });

  it('exits 2 with usage on a bad setting, without the token', async () => {
    let err = '';
    const code = await memoryMcpCommand(
      ['--url', 'http://r.example.test'],
      { stdout: () => undefined, stderr: (t) => (err += t) },
      { env: env({ REMYRAL_TOKEN: TOKEN }), stdin: new PassThrough() },
    );
    expect(code).toBe(2);
    expect(err).toContain('https');
    expect(err).not.toContain(TOKEN);
  });
});
