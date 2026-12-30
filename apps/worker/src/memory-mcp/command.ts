import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { WORKER_VERSION } from '../version.js';
import { type FetchFn, MemoryApi, MemoryApiError } from './api.js';
import {
  type Agent,
  agentFromClientName,
  loadToken,
  MEMORY_MCP_USAGE,
  MemoryMcpUsageError,
  parseMemoryMcpArgs,
  type TokenFileHost,
} from './config.js';
import { encodeMessage, handleLine, LineSplitter } from './jsonrpc.js';
import { createToolHandlers, TOOL_CONTEXT } from './tools.js';

/**
 * p23-shared-agent-memory (ADR-0070): `remyral-worker memory-mcp` — the Remyral memory as a stdio MCP server for
 * agents running on this computer. stdout carries MCP messages only; problems go to stderr (never the token).
 */

export const SERVER_NAME = 'remyral-memory';

export interface MemoryMcpIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface MemoryMcpHost {
  readonly env: (name: string) => string | undefined;
  readonly stdin: NodeJS.ReadableStream;
  readonly tokenFiles?: TokenFileHost;
  readonly fetch?: FetchFn;
  readonly gitRemote?: () => Promise<string | null>;
  readonly cwd?: string;
}

export const nodeTokenFiles: TokenFileHost = {
  readFile: (path) => readFile(path, 'utf8'),
  mode: async (path) => (process.platform === 'win32' ? null : (await stat(path)).mode & 0o777),
};

/** `git remote get-url origin` in `cwd` (no shell, short timeout, no inherited secrets needed). */
export function nodeGitRemote(cwd: string): () => Promise<string | null> {
  return () =>
    new Promise((resolve) => {
      execFile(
        'git',
        ['remote', 'get-url', 'origin'],
        { cwd, timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true },
        (error, stdout) => {
          resolve(error === null ? stdout.trim() || null : null);
        },
      );
    });
}

export async function memoryMcpCommand(
  argv: readonly string[],
  io: MemoryMcpIo,
  host: MemoryMcpHost,
): Promise<number> {
  let opts;
  let token: string;
  try {
    opts = parseMemoryMcpArgs(argv, host.env);
    if (opts.help) {
      io.stdout(MEMORY_MCP_USAGE);
      return 0;
    }
    token = await loadToken(opts, host.env, host.tokenFiles ?? nodeTokenFiles);
  } catch (e) {
    if (e instanceof MemoryMcpUsageError) {
      io.stderr(`remyral-worker memory-mcp: ${e.message}\n\n${MEMORY_MCP_USAGE}`);
      return 2;
    }
    throw e;
  }
  const api = new MemoryApi({
    baseUrl: opts.url,
    token,
    version: WORKER_VERSION,
    ...(host.fetch === undefined ? {} : { fetch: host.fetch }),
  });
  let guessed: Agent | null = null;
  const handlers = createToolHandlers(
    {
      api,
      agent: () => opts.agent ?? guessed ?? 'other',
      project: opts.project,
      gitRemote: host.gitRemote ?? nodeGitRemote(host.cwd ?? process.cwd()),
    },
    {
      name: SERVER_NAME,
      version: WORKER_VERSION,
      onInitialize: (client) => {
        guessed = agentFromClientName(client);
      },
    },
  );

  if (opts.printContext) {
    // For a session-start hook: the block on stdout, problems on stderr, exit 1 (the session still starts).
    const r = await handlers.callTool(TOOL_CONTEXT, {});
    const out = r.content.map((c) => c.text).join('\n');
    if (r.isError === true) {
      io.stderr(`remyral-worker memory-mcp: ${out}\n`);
      return 1;
    }
    io.stdout(`${out}\n`);
    return 0;
  }

  io.stderr(`remyral-worker memory-mcp ${WORKER_VERSION}: serving MCP on stdio for ${opts.url}\n`);
  const pending = new Set<Promise<void>>();
  const splitter = new LineSplitter(
    (line) => {
      const p = handleLine(line, handlers)
        .then((res) => {
          if (res !== null) io.stdout(encodeMessage(res));
        })
        .catch(() => undefined)
        .finally(() => pending.delete(p));
      pending.add(p);
    },
    () => {
      io.stderr('remyral-worker memory-mcp: dropped an over-long message\n');
    },
  );
  await new Promise<void>((resolve) => {
    host.stdin.setEncoding('utf8');
    host.stdin.on('data', (chunk: string | Buffer) => {
      splitter.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });
    host.stdin.on('end', () => {
      splitter.end();
      resolve();
    });
    host.stdin.on('error', () => {
      resolve();
    });
  });
  await Promise.allSettled([...pending]);
  return 0;
}

export { MemoryApiError };
