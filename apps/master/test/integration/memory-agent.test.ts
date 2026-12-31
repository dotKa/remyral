import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIntegration } from '../helpers/env.js';
import { type Client, enroll, fullLogin, Harness } from '../helpers/harness.js';

/**
 * p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070) against a real master (Postgres + Redis):
 * the calls behind `remyral-worker memory-mcp` with personal API tokens — the context block (personal rules only with
 * `memory:personal`, only the owner's, runtime lessons by agent), the project lookup by git remote, external proposals
 * (scope, role, secret scan, rule stays with a person, caps, audit) and the console inbox view of them.
 */
const PW = 'quartz-meadow-lantern-7';
const P = 'mem-agent';
const OTHER = 'mem-agent-other';

describeIntegration(
  'shared agent memory (integration, p23-shared-agent-memory)',
  { timeout: 180_000 },
  () => {
    const h = new Harness();
    const users: Record<'op' | 'op2' | 'viewer' | 'admin', { id: string; client: Client }> = {} as never;
    const tokens: Record<'propose' | 'personal' | 'readOnly', { id: string; secret: string }> = {} as never;

    async function api(
      token: string,
      method: 'GET' | 'POST',
      url: string,
      body?: unknown,
    ): Promise<LightMyRequestResponse> {
      return h.app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}`, 'user-agent': 'vitest-memory-mcp' },
        remoteAddress: '198.51.100.30',
        ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
      });
    }

    beforeAll(async () => {
      await h.start();
      for (const [key, role] of [
        ['op', 'operator'],
        ['op2', 'operator'],
        ['viewer', 'viewer'],
        ['admin', 'admin'],
      ] as const) {
        const name = `${key}.memagent`;
        const id = await h.createUser(name, PW, role);
        if (role !== 'admin') await h.grant(id, [P], role);
        const { secret } = await enroll(h, name, PW);
        users[key] = { id, client: await fullLogin(h, name, PW, secret) };
      }
      await h.grant(users.op2.id, [OTHER], 'operator');
      const record = async (
        key: 'op' | 'op2' | 'admin',
        body: Record<string, unknown>,
        path = '/memory-records',
      ) => {
        const res = await users[key].client.req('POST', path, body);
        expect(res.statusCode, res.body).toBe(200);
      };
      await record('op', {
        scope: `project:${P}`,
        type: 'rule',
        statement: 'Run pnpm test before every commit.',
      });
      await record('op', {
        scope: `project:${P}`,
        type: 'fact',
        statement: 'The brand primary colour is #FF5A1F.',
      });
      await record('op', {
        scope: `project:${P}+runtime:codex`,
        type: 'lesson',
        statement: 'Codex needs the sandbox network flag for pnpm install.',
      });
      await record('op', { statement: 'Write commit messages in English.' }, '/memory-records/personal');
      await record('op2', { statement: 'Answer me in Turkish.' }, '/memory-records/personal');
      // p23 amendment (2026-12-31): global memory — one rule for every project, one only granted to OTHER.
      await record('admin', {
        scope: 'global',
        type: 'rule',
        statement: 'Never force-push shared branches.',
      });
      await record('admin', {
        scope: 'global',
        type: 'rule',
        statement: 'Listed only: use the OTHER commit style.',
      });
      await h.db.pool.query(
        `WITH d AS (
           UPDATE context_documents SET project_scope = 'listed'
            WHERE id = (SELECT doc_id FROM memory_records WHERE statement = 'Listed only: use the OTHER commit style.')
           RETURNING id)
         INSERT INTO context_doc_grants (doc_id, project, granted_by, granted_at)
         SELECT d.id, $1, $2, $3 FROM d`,
        [OTHER, users.admin.id, h.clock.now()],
      );

      const issue = async (key: 'op' | 'viewer', scopes: string[]) => {
        const res = await users[key].client.req('POST', '/me/api-tokens', {
          name: `mcp ${scopes.join(' ')}`,
          scopes,
          expiresInDays: 30,
        });
        expect(res.statusCode, res.body).toBe(201);
        const out = res.json<{ token: { id: string }; secret: string }>();
        return { id: out.token.id, secret: out.secret };
      };
      tokens.propose = await issue('op', ['read', 'memory:propose']);
      tokens.personal = await issue('op', ['read', 'memory:propose', 'memory:personal']);
      tokens.readOnly = await issue('op', ['read']);
    });
    afterAll(async () => {
      await h.stop();
    });

    it('a viewer cannot give a token memory:propose; anyone may add memory:personal', async () => {
      const res = await users.viewer.client.req('POST', '/me/api-tokens', {
        name: 'nope',
        scopes: ['read', 'memory:propose'],
        expiresInDays: 30,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: string }>().error).toBe('scope_not_allowed');
      const ok = await users.viewer.client.req('POST', '/me/api-tokens', {
        name: 'mine',
        scopes: ['read', 'memory:personal'],
        expiresInDays: 30,
      });
      expect(ok.statusCode, ok.body).toBe(201);
    });

    it("context: the job bundle as one data block; personal rules only with memory:personal and only the owner's", async () => {
      const plain = await api(tokens.propose.secret, 'GET', `/memory/agent/context?project=${P}&agent=codex`);
      expect(plain.statusCode, plain.body).toBe(200);
      const a = plain.json<{
        text: string;
        personal: number;
        personalIncluded: boolean;
        runtime: string | null;
      }>();
      expect(a.runtime).toBe('codex');
      expect(a.personalIncluded).toBe(false);
      expect(a.personal).toBe(0);
      expect(a.text).toMatch(/^<<<remyral-shared-memory-[0-9a-f]{16} project=mem-agent /u);
      expect(a.text).toContain('Run pnpm test before every commit.');
      expect(a.text).toContain('Codex needs the sandbox network flag');
      expect(a.text).not.toContain('Write commit messages in English.');
      expect(a.text).not.toContain('Answer me in Turkish.');
      expect(a.text).toContain('memory_propose');

      const mine = await api(tokens.personal.secret, 'GET', `/memory/agent/context?project=${P}&agent=codex`);
      const b = mine.json<{ text: string; personal: number; personalIncluded: boolean }>();
      expect(b.personalIncluded).toBe(true);
      expect(b.personal).toBe(1);
      expect(b.text).toContain('Write commit messages in English.');
      expect(b.text).not.toContain('Answer me in Turkish.');

      // Not a Remyral runtime: no runtime-specific lessons.
      const gemini = await api(
        tokens.propose.secret,
        'GET',
        `/memory/agent/context?project=${P}&agent=gemini-cli`,
      );
      expect(gemini.json<{ runtime: string | null; text: string }>().runtime).toBeNull();
      expect(gemini.json<{ text: string }>().text).not.toContain('Codex needs the sandbox network flag');
      expect(gemini.json<{ text: string }>().text).toContain('Run pnpm test before every commit.');

      // A project the token's owner cannot see.
      expect(
        (await api(tokens.propose.secret, 'GET', `/memory/agent/context?project=${OTHER}&agent=codex`))
          .statusCode,
      ).toBe(404);

      const { rows } = await h.db.pool.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM audit_events WHERE action = 'memory.agent.context' ORDER BY id",
      );
      expect(rows.length).toBeGreaterThanOrEqual(3);
      expect(rows[0]?.metadata).toMatchObject({ project: P, agent: 'codex', viaApi: tokens.propose.id });
    });

    it('the console bundle preview over a token hides personal rules without memory:personal', async () => {
      const items = async (token: string) =>
        (await api(token, 'GET', `/context/bundle?project=${P}&runtime=codex`)).json<{
          items: { layer: string }[];
        }>().items;
      expect((await items(tokens.readOnly.secret)).some((i) => i.layer === 'user')).toBe(false);
      expect((await items(tokens.personal.secret)).some((i) => i.layer === 'user')).toBe(true);
      const session = await users.op.client.req('GET', `/context/bundle?project=${P}&runtime=codex`);
      expect(session.json<{ items: { layer: string }[] }>().items.some((i) => i.layer === 'user')).toBe(true);
    });

    it('finds the project by its git remote (https or ssh), only among visible projects', async () => {
      await h.db.pool.query(
        `INSERT INTO project_git_configs (project, version, provider, repository_url, base_branch, merge_method, require_ci,
                                        ci_timeout_sec, updated_by, updated_at)
       VALUES ($1, 1, 'git', 'https://git.example.test/acme/web.git', 'main', 'merge', false, 600, $3, $4),
              ($2, 1, 'git', 'https://git.example.test/acme/other.git', 'main', 'merge', false, 600, $3, $4)`,
        [P, OTHER, users.op.id, h.clock.now()],
      );
      const found = await api(
        tokens.readOnly.secret,
        'GET',
        `/memory/agent/projects?repository=${encodeURIComponent('git@git.example.test:Acme/web.git')}`,
      );
      expect(found.statusCode, found.body).toBe(200);
      expect(found.json<{ items: { id: string }[] }>().items.map((p) => p.id)).toEqual([P]);
      const hidden = await api(
        tokens.readOnly.secret,
        'GET',
        `/memory/agent/projects?repository=${encodeURIComponent('https://git.example.test/acme/other')}`,
      );
      expect(hidden.json<{ items: unknown[] }>().items).toEqual([]);
      expect(
        (await api(tokens.readOnly.secret, 'GET', '/memory/agent/projects?repository=nope')).statusCode,
      ).toBe(400);
    });

    it('no project (tek hafıza): platform policy + global + own personal rules only, never a project item', async () => {
      type Ctx = { project: string | null; text: string; personal: number; personalIncluded: boolean };
      const mine = await api(tokens.personal.secret, 'GET', '/memory/agent/context?agent=claude-code');
      expect(mine.statusCode, mine.body).toBe(200);
      const a = mine.json<Ctx>();
      expect(a.project).toBeNull();
      expect(a.text).toMatch(/^<<<remyral-shared-memory-[0-9a-f]{16} project=none /u);
      expect(a.text).toContain('No Remyral project is bound');
      expect(a.text).toContain('--project');
      expect(a.text).toContain('authority=platform-policy');
      expect(a.text).toContain('Never force-push shared branches.');
      expect(a.text).toContain('Write commit messages in English.');
      expect(a.personalIncluded).toBe(true);
      expect(a.personal).toBe(1);
      // Never a project's item, never someone else's personal rule, never a global item granted to listed projects only.
      expect(a.text).not.toContain('Run pnpm test before every commit.');
      expect(a.text).not.toContain('#FF5A1F');
      expect(a.text).not.toContain('Codex needs the sandbox network flag');
      expect(a.text).not.toContain('Answer me in Turkish.');
      expect(a.text).not.toContain('Listed only');
      expect(a.text).not.toMatch(/namespace=project:/u);
      expect(a.text).toContain('memory_propose needs a bound Remyral project');

      // Without memory:personal: no personal rule.
      const plain = (
        await api(tokens.propose.secret, 'GET', '/memory/agent/context?agent=codex')
      ).json<Ctx>();
      expect(plain.personalIncluded).toBe(false);
      expect(plain.text).toContain('Never force-push shared branches.');
      expect(plain.text).not.toContain('Write commit messages in English.');

      // op2 (another person) gets their own personal rule, not op's; an admin session gets no project item either.
      const op2 = (await users.op2.client.req('GET', '/memory/agent/context?agent=codex')).json<Ctx>();
      expect(op2.text).toContain('Answer me in Turkish.');
      expect(op2.text).not.toContain('Write commit messages in English.');
      const admin = (await users.admin.client.req('GET', '/memory/agent/context?agent=codex')).json<Ctx>();
      expect(admin.text).toContain('Never force-push shared branches.');
      expect(admin.text).not.toContain('Run pnpm test before every commit.');
      expect(admin.text).not.toContain('Write commit messages in English.');

      const { rows } = await h.db.pool.query<{ target: string; metadata: Record<string, unknown> }>(
        "SELECT target, metadata FROM audit_events WHERE action = 'memory.agent.context' AND metadata->>'project' IS NULL ORDER BY id",
      );
      expect(rows[0]).toMatchObject({ target: `user:${users.op.id}`, metadata: { project: null } });
    });

    it('search: the project, or without one only global + own personal records', async () => {
      type Search = { project: string | null; items: { namespace: string; snippet: string }[]; mode: string };
      const none = await api(tokens.personal.secret, 'GET', '/memory/agent/search?q=commit');
      expect(none.statusCode, none.body).toBe(200);
      const n = none.json<Search & { fallbackReason: string | null }>();
      expect(n).toMatchObject({ project: null, mode: 'keyword', fallbackReason: 'no_project' });
      expect(n.items.map((i) => i.snippet)).toContain('Write commit messages in English.');
      expect(n.items.every((i) => i.namespace === 'global' || i.namespace === `user:${users.op.id}`)).toBe(
        true,
      );
      expect(JSON.stringify(n)).not.toContain('Run pnpm test before every commit.');
      expect(JSON.stringify(n)).not.toContain('Listed only');
      // Without memory:personal: no personal record.
      const plain = (await api(tokens.propose.secret, 'GET', '/memory/agent/search?q=commit')).json<Search>();
      expect(plain.items.some((i) => i.namespace.startsWith('user:'))).toBe(false);
      const global = (
        await api(tokens.propose.secret, 'GET', '/memory/agent/search?q=force-push')
      ).json<Search>();
      expect(global.items.map((i) => i.namespace)).toEqual(['global']);

      const inP = await api(tokens.readOnly.secret, 'GET', `/memory/agent/search?project=${P}&q=pnpm%20test`);
      expect(inP.statusCode, inP.body).toBe(200);
      expect(inP.json<Search>().project).toBe(P);
      expect(inP.json<Search>().items.some((i) => i.snippet.includes('Run pnpm test'))).toBe(true);
    });

    it('an unknown or invisible project is 404 project_not_found on context, search and proposals', async () => {
      const notFound = (res: LightMyRequestResponse) => {
        expect(res.statusCode, res.body).toBe(404);
        expect(res.json<{ error: string }>().error).toBe('project_not_found');
      };
      for (const project of ['does-not-exist', OTHER]) {
        notFound(
          await api(tokens.personal.secret, 'GET', `/memory/agent/context?project=${project}&agent=codex`),
        );
        notFound(await api(tokens.personal.secret, 'GET', `/memory/agent/search?project=${project}&q=x`));
        notFound(
          await api(tokens.personal.secret, 'POST', '/memory/agent/proposals', {
            project,
            agent: 'codex',
            items: [{ type: 'fact', title: 'x', content: 'y y y y' }],
          }),
        );
      }
      // An admin sees every project, but a made-up id is still not a project (it used to answer global + personal).
      notFound(await users.admin.client.req('GET', '/memory/agent/context?project=made-up-id&agent=codex'));
      notFound(await users.admin.client.req('GET', '/memory/agent/search?project=made-up-id&q=x'));
      notFound(
        await users.admin.client.req('POST', '/memory/agent/proposals', {
          project: 'made-up-id',
          agent: 'codex',
          items: [{ type: 'fact', title: 'x', content: 'y y y y' }],
        }),
      );
      const { rows } = await h.db.pool.query('SELECT 1 FROM memory_suggestions WHERE project = $1', [
        'made-up-id',
      ]);
      expect(rows).toHaveLength(0);
    });

    it('proposals become external suggestions: scope, role, secret scan, rules wait for a person, audit', async () => {
      // Without memory:propose.
      const denied = await api(tokens.readOnly.secret, 'POST', '/memory/agent/proposals', {
        project: P,
        agent: 'codex',
        items: [{ type: 'lesson', title: 'x', content: 'y y y y' }],
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json<{ error: string }>().error).toBe('token_scope_missing');
      // A viewer (session) may not propose.
      const viewer = await users.viewer.client.req('POST', '/memory/agent/proposals', {
        project: P,
        agent: 'codex',
        items: [{ type: 'fact', title: 'x', content: 'y y y y' }],
      });
      expect(viewer.statusCode).toBe(403);

      const res = await api(tokens.propose.secret, 'POST', '/memory/agent/proposals', {
        project: P,
        agent: 'gemini-cli',
        items: [
          {
            type: 'lesson',
            title: 'Playwright needs browsers',
            content: 'Run pnpm exec playwright install before e2e tests.',
          },
          {
            type: 'rule',
            title: 'Squash merges',
            content: 'Always squash merge feature branches into main.',
          },
        ],
      });
      expect(res.statusCode, res.body).toBe(201);
      const out = res.json<{
        proposed: number;
        suggestions: { id: string; state: string; auto: string | null }[];
      }>();
      expect(out.proposed).toBe(2);

      const inbox = await users.op.client.req('GET', `/memory-suggestions?project=${P}&state=pending`);
      expect(inbox.statusCode, inbox.body).toBe(200);
      const all = inbox.json<{
        items: {
          id: string;
          source: string;
          state: string;
          recordType: string | null;
          runtime: string | null;
          external: { agent: string; tokenId: string | null; by: string | null } | null;
        }[];
      }>().items;
      const rule = all.find((s) => s.recordType === 'rule' && s.source === 'external');
      expect(rule?.state).toBe('pending'); // never automatic
      expect(rule?.external).toEqual({ agent: 'gemini-cli', tokenId: tokens.propose.id, by: 'op.memagent' });
      // The lesson may already be auto-accepted (safe mode); Gemini CLI is no Remyral runtime: a project-wide lesson.
      const { rows: lessons } = await h.db.pool.query<{
        runtime: string | null;
        external_agent: string;
        state: string;
      }>(
        "SELECT runtime, external_agent, state FROM memory_suggestions WHERE title = 'Playwright needs browsers'",
      );
      expect(lessons).toHaveLength(1);
      expect(lessons[0]).toMatchObject({ runtime: null, external_agent: 'gemini-cli' });
      expect(['pending', 'accepted']).toContain(lessons[0]?.state);

      // A secret is never filed.
      const secret = ['sk', 'ant', 'api03', 'Qw7Er9Ty2Ui4Op6As8Df1Gh3Jk5Lz0Xc'].join('-');
      const s = await api(tokens.propose.secret, 'POST', '/memory/agent/proposals', {
        project: P,
        agent: 'codex',
        items: [{ type: 'fact', title: 'Key', content: `The deploy key is ${secret}` }],
      });
      expect(s.statusCode, s.body).toBe(201);
      expect(s.json<{ proposed: number; skippedSecrets: number }>()).toMatchObject({
        proposed: 0,
        skippedSecrets: 1,
      });
      expect(JSON.stringify(all)).not.toContain(secret);

      const { rows } = await h.db.pool.query<{ outcome: string; metadata: Record<string, unknown> }>(
        "SELECT outcome, metadata FROM audit_events WHERE action = 'memory.suggestion.propose' AND metadata->>'source' = 'external' ORDER BY id",
      );
      expect(rows[0]).toMatchObject({
        outcome: 'success',
        metadata: { project: P, agent: 'gemini-cli', proposed: 2, viaApi: tokens.propose.id },
      });
    });

    it('caps proposals per token per hour (429), oversized bodies are refused', async () => {
      await h.db.pool.query(
        `INSERT INTO memory_suggestions (project, state, source, rule, title, content, fingerprint, created_by, created_at,
                                       decided_at, external_agent, api_token_id)
       SELECT $1, 'dismissed', 'external', 'external', 'filler ' || g, 'filler ' || g,
              'sha256:' || encode(sha256(convert_to('filler-cap-' || g, 'UTF8')), 'hex'), $2, $4, $4, 'codex', $3
         FROM generate_series(1, 20) AS g`,
        [P, users.op.id, tokens.personal.id, h.clock.now()],
      );
      const capped = await api(tokens.personal.secret, 'POST', '/memory/agent/proposals', {
        project: P,
        agent: 'codex',
        items: [{ type: 'fact', title: 'One more', content: 'The staging host runs Debian 12 today.' }],
      });
      expect(capped.statusCode, capped.body).toBe(429);
      expect(capped.json<{ error: string }>().error).toBe('external_token_rate');
      const big = await api(tokens.propose.secret, 'POST', '/memory/agent/proposals', {
        project: P,
        agent: 'codex',
        items: [{ type: 'fact', title: 'Big', content: 'x'.repeat(1001) }],
      });
      expect(big.statusCode).toBe(400);
    });
  },
);
