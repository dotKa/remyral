import pg from 'pg';
import { describe, expect, it } from 'vitest';
import type { AuditRecorder } from '../../src/audit/audit.js';
import { ProjectNotFoundError } from '../../src/context/errors.js';
import { ContextPolicyService } from '../../src/context/policy.js';
import { ContextStore } from '../../src/context/store.js';
import { SearchService } from '../../src/search/service.js';
import {
  mayReadOwnPersonal,
  MODIFIER_SCOPES,
  reachableScopes,
  scopeForAction,
  TOKEN_SCOPE_OF,
  TOKEN_SCOPES,
} from '../../src/api-tokens/scopes.js';
import { sourceKey } from '../../src/memory-suggestions/autolearn-service.js';
import {
  EXTERNAL_AGENTS,
  externalAllowance,
  externalProvenance,
  isExternalAgent,
  lessonRuntime,
} from '../../src/memory-suggestions/external.js';
import { NO_STEP_UP_ACTIONS } from '../../src/security-policy/events.js';

/** p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070): scopes, caps and provenance. */

describe('token scopes for shared agent memory (unit)', () => {
  it('maps proposing to memory:propose and keeps personal rules out of every action scope', () => {
    expect(scopeForAction('memory.suggestions.propose')).toBe('memory:propose');
    // memory:personal opens no route: it only widens what the context routes return.
    expect(Object.values(TOKEN_SCOPE_OF)).not.toContain('memory:personal');
    expect(MODIFIER_SCOPES).toEqual(['memory:personal']);
    // The personal-rules routes stay console-only.
    expect(scopeForAction('memory.personal')).toBeNull();
    // Proposing asks for no authenticator code (it only lands in the inbox).
    expect(NO_STEP_UP_ACTIONS.has('memory.suggestions.propose')).toBe(true);
    // The api_tokens table allows at most 8 scopes per token.
    expect(TOKEN_SCOPES.length).toBeLessThanOrEqual(8);
  });

  it('memory:propose needs an operator; memory:personal only on personal tokens', () => {
    expect(reachableScopes('viewer')).toEqual(['read', 'memory:personal']);
    expect(reachableScopes('operator')).toContain('memory:propose');
    expect(reachableScopes('operator', 'service')).not.toContain('memory:personal');
    expect(reachableScopes('owner', 'service')).toContain('memory:propose');
  });

  it('personal rules: a session always, a token only with memory:personal on a personal token', () => {
    expect(mayReadOwnPersonal(undefined)).toBe(true);
    expect(mayReadOwnPersonal({ kind: 'personal', scopes: ['read'] })).toBe(false);
    expect(mayReadOwnPersonal({ kind: 'personal', scopes: ['read', 'memory:personal'] })).toBe(true);
    expect(mayReadOwnPersonal({ kind: 'service', scopes: ['read', 'memory:personal'] })).toBe(false);
  });
});

describe('external proposals (unit)', () => {
  it('knows the agents and scopes lessons to a Remyral runtime only when the agent is one', () => {
    expect(EXTERNAL_AGENTS).toContain('gemini-cli');
    expect(isExternalAgent('gemini-cli')).toBe(true);
    expect(isExternalAgent('cursor')).toBe(false);
    expect(lessonRuntime('codex')).toBe('codex');
    expect(lessonRuntime('claude-code')).toBe('claude-code');
    expect(lessonRuntime('gemini-cli')).toBeNull();
    expect(lessonRuntime('other')).toBeNull();
  });

  it('names the agent and the token in the provenance', () => {
    expect(externalProvenance('codex', '11111111-2222-4333-8444-555555555555')).toBe(
      'external agent: codex, via token 11111111-2222-4333-8444-555555555555',
    );
    expect(externalProvenance('gemini-cli', null)).toBe('external agent: gemini-cli, via a console session');
  });

  it('caps per token per hour and per person per day, saying which cap bit', () => {
    const caps = { perTokenHour: 20, perUserDay: 100 };
    expect(externalAllowance({ tokenLastHour: 0, userLastDay: 0 }, 5, caps)).toEqual({
      allowed: 5,
      refusal: null,
    });
    expect(externalAllowance({ tokenLastHour: 18, userLastDay: 0 }, 5, caps)).toEqual({
      allowed: 2,
      refusal: 'external_token_rate',
    });
    expect(externalAllowance({ tokenLastHour: 0, userLastDay: 99 }, 5, caps)).toEqual({
      allowed: 1,
      refusal: 'external_user_quota',
    });
    expect(externalAllowance({ tokenLastHour: 25, userLastDay: 120 }, 1, caps).allowed).toBe(0);
  });

  it("counts one person's external proposals as ONE source for auto-learning confidence", () => {
    const row = (id: string) => ({ id, job_id: null, thread_id: null, chat_message_id: null });
    const person = 'aaaaaaaa-0000-4000-8000-000000000001';
    const keys = new Set([
      sourceKey({ ...row('s1'), externalBy: person }),
      sourceKey({ ...row('s2'), externalBy: person }),
    ]);
    expect(keys.size).toBe(1);
    expect(sourceKey({ ...row('s3'), externalBy: 'bbbbbbbb-0000-4000-8000-000000000002' })).not.toBe(
      [...keys][0],
    );
    expect(sourceKey(row('s4'))).toBe('suggestion:s4');
  });
});

describe('no-project mode and unknown projects (unit, p23 amendment 2026-12-31)', () => {
  it('an unknown or invisible project is one answer: 404 project_not_found, without the id', () => {
    const e = new ProjectNotFoundError();
    expect(e).toMatchObject({
      code: 'project_not_found',
      httpStatus: 404,
      publicMessage: 'Project not found.',
    });
  });

  it('keyword search without a project: only global and the caller’s own personal records survive', async () => {
    const me = '00000000-0000-4000-8000-0000000000aa';
    const other = '00000000-0000-4000-8000-0000000000bb';
    const calls: unknown[][] = [];
    const row = (namespace: string, title: string, read_role = 'viewer') => ({
      id: title,
      namespace,
      version: '1',
      read_role,
      title,
      snippet: `${title} commit`,
      title_hits: 1,
    });
    // A query answer that (wrongly) contains project and foreign items: the service must still drop them.
    const pool = {
      query: (_sql: string, params: unknown[]) => {
        calls.push(params);
        return Promise.resolve({
          rows: [
            row('global', 'g'),
            row(`user:${me}`, 'mine'),
            row(`user:${other}`, 'theirs'),
            row('project:web', 'proj'),
            row('global', 'admins-only', 'admin'),
          ],
        });
      },
    } as unknown as pg.Pool;
    const audit: AuditRecorder = { record: () => Promise.resolve({ id: '1', hash: Buffer.alloc(0) }) };
    const lazy = new pg.Pool();
    const svc = new SearchService({
      pool,
      audit,
      policy: new ContextPolicyService({ pool: lazy, audit }, new ContextStore({ pool: lazy, audit })),
      embedder: null,
    });
    const user = { id: me, role: 'operator' as const, mfaAt: new Date() };
    const withPersonal = await svc.keywordNonProject(user, 'commit', 10, me);
    expect(withPersonal.map((h) => h.title).sort()).toEqual(['g', 'mine']);
    expect(calls[0]?.[0]).toBe(me);
    const without = await svc.keywordNonProject(user, 'commit', 10, null);
    expect(without.map((h) => h.title)).toEqual(['g']);
    expect(calls[1]?.[0]).toBeNull();
    // Someone else's id is never searched as "personal".
    await svc.keywordNonProject(user, 'commit', 10, other);
    expect(calls[2]?.[0]).toBeNull();
    await lazy.end();
  });
});
