import type { FastifyInstance } from 'fastify';

/**
 * Try-it mode (REMYRAL_TRY_LOCAL, docs/design/try-it-local.md): `remyral-ctl try` serves the console on
 * `http://127.0.0.1:<port>` of one machine, published on the loopback interface only. Two things differ from a real
 * install, both confined to this module and only registered when config.tryLocal is set (the config refuses it unless
 * PUBLIC_ORIGIN is a loopback http origin):
 *
 * 1. **Host gate.** Every request must be addressed to a loopback name (`127.0.0.1`, `localhost`, `[::1]`, any port),
 *    in `Host` and — if present — `X-Forwarded-Host`; anything else is answered 421 before cookies are read. A browser
 *    that reached the master over a network (a port someone forwarded) or through DNS rebinding (an outside name that
 *    resolves to 127.0.0.1) therefore never gets a session cookie and never has one accepted.
 * 2. **Cookie names.** The session cookies are `__Host-` cookies with the Secure flag; Safari refuses both on
 *    `http://localhost` (browsers differ on the prefix over http), so a plain-http login could silently fail. On the wire they
 *    become `remyral-try-<name>` without Secure (still HttpOnly where they were, SameSite=Strict, Path=/); inside the
 *    master they keep their usual names, so no authentication code changes. Incoming `__Host-` / `__Secure-` cookies
 *    are dropped (a browser never sends them over plain http).
 */
export const TRY_COOKIE_PREFIX = 'remyral-try-';
const HOST_PREFIX = '__Host-';
const SECURE_PREFIX = '__Secure-';
const LOOPBACK_NAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1']);

/** True when an HTTP authority (`host[:port]`, `[v6][:port]`) names this machine's loopback interface. */
export function isLoopbackAuthority(value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.trim().toLowerCase();
  if (v === '' || v.includes(',') || v.includes('@') || v.includes('/')) return false;
  let host: string;
  let port: string;
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    if (end < 0) return false;
    host = v.slice(1, end);
    const rest = v.slice(end + 1);
    if (rest !== '' && !rest.startsWith(':')) return false;
    port = rest.slice(1);
  } else {
    const parts = v.split(':');
    if (parts.length > 2) return false;
    host = parts[0] ?? '';
    port = parts[1] ?? '';
  }
  if (port !== '' && !/^[0-9]{1,5}$/.test(port)) return false;
  return LOOPBACK_NAMES.has(host);
}

/** The request `Cookie` header as the master reads it: `remyral-try-x` → `__Host-x`; real `__Host-`/`__Secure-` dropped. */
export function tryCookieHeaderToInternal(raw: string): string {
  const out: string[] = [];
  for (const part of raw.split(';')) {
    const p = part.trim();
    if (p === '') continue;
    const eq = p.indexOf('=');
    const name = (eq < 0 ? p : p.slice(0, eq)).trim();
    if (name.startsWith(HOST_PREFIX) || name.startsWith(SECURE_PREFIX)) continue;
    if (name.startsWith(TRY_COOKIE_PREFIX) && name.length > TRY_COOKIE_PREFIX.length && eq > 0) {
      out.push(`${HOST_PREFIX}${name.slice(TRY_COOKIE_PREFIX.length)}${p.slice(eq)}`);
    } else {
      out.push(p);
    }
  }
  return out.join('; ');
}

/** One `Set-Cookie` value as the browser gets it: `__Host-x` → `remyral-try-x`, the Secure attribute removed. */
export function trySetCookieForBrowser(value: string): string {
  const v = value.startsWith(HOST_PREFIX) ? `${TRY_COOKIE_PREFIX}${value.slice(HOST_PREFIX.length)}` : value;
  return v
    .split(';')
    .map((a) => a.trim())
    .filter((a) => a !== '' && a.toLowerCase() !== 'secure')
    .join('; ');
}

const MISDIRECTED = {
  error: 'misdirected_request',
  message: 'This try-it control plane answers on 127.0.0.1 / localhost of its own machine only.',
} as const;

/**
 * onRequest: the host gate and the incoming cookie names. Registered before the cookie parser (hooks run in
 * registration order), so the parser sees the master's usual names.
 */
export function registerTryLocalRequestGate(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    const forwardedHost = request.headers['x-forwarded-host'];
    const forwardedOk =
      forwardedHost === undefined ||
      (typeof forwardedHost === 'string' && isLoopbackAuthority(forwardedHost));
    if (!isLoopbackAuthority(request.headers.host) || !forwardedOk) {
      return reply.code(421).header('cache-control', 'no-store').send(MISDIRECTED);
    }
    const cookie = request.headers.cookie;
    if (typeof cookie === 'string' && cookie !== '') {
      const internal = tryCookieHeaderToInternal(cookie);
      if (internal === '') delete request.headers.cookie;
      else request.headers.cookie = internal;
    }
    return undefined;
  });
}

/** onSend: the outgoing cookie names. Registered after the cookie plugin, whose onSend hook writes `Set-Cookie`. */
export function registerTryLocalCookieWriter(app: FastifyInstance): void {
  app.addHook('onSend', async (_request, reply, payload) => {
    const current = reply.getHeader('set-cookie');
    if (current === undefined) return payload;
    const values = (Array.isArray(current) ? current : [current]).map((v) =>
      trySetCookieForBrowser(String(v)),
    );
    reply.removeHeader('set-cookie');
    void reply.header('set-cookie', values);
    return payload;
  });
}
