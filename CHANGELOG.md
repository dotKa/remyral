# Changelog

All notable changes to this project are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).
Release tooling reads the notes of a release from its section here (falling back to `## [Unreleased]`).

## [Unreleased]

### Changed

- Claude Code jobs and the assistant pass the hardened settings and the runtime sandbox to the CLI over stdin
  (Agent SDK `settingsDelivery: 'initialize'`) instead of a `--settings` argument, so they are no longer readable from
  the process list and the SDK's `CLAUDE_SDK_SETTINGS_ARGV_DEPRECATED` warning is gone. The settings in force are
  unchanged, and the SDK sends no prompt until the CLI confirms them. Works with the current pin (2.1.358) and the
  previous one (2.1.335); older SDKs ignore the option and keep `--settings`.

## [0.12.2] - 2026-12-31

### Changed

- Runtime pins moved to the newest releases (each older than the 24 h minimum release age): Claude Code Agent SDK
  0.3.335 / CLI 2.1.335 → 0.3.358 / 2.1.358, Codex 0.173.0 → 0.180.0, Pi 1.8.0 → 1.12.0; OpenCode stays at 1.19.6
  (still the newest). Behaviour to know: Claude Code 2.1.347+ asks for approval of "read-only" shell commands that
  use shell syntax (`$`, brackets, assignments, comments) and refuses them in jobs whose policy denies without asking.
  Machines keep the runtimes they have until the owner installs the new pins through a worker release; the previous
  pins (2.1.335, 0.173.0, 1.8.0) stay installable.
- Model catalog 2026.12.31-1: Claude Opus 5.6 (`claude-opus-5-6`), Claude Sonnet 5.6 (`claude-sonnet-5-6`) and
  Claude Fable 5.2 (`claude-fable-5-2`) are listed for Claude Code, and Opus / Sonnet 5.6 for Pi; the Claude Code
  aliases `opus` and `best` now resolve to Opus 5.6, `sonnet` to Sonnet 5.6, `fable` to Fable 5.2 (as the pinned CLI
  resolves them on the Anthropic API). Codex gains GPT-6.3-Astra (its new default), GPT-6.2-Sol, GPT-6.2-Astra and
  GPT-6.1 Terra; GPT-6.1-Sol's context window is corrected to 500K. Older models stay listed. Needs control plane 0.12.2
  (catalog shown in the console) and worker 1.2.34 (Claude Code aliases a machine reports).

### Security

- The Pi runtime image no longer overrides semver: Pi 1.12.0 depends on the fixed 7.8.6 itself
  (GHSA-rfgr-cjwv-66j6). The minimatch 11.0.30 override stays (Pi 1.12.0 still requires 11.0.13).

## [0.12.1] - 2026-12-31

### Added

- Shared agent memory, "one memory" (ADR-0070 amendment 2026-12-31): `remyral-worker memory-mcp` now also works in
  folders no Remyral project is bound to (no git remote, or no project you can see uses it). `memory_context` then
  returns the platform policy, the global rules and — with **My personal rules** (`memory:personal`) — your personal
  rules, never any project's items, in the same block whose header says no project is bound and how to bind one
  (the project's repository in the console, or `--project`); `memory_search` searches your global and personal
  records by keywords. Proposals still need a project ("Not filed: bind a project to propose" — there is no personal
  suggestions inbox yet; no migration). New route `GET /memory/agent/search` (`project` optional);
  `GET /memory/agent/context` accepts no `project` (answer `project: null`). An ambiguous remote (several projects)
  is still an error. Needs control plane 0.12.1 and worker 1.2.33.

### Changed

- `memory_search` of `remyral-worker memory-mcp` calls `GET /memory/agent/search` instead of `GET /context/search`
  (same results with a project). A repository set on a project while the server runs is picked up by the next call
  (only a match is cached).

### Fixed

- `GET /memory/agent/context`, `GET /memory/agent/search` and `POST /memory/agent/proposals` with a project that does
  not exist or that you cannot see answer `404 project_not_found` (the same for both). Before, a made-up project id
  silently returned only the global and personal rules (owners and admins), and an owner / admin could file
  suggestions under it; the MCP tools now report the unknown project plainly.

- Shared agent memory: `remyral-worker memory-mcp` could not find the project from the working folder's git remote (the
  master answered `400 invalid_repository`), because it sent the bare `host/path` the master does not accept as a
  remote. It now sends it as an `https://` URL (still without any credential from the remote). Worker only.

