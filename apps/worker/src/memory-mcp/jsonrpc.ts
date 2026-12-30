/**
 * p23-shared-agent-memory (ADR-0070): the small part of MCP that `remyral-worker memory-mcp` needs — JSON-RPC 2.0
 * messages over stdio, one per line (MCP basic/transports: stdio). Hand-written on purpose (no SDK dependency): the
 * server only answers `initialize`, `ping`, `tools/list` and `tools/call`, and ignores notifications.
 */

/** Protocol revisions this server speaks, newest first (MCP lifecycle: version negotiation). */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** A line longer than this is not read (an MCP request of this server is tiny). */
export const MAX_LINE_BYTES = 1024 * 1024;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

export type JsonRpcId = string | number;

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export interface ToolResult {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[];
  readonly isError?: boolean;
}

export interface ToolDefinition {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: Record<string, unknown>;
}

export interface McpHandlers {
  readonly serverName: string;
  readonly serverVersion: string;
  readonly instructions: string;
  readonly tools: readonly ToolDefinition[];
  /** Runs a tool; a tool failure is a result with `isError` (MCP: errors the model should see), never a throw. */
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** The client's name from `initialize` (used to guess the agent when none was configured). */
  onInitialize?(clientName: string | null): void;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isId(v: unknown): v is JsonRpcId {
  return typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

const err = (id: JsonRpcId | null, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

/** The version to answer `initialize` with: the client's when supported, else our newest. */
export function negotiateVersion(requested: unknown): string {
  return typeof requested === 'string' &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : SUPPORTED_PROTOCOL_VERSIONS[0];
}

/**
 * Handles one line from stdin. Returns the response to write, or null (a notification, a response, a blank line).
 * Never throws: everything unexpected becomes a JSON-RPC error.
 */
export async function handleLine(line: string, h: McpHandlers): Promise<JsonRpcResponse | null> {
  if (line.trim() === '') return null;
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return err(null, PARSE_ERROR, 'Parse error');
  }
  if (!isObject(msg) || msg.jsonrpc !== '2.0') {
    return err(isObject(msg) && isId(msg.id) ? msg.id : null, INVALID_REQUEST, 'Invalid request');
  }
  const hasId = Object.hasOwn(msg, 'id');
  // A response to something we never sent, or a notification: nothing to answer.
  if (typeof msg.method !== 'string') return null;
  if (!hasId) return null;
  if (!isId(msg.id)) return err(null, INVALID_REQUEST, 'Invalid request id');
  const id = msg.id;
  const params = msg.params === undefined ? {} : msg.params;
  if (!isObject(params)) return err(id, INVALID_PARAMS, 'params must be an object');
  try {
    switch (msg.method) {
      case 'initialize': {
        const client = isObject(params.clientInfo) ? params.clientInfo : {};
        h.onInitialize?.(typeof client.name === 'string' ? client.name.slice(0, 100) : null);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: negotiateVersion(params.protocolVersion),
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: h.serverName, version: h.serverVersion },
            instructions: h.instructions,
          },
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: h.tools } };
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string' || !h.tools.some((t) => t.name === name)) {
          return err(
            id,
            INVALID_PARAMS,
            `Unknown tool: ${typeof name === 'string' ? name.slice(0, 64) : '?'}`,
          );
        }
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!isObject(args)) return err(id, INVALID_PARAMS, 'arguments must be an object');
        return { jsonrpc: '2.0', id, result: await h.callTool(name, args) };
      }
      default:
        return err(id, METHOD_NOT_FOUND, `Method not found: ${msg.method.slice(0, 64)}`);
    }
  } catch {
    return err(id, INTERNAL_ERROR, 'Internal error');
  }
}

/** Splits a byte stream into lines; over-long lines are dropped (reported once each through `onDrop`). */
export class LineSplitter {
  #buf = '';
  #dropping = false;

  constructor(
    private readonly onLine: (line: string) => void,
    private readonly onDrop: () => void,
    private readonly max = MAX_LINE_BYTES,
  ) {}

  push(chunk: string): void {
    let data = chunk;
    for (;;) {
      const nl = data.indexOf('\n');
      if (nl === -1) {
        if (!this.#dropping) this.#buf += data;
        if (this.#buf.length > this.max) {
          this.#buf = '';
          this.#dropping = true;
          this.onDrop();
        }
        return;
      }
      const part = data.slice(0, nl);
      data = data.slice(nl + 1);
      if (this.#dropping) {
        this.#dropping = false;
        continue;
      }
      const line = (this.#buf + part).replace(/\r$/u, '');
      this.#buf = '';
      if (line.length > this.max) this.onDrop();
      else this.onLine(line);
    }
  }

  end(): void {
    if (!this.#dropping && this.#buf.trim() !== '') this.onLine(this.#buf);
    this.#buf = '';
  }
}

/** One message per line, no embedded newlines (JSON.stringify escapes them). */
export function encodeMessage(m: JsonRpcResponse): string {
  return `${JSON.stringify(m)}\n`;
}
