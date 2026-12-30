import { parseArgs } from 'node:util';

/**
 * p23-shared-agent-memory (ADR-0070): settings of `remyral-worker memory-mcp`. Nothing comes from the worker's own
 * config or data directory: the server talks to the console with the PERSON's API token, never with this machine's
 * identity.
 */

export const AGENTS = ['claude-code', 'codex', 'gemini-cli', 'opencode', 'pi', 'other'] as const;
export type Agent = (typeof AGENTS)[number];

export const MEMORY_MCP_USAGE = `Usage:
  remyral-worker memory-mcp [--url <console>] [--token-file <path>] [--agent <agent>] [--project <id>]
  remyral-worker memory-mcp --print-context [same options]

  A stdio MCP server that gives an agent running on this computer (Claude Code, Codex CLI, Gemini CLI, …)
  your Remyral memory: the project's rules, decisions, facts and lessons (memory_context), search
  (memory_search) and proposing what it learned as a memory suggestion (memory_propose). It uses YOUR
  API token (Settings → API tokens; scopes read, and memory:propose to propose, memory:personal for your
  personal rules) — never this machine's worker identity. Start it from your agent's MCP settings; it
  speaks MCP on stdin/stdout and writes problems to stderr. The token is never printed or logged.

  --url <console>       Console address, e.g. https://remyral.example.com (env REMYRAL_URL).
                        https only (http only for localhost).
  --token-file <path>   File holding the token, readable only by you (chmod 600) (env REMYRAL_TOKEN_FILE).
                        Or the token itself in the environment variable REMYRAL_TOKEN.
  --agent <agent>       Which agent runs this server: ${AGENTS.join(', ')}
                        (env REMYRAL_AGENT; default: guessed from the MCP client's name, else other).
                        Codex / Claude Code also get their Remyral runtime-specific lessons.
  --project <id>        Remyral project (env REMYRAL_PROJECT). Default: the project whose repository is
                        the git remote "origin" of the working directory.
  --print-context       Print the memory block once to stdout and exit (for a session-start hook).
`;

export class MemoryMcpUsageError extends Error {
  override name = 'MemoryMcpUsageError';
}

export interface MemoryMcpOptions {
  readonly url: string;
  readonly tokenFile: string | null;
  readonly agent: Agent | null;
  readonly project: string | null;
  readonly printContext: boolean;
  readonly help: boolean;
}

const PROJECT = /^[A-Za-z0-9_.:-]{1,128}$/u;

export function isAgent(v: unknown): v is Agent {
  return typeof v === 'string' && (AGENTS as readonly string[]).includes(v);
}

/** The agent an MCP client's name suggests (`claude-code`, `codex-mcp-client`, `gemini-cli-mcp-client`, …). */
export function agentFromClientName(name: string | null): Agent | null {
  if (name === null) return null;
  const n = name.toLowerCase();
  if (n.includes('claude')) return 'claude-code';
  if (n.includes('codex')) return 'codex';
  if (n.includes('gemini')) return 'gemini-cli';
  if (n.includes('opencode')) return 'opencode';
  return null;
}

/** The console origin: https, or http on a loopback host only; no path, query or credentials. */
export function checkConsoleUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new MemoryMcpUsageError('--url / REMYRAL_URL is not a URL (e.g. https://remyral.example.com).');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
    throw new MemoryMcpUsageError('--url must be https:// (http:// only for localhost).');
  }
  if (u.username !== '' || u.password !== '') {
    throw new MemoryMcpUsageError('--url must not contain a user name or password; use the token file.');
  }
  if (u.search !== '' || u.hash !== '') throw new MemoryMcpUsageError('--url must not have a query.');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/u, '')}`;
}

export function parseMemoryMcpArgs(
  argv: readonly string[],
  env: (name: string) => string | undefined,
): MemoryMcpOptions {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      allowPositionals: false,
      strict: true,
      options: {
        url: { type: 'string' },
        'token-file': { type: 'string' },
        agent: { type: 'string' },
        project: { type: 'string' },
        'print-context': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (e) {
    throw new MemoryMcpUsageError(e instanceof Error ? e.message : String(e));
  }
  if (values.help) {
    return { url: '', tokenFile: null, agent: null, project: null, printContext: false, help: true };
  }
  const url = values.url ?? env('REMYRAL_URL');
  if (url === undefined || url.trim() === '') {
    throw new MemoryMcpUsageError('Set the console address with --url or REMYRAL_URL.');
  }
  const agent = values.agent ?? env('REMYRAL_AGENT');
  if (agent !== undefined && !isAgent(agent)) {
    throw new MemoryMcpUsageError(`--agent must be one of: ${AGENTS.join(', ')}.`);
  }
  const project = values.project ?? env('REMYRAL_PROJECT');
  if (project !== undefined && project !== '' && !PROJECT.test(project)) {
    throw new MemoryMcpUsageError('--project is not a Remyral project id.');
  }
  const tokenFile = values['token-file'] ?? env('REMYRAL_TOKEN_FILE');
  return {
    url: checkConsoleUrl(url),
    tokenFile: tokenFile === undefined || tokenFile === '' ? null : tokenFile,
    agent: agent ?? null,
    project: project === undefined || project === '' ? null : project,
    printContext: values['print-context'],
    help: false,
  };
}

/** A personal API token's shape (`ryl_pat_` + 46 base62). Service-account tokens (`ryl_sat_`) are refused. */
const PERSONAL_TOKEN = /^ryl_pat_[0-9A-Za-z]{46}$/u;

export interface TokenFileHost {
  readFile(path: string): Promise<string>;
  /** POSIX mode bits of the file, or null where they mean nothing (Windows). */
  mode(path: string): Promise<number | null>;
}

/**
 * The token from `--token-file` (only when no one but the owner can read it) or REMYRAL_TOKEN. Errors never contain
 * the token or the file's content.
 */
export async function loadToken(
  opts: Pick<MemoryMcpOptions, 'tokenFile'>,
  env: (name: string) => string | undefined,
  host: TokenFileHost,
): Promise<string> {
  let token: string;
  if (opts.tokenFile !== null) {
    const mode = await host.mode(opts.tokenFile).catch(() => {
      throw new MemoryMcpUsageError('The token file cannot be read.');
    });
    if (mode !== null && (mode & 0o077) !== 0) {
      throw new MemoryMcpUsageError(
        'The token file can be read by other users; run  chmod 600 <file>  and start again.',
      );
    }
    token = (
      await host.readFile(opts.tokenFile).catch(() => {
        throw new MemoryMcpUsageError('The token file cannot be read.');
      })
    ).trim();
  } else {
    token = (env('REMYRAL_TOKEN') ?? '').trim();
    if (token === '') {
      throw new MemoryMcpUsageError('No API token: set --token-file (chmod 600) or REMYRAL_TOKEN.');
    }
  }
  if (!PERSONAL_TOKEN.test(token)) {
    throw new MemoryMcpUsageError(
      'That is not a personal Remyral API token (it starts with ryl_pat_; Settings → API tokens).',
    );
  }
  return token;
}
