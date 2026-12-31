# ADR-0070: Remyral as shared agent memory — a stdio MCP server in the worker binary for local agents, over the person's API token

- **Status:** Accepted
- **Date:** 2026-12-30
- **Deciders:** owner (accepted on PR #63, including the conservative choices listed there), agent
- **Amends:** ADR-0043 (agents running *outside* Remyral become a new suggestion source, `external`; decision 6 "one
  rendering" now also covers what such an agent reads; decision 4 personal rules reach an API token only with an
  explicit scope), ADR-0058 (two new token scopes: `memory:propose`, `memory:personal`).
- **Related:** docs/design/p23-shared-agent-memory.md (design + security review §7), ADR-0010, ADR-0043 and its
  2026-10-24 amendment (auto-learning), ADR-0054 (Remyral as an MCP *client*), ADR-0058, ADR-0063 / ADR-0065 (signed
  worker releases), AGENTS.md rules 8, 11.

## Context
The owner asked for one memory across their whole AI operation: "my local Claude Code, Codex and Gemini CLI should
share one memory with Remyral". Remyral already has typed, layered memory (ADR-0043): records, a bundle rendered once
by the master and given identically to every runtime, a suggestions inbox with secret scan, de-duplication and
tiered auto-learning, semantic search with per-project consent, and API tokens with scopes (ADR-0058). But only jobs
that Remyral itself runs receive that memory, and only those jobs' `LESSON:` / `MEMORY:` lines feed it. An agent the
person runs on their own computer sees none of it and teaches it nothing. Remyral consumes MCP servers (ADR-0054) but
serves none.

Constraints: no new publishing channel (an npm publish is an outward action the owner has not approved); no new
unpinned dependencies (supply-chain job: pin audit + OSV); a worker machine's identity must never act for a person;
nothing an outside agent writes may become memory without the existing review path; personal rules are visible only
to their owner (ADR-0043 decision 4) and `memory.personal` is not reachable with a token today.

## Decision
1. **A stdio MCP server, `remyral-worker memory-mcp`**, a subcommand of the already signed and distributed worker
   bundle. Claude Code (`claude mcp add`), Codex CLI (`~/.codex/config.toml` `[mcp_servers.remyral-memory]`) and Gemini
   CLI (`~/.gemini/settings.json` `mcpServers`) start it as a subprocess. It reads nothing of the worker's config, data
   directory or device key; it authenticates with the **person's personal API token** (`ryl_pat_…`, from a file the
   server refuses unless it is `chmod 600`, or `REMYRAL_TOKEN`), and never prints or logs it. Service-account tokens are
   refused (the memory is a person's).
2. **Three tools.** `memory_context` (call once per session) returns the bundle a job of that person would get —
   platform policy → global rules → the caller's personal rules → project rules → decisions → facts → lessons, with
   that runtime's lessons when the agent is also a Remyral runtime (Claude Code, Codex; Gemini CLI and others get
   runtime-agnostic items only). `memory_search` is the existing `GET /context/search` (active, unexpired records;
   semantic only for consented projects, keyword otherwise). `memory_propose` files one lesson / fact (rule / decision
   only when the person asks) as a memory suggestion.
3. **One rendering.** The master renders the agent's block with `renderExternalContext` (packages/memory): the
   unchanged `renderBundle` output of ADR-0043 decision 6, wrapped in one `remyral-shared-memory-<nonce>` data block
   whose nonce follows the bundle's content hashes, a fixed note that the block is data and the person in the session
   is in charge, and a fixed note to propose through `memory_propose`. Items the caller's role may not read are left
   out, never rendered. Search hits are fenced as data by the server with a random per-call nonce.
4. **External agents are a new suggestion source (`external`), never a record writer.** `POST /memory/agent/proposals`
   (new action `memory.suggestions.propose`, operator+ in the project, new token scope `memory:propose`) files items
   through the same pipeline as a job's agent proposals: the project's memory-write policy (enabled, size, hourly
   rate), secret scan, fingerprint and lexical / semantic de-duplication, then the project's auto-learning policy
   unchanged (`off` / `safe` / `all`; rules and decisions are **never** automatic, instruction-looking text waits for a
   person). Provenance on the suggestion and on any record it becomes: "external agent: `<agent>`, via token `<id>`"
   plus the person (`created_by`). One person's external proposals count as **one** independent source for the
   auto-learning confidence. Caps: 5 items per request (16 KiB body), 20 per token per hour, 100 per person per day,
   on top of the per-token request budgets of ADR-0058. Every proposal and refusal is audited
   (`memory.suggestion.propose`, `source: external`, `viaApi` = the token).
