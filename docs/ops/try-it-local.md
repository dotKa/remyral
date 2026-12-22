# Try Remyral on your own computer (try-it mode)

- **Applies to:** anyone who wants to see the control plane work on a laptop or desktop before installing it on a server
- **Not for:** production, a team, or any data you want to keep — see [selfhost-install.md](selfhost-install.md) for that
- **Design / decision:** [try-it-local](../design/try-it-local.md), [ADR-0069](../adr/0069-try-it-local-mode.md)

`remyral-ctl try up` brings the control plane (console, API, database, queue) up on **one computer** at
`http://127.0.0.1:8787`, from the same signed release and images a server install uses. You create the owner account,
open the console and pair a worker on the same computer. No domain, no Let's Encrypt, no open ports, no root.

> **This is a local trial, not a production install.** Plain http on the loopback interface (nothing else can reach
> it, and nothing is encrypted on the wire), data in local Docker volumes, no backups, no automatic updates. The
> console shows a "Try-it mode" band on every screen. For real use install the control plane on a Linux server
> ([selfhost-install.md](selfhost-install.md)); there is no migration from a trial to a server.

## 1. What you need

| | |
| --- | --- |
| System | macOS (Apple silicon or Intel), Linux, or Windows 10 / 11 **inside WSL 2** (e.g. Ubuntu) |
| Docker | Docker Desktop (macOS, Windows with "WSL integration" on for your distribution) or Docker Engine on Linux; Compose ≥ 2.24 |
| Memory | about 2 GiB free for Docker (Docker Desktop → Settings → Resources: 4 GiB or more is comfortable) |
| Tools | `bash`, `curl`, and **OpenSSL 3 or Node.js ≥ 18** to verify release signatures (macOS's own `openssl` is LibreSSL without Ed25519: `brew install openssl@3`, or have Node.js installed — the worker needs Node.js 24 anyway) |
| Browser | any current browser on the same computer (Chrome, Edge, Firefox, Safari) |

Your user account is enough; do not use `sudo` for `remyral-ctl try`. Installing a **worker** later asks for `sudo`,
as on any machine.

## 2. Start it

Download `remyral-ctl` from the official release channel and check the key it trusts, exactly as for a server install
([selfhost-install.md §2](selfhost-install.md#2-install)). Try-it mode needs a release that ships `compose.try.yaml`
(releases after 0.10.1; `remyral-ctl try up` says so if the release is older):

```sh
v=<version>    # the current release, see the README or the release announcement
curl -fsSLO "https://releases.remyral.com/control-plane/$v/remyral-ctl"
# the key id of the release key it trusts (compare it with the release announcement):
k="$(sed -n "s/^REMYRAL_TRUSTED_KEYS='\([^ ']*\).*/\1/p" remyral-ctl)"
printf '%s=' "$k" | tr '_-' '/+' | base64 -d | shasum -a 256 | cut -c1-16    # Linux / WSL: sha256sum

bash remyral-ctl try up
```

What it does: checks Docker, Compose, the port and the signature tool; downloads the newest release from the signed
feed and **verifies its signature and every file** (it stops before changing anything if that fails); writes
`~/.remyral-try/` (mode 0700: the database / Redis passwords in `stack.env`, 0600, never printed); pulls the master and
console images **by their signed digest**; generates the key files inside a Docker volume; migrates the database;
starts the stack; checks that `http://127.0.0.1:8787/api/status` and the console answer; prints a **one-time setup
token**.

Options: `--port 9000` (default 8787; any free port from 1024), `--version <v>` (default: the newest release),
`--release-url https://…` (your own release channel), `--bundle <dir>` (an offline copy of a release directory),
`--project remyral-try-<name>` (a second, separate trial; its data goes to `~/.remyral-try-<name>/`), `--data-dir <dir>`,
`--dry-run` (checks, verifies and prints every step, changes nothing).

## 3. Create the owner, sign in

1. Open `http://127.0.0.1:8787/setup`, enter the setup token, choose a username and a password. Lost the token?
   `bash remyral-ctl try token` prints a new one while no account exists.
2. Sign in at `http://127.0.0.1:8787`. The first sign-in connects your authenticator app (TOTP) and shows 10 recovery
   codes, as on a server — the trial uses the same account security.
3. The setup wizard opens; skip the steps you do not need for the trial.

## 4. Pair a worker on the same computer

In the console: **Machines → Add machine**, pick this computer's system and run the shown command in a terminal (it
asks for `sudo`). The command downloads the installer kit from `http://127.0.0.1:8787`, checks its SHA-256 against the
signed installer index and installs the worker with the master URL **`ws://127.0.0.1:8787/v1/worker`**. Workers accept
plain `ws://` for a loopback address only ([worker-pairing.md](worker-pairing.md)), so this works without TLS — and
only on this computer. Approve the machine in the console when it appears, then follow
[runtime-setup.md](runtime-setup.md) to log a runtime (Claude Code, Codex, Pi, OpenCode) in on it.

The "Add machine" kits come from the worker releases the master fetches from the signed release channel, so the
computer needs internet access for that. Other computers, phones and workers in containers cannot reach a trial: inside
a container `127.0.0.1` is the container itself.

## 5. Stop, start again, delete

```sh
bash remyral-ctl try status                        # health of each service, the release, the log command
bash remyral-ctl try down                          # stop and remove the containers; the data stays
bash remyral-ctl try up                            # start again (same port, same data; a newer release upgrades)
bash remyral-ctl try remove-data --confirm-delete  # delete the trial: containers, Docker volumes, ~/.remyral-try
```

`remove-data` refuses to run without `--confirm-delete`, and refuses any directory that is not a trial's own. Uninstall
a paired worker as on any machine ([worker-install.md](worker-install.md)). The downloaded images stay in Docker's
cache (`docker image prune -a`).

## 6. What is different from a server install — and what is not

| | Server install (`remyral-ctl install`) | Trial (`remyral-ctl try`) |
| --- | --- | --- |
| Where | a Linux server; macOS, Windows and Docker Desktop are refused | macOS, Linux, Windows in WSL 2; Docker Desktop or Engine |
| Address | `https://<your domain>`, ports 80 / 443 or your proxy | `http://127.0.0.1:<port>`, published on the **loopback interface only** |
| TLS | Let's Encrypt, Cloudflare or your proxy | none (nothing leaves the computer) |
| Session cookies | `__Host-ras`, `__Host-ras-csrf` (Secure) | `remyral-try-ras`, `remyral-try-ras-csrf`, without Secure (Safari refuses Secure cookies on `http://localhost`) |
| Requests the master answers | its domain | only requests addressed to `127.0.0.1` / `localhost`; others get 421 (also stops DNS-rebinding pages) |
| Key files | `<data>/secrets/` on the host, owned by the service user | generated inside a Docker volume; nothing secret on the host but `stack.env` |
| Backups, update timer, console-driven host actions | yes | no |
| Tam IDE, Coolify SSO | optional | not available |

**Unchanged in a trial:** release signature and image digest verification; the master's authentication (password,
authenticator app, recovery codes, step-up codes, CSRF double submit), authorization and audit; the worker's rules
(outbound only, `ws://` for loopback only, sandbox). The master refuses try-it mode (`REMYRAL_TRY_LOCAL`) unless its
console origin is `http://127.0.0.1:<port>` or `http://localhost:<port>`, so a server cannot be switched into it by
accident, and the port binding to `127.0.0.1` is fixed in `compose.try.yaml`.

## 7. Trying an unreleased build (contributors)

To run a local build of this repository the same way, build the two images and point `try` at the checkout. Nothing
of this is signature-checked, and `remyral-ctl` says so:

```sh
docker build -f apps/master/Dockerfile -t remyral-master:try-dev .
docker build -f apps/web/Dockerfile -t remyral-web:try-dev .
bash infra/selfhost/remyral-ctl try up --project remyral-try-dev --port 18787 \
  --from-source "$PWD" --master-image remyral-master:try-dev --web-image remyral-web:try-dev
```

A source copy of `remyral-ctl` has no release key compiled in, so the master of such a trial does not fetch worker
releases; pair a worker you built yourself with a pairing code instead ([local-fleet-test.md](local-fleet-test.md)).

## 8. Troubleshooting

- **`port 8787 on 127.0.0.1 is in use`** — another program listens there: `--port 9000`.
- **`release signatures need OpenSSL 3 …`** — `brew install openssl@3` (macOS), or install Node.js.
- **`release … predates try-it mode`** — the newest release on your channel is older than this feature; use
  `--version` with a newer one.
- **`the trial is not healthy`** — the message names the failing check; `bash remyral-ctl try status` shows the log
  command. Docker Desktop with too little memory is the usual cause.
- **The console answers `misdirected_request` (421)** — open it as `http://127.0.0.1:<port>` or
  `http://localhost:<port>`, not under another name or address.
- **Windows** — run every command inside the WSL 2 terminal, not in PowerShell or Git Bash.
