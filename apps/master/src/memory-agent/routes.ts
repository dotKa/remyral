import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { renderExternalContext } from '@remyral/memory';
import { repositoryKey } from '@remyral/protocol';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mayReadOwnPersonal } from '../api-tokens/scopes.js';
import type { AuditRecorder } from '../audit/audit.js';
import { projectBody, projectQuery } from '../authz/resources.js';
import { contextActorOf, contextRequestMeta, handledContext } from '../context/routes.js';
import { ProjectNotFoundError } from '../context/errors.js';
import { type ContextActor, type ContextStore, roleIn } from '../context/store.js';
import type { Queryable } from '../db/pool.js';
import { ErrorBodySchema } from '../http/error-schema.js';
import { HttpError } from '../http/errors.js';
import {
  EXTERNAL_AGENTS,
  EXTERNAL_TYPES,
  lessonRuntime,
  MAX_EXTERNAL_CONTENT,
  MAX_EXTERNAL_ITEMS,
  MAX_EXTERNAL_TITLE,
} from '../memory-suggestions/external.js';
import type { MemorySuggestionService } from '../memory-suggestions/service.js';
import { MAX_QUERY_CHARS, type SearchService } from '../search/service.js';
import { projectNamespace } from '@remyral/memory';

/**
 * p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070): the three calls behind
 * `remyral-worker memory-mcp`, the stdio MCP server a person's local Claude Code / Codex / Gemini CLI uses with that
 * person's API token. Every call works with a console session too (same rules).
 *
 *  - GET  /memory/agent/projects?repository=  — the visible projects whose repository matches a git remote.
 *  - GET  /memory/agent/context               — the typed bundle a job of the caller would get, rendered ONCE by the
 *                                                master (ADR-0043 decision 6) as one fenced data block.
 *  - GET  /memory/agent/search                — the project's search (`GET /context/search` semantics), or without a
 *                                                project the caller's global + personal records (keywords).
 *  - POST /memory/agent/proposals             — lessons / facts (rules / decisions on request) → memory suggestions.
 *
 * Amendment 2026-12-31 (owner decision "tek hafıza", ADR-0070): `project` is optional on context and search. Without
 * it the caller gets their NON-project memory (platform policy, global items applying to every project, personal rules
 * with `memory:personal`) — no project role needed, never a project's item. A project named explicitly that does not
 * exist or is not visible is `404 project_not_found` (one answer for both) on context, search and proposals.
 */

const ErrorBody = ErrorBodySchema.extend({
  issues: z.array(z.object({ field: z.string(), code: z.string() })).optional(),
});
const errors = {
  400: ErrorBody,
  401: ErrorBody,
  403: ErrorBody,
  404: ErrorBody,
  409: ErrorBody,
  429: ErrorBody,
};

const PROJECT = /^[A-Za-z0-9_.:-]{1,128}$/;
const Agent = z.enum(EXTERNAL_AGENTS);

/** A proposal request is small: 5 items of at most 1 000 characters (plus JSON). */
export const PROPOSAL_BODY_LIMIT = 16 * 1024;

export interface MemoryAgentRouteDeps {
  readonly context: ContextStore;
  readonly search: SearchService;
  readonly suggestions: MemorySuggestionService;
  readonly db: Queryable;
  readonly audit: AuditRecorder;
}

const projectNotFound = (): HttpError => new HttpError(404, 'project_not_found', 'Project not found.');

/**
 * An explicitly named project must exist and be visible to the caller; otherwise the same 404 for both. (The authz
 * hook already answers 404 for a project the caller cannot see; owners and admins see every project id, so a typo
 * used to resolve to an empty project silently.)
 */
async function requireProject(db: Queryable, user: ContextActor, project: string): Promise<void> {
  if (!PROJECT.test(project)) throw new ProjectNotFoundError();
  const { rowCount } = await db.query('SELECT 1 FROM projects WHERE id = $1', [project]);
  if (rowCount === 0 || roleIn(user, projectNamespace(project)) === null) throw new ProjectNotFoundError();
}

