/**
 * p23-shared-agent-memory (ADR-0070): the master API calls of `remyral-worker memory-mcp`, authenticated with the
 * person's API token (`Authorization: Bearer ryl_pat_…`). The worker's own machine identity is never used. The token
 * is only ever placed in that header: it is not logged, not echoed in errors and not passed to any child process.
 */

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export const REQUEST_TIMEOUT_MS = 20_000;
/** Answers larger than this are refused (a context block is at most a few hundred KiB). */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export class MemoryApiError extends Error {
  override name = 'MemoryApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ContextAnswer {
  /** null: no project bound — platform policy, global and personal items only (control plane 0.12.1+). */
  readonly project: string | null;
  readonly agent: string;
  readonly runtime: string | null;
  readonly bundleHash: string;
  readonly items: number;
  readonly personal: number;
  readonly personalIncluded: boolean;
  readonly withheld: number;
  readonly omitted: number;
  readonly text: string;
}

export interface SearchHit {
  readonly type: string;
  readonly id: string;
  readonly namespace: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
}

export interface SearchAnswer {
  /** The project searched; null: the caller's global and personal records only. */
  readonly project?: string | null;
  readonly items: readonly SearchHit[];
  readonly mode: 'semantic' | 'keyword';
  readonly fallbackReason: string | null;
}

export interface ProposalAnswer {
  readonly proposed: number;
  readonly duplicates: number;
  readonly skippedSecrets: number;
  readonly refused: string | null;
  readonly suggestions: readonly {
    readonly id: string;
    readonly state: string;
    readonly auto: string | null;
  }[];
}

export interface ProposalItem {
  readonly type: 'lesson' | 'fact' | 'rule' | 'decision';
  readonly title: string;
  readonly content: string;
}

/** Strips control characters and caps a server-provided message before it reaches the model or the terminal. */
function clean(s: string, max = 300): string {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point.
  return s.replace(/[\u0000-\u001f\u007f]+/gu, ' ').slice(0, max);
}

export class MemoryApi {
  readonly #base: string;
  readonly #token: string;
  readonly #fetch: FetchFn;
  readonly #timeoutMs: number;
  readonly #userAgent: string;

  constructor(opts: {
    readonly baseUrl: string;
    readonly token: string;
    readonly version: string;
    readonly fetch?: FetchFn;
    readonly timeoutMs?: number;
  }) {
    this.#base = `${opts.baseUrl.replace(/\/+$/u, '')}/api`;
    this.#token = opts.token;
    this.#fetch = opts.fetch ?? ((url, init) => fetch(url, init));
    this.#timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.#userAgent = `remyral-memory-mcp/${opts.version}`;
  }

  async #call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      ctrl.abort();
    }, this.#timeoutMs);
    timer.unref();
    let res: Response;
    try {
      res = await this.#fetch(`${this.#base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#token}`,
          accept: 'application/json',
          'user-agent': this.#userAgent,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: ctrl.signal,
      });
    } catch (e) {
      // Never the request (it carries the token): only what kind of failure it was.
      const kind = e instanceof Error && e.name === 'AbortError' ? 'timed out' : 'could not be reached';
      throw new MemoryApiError(0, 'unreachable', `Remyral ${kind}.`);
    } finally {
      clearTimeout(timer);
    }
    const len = Number(res.headers.get('content-length') ?? '0');
    if (len > MAX_RESPONSE_BYTES)
      throw new MemoryApiError(res.status, 'too_large', 'Remyral answered too much.');
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      throw new MemoryApiError(res.status, 'too_large', 'Remyral answered too much.');
    }
    let json: unknown;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) {
      const o = typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
      const code = typeof o.error === 'string' ? clean(o.error, 64) : `http_${String(res.status)}`;
      const message = typeof o.message === 'string' ? clean(o.message) : `HTTP ${String(res.status)}`;
      throw new MemoryApiError(res.status, code, message);
    }
    if (json === null || typeof json !== 'object') {
      throw new MemoryApiError(res.status, 'bad_answer', 'Remyral answered something unexpected.');
    }
    return json as T;
  }

  projectsFor(repository: string): Promise<{ items: { id: string; name: string }[] }> {
    return this.#call('GET', `/memory/agent/projects?repository=${encodeURIComponent(repository)}`);
  }

  /** `project` null: the caller's non-project memory (amendment 2026-12-31, control plane 0.12.1+). */
  context(project: string | null, agent: string): Promise<ContextAnswer> {
    const q = new URLSearchParams({ ...(project === null ? {} : { project }), agent });
    return this.#call('GET', `/memory/agent/context?${q.toString()}`);
  }

  /** `project` null: global and personal records only (keywords). Control plane 0.12.1+. */
  search(project: string | null, query: string, limit: number): Promise<SearchAnswer> {
    const q = new URLSearchParams({
      ...(project === null ? {} : { project }),
      q: query,
      limit: String(limit),
    });
    return this.#call('GET', `/memory/agent/search?${q.toString()}`);
  }

  propose(project: string, agent: string, items: readonly ProposalItem[]): Promise<ProposalAnswer> {
    return this.#call('POST', '/memory/agent/proposals', { project, agent, items });
  }
}
