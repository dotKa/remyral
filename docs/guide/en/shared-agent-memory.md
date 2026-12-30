# Shared agent memory: Claude Code, Codex and Gemini CLI on your computer use Remyral's memory

Turkish original: [ortak-ajan-hafizasi.md](../tr/ortak-ajan-hafizasi.md)

Remyral's jobs already share one memory: rules, decisions, facts and lessons per project, your personal rules, and
what agents learned (see [hafiza-katmanlari.md](../tr/hafiza-katmanlari.md), Turkish). With **`remyral-worker
memory-mcp`** the agents you run yourself — Claude Code, Codex CLI, Gemini CLI, … — read the same memory and propose
what they learn back into it. One memory for all your agents.

What an agent gets, as an MCP server named `remyral-memory`:

| Tool | What it does |
| --- | --- |
| `memory_context` | At the start of a session: the project's memory exactly as a Remyral job receives it — platform policy, global rules, your personal rules (only if you allow it, see below), project rules, decisions, facts, lessons — as one clearly marked data block. Codex and Claude Code also get the lessons Remyral learned for that runtime. |
| `memory_search` | Searches the project's memory (current records only) — by meaning when the project allows it, otherwise by keywords. |
| `memory_propose` | Proposes a lesson or fact (a rule or decision only when you ask). It arrives in **Project → Memory → Suggestions** like any other suggestion: secrets are refused, duplicates merged, and the project's *auto-learning* setting decides whether a person must look first. Rules and decisions always wait for a person. Nothing is stored directly. |

The server talks to Remyral with **your API token**, never with the machine's worker identity. It can see only what
you can see.

## 1. Get the program

`remyral-worker` is the same signed program the Remyral worker uses.

- **On a computer that is a Remyral worker:** the `remyral-worker` command is already installed.
- **On any other computer:** take `remyral-worker.mjs` from a signed worker release (the same file the worker
  install uses, see [worker-install.md](../../ops/worker-install.md); check its SHA-256 against the release manifest)
  and run it with Node.js 24 (as the worker): `node /path/to/remyral-worker.mjs memory-mcp …`. Wherever this guide says
  `remyral-worker`, use `node /path/to/remyral-worker.mjs` instead. You do not install or pair a worker for this.

## 2. Create an API token

Console → **Settings → API tokens → New token** (see [api-anahtarlari.md](../tr/api-anahtarlari.md), Turkish):

- **Read** — needed (memory, search, finding the project).
- **Memory proposals** (`memory:propose`) — so agents can propose what they learned (operators and above).
- **My personal rules** (`memory:personal`) — optional: your own personal rules join the memory your agents read.
  Only ever yours, never anyone else's. Leave it off if you do not want them on this computer.

Copy the token (it is shown once) into a file only you can read:

```sh
mkdir -p ~/.config/remyral
touch ~/.config/remyral/token && chmod 600 ~/.config/remyral/token
# paste the token into ~/.config/remyral/token with an editor
```

The server refuses a token file that other users can read. Instead of a file you can set the environment variable
`REMYRAL_TOKEN`. The token is never printed or logged.

## 3. Connect your agents

Replace `https://remyral.example.com` with your console address. Each agent starts the server itself.

**Claude Code**

```sh
claude mcp add remyral-memory --scope user \
  -e REMYRAL_URL=https://remyral.example.com \
  -e REMYRAL_TOKEN_FILE="$HOME/.config/remyral/token" \
  -- remyral-worker memory-mcp --agent claude-code
```

Optional, so every session starts with the memory without the agent having to call the tool — a SessionStart hook in
`~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup",
        "hooks": [
          {
            "type": "command",
            "command": "remyral-worker memory-mcp --print-context --agent claude-code --url https://remyral.example.com --token-file ~/.config/remyral/token"
          }
        ]
      }
    ]
  }
}
```

**Codex CLI** — `~/.codex/config.toml`:

```toml
[mcp_servers.remyral-memory]
command = "remyral-worker"
args = ["memory-mcp", "--agent", "codex"]

[mcp_servers.remyral-memory.env]
REMYRAL_URL = "https://remyral.example.com"
REMYRAL_TOKEN_FILE = "<your-home>/.config/remyral/token"
```

**Gemini CLI** — `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "remyral-memory": {
      "command": "remyral-worker",
      "args": ["memory-mcp", "--agent", "gemini-cli"],
      "env": {
        "REMYRAL_URL": "https://remyral.example.com",
        "REMYRAL_TOKEN_FILE": "<your-home>/.config/remyral/token"
      }
    }
  }
}
```

In the Codex and Gemini files write the token file's absolute path (`~` is not expanded there).

Then ask the agent something like "load the Remyral memory for this project".

## 4. Which project?

The server picks the project in this order: the `project` argument of a tool call; `--project <id>` (or
`REMYRAL_PROJECT`); otherwise the Remyral project whose repository is the git remote `origin` of the folder the agent
was started in (https and ssh remotes match alike; only `host/path` is sent, never the full remote address). If no or
several projects match, the tool says so — then set `--project`.

## 5. Options

| Option | Environment | Meaning |
| --- | --- | --- |
| `--url <console>` | `REMYRAL_URL` | Console address; https only (http only for `localhost`). |
| `--token-file <path>` | `REMYRAL_TOKEN_FILE` | File with your token (`chmod 600`). Or the token in `REMYRAL_TOKEN`. |
| `--agent <agent>` | `REMYRAL_AGENT` | `claude-code`, `codex`, `gemini-cli`, `opencode`, `pi`, `other`. Default: guessed from the agent's MCP client name. |
| `--project <id>` | `REMYRAL_PROJECT` | Fixed project instead of the git remote. |
| `--print-context` | | Print the memory block once and exit (for hooks). |

## 6. What you see in Remyral

- Proposals appear in **Project → Memory → Suggestions** as "Proposed by Gemini CLI running outside Remyral (through
  `<you>`'s API token)". Accept, edit, type or dismiss them like any suggestion; with auto-learning on, clean lessons
  and facts may be accepted automatically (and can be undone).
- The audit log records each memory read (`memory.agent.context`) and each proposal (`memory.suggestion.propose`,
  source `external`) with the token.
- Limits: 5 items per request, 20 proposals per token per hour, 100 per person per day.

## 7. Troubleshooting

| Message from the tool | What to do |
| --- | --- |
| "lacks a scope … memory:propose" | Create a token with **Memory proposals**. |
| "refused the API token … expired / revoked" | Create a new token and replace the file. |
| "No Remyral project you can see uses the repository …" | Set `--project`, or check the project's repository in Remyral. |
| "personal rules not shared with this token" | Expected without **My personal rules**. |
| The server does not start; stderr says "can be read by other users" | `chmod 600` the token file. |
