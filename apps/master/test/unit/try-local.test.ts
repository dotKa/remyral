import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type RoutePlugin } from '../../src/app.js';
import { CSRF_COOKIE, SESSION_COOKIE, setSessionCookies } from '../../src/auth/hooks.js';
import { ConfigError, loadConfig } from '../../src/config.js';
import {
  isLoopbackAuthority,
  TRY_COOKIE_PREFIX,
  tryCookieHeaderToInternal,
  trySetCookieForBrowser,
} from '../../src/http/try-local.js';

// Try-it mode (REMYRAL_TRY_LOCAL, docs/design/try-it-local.md): loopback-only host gate and plain-http cookie names.

const base = {
  DATABASE_URL: 'postgres://u:pw@127.0.0.1:5432/db',
  REDIS_URL: 'redis://:pw@127.0.0.1:6379/0',
  TOTP_KEY_FILE: '/abs/totp.key',
};

describe('try-it mode configuration (REMYRAL_TRY_LOCAL)', () => {
  it('is off by default and with REMYRAL_TRY_LOCAL=false', () => {
    expect(loadConfig(base, '/cwd').tryLocal).toBeNull();
    expect(
      loadConfig({ ...base, REMYRAL_TRY_LOCAL: 'false', PUBLIC_ORIGIN: 'http://127.0.0.1:8787' }, '/cwd')
        .tryLocal,
    ).toBeNull();
    // An empty variable (compose `${X:-}`) means unset.
    expect(loadConfig({ ...base, REMYRAL_TRY_LOCAL: '' }, '/cwd').tryLocal).toBeNull();
  });

  it('accepts a loopback http console origin only', () => {
    expect(
      loadConfig({ ...base, REMYRAL_TRY_LOCAL: 'true', PUBLIC_ORIGIN: 'http://127.0.0.1:8787' }, '/cwd')
        .tryLocal,
    ).toEqual({ origin: 'http://127.0.0.1:8787' });
    expect(
      loadConfig({ ...base, REMYRAL_TRY_LOCAL: 'true', NOTIFY_PUBLIC_URL: 'http://localhost:9000/x' }, '/cwd')
        .tryLocal,
    ).toEqual({ origin: 'http://localhost:9000' });
  });

  it.each([
    ['no console origin', {}],
    ['an https domain', { PUBLIC_ORIGIN: 'https://console.example.org' }],
    ['https on loopback', { PUBLIC_ORIGIN: 'https://127.0.0.1:8787' }],
    ['a LAN address', { PUBLIC_ORIGIN: 'http://192.0.2.10:8787' }],
    ['a public name over http', { NOTIFY_PUBLIC_URL: 'http://console.example.org/' }],
    ['the Tam IDE', { PUBLIC_ORIGIN: 'http://127.0.0.1:8787', IDE_ORIGIN: 'https://ide.example.org' }],
    [
      'Coolify SSO',
      { PUBLIC_ORIGIN: 'http://127.0.0.1:8787', SSO_CONSOLE_ORIGIN: 'https://console.example.org' },
    ],
  ])('refuses to start with %s', (_name, extra) => {
    expect(() => loadConfig({ ...base, REMYRAL_TRY_LOCAL: 'true', ...extra }, '/cwd')).toThrow(ConfigError);
  });

  it('accepts only true / false', () => {
    expect(() =>
      loadConfig({ ...base, REMYRAL_TRY_LOCAL: 'yes', PUBLIC_ORIGIN: 'http://127.0.0.1:8787' }, '/cwd'),
    ).toThrow(ConfigError);
  });
});

describe('try-it mode helpers', () => {
  it('isLoopbackAuthority: loopback names with an optional port, nothing else', () => {
    for (const ok of ['127.0.0.1:8787', 'localhost', 'LOCALHOST:1', '[::1]:8787', '[::1]', '127.0.0.1'])
      expect(isLoopbackAuthority(ok), ok).toBe(true);
    for (const bad of [
      undefined,
      '',
      'console.example.org',
      '192.0.2.10:8787',
      '127.0.0.2:8787',
      'localhost.example.org',
      'evil.example@127.0.0.1',
      '127.0.0.1:8787, evil.example',
      '127.0.0.1:port',
      '[::1]x',
      '::1',
    ])
      expect(isLoopbackAuthority(bad), String(bad)).toBe(false);
  });

  it('maps remyral-try-* to the internal __Host-* names and drops real prefixed cookies', () => {
    expect(tryCookieHeaderToInternal('remyral-try-ras=abc; remyral-try-ras-csrf=c=d; other=1')).toBe(
      '__Host-ras=abc; __Host-ras-csrf=c=d; other=1',
    );
    expect(tryCookieHeaderToInternal('__Host-ras=forged; __Secure-x=1; remyral-try-ras=real')).toBe(
      '__Host-ras=real',
    );
    expect(tryCookieHeaderToInternal('remyral-try-=x;;  ')).toBe('remyral-try-=x');
  });

  it('renames __Host- cookies for the browser and removes the Secure attribute', () => {
    expect(
      trySetCookieForBrowser('__Host-ras=abc; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Strict'),
    ).toBe('remyral-try-ras=abc; Max-Age=60; Path=/; HttpOnly; SameSite=Strict');
    expect(trySetCookieForBrowser('plain=1; Secure')).toBe('plain=1');
  });
});

