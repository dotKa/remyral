# ADR-0069: Try-it mode — the control plane on one computer over loopback http

- **Status:** Proposed (owner sign-off on the pull request)
- **Date:** 2026-12-22
- **Deciders:** agent, from the owner's issue #53 ("a local try-it mode … clearly marked as not for production, and the
  production install keeps refusing Docker Desktop")
- **Related:** issue #53 (part 1), ADR-0063 (self-hosted distribution and update trust), ADR-0009 (sessions and CSRF);
  design [try-it-local.md](../design/try-it-local.md), operator guide [try-it-local.md](../ops/try-it-local.md)

## Context
The only supported way to run the control plane is `remyral-ctl install` on a Linux server with a DNS name and TLS
(ADR-0063). A person who wants to see Remyral work on a laptop with Docker Desktop cannot. Running the stack on
`http://127.0.0.1` hits two hard assumptions: the session cookies are `__Host-` cookies with the Secure flag (Safari
drops them on `http://localhost`), and the installer's layout (root, host key files owned by uid 10001, Traefik on
80 / 443 with the Docker socket) does not fit a non-root Docker Desktop.

## Decision
1. `remyral-ctl try up | status | token | down | remove-data --confirm-delete` runs a **local trial** from the same
   signed release and digest-pinned images as `install`, with the overlay `compose.try.yaml` (shipped and signed in the
   release): one Traefik port published on **127.0.0.1 only** (fixed in the file), file-provider routes, keys generated
   in a Docker volume, compose project `remyral-try[-<name>]`, data in `~/.remyral-try[-<name>]`, no root. It is allowed
   on Linux, macOS and Windows in WSL 2. `install` keeps refusing macOS / Windows and now refuses Docker Desktop.
2. The master has one switch, `REMYRAL_TRY_LOCAL=true`, accepted **only** with `PUBLIC_ORIGIN` =
   `http://127.0.0.1:<port>` / `http://localhost:<port>` and without Tam IDE / Coolify SSO. In this mode, and only at
   the HTTP edge: requests whose `Host` / `X-Forwarded-Host` is not a loopback name are answered 421 before cookies are
   read, and the session cookies travel as `remyral-try-<name>` without Secure (same HttpOnly / SameSite=Strict / Path;
   internally they keep their names, so authentication, CSRF and step-up code is unchanged).
3. The console shows a non-dismissible "Try-it mode … not for production" band while the master reports `tryLocal`.

## Alternatives considered
- **Self-signed TLS on localhost**: every browser warns, Safari / iOS need a trusted root installed by hand, and the
  worker would need the CA pinned — more friction and more ways to teach unsafe habits ("click through the warning").
- **mkcert / a local CA installed by the tool**: modifies the user's trust store (root, per browser); out of scope for a
  trial and a security risk if the CA key leaks.
- **Relax cookies whenever the origin is http loopback (no switch)**: would also change development setups silently;
  an explicit switch, refused off loopback, is easier to reason about and to test.
- **Allow `install` on Docker Desktop with flags**: blurs the line between a supported server and a trial; the trial
  must stay visibly different (own command, own project name, banner).

## Consequences
- A trial is single-machine and single-user by design: no backups, no host applier, no update timer, no Tam IDE / SSO;
  there is no migration path to a server.
- Cookies on `localhost` are not port-scoped: another local web app could read the (non-HttpOnly) CSRF cookie of a
  trial. Accepted for a local trial; documented.
- Releases carry two more signed files (`compose.try.yaml`, `try-proxy.yml`); older releases cannot run a trial.
- On macOS the signature check needs OpenSSL 3 (Homebrew) or Node.js; `remyral-ctl` picks whichever is present.

## Verification
- Unit: `apps/master/test/unit/try-local.test.ts` (config refusals, 421 gate, cookie mapping, unchanged default),
  web client / banner tests.
- `scripts/test/selfhost-ctl.test.mjs` (try lifecycle against the fake Docker; loopback-only port; routes equal the
  compose labels; tampered overlay refused; install refuses Docker Desktop), `scripts/test/compose-env.test.mjs`.
- End to end on Docker Desktop (macOS): docs/ops/try-it-local.md.