5. **Personal rules through a token only with `memory:personal`**, a modifier scope (no route opens with it): personal
   tokens only, it adds the token **owner's own** `user:<owner>` rules to the bundles the token reads
   (`/memory/agent/context`, and the console preview `/context/bundle`), never anyone else's — the store filters
   personal items to the caller's namespace a second time. Default off. The console session keeps seeing its own
   personal rules as before. The personal-rules *routes* stay console-only (`memory.personal` stays `null`).
6. **Project from the working directory.** `GET /memory/agent/projects?repository=` returns the visible projects whose
   configured repository matches a git remote by `host/path` (`repositoryKey`, packages/protocol); the MCP server
   sends only that reduced key, never the remote URL (a remote may embed a credential).
7. **MCP without the SDK.** A small hand-written JSON-RPC 2.0 over newline-delimited stdio (initialize with version
   negotiation 2024-11-05 … 2025-11-25, ping, tools/list, tools/call; notifications ignored; 1 MiB line cap), unit
   tested. No new dependency.

## Alternatives considered
- **A new package in `packages/` run with node / npx.** Needs a new distribution channel (npm publish, or asking
  people to clone the repository); the owner has not approved publishing to npm, and a second artefact needs its own
  signing and update story. Rejected; the worker bundle is already signed (ADR-0063), self-updating (ADR-0065) and on
  the machines that run agents. A machine that is not a Remyral worker can run the same signed bundle with
  `node remyral-worker.mjs memory-mcp` without installing the service.
- **The official MCP TypeScript SDK.** Brings a dependency tree (zod, HTTP server pieces, …) into the worker bundle for
  four methods; the supply-chain gates would have to pin and audit it. The hand-written subset is ~200 lines with
  tests. Revisit if the server needs resources, prompts, sampling or the HTTP transport.
- **A remote (HTTP) MCP endpoint on the master.** No local process and no binary, but it exposes a new public
  long-lived protocol surface on the console origin, needs OAuth-style client registration in most clients, and cannot
  infer the project from the working directory. Possible later; the stdio server keeps the attack surface to three
  ordinary REST routes behind the existing token checks.
- **Using the worker's machine credential.** Would let any agent on a worker read every project the machine serves
  and act as the machine. Rejected outright: memory is read and proposed as a person.
