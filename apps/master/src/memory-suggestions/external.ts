import { RuntimeKind } from '@remyral/protocol';

/**
 * p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070): proposals of agents that run OUTSIDE
 * Remyral (a person's local Claude Code, Codex CLI, Gemini CLI …, through `remyral-worker memory-mcp`). Pure helpers;
 * the service files them as `external` memory suggestions.
 */

/** The agents an external proposal may name (`other` for anything else). Mirrors migration 0226. */
export const EXTERNAL_AGENTS = ['claude-code', 'codex', 'gemini-cli', 'opencode', 'pi', 'other'] as const;
export type ExternalAgent = (typeof EXTERNAL_AGENTS)[number];

export function isExternalAgent(v: unknown): v is ExternalAgent {
  return typeof v === 'string' && (EXTERNAL_AGENTS as readonly string[]).includes(v);
}

/** Record types an external agent may propose (rules and decisions always wait for a person: ADR-0043 amendment). */
export const EXTERNAL_TYPES = ['lesson', 'fact', 'rule', 'decision'] as const;
export type ExternalType = (typeof EXTERNAL_TYPES)[number];

/** Items per request. */
export const MAX_EXTERNAL_ITEMS = 5;
/** Characters of a title / statement (the inbox's own limits: 120 / 1000). */
export const MAX_EXTERNAL_TITLE = 120;
export const MAX_EXTERNAL_CONTENT = 1000;
/** Suggestions one token may file per hour. */
export const EXTERNAL_PER_TOKEN_HOUR = 20;
/** Suggestions one person may file through all their tokens per 24 hours. */
export const EXTERNAL_PER_USER_DAY = 100;

export type ExternalRefusal = 'external_token_rate' | 'external_user_quota';

/**
 * The runtime a lesson is scoped to: an agent that is also a Remyral runtime keeps its lessons for that runtime
 * (`project + runtime`), any other agent's lessons are project-wide.
 */
export function lessonRuntime(agent: ExternalAgent): RuntimeKind | null {
  const r = RuntimeKind.safeParse(agent);
  return r.success ? r.data : null;
}

/** The provenance line on the suggestion and on the record it may become. */
export function externalProvenance(agent: string, tokenId: string | null): string {
  return `external agent: ${agent}, via ${tokenId === null ? 'a console session' : `token ${tokenId}`}`;
}

/**
 * How many of `wanted` items still fit under the per-token hourly and per-person daily caps, and why the rest do
 * not. Counts are what the token / person filed before this request.
 */
export function externalAllowance(
  counts: { readonly tokenLastHour: number; readonly userLastDay: number },
  wanted: number,
  caps: { readonly perTokenHour: number; readonly perUserDay: number } = {
    perTokenHour: EXTERNAL_PER_TOKEN_HOUR,
    perUserDay: EXTERNAL_PER_USER_DAY,
  },
): { readonly allowed: number; readonly refusal: ExternalRefusal | null } {
  const byToken = Math.max(0, caps.perTokenHour - counts.tokenLastHour);
  const byUser = Math.max(0, caps.perUserDay - counts.userLastDay);
  const allowed = Math.min(wanted, byToken, byUser);
  if (allowed >= wanted) return { allowed, refusal: null };
  return { allowed, refusal: byUser <= byToken ? 'external_user_quota' : 'external_token_rate' };
}