describe('buildApp with try-it mode', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const routes: RoutePlugin = (a) => {
    a.post('/login', { config: { auth: 'public' } }, (_req, reply) => {
      setSessionCookies(
        reply,
        {
          token: 'sess-token',
          csrfToken: 'csrf-token',
          stage: 'full',
          expiresAt: new Date(Date.now() + 3_600_000),
          remember: false,
        },
        new Date(),
      );
      return { ok: true };
    });
    a.get('/whoami', { config: { auth: 'public' } }, (req) => ({
      session: req.cookies[SESSION_COOKIE] ?? null,
      csrf: req.cookies[CSRF_COOKIE] ?? null,
    }));
  };

  async function make(tryLocal: { origin: string } | null): Promise<FastifyInstance> {
    app = await buildApp({
      logLevel: 'silent',
      trustProxyHops: 1,
      bodyLimitBytes: 1024,
      routes: [routes],
      tryLocal,
    });
    return app;
  }

  const setCookies = (h: string | string[] | number | undefined): string[] =>
    h === undefined ? [] : Array.isArray(h) ? h : [String(h)];

  it('issues remyral-try-* cookies without Secure on a loopback host and reads them back', async () => {
    const a = await make({ origin: 'http://127.0.0.1:8787' });
    const login = await a.inject({ method: 'POST', url: '/login', headers: { host: '127.0.0.1:8787' } });
    expect(login.statusCode).toBe(200);
    const cookies = setCookies(login.headers['set-cookie']);
    expect(cookies).toHaveLength(2);
    for (const c of cookies) {
      expect(c.startsWith(TRY_COOKIE_PREFIX)).toBe(true);
      expect(c).not.toMatch(/__Host-|;\s*Secure/i);
      expect(c).toMatch(/SameSite=Strict/);
    }
    expect(cookies.find((c) => c.startsWith('remyral-try-ras='))).toMatch(/HttpOnly/);
    expect(cookies.find((c) => c.startsWith('remyral-try-ras-csrf='))).not.toMatch(/HttpOnly/);

    const who = await a.inject({
      method: 'GET',
      url: '/whoami',
      headers: {
        host: 'localhost:8787',
        cookie: 'remyral-try-ras=sess-token; remyral-try-ras-csrf=csrf-token',
      },
    });
    expect(who.json()).toEqual({ session: 'sess-token', csrf: 'csrf-token' });
    // A cookie that claims the real name is never trusted on plain http.
    const forged = await a.inject({
      method: 'GET',
      url: '/whoami',
      headers: { host: '127.0.0.1:8787', cookie: '__Host-ras=forged' },
    });
    expect(forged.json()).toEqual({ session: null, csrf: null });
  });

  it.each([
    ['an outside name (DNS rebinding)', { host: 'rebind.example.org:8787' }],
    ['a LAN address', { host: '192.0.2.10:8787' }],
    ['a forwarded outside host', { host: '127.0.0.1:8787', 'x-forwarded-host': 'console.example.org' }],
  ])('answers 421 to %s, before any cookie is read or set', async (_name, headers) => {
    const a = await make({ origin: 'http://127.0.0.1:8787' });
    const login = await a.inject({ method: 'POST', url: '/login', headers });
    expect(login.statusCode).toBe(421);
    expect(login.json()).toMatchObject({ error: 'misdirected_request' });
    expect(login.headers['set-cookie']).toBeUndefined();
  });

  it('changes nothing without try-it mode (__Host- cookies with Secure, any host)', async () => {
    const a = await make(null);
    const login = await a.inject({ method: 'POST', url: '/login', headers: { host: 'console.example.org' } });
    expect(login.statusCode).toBe(200);
    const cookies = setCookies(login.headers['set-cookie']);
    expect(cookies.every((c) => c.startsWith('__Host-') && /;\s*Secure/.test(c))).toBe(true);
    const who = await a.inject({
      method: 'GET',
      url: '/whoami',
      headers: { host: 'console.example.org', cookie: 'remyral-try-ras=x; __Host-ras=sess-token' },
    });
    expect(who.json()).toEqual({ session: 'sess-token', csrf: null });
  });
});
