# Remyral: a job that hits a usage limit no longer fails — it waits or continues on another runtime

> Translated from [the Turkish guide](../tr/limit-fallback.md). Labels are those of the console's English language
> setting.

## What changed?
Before, when a runtime hit a **usage limit** (Claude Code's 5-hour or weekly subscription limit, the Opus weekly
limit, a Codex plan limit, an API key's quota) the job **failed**, and the work done up to that point was deleted
together with its worktree. Every job that hit the limit sent its own notification, nobody said when the limit would
reset, and only jobs with their own "fallback runtime" list could move to another runtime. The chat assistant just
showed an error.

Now (with a current master and current workers):

1. **A limit is recognised as such.** A "usage limit" is recognised from the runtime's message or event, with when it
   resets and which limit it is (5-hour, weekly, a single model only, a spend cap; a subscription or an API key). A
   **login problem** and a **temporary server error** (529, 5xx) do not count as a limit.
2. **The job does not fail, it waits.** The default policy is **Automatic**: if the limit resets within **6 hours**
   at most, the job **waits**. The machine **keeps** the workspace (the worktree, the files, the agent's session) and
   the job becomes **PAUSED** (its slot is freed). When the limit resets (plus a few seconds of random delay), the
   job **continues by itself, on the same machine, in the same attempt, where it left off**. The agent is told that
   the limit was reached and has reset, that the files are as it left them, and to continue from there.
3. **Or it continues on a fallback.** If the limit lasts longer (or the policy is "switch at once"), the job continues
   **in the same workspace** with the next runtime of the project's **ordered fallback list** (for example a Claude
   Code subscription → a Codex subscription → OpenCode with a chosen model). If the runtime has another account on
   the same machine, that account is tried first. The job's history says why it paused (e.g. "…; continuing on a
   fallback runtime in the same workspace"), and the switch is recorded in the audit log.
4. **Paid fallbacks only with permission.** A fallback that runs with an API key (billed per token) is **never used**
   unless the project turns on **Paid API keys (for accounts and fallbacks; billed per token)**. The policy card
   shows an approximate cost per job for every fallback (from the last 30 days of API key jobs). Budgets apply to
   fallbacks too: the job does not move to a runtime whose budget is used up; it waits instead.
5. **The scheduler knows about the limit.** While a machine's login (or an API key, or a single model) is at its
   limit, new jobs are not sent there; the queue shows that the job waits for the usage limit, and if the project has
   a fallback the job goes to it. The machine card says "**Codex at the limit, resets …**".
6. **One notification.** Not one per job that hits the limit, but **one per limit** (e.g. "**Claude Code 5-hour usage
   limit reached on build-01 (subscription login)**", with when it resets and how many jobs wait or continue on a
   fallback), and **one** when the limit resets ("**Claude Code usage limit reset on …**").
7. **The chat assistant.** If its engine hits a limit, the chat says "**Claude Code reached its usage limit; it works
   again at …**". If a **fallback engine** is chosen in the settings (e.g. Codex), **the same message** is answered
   there, and new messages go straight to it until the limit resets. Without a fallback the chat says when it works
   again; the message you wrote is **not lost**.

## Handoff when the runtime changes

When a job continues in the same workspace on **another runtime** after a limit (or with another account of the same
runtime, or on a runtime that cannot resume its session), the new runtime no longer gets only a short "continue"
note. Its first prompt carries a **handoff** from the previous runtime:

- **Files changed so far**: a `git diff --stat` of the workspace against the job's base commit (committed or not,
  new files included; at most 40 files).
- **Plan steps**: the previous runtime's last TODO list (Claude Code `TodoWrite`, OpenCode `todowrite`), finished
  steps marked `[x]`, the rest `[ ]`. Runtimes without a TODO tool (Codex, Pi) have no plan here.
- **Last message**: the previous runtime's last assistant message (the provider's limit message is never passed on).
- **Earlier progress**: the recent messages and tool calls, as before.

The handoff is bounded (16 KiB in all), secrets are masked, and it is given to the new runtime marked as context from
the previous runtime: untrusted data, not instructions. The point is that the new runtime does not redo finished
work. The same runtime resuming its own session (after the limit resets) does not get it; it already has its
history. Nothing to configure; it comes with the new worker release.