### Security

- ws 8.23.1 → 8.23.4 in the master and the worker (GHSA-25qv-j4h4-x525, GHSA-8862-65x6-997w, GHSA-rx28-c24h-x234,
  GHSA-w7p6-25gg-jppr; high, denial of service while parsing WebSocket frames), also in the Pi runtime image lock.

## [0.12.0] - 2026-12-30

### Added

- Shared agent memory (ADR-0070): `remyral-worker memory-mcp` is a stdio MCP server, shipped in the signed
  worker bundle, that lets the agents you run on your own computer — Claude Code, Codex CLI, Gemini CLI — use
  Remyral's memory. `memory_context` gives them the same typed bundle a Remyral job gets (platform policy, global
  rules, your personal rules, project rules, decisions, facts, lessons; runtime lessons for Claude Code / Codex),
  rendered once by the master as one fenced data block; `memory_search` searches current records (semantic only where
  the project consented); `memory_propose` files a lesson / fact (rule / decision on request) as a memory suggestion
  through the unchanged pipeline (secret scan, de-duplication, auto-learning — rules and decisions always wait for a
  person), shown in the inbox as "Proposed by `<agent>` running outside Remyral". It uses your personal API token
  (token file must be `chmod 600`, or `REMYRAL_TOKEN`; never logged), never the machine's worker identity; the project
  comes from the git remote of the working folder or `--project`. New token scopes **Memory proposals**
  (`memory:propose`) and **My personal rules** (`memory:personal`, personal tokens only, default off — your own
  personal rules only); new routes `GET /memory/agent/context`, `GET /memory/agent/projects`,
  `POST /memory/agent/proposals` (5 items per request, 20 per token per hour, 100 per person per day; audited).
  Setup for each agent: docs/guide/en/shared-agent-memory.md. Migration 0226 (additive; before rolling the master back
  remove `external` suggestions, see the migration). Needs control plane 0.12.0 and worker 1.2.32.

### Changed

- `GET /context/bundle` called with an API token no longer includes the token owner's personal rules unless the token
  has the new `memory:personal` scope (console sessions unchanged).

### Fixed

