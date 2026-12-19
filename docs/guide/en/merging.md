# Remyral: merging (several agents' code → one branch, one PR)

> Translated from [the Turkish guide](../tr/birlestirme.md). Labels are those of the console's English language
> setting.

## What is it?
When a job hands sub-jobs to other agents (or when several steps of a workflow work in the same repository), every
agent works on **its own branch**. Before, each of them opened its own PR and nobody merged them together. Now **the
master merges them**:
- All branches are collected on one **integration branch**: `int/<first 8 characters of the job>`.
- If there is a conflict, a limited number of **conflict-resolution jobs** (agents) are opened to resolve it.
- The project's **tests** run on the result; if they break, a limited **fix job** is opened.
- At the end **ONE PR** is opened (GitHub). Sub-jobs do not get PRs of their own.
- **You still approve the merge** (admin + verification code). There is no automatic merge.

Model: **master-managed integration, one PR** ([ADR-0041](../../adr/0041-master-managed-integration.md)).

## How does it work? (step by step)
1. The coordinator job (e.g. Claude Code) splits the work and opens sub-jobs. It tells each sub-job which files it
   will touch (`paths`, e.g. `src/api/`, `docs/`). If two sub-jobs claim the same files, a **warning** appears (the
   agent sees it and so does the console). It is not blocked, but it means there is a risk of conflicts.
2. The sub-jobs finish, and each is **verified** by git flow (the branch they really pushed, the right signature).
3. When the coordinator finishes as well, the master starts the integration:
   - The `int/…` branch is created from the target's (e.g. `main`) current state.
   - An **integration job** merges the branches one after another with real git on a machine — **no agent in this
     step**, only git.
   - Order: dependencies first, then branches whose files do not overlap, the ones that may conflict last; the
     coordinator's own changes come at the very end.
4. **If there is a conflict:** merging stops; a **resolution job** (an agent, under the same rules as the coordinator)
   sees both sides' changes, the conflict markers and both tasks' descriptions, and fixes **only the conflicting
   files**. Then merging continues. By default at most 3 rounds; if that is not enough the integration stops in the
   **Needs you** state.
5. **Tests:** once everything is merged, the project's test command (Projects → project → **Deploys** → **Verification
   and health** → **Test command**) runs, or, without one, the build / lint / test scripts in `package.json`. If they
   break, **1 fix job** (default); if they are still broken, **Needs you**.
6. **One PR:** on GitHub a PR `int/…` → `main` is opened; its description lists the tasks, which agent / runtime /
   machine did each, the conflict log and the test result. Repositories without GitHub (plain git) get no PR; the
   same protected merge is used.
7. **Merge:** the **Integration** panel on the job's page points to the job whose **Changes** tab has **Request
   merge** → approval + verification code → merge. (On GitHub you can also merge the PR there; your branch protection
   rules apply.) Once merged, the sub-jobs are marked approved automatically too (with you as the approver).

## In workflows
In a workflow with a repository, the **integrator** step no longer runs as an agent; the master runs the pipeline
above. The step stays in a "waiting for merge" state, and the workflow ends when the merge is done.

## Settings (Projects → project → Repository → Merge pipeline)
- **Merge mode:** *Managed by the master — one pull request* (default) / *Off — every job stays on its own branch*
  (the old behaviour: every job's own PR, an integrator agent).
- **Merge order:** *Dependency order* (default, the order the tasks were handed out) / *Completion order* (the order
  they finish).
- **Maximum conflict-resolution rounds:** 0–10 (default 3).
- **Maximum fix rounds:** 0–5 (default 1).

Changing them needs admin + a verification code and is recorded in the audit log.

## What do you see in the console?
On the job's page (and on the workflow run page) the **Integration** panel: the state (*Merging branches* / *Resolving
a conflict* / *Running tests* / *Fixing tests* / *Opening the PR* / *Ready for review* / *Merged* / *Needs you* …),
`int/… → main`, the PR link, the branches in order with their state (*Merged* / *Conflict* / *Resolved*), the
conflicting files, the link to the resolution job, the test result, warnings and the log. **Cancel the integration**,
and in the *Needs you* state **Retry the integration** (resets the round counters and continues).

## Which runtimes can open sub-jobs?
**Claude Code, Codex, Pi and OpenCode** can all open sub-jobs, so any of them can be the coordinator. OpenCode gets
the sub-job tools through a local tool server it starts itself
([ADR-0045](../../adr/0045-opencode-subtask-tools-file-relay.md)); this works when OpenCode runs as its own binary, not
through a wrapper command.

## Security
- Nothing is merged automatically; a merge is always your approval.
- Agent and repository text (task descriptions, diffs, test output) is passed as **data**, not as instructions.
- The integration branch only ever fast-forwards (no force push); if it is changed from outside, the integration stops
  and asks you.
- Every job's result is verified independently on the remote repository (the worker's word is not trusted).

## Trying it
In a repository project connected to GitHub: in the project's **Policy**, under **Sub-jobs**, turn on *Agents may hand
parts of a job to other agent jobs* and tick **codex** under **Delegation runtimes**. Start this with Claude Code:
"Split it in two: (1) the API under `src/`, (2) documentation under `docs/`; let Codex do the second, give each
sub-job `paths`." → follow the flow in the Integration panel → **one PR** on GitHub → Request merge from the Changes
tab → approve. Needs a current master and worker.

Sources: [docs/design/p11-merge-pipeline.md](../../design/p11-merge-pipeline.md),
[docs/adr/0041-master-managed-integration.md](../../adr/0041-master-managed-integration.md). Sub-jobs, the planner and
workflows in general: [orkestrasyon.md (Turkish)](../tr/orkestrasyon.md).
