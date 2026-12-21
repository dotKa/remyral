# Try-it mode: the control plane on one computer (issue #53, part 1)

- **Status:** implemented
- **Decision:** [ADR-0069](../adr/0069-try-it-local-mode.md)
- **Operator guide:** [docs/ops/try-it-local.md](../ops/try-it-local.md)

## 1. Problem

Trying Remyral needed a Linux server, a DNS name and ports 80 / 443: `remyral-ctl install` refuses macOS, Windows and
Docker Desktop, needs root, writes key files owned by the service users and fronts the stack with Traefik on 80 / 443
with TLS. A person with a laptop and Docker Desktop could not see it work.

## 2. What blocked a local run, and what we did

| Blocker | Resolution | Stays strict |
| --- | --- | --- |
| `install` refuses non-Linux, needs root, a domain and TLS | a separate subcommand `remyral-ctl try` (up, status, token, down, remove-data) with its own compose overlay `infra/selfhost/compose.try.yaml`; no root, no domain, no TLS | `install` still refuses macOS / Windows, and now also Docker Desktop (a problem `--skip-checks` can override, on install only) |
| Key files: 0400, owned by uid 10001 (needs root to chown; bind mounts of user files differ between Docker Desktop and Engine) | a `keys` one-shot (the master image's own Node, `network_mode: none`, root in the container with only CAP_CHOWN) creates `totp.key` and `lease-signing.pem` in a named volume, once | same key formats and modes as a server; nothing secret on the host except `stack.env` (0600) |
| Traefik on 80 / 443 with the Docker socket and TLS routers | Traefik (same pinned digest) with the **file** provider only (`try-proxy.yml`, the paths of the compose labels), one entry point, published as `127.0.0.1:<port>` — the address is fixed in the overlay | no Docker socket; a test keeps the routes equal to the labels and the port binding loopback-only |
| Session cookies are `__Host-` + Secure: Safari drops Secure (and so `__Host-`) cookies on `http://localhost`; browsers differ on `__Host-` over http | the master's HTTP edge (`apps/master/src/http/try-local.ts`) renames `__Host-<x>` to `remyral-try-<x>` without Secure on the way out and back on the way in; the web client reads `remyral-try-ras-csrf` only on an `http:` page | HttpOnly / SameSite=Strict / Path unchanged; CSRF double submit unchanged; real `__Host-` / `__Secure-` cookies are dropped over plain http |
| Relaxed cookies must never reach a browser over a network | the same module answers **421** to any request whose `Host` (or `X-Forwarded-Host`) is not `127.0.0.1` / `localhost` / `[::1]` — before cookies are parsed; DNS-rebinding pages are refused the same way | `REMYRAL_TRY_LOCAL=true` is refused at startup unless `PUBLIC_ORIGIN` is `http://127.0.0.1:<port>` or `http://localhost:<port>`; Tam IDE and Coolify SSO are refused in the mode |
| HSTS, CSP | nothing to change: browsers ignore HSTS on http; CSP `'self'` covers `ws://` on the same origin | unchanged headers |
| Worker pairing needs `wss://` | the master derives `ws://127.0.0.1:<port>/v1/worker` from the loopback `PUBLIC_ORIGIN` (existing behaviour); workers already accept `ws://` for loopback only | worker rule unchanged |
| Images and files | the same signed release (manifest signature, file hashes) and images pulled by digest; the release now ships `compose.try.yaml` and `try-proxy.yml` | verification unchanged; on macOS the Ed25519 check uses Homebrew's OpenSSL 3, else Node.js (`/usr/bin/openssl` is LibreSSL) |

## 3. Shape

- `remyral-ctl try up` resolves the release like `install`, writes `~/.remyral-try/` (0700: `stack.env`, `release.env`,
  the verified release files, trust, state), creates the network `remyral-try-proxy`, pulls, starts
  postgres + redis, runs `keys` and `migrate`, starts master + web + proxy, health-checks `http://127.0.0.1:<port>`
  (`/api/status`, the console) and prints a one-time setup token.
- Compose project `remyral-try` (or `remyral-try-<name>` with `--project`): the name always starts with `remyral-try`, so
  a trial can never address a production stack (`remyral-prod`) on the same host.
- `remove-data` requires `--confirm-delete` and a data directory whose `stack.env` says `REMYRAL_ENV=try` and the same
  project; it runs `compose down --volumes` and deletes the directory.
- The console shows a non-dismissible "Try-it mode … not for production" band (shell and sign-in) when
  `GET /setup/status` says `tryLocal: true`.
- `--from-source DIR --master-image REF --web-image REF`: a trial of a local, unreleased build (contributors and
  pre-release checks), loudly unsigned.

## 4. Security review

- Exposure: the only published port binds `127.0.0.1`; a different bind needs editing a signed file (the integrity
  check then fails) or the source. Even if a port were forwarded, the master refuses non-loopback `Host` values, so a
  remote browser never gets a session cookie.
- Local attackers: other local users can reach `127.0.0.1:<port>` as on any loopback service; they still need the
  owner's password and authenticator code. Cookies without Secure are only ever sent to the loopback origin.
  Cookies are not port-scoped: another local web app on `localhost` (any port) could read the CSRF cookie, but not the
  HttpOnly session cookie; this is accepted for a single-user trial and documented.
- No new secrets path: passwords are generated with `openssl rand`, key files inside the volume with Node's CSPRNG;
  nothing is printed except the one-time setup token.
- `REMYRAL_TRY_LOCAL` is not passed by the production compose layouts (compose-env test lists it as deliberately not
  passed), and the master refuses it with an https or non-loopback origin.

## 5. Tests

- `apps/master/test/unit/try-local.test.ts`: config refusal cases, loopback authority parsing, cookie mapping both
  ways, 421 for outside / LAN / forwarded hosts, unchanged behaviour without the mode.
- `apps/web/test/client.test.ts`, `try-local-banner.test.tsx`, `selfhost-onboarding.test.tsx`: CSRF fallback only on
  http, the band on the shell and the sign-in screen.
- `scripts/test/selfhost-ctl.test.mjs`: the bundle carries the overlay; routes equal the labels; loopback-only port, no
  socket; `try up` (signed, own project, no production overlay, setup token), status, re-run, down, remove-data
  confirmation and refusal of foreign directories, tampered overlay, `--from-source`; `install` refuses Docker Desktop.
- `scripts/test/compose-env.test.mjs`: the try layout passes every master setting.
- End to end (needs Docker, run by hand): docs/ops/try-it-local.md §7 and the PR's verification steps.