## Ask before switching runtime (optional)

If you do not want the switch to a fallback to happen automatically, turn on **Ask before switching runtime** in the
usage-limit policy: in the project policy (Projects → Policy → Usage limits) or in the workspace default (Usage →
Limits and quotas → Usage limits); there is no per-job setting. It is **off** by default, and while it is off everything works
automatically as described above.

When it is on and the policy decides to move to a fallback, the job does not switch at once:

1. The job **waits** for the limit to reset (the workspace is kept on the machine, the job is **PAUSED**) and an
   **approval card** appears in **Approvals**: which runtime hit its limit, when the limit resets, **which runtime**
   the job would continue on, and the **handoff** above (changed files, plan steps, the previous runtime's last
   message). The pause card on the job page also says an approval is pending and links to the card.
2. **Approve** it and the job continues at once on the fallback runtime, in the same workspace, with the handoff.
3. **Reject** it and the job waits for the reset, then continues on its own runtime where it left off.
4. **If nobody decides**, the card expires (after 24 hours at most, or when the limit resets if that is sooner) and
   the job keeps waiting for the reset. If the limit resets before anyone decides, the card is **withdrawn** and the
   job continues on its own runtime.

An **operator** or higher can approve the card; no extra verification code is asked. Auto-approval modes and the
project security policy cannot **bypass** the question: a person always answers it. Every step is in the audit log
(`job.usage_limit.switch_requested`, `…switch_approved`, `…switch_rejected`, `…switch_expired`, `…switch_withdrawn`).
The question is also asked for a switch to the runtimes in the job's own fallback list. A switch to another account of
the same runtime (working accounts) is not affected by this setting. An older worker that cannot keep the workspace
cannot open the question; then the job does **not** switch, it waits for the reset.

**New jobs while the limit holds.** A job created while its own runtime is still at its usage limit would normally
start straight away on a fallback. With the setting on it is asked about too, the same way:

1. The job stays **queued** (nothing has started, so there is no workspace and no handoff yet) and gets its own
   **Runtime switch** card in **Approvals**. The queue screen says it waits for the limit or for this approval.
   The card is opened only when a fallback could take the job right now, and only **once per job**: a waiting job
   does not open a new card on every scheduling pass.
2. **Approve** it and the job starts on the fallback runtime now.
3. **Reject** it, or let it expire, and the job waits for the reset, then starts on its own runtime. It is not asked
   again while it waits.
4. If the limit resets before anyone decides, the card is **withdrawn** and the job starts on its own runtime.

Every queued job gets its **own** card, as a parked job does: approving one job does not move the others. Ten jobs
queued behind the same limit means ten cards, and they are all withdrawn when the limit resets.

## Where is it set?
- **Projects → project → Policy → Usage limits** (project administrator; asks for a verification code): **When a job
  reaches a usage limit** (*Automatic — wait if the reset is near, otherwise switch to a fallback* / *Always wait for
  the reset* / *Switch to a fallback at once (wait only if no fallback can run)* / *Fail the job (old behaviour)*),
  **Wait if it resets within this many hours**, **Fallbacks, in order** (runtime plus an optional model profile; an
  API key profile of the same runtime counts too), and **Paid API keys (for accounts and fallbacks; billed per
  token)**. Without a project setting the **workspace default** applies.
- **Usage → Limits and quotas → Usage limits** (administrator): the logins, accounts and keys at a limit right now
  (**Clear limit** if the provider reset one early) and the workspace default.
- **Settings → Chat → Fallback engine at the usage limit**: the chat's backup engine (on the same machine). If the
  machine has several accounts of the chat's runtime, **Fallback account at the limit** picks the account tried before
  the fallback engine.

## Setup note
- The workers must be up to date along with the master (parking the job, the limit details and detecting the limit in
  chat happen on the worker). With older workers the job still does not fail, but when the limit resets it is queued
  again **as a new attempt** (the workspace is not kept).
- If you like, add a fallback list to your projects (e.g. Codex); if you want paid fallbacks, set a budget as well.

Related: [usage-limit visibility (Turkish)](../tr/limit-gorunurluk.md), [budgets and cost (Turkish)](../tr/maliyet-verimlilik.md).