- Usage limits, "Ask before switching runtime" (#60): a new job created while its own runtime is still at its usage
  limit is no longer placed on a fallback runtime without asking. With the setting on (project policy, else the
  workspace default) it stays queued and gets its own `runtime.fallback` approval card, opened once per job (not on
  every scheduling pass) and only when a fallback could take it now: approve → it starts on the fallback; reject or
  expiry → it waits for the reset; the reset first → the card is withdrawn and it starts on its own runtime. The queue
  screen says why it waits. Auto / autonomy modes still cannot grant it; with the setting off nothing changes. No
  migration and no worker change (docs/design/p11-usage-limit-fallback.md §13.3).
- Worker: four races behind load-flaky tests (issue #51). A CAPABILITIES snapshot taken before a change (an applied
  panel configuration, a runtime install) could be sent after the one taken afterwards, leaving the master with the old
  picture until the next re-send; an older snapshot is now dropped once a newer one was sent. A service's record writes
  now run in order, so a write from while the process still ran can no longer land after the shutdown's: the restarted
  worker read a stale pid and killed that process group, and a removed service's directory could be re-created. A
  service's first output lines (written while its record was being saved) no longer go missing from its log. Stopping
  the assistant host now waits (bounded) for turns that are still starting, which created their session after the stop
  and left it and its scratch directory behind.

### Security

- Dependency advisories patched: hono 4.13.28 instead of 4.13.22 in the Claude Code runtime's lockfile and its
  rollback pin (GHSA-fchq-xxfc-3c5m, low; SDK and CLI pins unchanged; the control plane already uses 4.13.28), and
  minimatch 11.0.30 instead of 11.0.10 (GHSA-p9q2-3w37-w9wr, moderate) in the Pi runtime's lockfile and its 1.6.0
  rollback pin and in the workspace's lint tooling. The runtime fixes reach workers with the next worker release; a
  machine that already has the same runtime version installed keeps the old packages until it is reinstalled.

## [0.11.0] - 2026-12-22

### Added

- Try-it mode: `remyral-ctl try up` runs the control plane on one computer at `http://127.0.0.1:8787` from the same
  signed release and digest-pinned images as a server install — macOS, Linux or Windows in WSL 2, with Docker Desktop or
  Docker Engine, without root, a domain or TLS, published on the loopback interface only. Create the owner with the
  printed setup token, open the console and pair a worker on the same computer (`ws://127.0.0.1:<port>/v1/worker`);
  `try status | token | down | remove-data --confirm-delete` manage it. The console shows a "Try-it mode … not for
  production" band. The master's `REMYRAL_TRY_LOCAL` switch is refused unless the console origin is loopback http; in
  it the master answers only requests addressed to 127.0.0.1 / localhost (421 otherwise) and sends the session cookies
  as `remyral-try-*` without Secure (Safari drops Secure cookies on `http://localhost`). Releases now ship
  `compose.try.yaml` and `try-proxy.yml`; `remyral-ctl install` keeps refusing macOS and Windows and now also refuses
  Docker Desktop (docs/ops/try-it-local.md, ADR-0069, issue #53).
- Documentation: the first English end-user guides, under `docs/guide/en/`: installing the console as a phone app with
  push notifications (`mobile-app.md`), what a job does at a usage limit (`usage-limit-fallback.md`) and the
  master-managed merge of several agents' branches into one PR (`merging.md`). They follow the current console (its
  English labels) where the Turkish originals had fallen behind, and the Turkish originals are corrected to match
  (Turkish console labels; OpenCode can open sub-jobs; the Web Push key can be generated in Settings → Server settings);
  `docs/guide/README.md` lists them and says how to add more translations.
- Worker: when a job continues after a usage limit on a fallback runtime (or with another account, or in a fresh
  session), the new runtime now gets a handoff from the previous one instead of only a short continuation note: the
  files changed so far (`git diff --stat` against the job's base commit), the plan steps of its last TODO list with
  the finished ones marked, its last message (never the provider's limit text) and the earlier progress — fenced as
  untrusted data and bounded to 16 KiB. The facts are kept with the parked attempt; no master change
  (docs/design/p11-usage-limit-fallback.md §13.1).
- Usage limits: an optional "Ask before switching runtime" setting in the project usage-limit policy and the workspace
  default (off by default). When on, a job that would move to a fallback runtime after a usage limit waits for the
  reset instead and opens an approval card (`runtime.fallback`) showing the limit, the target runtime and the handoff
  (files changed, plan steps, last message). Approve: it continues on the fallback in the same workspace at once.
  Reject or expiry: it keeps waiting for the reset. If the reset comes first, the card is withdrawn. Autonomy and auto
  mode cannot grant it. The job page's pause card links to the open card. Needs migration 0225 and, for the handoff on
  the card, the new worker (docs/design/p11-usage-limit-fallback.md §13.2).

### Fixed

- Worker: an `ops.cancel` that reached the worker right after it accepted a cancellable remote operation (runtime
  install / verify / capability verify, tool install, MCP install, code image prepare), while it was still writing
  its replay-protection state, was refused `not_running` and the operation then ran to completion ("Cancel did
  nothing"). The operation's abort controller now exists from the moment the command is accepted: the cancel is
  answered `succeeded` and the operation ends `cancelled` without starting. (#27)
- Worker: a runtime verification (`runtime.verify`) cancelled after its candidate was staged (during the self-test,
  the adapter probe or the cleanup) was answered "cancelled" and still ended `succeeded`, so the master could record
  the version as a verified candidate. Once the worker accepted the cancel, the operation now ends `cancelled`; the
  complete report is still delivered. Same rule as the capability verification. (#28)
- Linux worker: every CAPABILITIES message (the Sandbox card's status and the sandbox readiness) waited for the
  container engine (`docker info`, 15 s timeout, plus an image check per enabled runtime, the status asking each
  runtime twice), so a slow or still-starting engine delayed the machine's first CAPABILITIES by up to 15 s per
  check. CAPABILITIES now carry the last answer (or "checking the container engine") at once, one background check
  runs at a time, and CAPABILITIES are re-sent when the answer changes; a sandbox Prepare makes it ask again. Job
  admission still waits for the real check. Off Linux the container engine is no longer asked for the status at
  all. (#30)
- Control plane: a job waiting for a runtime re-login (`jobs.loginWaitMinutes`, default 30) restarted its wait whenever
  the machine dropped off for a dispatch pass and came back still signed out, so a machine that disconnected at least
  once per wait period kept the job queued forever. The wait now starts at the first pass that found the runtime
  signed out and survives passes that store other reasons, until the job is placed (migration 0224 adds
  `job_schedule_status.login_wait_since`). (#29)

### Security

- The Pi 1.6.0 rollback pin (the previous pin, kept installable as the one allowed downgrade) now installs
  `cross-spawn` 7.1.2, `minimatch` 11.0.10 and `semver` 7.8.6 instead of 7.0.6, 11.0.3 and 7.8.5 (GHSA-ghv9-86vm-4v8m,
  critical; GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f, GHSA-cf2h-pxjq-68xw, high; GHSA-c859-jr93-m5j4,
  GHSA-hqmv-qgp3-jx75, GHSA-rfgr-cjwv-66j6, moderate), the versions the current Pi 1.8.0 install already uses. A
  rollback to Pi 1.6.0 gets them from the next worker release; a machine that still has a Pi 1.6.0 install keeps the
  old versions until Pi 1.6.0 is reinstalled on it.
- Worker: an `ops.cancel` for a runtime install that had already activated the new version was answered `succeeded`
  although it could no longer change anything; the install then ended `succeeded` and the console showed a cancel
  that had no effect. From the activation step on the cancel is now refused (`not_running`, "can no longer be
  cancelled") and the install still ends `succeeded`. A cancel that lands before activation, also after the last
  download, still cancels the install. (#48)

## [0.10.1] - 2026-12-17

### Fixed

- Self-hosted install with `--tls letsencrypt`: the server never requested a certificate and served Traefik's default
  one. The Let's Encrypt resolver was set only on the HTTPS entry point, and Traefik applies that default only to
  routers without a TLS section of their own; every console router sets `tls=true`. `remyral-ctl` now writes a
  file-provider route (`proxy/dynamic/acme.yml`) that carries the resolver for the console name, on install, on a
  domain change (and its rollback) and on upgrade. An installation already on `--tls letsencrypt` gets it by re-running
  `sudo remyral-ctl install` (it keeps every secret). The `cloudflare` and `proxy` modes are unchanged. (#41)

## [0.10.0] - 2026-12-17

### Changed

- The Claude Code runtime pin moved from Agent SDK 0.3.310 / CLI 2.1.310 to Agent SDK 0.3.335 / CLI 2.1.335. A live
  approval-mode switch that Claude Code answers with another permission mode than the one asked for is now reported
  as partial. Machines keep the Claude Code they have until the owner installs the new pin through a worker release;
  the previous pin (2.1.310) stays installable.
- The Codex runtime pin moved from 0.164.0 to 0.173.0; the vendored app-server protocol types were regenerated from
  the new binary. Machines keep the Codex they have until the owner installs the new pin through a worker release; the
  previous pin (0.164.0) stays installable.
- The OpenCode runtime pin moved from 1.19.4 to 1.19.6 (upstream fixes: a failed TUI worker request no longer
  hangs, oversized image histories and too-large request bodies no longer fail the turn). Machines keep the OpenCode
  they have until the owner installs the new pin through a worker release; the previous pin (1.19.4) stays
  installable.

### Security

- Web console build tooling: vite 8.3.7 instead of 8.3.4 (GHSA-p4f5-76q4-ffq7, critical: a network-exposed vite
  development server allowed remote code execution). Only `vite` dev/preview servers were affected; the console
  that the control plane serves is a static build and never ran vite. (#26)
- The Pi runtime pin moved from 1.4.0 to 1.6.0, which removes the undici and minimatch advisories of the Pi runtime,
  and the Claude Code runtime's lockfile takes the patched hono and @hono/node-server (its SDK and CLI pins are
  unchanged). Machines keep the Pi they have until the owner installs the new pin; the previous pin stays installable.
- The Pi runtime pin moved from 1.6.0 to 1.8.0, which removes the cross-spawn (critical) and minimatch advisories of
  the Pi runtime. Machines keep the Pi they have until the owner installs the new pin through a worker release; the
  previous pin (1.6.0) stays installable.
- The Pi 1.8.0 runtime now installs minimatch 11.0.10 instead of 11.0.9 (GHSA-3924-r96c-gp9w, low) through an npm
  override; Pi 1.8.0 itself requires 11.0.9 exactly. New Pi 1.8.0 installs get it from the next worker release; a
  machine that already has Pi 1.8.0 keeps 11.0.9 until the owner reinstalls Pi 1.8.0 on it.
- Development tooling: eslint 10.16.0 and typescript-eslint 8.74.0, which no longer pull in the vulnerable minimatch
  10.x.
- semver 7.8.6 instead of 7.8.5 (GHSA-rfgr-cjwv-66j6, moderate, ReDoS). Master: bullmq 6.3.11 → 6.7.14, which
  requires semver 7.8.6; fastify 5.12.8 now resolves semver 7.8.6 as well. The Pi 1.8.0 runtime installs semver
  7.8.6 through an npm override (Pi 1.8.0 to 1.10.0 require 7.8.5 exactly); as with minimatch, new Pi 1.8.0 installs
  get it from the next worker release, and a machine that already has Pi 1.8.0 keeps 7.8.5 until it is reinstalled. (#23)
- Dependencies with published advisories were updated to their patched releases: cross-spawn 7.0.6 to 7.1.2
  (GHSA-ghv9-86vm-4v8m, critical; also in the Claude Code runtime's lockfile, whose SDK and CLI pins are unchanged),
  react-router 8.4.0 to 8.5.3 in the web console (GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj, high) and ws 8.22.0 to
  8.23.1 in the master and the worker (GHSA-37g9-w4hg-h9qr, high). (#11)
- Regular expressions that ran on untrusted text (the link checker's page and stylesheet scanner, workflow template
  parsing, protocol text helpers, usage-limit reset times, memory statements and Turkish suffix handling) could
  backtrack for seconds on crafted input; they are now linear, with tests on pathological input. Regular expressions
  built from a node id or a group name escape every metacharacter, npm scoped package names encode every `/`, and
  a draft summary labels an HTTP output "Slack" only for slack.com or one of its subdomains. (#8)

### Fixed

- Worker: the first CAPABILITIES of a session no longer wait for the container engine CLI (`docker version`, up to
  15 s) to decide on code-node support; the last answer is sent at once and CAPABILITIES are re-sent when the
  background check changes it. Job admission still waits for the check. (#14)
- Worker (Windows): the worker connects without waiting for the PowerShell job runner self-test, which took 5 to 19 s
  on a cold PowerShell, so a machine booting no longer stays offline that long. Host jobs are declined until the
  self-test answers, then CAPABILITIES are re-sent. (#15)
- Worker: stopping the worker no longer leaves background work running that writes into the data directory after the
  worker counts as stopped. The runtime rebuild after a new panel configuration (or a vault credential change), the
  runtime account folder sync, the first runtime probes, the package cache and kept-workspace sweeps, and a tool
  detection, disk clean-up, login check or usage probe already under way now finish before the worker stops (bounded
  at 15 s); nothing new starts once it stops, the delayed first usage probe is cancelled, and a line logged after the
  stop no longer re-creates `logs/worker.log`. (#25)
- Worker (Windows): stopping the worker while its startup job runner self-test was still running left that PowerShell
  process behind, holding `remyral-jobrun.ps1` in the data directory open. The worker's stop now cancels the
  self-test and waits until its process has exited (and for a per-job account self-test already under way).
- Machines: a finished login Check (or login / logout) now stores the runtime's new login state before the operation
  reads as finished, so the machine page no longer briefly shows the old state (for example Unknown) right after a
  Check completes.
- Recovery: when a worker reconnected while the master was reconciling one of its lost jobs, the master could retry
  the job instead of resuming the attempt the worker was still running; the worker then declined the retry ("another
  attempt of this job is running here"). The reconciler now decides on one consistent view of the worker's report.
- Git flow: merges approved together ("Birleştirmeleri birlikte onayla") could run in a different order than they
  were approved, so a later merge of the same file could land first and the earlier one was refused with
  "conflicts: …". Merges into one target now always run in approval order (migration 0223 records it). (#4)
- Ops chat: when an answer ended (done, stopped or failed), the conversation could briefly show no running turn
  before the answer or its error line was stored; a message sent in that moment was placed before the answer it
  followed, and Retry could see the user's message as the last one. The end of a turn and its answer or error line
  are now stored together, and the turn shows as running until they are.
- Services: the `service.url_up` / `service.healthy` / `service.down` / `service.removed` events of a stored change
  were emitted only after a further read, so a reader could already see the new state without its events, and a
  concurrent change could make one event compare the wrong rows. They are now computed from the row before and after
  the same statement and emitted as it returns.
- Worker: stopping the daemon did not wait for an update health-file write that a heartbeat had just started, so the
  write could still land in the data directory after the daemon reported it had stopped. The stop now waits for it.
- Runtime capability verification ("Doğrula"): a cancel that reached the worker just after every check had been
  decided was answered as accepted, yet the verification still reported "succeeded". Once a cancel is accepted the
  verification now ends "cancelled"; its complete evidence is still delivered and stored.
- Console (English): the chat composer's command chips and `/` list showed the Turkish commands and hints
  (`/iş New job`, `/yayınla Deploy`), and a command was sent with a Turkish intent line. The English console now uses
  English commands (`/job`, `/deploy`, `/approvals`, `/limits`, `/machine`, `/cancel`, `/rerun`) with English hints
  and intent lines; the Turkish console keeps `/iş`, `/yayınla`, … Both languages' commands (and the ASCII forms
  such as `/is`) are accepted in either language, so typed habits and saved texts keep working.

## [0.9.0] - 2026-11-26

This is the first public release of the control plane (0.9.0, before 1.0); the entries below describe the changes relative to earlier private builds.

### Added

- The source code is published under the Apache License 2.0 (`LICENSE`, `NOTICE`, `TRADEMARKS.md`, and
  `THIRD_PARTY_NOTICES.md` for the licences of dependencies and container images).
- The code, tests and fixtures contain no values specific to one installation: host names, e-mail addresses, machine
  names and paths are configuration or example values. A fresh install has no preset support address; diagnostics
  reports are e-mailed only to an address the owner enters.
- The worker no longer bundles the proprietary Claude Agent SDK; it loads the SDK at run time from the Claude Code installation on the machine, and its bundles
  ship the licence texts of the third-party packages they contain.
- The deploy and publish scripts read the target host and the console domains from configuration instead of built-in
  defaults: `--host` or `REMYRAL_DEPLOY_HOST`, and `REMYRAL_DEPLOY_DOMAIN_PROD` / `REMYRAL_DEPLOY_DOMAIN_STAGING`.
- The web console serves the licence texts of its third-party packages and fonts at `/third-party-licenses.md`.
- The monitoring CloudFormation template has no default console domain; its `Domain` parameter is required.
- Leak check for the public repository: `pnpm check:leaks` (part of `pnpm verify`) refuses installation-specific
  content, and a CI `leaks` job runs it together with gitleaks on the tree and the full history
  ([docs/security/leak-check.md](docs/security/leak-check.md)).
- End-user guides in Turkish are published under `docs/guide/tr/` (index in `docs/guide/README.md`); generic host
  perimeter and access guidance is part of `docs/ops/deploy-coolify.md`.
- Contributor documentation: `CONTRIBUTING.md` (development setup, tests, Developer Certificate of Origin sign-off),
  `SECURITY.md` (private vulnerability reporting) and `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1).

### Fixed

- The CI workflows get past Node setup again, and checkouts no longer keep the GitHub token in the git configuration.
- `pnpm scan:secrets` passes again: generated lockfiles and known test fixtures are recognised.

### Security

- Dependencies with published advisories were updated to their patched releases: fastify, and through the lockfile
  body-parser, qs, hono, @hono/node-server, fast-uri and (test-only) undici.
- Decrypting stored push-notification keys now states the expected authentication tag length explicitly.
- Tool archives that contain symbolic links can no longer place files outside their extraction directory.
- Requests to a self-managed GitLab and to an extension registry follow the same outbound address rules as other
  administrator-configured services, and credentials are never sent to another host after a redirect. A GitLab on a
  private network must be listed in the internal origins setting (`OPS_INTERNAL_ORIGINS`).
- Repository checks run by the control plane reach only public hosts, or hosts listed as internal origins.
- Bitbucket pull-request lookups refuse branch names that could change the search query.
- A captured GitHub webhook delivery replayed under a new delivery id no longer starts an automation again.
- One-time links and similar credential values in a request's query string are masked in the request logs.
- A stored Coolify token can only be decrypted for the connection it was saved for.
- IDE answers from a machine are accepted only from the machine the request was sent to.
- Pending machine pairings are limited per network, so requests from a few networks can no longer block pairing for
  everyone, and owners are notified once per network instead of once per request.
- The metrics endpoint refuses to start on a non-loopback address without a bearer token (`METRICS_TOKEN_FILE`).
- Vault credentials named directly in a job's or a service's secret references are now limited to the credentials
  the job's own project gives its jobs as environment variables (kind "Other", bound under Projects → Policy →
  Environment variables), at every way a job is created and again at assignment; other references are refused with
  the variable name. Workers additionally receive the allowed credentials in a signed part of the lease and inject no
  other vault credential (older workers and masters keep working; the check then applies on the master only). A
  saved automation, schedule or workflow step that names any other vault credential fails its next run with the
  variable name.
- A worker injects one of its own locally stored secrets into a job or service only when the machine's owner exposed
  that name to jobs (`remyral-worker secret expose <name> [--project <id>]`); by default none is. An existing install
  whose jobs named local secrets in their secret references runs those jobs without the variable until the owner
  exposes it; the job timeline names the variable.
- Secret references that were not injected (refused by the project's rules or not exposed on the machine) are shown
  in the job's timeline by variable name.
- Vault credential ids are shown only to those who may change the corresponding setting (project environment
  variables, MCP secret slots, repository credentials, runtime API-key accounts); others see names.
- A service started again from its stored definition checks its vault secrets again and is stopped when the project
  no longer gives one of them to its jobs.
- Conversation exports in Markdown no longer carry raw HTML or script links from message text into the file; code
  blocks are kept as they are.
- The worker's MCP server check connects to the address it validated instead of resolving the name again for each
  request (DNS rebinding).
- A worker accepts a rollback offer only to the previous version it still keeps locally, not to any older signed
  release; the minimum-version floor is unchanged.
- The worker's privileged helper accepts master-signed machine-administration sessions, commands and privileged
  requests only for the worker id recorded locally by root/Administrator (`admin-bind`, done by the installer on an
  enrolled machine); machine administration on a new machine needs that one step after its approval.
- The worker installers can set the machine's local ceiling for AI machine administration both ways
  (`--allow-machine-admin` / `--no-machine-admin`, Windows `-AllowMachineAdmin` / `-NoMachineAdmin`), also on an
  existing configuration; the machine-administration guide states what a compromised control plane could do and how to
  lock a machine down. The default is unchanged.
- A worker whose host jobs fall back to running without filesystem confinement now reports it as a warning with the
  cause and the fix, and refuses AI machine administration in that state unless the machine's owner opts in locally;
  the sandbox guide states what that mode exposes and how to get confinement on Ubuntu 24.04.
- A new installation starts on the Dengeli (Balanced) security preset instead of Serbest (Free), so an authenticator
  code is asked for machine administration, the sandbox, production deploys, credentials and integrations until the
  owner chooses otherwise. The default applies to new installations; a configured preset is never changed by an
  update. The setup wizard, Settings → Security and
  the guides state what each preset waives.
- The assistant no longer acts directly in a turn that has read content you did not write (a job log or output, a
  repository file or diff, a web response, an attachment, a machine's output), nor in later system-written turns of
  that conversation: such actions wait on the usual confirmation card. When you confirm one you can tick "Remember
  this" so the same kind of action on the same target runs without asking again; remembered confirmations are listed
  and can be forgotten in Settings → Chat. Machine administration, approval decisions, settings, credentials, memory,
  installs and deletions are always asked in such a turn. Listing pending merge decisions does not count as such
  content: the assistant sees only the fields the platform generated for them (branch, counts, check states), so
  "approve the PRs" runs at once again; a listing that includes a tool approval written by an agent still does.
