import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { renderExternalContext } from '@remyral/memory';
import { repositoryKey } from '@remyral/protocol';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { mayReadOwnPersonal } from '../api-tokens/scopes.js';
import type { AuditRecorder } from '../audit/audit.js';
import { projectBody, projectQuery } from '../authz/resources.js';
import { contextActorOf, contextRequestMeta, handledContext } from '../context/routes.js';
import { type ContextStore, roleIn } from '../context/store.js';
import type { Queryable } from '../db/pool.js';
import { ErrorBodySchema } from '../http/error-schema.js';
import {
  EXTERNAL_AGENTS,
  EXTERNAL_TYPES,
  lessonRuntime,
  MAX_EXTERNAL_CONTENT,
  MAX_EXTERNAL_ITEMS,
  MAX_EXTERNAL_TITLE,
} from '../memory-suggestions/external.js';
import type { MemorySuggestionService } from '../memory-suggestions/service.js';
import { projectNamespace } from '@remyral/memory';

/**
 * p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070): the three calls behind
 * `remyral-worker memory-mcp`, the stdio MCP server a person's local Claude Code / Codex / Gemini CLI uses with that
 * person's API token. Every call works with a console session too (same rules).
 *
 *  - GET  /memory/agent/projects?repository=  — the visible projects whose repository matches a git remote.
 *  - GET  /memory/agent/context               — the typed bundle a job of the caller would get, rendered ONCE by the
 *                                                master (ADR-0043 decision 6) as one fenced data block.
 *  - POST /memory/agent/proposals             — lessons / facts (rules / decisions on request) → memory suggestions.
 *
 * Search is the existing `GET /context/search` (consent and keyword fallback unchanged).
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
  readonly suggestions: MemorySuggestionService;
  readonly db: Queryable;
  readonly audit: AuditRecorder;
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
        config: { authz: { action: 'context.bundle', resource: projectQuery() } },
        schema: {
          tags,
          summary:
            "The project's memory for an agent running outside Remyral, as one fenced data block (operator+; personal rules with a session or the token scope memory:personal)",
          security: session,
          querystring: z.object({
            project: z.string().min(1).max(128),
            agent: Agent,
          }),
          response: {
            200: z.object({
              project: z.string(),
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
          const token = request.auth?.token;
          const includePersonal = mayReadOwnPersonal(token);
          const runtime = lessonRuntime(q.agent);
          const view = await deps.context.agentBundle(contextActorOf(request), {
            project: q.project,
            runtime,
            includePersonal,
          });
          await deps.audit.record({
            actor: { type: 'user', id: contextActorOf(request).id },
            action: 'memory.agent.context',
            target: `project:${q.project}`,
            outcome: 'success',
            ...contextRequestMeta(request),
            metadata: {
              project: q.project,
              agent: q.agent,
              bundleHash: view.bundle.bundleHash,
              items: view.bundle.items.length,
              personal: view.personal,
              withheld: view.withheld,
            },
          });
          return {
            project: q.project,
            agent: q.agent,
            runtime,
            bundleHash: view.bundle.bundleHash,
            items: view.bundle.items.length,
            personal: view.personal,
            personalIncluded: includePersonal,
            withheld: view.withheld,
            omitted: view.bundle.omitted.length,
            text: renderExternalContext(view.bundle),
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
