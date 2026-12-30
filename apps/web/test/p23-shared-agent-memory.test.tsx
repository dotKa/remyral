// p23-shared-agent-memory (docs/design/p23-shared-agent-memory.md, ADR-0070): the two new token scopes in
// Ayarlar → API anahtarları, and an external agent's proposal in Projeler → Hafıza.
import { configure, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../src/auth/AuthProvider';
import { type Handler, renderApp, sessionBody, stubCookies, USER } from './helpers';

configure({ asyncUtilTimeout: 5_000 });

const owner: AuthState = { kind: 'signedIn', user: USER, session: null, remainingRecoveryCodes: null };
const ok = (body: unknown): ReturnType<Handler> => ({ status: 200, body });
const at = '2026-12-30T09:00:00.000Z';
const TOKEN_ID = '44444444-4444-4444-8444-444444444444';

function routes(over: Record<string, Handler> = {}): Record<string, Handler> {
  const base: Record<string, Handler> = {
    'GET /api/auth/session': () => ok(sessionBody()),
    'GET /api/approvals': () => ok({ items: [] }),
    'GET /api/workers': () => ok({ workers: [] }),
    'GET /api/chat/unread': () => ok({ total: 0, threads: 0 }),
    'GET /api/notifications': () => ok({ items: [], unread: 0, nextCursor: null }),
    'GET /api/notifications/unread-count': () => ok({ count: 0 }),
    'GET /api/models': () => ok({ items: [], defaults: [] }),
    'GET /api/projects': () =>
      ok({
        items: [
          {
            id: 'web',
            name: 'web',
            kind: 'repository',
            createdAt: '2026-10-01T00:00:00.000Z',
            createdBy: null,
            members: 1,
            myRole: 'owner',
          },
        ],
      }),
    ...over,
  };
  return new Proxy(base, {
    get: (t, k: string) => {
      if (t[k] !== undefined) return t[k];
      const bare = k.split('?')[0] ?? k;
      return (
        t[bare] ?? ((() => ({ status: 404, body: { error: 'not_found', message: 'Not here.' } })) as Handler)
      );
    },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  stubCookies('__Host-ras-csrf=csrf-1');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('p23-shared-agent-memory in the console', { timeout: 30_000 }, () => {
  it('offers memory:propose and memory:personal when the server allows them, with hints', async () => {
    const user = userEvent.setup();
    let created: unknown = null;
    renderApp({
      path: '/settings/api-tokens',
      initialState: owner,
      routes: routes({
        'GET /api/me/api-tokens': () =>
          ok({
            items: [],
            rules: {
              personal: true,
              maxDays: 365,
              defaultDays: 90,
              eventGrants: false,
              scopes: ['read', 'jobs:write', 'memory:propose', 'memory:personal'],
              grantableEvents: [],
              maxCidrs: 16,
              maxOverlapMinutes: 1440,
            },
          }),
        'POST /api/me/api-tokens': (req) => {
          created = req.body;
          return {
            status: 201,
            body: {
              token: {
                id: TOKEN_ID,
                kind: 'personal',
                principal: { id: USER.id, username: USER.username, role: 'owner' },
                name: 'Laptop agents',
                scopes: ['read', 'memory:propose', 'memory:personal'],
                grantedEvents: [],
                allowedCidrs: [],
                hint: 'ryl_pat_AbCd…wxyz',
                expiresAt: '2027-03-30T00:00:00.000Z',
                createdAt: at,
                createdBy: { id: USER.id, username: USER.username },
                rotatedAt: null,
                previousValidUntil: null,
                revokedAt: null,
                revokedBy: null,
                lastUsedAt: null,
                lastUsedIp: null,
                useCount: 0,
                state: 'active',
              },
              secret: `ryl_pat_${'B'.repeat(46)}`,
            },
          };
        },
      }),
    });
    const form = await screen.findByTestId('api-token-create');
    const propose = within(form).getByTestId('api-token-scope-memory:propose');
    const personal = within(form).getByTestId('api-token-scope-memory:personal');
    expect(form.textContent).toContain('Hafıza önerileri');
    expect(form.textContent).toContain('Kişisel kurallarım');
    expect(form.textContent).toContain('Başkasınınki asla');
    await user.type(within(form).getByLabelText('Ad'), 'Laptop agents');
    await user.click(propose);
    await user.click(personal);
    await user.click(within(form).getByTestId('api-token-submit'));
    await screen.findByTestId('api-token-secret');
    expect(created).toMatchObject({
      name: 'Laptop agents',
      scopes: ['read', 'memory:propose', 'memory:personal'],
    });
  });

  it('shows who proposed an external suggestion and through whose token', async () => {
    const external = {
      id: 's-ext',
      project: 'web',
      state: 'pending',
      source: 'external',
      jobId: null,
      threadId: null,
      rule: 'external',
      title: 'Squash merges',
      content: 'Always squash merge feature branches into main.',
      chat: null,
      similar: null,
      createdAt: at,
      decidedAt: null,
      decidedBy: null,
      acceptedDocumentId: null,
      recordType: 'rule',
      runtime: null,
      replaces: null,
      auto: { outcome: 'human', reasons: ['type_rule'], policyVersion: 1, at },
      autoAccepted: false,
      undoneAt: null,
      recordStatus: null,
      recordExpiresAt: null,
      mergedInto: null,
      mergedIntoDocument: null,
      mergedSources: [],
      external: { agent: 'gemini-cli', tokenId: TOKEN_ID, by: 'ops-user' },
    };
    renderApp({
      path: '/projects/web?tab=memory',
      initialState: owner,
      routes: routes({
        'GET /api/memory-records': () => ok({ items: [] }),
        'GET /api/memory-records/conflicts': () => ok({ items: [] }),
        'GET /api/memory-records/decisions': () => ok({ items: [] }),
        'GET /api/memory-records/untyped': () => ok({ items: [] }),
        'GET /api/memory-suggestions/settings': () =>
          ok({
            project: 'web',
            mode: 'rules',
            version: 1,
            enabledAt: null,
            semanticDedupe: false,
            pending: 1,
            autoLearn: 'safe',
            autoLearnAvailable: true,
            autoLearnUpdatedAt: null,
            autoLearned: 0,
            needsHuman: 1,
          }),
        'GET /api/memory-suggestions': (req) =>
          ok(req.url.includes('auto=true') ? { items: [], total: 0 } : { items: [external], total: 1 }),
      }),
    });
    const source = await screen.findByTestId('memory-external-source');
    expect(source.textContent).toBe(
      'Remyral dışında çalışan Gemini CLI önerdi (ops-user kullanıcısının API anahtarıyla)',
    );
  });
});