export function memoryAgentRoutes(deps: MemoryAgentRouteDeps) {
  return (app: FastifyInstance): void => {
    const r = app.withTypeProvider<ZodTypeProvider>();
    const tags = ['context'];
    const session = [{ session: [] }];
    const csrf = [{ session: [], csrf: [] }];

    r.get(
      '/memory/agent/projects',
      {
        config: { authz: { action: 'projects.read' } },
        schema: {
          tags,
          summary:
            'Projects visible to the caller whose repository is this git remote (host/path match; https and ssh alike)',
          security: session,
          querystring: z.object({ repository: z.string().min(1).max(512) }),
          response: {
            200: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) }),
            ...errors,
          },
        },
      },
      async (request, reply) =>
        handledContext(reply, async () => {
          const key = repositoryKey(request.query.repository);
          if (key === null) {
            return reply.code(400).send({
              error: 'invalid_repository',
              message: 'Not a git remote URL.',
              issues: [{ field: 'repository', code: 'invalid_format' }],
            });
          }
          const { rows } = await deps.db.query<{ id: string; name: string; repository_url: string }>(
            `SELECT p.id, p.name, g.repository_url
               FROM project_git_configs g JOIN projects p ON p.id = g.project
              ORDER BY p.id LIMIT 5000`,
          );
          const user = contextActorOf(request);
          const items = rows
            .filter((p) => repositoryKey(p.repository_url) === key)
            .filter((p) => PROJECT.test(p.id) && roleIn(user, projectNamespace(p.id)) !== null)
            .slice(0, 20)
            .map((p) => ({ id: p.id, name: p.name }));
          return { items };
        }),
    );

    r.get(
      '/memory/agent/context',
      {
        config: { authz: { action: 'context.bundle', resource: projectQuery(), notFound: projectNotFound } },
        schema: {
          tags,
          summary:
            "The project's memory for an agent running outside Remyral, as one fenced data block (operator+; personal rules with a session or the token scope memory:personal). Without project: only the caller's non-project memory (platform policy, global, personal); an unknown project is 404 project_not_found",
          security: session,
          querystring: z.object({
            project: z.string().min(1).max(128).optional(),
            agent: Agent,
          }),
          response: {
            200: z.object({
              /** null: no project bound (platform policy, global and personal items only). */
              project: z.string().nullable(),
              agent: Agent,
              /** The Remyral runtime whose lessons are included (null: runtime-agnostic items only). */
              runtime: z.string().nullable(),
              bundleHash: z.string(),
              items: z.number().int(),
              personal: z.number().int(),
              personalIncluded: z.boolean(),
              withheld: z.number().int(),
              omitted: z.number().int(),
              text: z.string(),
            }),
            ...errors,
          },
        },
      },
      async (request, reply) =>
        handledContext(reply, async () => {
          const q = request.query;
          const user = contextActorOf(request);
          const project = q.project ?? null;
          if (project !== null) await requireProject(deps.db, user, project);
          const token = request.auth?.token;
          const includePersonal = mayReadOwnPersonal(token);
          const runtime = lessonRuntime(q.agent);
          const view = await deps.context.agentBundle(user, { project, runtime, includePersonal });
          await deps.audit.record({
            actor: { type: 'user', id: user.id },
            action: 'memory.agent.context',
            target: project === null ? `user:${user.id}` : `project:${project}`,
            outcome: 'success',
            ...contextRequestMeta(request),
            metadata: {
              project,
              agent: q.agent,
              bundleHash: view.bundle.bundleHash,
              items: view.bundle.items.length,
              personal: view.personal,
              withheld: view.withheld,
            },
          });
          return {
            project,
            agent: q.agent,
            runtime,
            bundleHash: view.bundle.bundleHash,
            items: view.bundle.items.length,
            personal: view.personal,
            personalIncluded: includePersonal,
            withheld: view.withheld,
            omitted: view.bundle.omitted.length,
            text: renderExternalContext(view.bundle, { noProject: project === null }),
          };
        }),
    );

    r.get(
      '/memory/agent/search',
      {
        config: { authz: { action: 'context.search', resource: projectQuery(), notFound: projectNotFound } },
        schema: {
          tags,
          summary:
            "Search memory for an agent running outside Remyral: with project, the project's records and documents (as GET /context/search, keyword fallback); without, the caller's global and (session or token scope memory:personal) personal records by keywords. An unknown project is 404 project_not_found",
          security: session,
          querystring: z.object({
            project: z.string().min(1).max(128).optional(),
            q: z.string().min(1).max(MAX_QUERY_CHARS),
            limit: z.coerce.number().int().min(1).max(20).optional(),
          }),
          response: {
            200: z.object({
              project: z.string().nullable(),
              items: z.array(
                z.object({
                  type: z.literal('context_doc'),
                  id: z.string(),
                  namespace: z.string(),
                  title: z.string(),
                  snippet: z.string(),
                  score: z.number(),
                }),
              ),
              mode: z.enum(['semantic', 'keyword']),
              /** Why keywords were used (the project search's reasons; `no_project` without a project). */
              fallbackReason: z
                .enum([
                  'unavailable',
                  'not_enabled',
                  'query_rejected',
                  'provider_error',
                  'rate_limited',
                  'no_project',
                ])
                .nullable(),
            }),
            ...errors,
          },
        },
      },
      async (request, reply) =>
        handledContext(reply, async () => {
          const q = request.query;
          const user = contextActorOf(request);
          const limit = q.limit ?? 8;
          const hitJson = (h: {
            id: string;
            namespace: string;
            title: string;
            snippet: string;
            score: number;
          }) => ({
            type: 'context_doc' as const,
            id: h.id,
            namespace: h.namespace,
            title: h.title,
            snippet: h.snippet,
            score: h.score,
          });
          if (q.project === undefined) {
            const owner = mayReadOwnPersonal(request.auth?.token) ? user.id : null;
            const items = await deps.search.keywordNonProject(user, q.q, limit, owner);
            return {
              project: null,
              items: items.map(hitJson),
              mode: 'keyword' as const,
              fallbackReason: 'no_project' as const,
            };
          }
          await requireProject(deps.db, user, q.project);
          const found = await deps.search.find(user, q.project, q.q, {
            limit,
            types: ['context_doc'],
            fallback: true,
          });
          return {
            project: q.project,
            items: found.items.filter((h) => h.type === 'context_doc').map(hitJson),
            mode: found.mode,
            fallbackReason: found.fallbackReason,
          };
        }),
    );

    r.post(
      '/memory/agent/proposals',
      {
        bodyLimit: PROPOSAL_BODY_LIMIT,
        config: {
          authz: {
            action: 'memory.suggestions.propose',
            resource: projectBody(),
            notFound: projectNotFound,
            auditDenied: { action: 'memory.suggestion.propose' },
          },
        },
        schema: {
          tags,
          summary:
            'An agent running outside Remyral proposes memory: each item becomes a memory suggestion (secret scan, de-duplication, auto-learning policy, review) — never a record (operator+; token scope memory:propose)',
          security: csrf,
          body: z.strictObject({
            project: z.string().regex(PROJECT),
            agent: Agent,
            items: z
              .array(
                z.strictObject({
                  type: z.enum(EXTERNAL_TYPES),
                  title: z.string().min(1).max(MAX_EXTERNAL_TITLE),
                  content: z.string().min(1).max(MAX_EXTERNAL_CONTENT),
                }),
              )
              .min(1)
              .max(MAX_EXTERNAL_ITEMS),
          }),
          response: {
            201: z.object({
              proposed: z.number().int(),
              duplicates: z.number().int(),
              skippedSecrets: z.number().int(),
              /** Why some items were not filed (memory-write policy or the external caps), else null. */
              refused: z.string().nullable(),
              suggestions: z.array(
                z.object({
                  id: z.string(),
                  state: z.string(),
                  /** The auto-learning verdict (accepted / expiring / human / merged), null if not evaluated. */
                  auto: z.string().nullable(),
                }),
              ),
            }),
            ...errors,
          },
        },
      },
      async (request, reply) =>
        handledContext(reply, async () => {
          const b = request.body;
          await requireProject(deps.db, contextActorOf(request), b.project);
          const res = await deps.suggestions.proposeFromExternal(
            contextActorOf(request),
            {
              project: b.project,
              agent: b.agent,
              tokenId: request.auth?.token?.id ?? null,
              items: b.items,
            },
            contextRequestMeta(request),
          );
          const { rows } =
            res.ids.length === 0
              ? { rows: [] }
              : await deps.db.query<{ id: string; state: string; auto_outcome: string | null }>(
                  `SELECT id::text AS id, state, auto_outcome FROM memory_suggestions
                    WHERE id = ANY($1::uuid[]) ORDER BY created_at, id`,
                  [res.ids],
                );
          return reply.code(201).send({
            proposed: res.proposed,
            duplicates: res.duplicates,
            skippedSecrets: res.skippedSecrets,
            refused: res.refused,
            suggestions: rows.map((s) => ({ id: s.id, state: s.state, auto: s.auto_outcome })),
          });
        }),
    );
  };
}