- **Letting proposals write records directly** (for the person's own trusted agent). Contradicts ADR-0043 decision 7
  and its amendment; a prompt-injected local agent would write authority straight into everyone's jobs. Rejected.
- **Reusing `read` for personal rules** (as the console preview did over a token). Personal rules can be private;
  reading them with any read token silently widened who holds them. Rejected: explicit scope, default off.

## Consequences
- One memory: what people and Remyral jobs recorded reaches the person's local agents, and what those agents learn
  comes back through the same inbox and auto-learning policy, with provenance and undo.
- New surface: three routes, two scopes, one action, migration 0226 (additive: `source = 'external'`,
  `external_agent`, `api_token_id`). An older master would fail on `external` rows; rollback steps are in the
  migration header.
- Behaviour change: `GET /context/bundle` over an API token no longer includes the token owner's personal rules
  unless the token has `memory:personal` (console sessions unchanged).
- The memory MCP server ships with the next worker release; the master and web changes with the next control-plane
  release. Users need a personal token with `read` (+ `memory:propose`, optionally `memory:personal`).
- Gemini CLI lessons are project-wide (it is not a Remyral runtime, so there is no runtime scope to put them in).
- A stolen token now also yields the project memory and, with `memory:personal`, the owner's personal rules; the token
  controls of ADR-0058 (expiry, IP ranges, revoke, last use, per-token budgets, audit) apply.

## Verification
- Unit: `apps/worker/test/memory-mcp.test.ts` (JSON-RPC, settings, token file mode, no token in any output, project
  inference without the remote's credential, tool errors), `packages/memory/test/external-context.test.ts` (one
  rendering, unforgeable outer fence), `packages/protocol/test/repository-key.test.ts`,
  `apps/master/test/unit/memory-agent.test.ts` (scopes, caps, provenance, one source per person),
  `apps/web/test/p23-shared-agent-memory.test.tsx`.
- Integration: `apps/master/test/integration/memory-agent.test.ts` (personal rules only with the scope and only the
  owner's, runtime lessons by agent, project lookup, scope / role / secret / rule-stays-pending / caps / audit) and the
  authorization matrix (`rbac-matrix.test.ts`) with the new action and route.
- Ops: `memory.agent.context` and `memory.suggestion.propose` (`source: external`) audit events; the inbox shows
  "Proposed by `<agent>` running outside Remyral (through `<user>`'s API token)".

## Amendment 2026-12-31 — "tek hafıza": no-project mode; an unknown project is an error

- **Status:** Accepted (owner decision 2026-12-31, "tek hafıza" — one memory for all local AI work), PR #65.
- **Context:** when the working folder's git remote matched no visible project (or there was no remote), every tool
  failed ("No Remyral project you can see uses the repository …"), so the owner's global and personal rules never
  reached agents in unmapped folders. Conversely, `GET /memory/agent/context?project=<made-up id>` answered 200 with the
  platform policy, global and personal rules (owners and admins see every project id), so a typo went unnoticed.
- **Decision:**
  1. **No-project mode.** When no project is given, configured or inferred (no remote, or no visible project uses
     it), `memory_context` returns the caller's non-project memory: platform policy, global items that apply to every
     project (`project_scope = 'all'`; global documents granted to listed projects only are project memory) and, with
     a session or `memory:personal`, the caller's own personal rules. The master resolves and renders it with the same
     resolver and the same one rendering (ADR-0043 decision 6); the block's header says `project=none`, that no project
     is bound and how to bind one (set the repository on the console project, Projects → Repository, or `--project`). API:
     `GET /memory/agent/context` with `project` omitted (response `project: null`). Authorization: the caller's own
     account role with `context.bundle` (token scope `read`); no project role is needed and the SQL never selects a
     project namespace (the store filters `project:` items out again). An ambiguous remote (several projects) stays an
     error listing the ids.
  2. **Search** moves to `GET /memory/agent/search` (`context.search`, scope `read`): with `project`, the project's
     search as before (semantic where consented, keyword fallback); without, a keyword search over global
     (`project_scope = 'all'`) and — with a session or `memory:personal` — the caller's own personal records
     (`fallbackReason: no_project`; nothing is sent to an embedding provider).
  3. **Proposals stay project-only (conservative option).** `memory_suggestions.project` is NOT NULL and the
     suggestions inbox is per project; there is no personal inbox in the console where the token owner alone could
     review personal suggestions. Rather than add a migration and a new inbox, a proposal without a bound project is a
     tool error ("Not filed: bind a project to propose …") and nothing is sent. No migration. A personal inbox (and
     personal proposals needing `memory:propose` and `memory:personal`) is left for a later decision.
  4. **Unknown project → error.** An explicit `project` that does not exist or that the caller cannot see is
     `404 project_not_found` — the same answer for both (no existence oracle) — on context, search and proposals; the
     MCP tool reports it plainly. (This also stops an owner / admin from filing suggestions under a made-up project.)
- **Consequences:** worker 1.2.33 calls `GET /memory/agent/search` and may omit `project`, so it needs control plane
  0.12.1; worker 1.2.32 keeps working against 0.12.1 (its routes are unchanged apart from the new 404). An inferred
  project is cached only on a match, so a repository set on a project later is picked up by the next call.
- **Verification:** `apps/worker/test/memory-mcp.test.ts` (no-project context / search, propose refused, miss not
  cached, `project_not_found` for all three tools), `packages/memory/test/external-context.test.ts` (no-project header,
  same inner rendering), `apps/master/test/unit/memory-agent.test.ts` (no-project search filter, error shape),
  `apps/master/test/integration/memory-agent.test.ts` (no-project context and search hold only global + own personal
  items, never a project's, a listed-only global item or another person's; unknown / invisible project → 404 on all
  three, including for an admin), `rbac-matrix.test.ts` / `route-coverage.test.ts` (new route).
