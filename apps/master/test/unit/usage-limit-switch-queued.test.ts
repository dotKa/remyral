import { reasonCause } from '@remyral/protocol';
import type { ReasonSummary } from '@remyral/scheduler';
import { describe, expect, it } from 'vitest';
import { isQueuedSwitch, staleness } from '../../src/approvals/service.js';
import {
  askedReasons,
  queuedSwitchSummary,
  SWITCH_ASKED_CAUSE,
  UsageLimitService,
} from '../../src/usage-limits/service.js';

/**
 * p11-usage-limit-fallback §13.3: "ask before switching runtime" for a job that has not started. The dispatcher found a
 * placement on a fallback runtime while the job's own runtime is held by a usage limit; with the policy asking, the job
 * stays QUEUED and one approval request is opened per job and wait (never one per dispatch pass). Approve → the next
 * pass places it on the fallback; reject / expiry → it waits for the reset; the reset first → the request is withdrawn.
 * Scripted pool / transaction; the full flow (real Postgres, workers) is in test/integration/usage-limit-fallback.test.ts.
 */

const now = new Date('2026-12-22T12:00:00Z');
const reset = new Date('2026-12-22T14:00:00Z');
const resumeAt = new Date('2026-12-22T14:00:30Z');
const JOB = { id: '00000000-0000-4000-8000-0000000000j1', project: 'p1' };

interface World {
  policy: Record<string, unknown> | null;
  episodes: Record<string, unknown>[];
  job: { state: string; lease_epoch: number; current_attempt_id: string | null };
  asked: { id: string; status: string }[];
  pending: { id: string }[];
}

function world(over: Partial<World> = {}): World {
  return {
    policy: {
      mode: 'auto',
      maxWaitHours: 0.25,
      fallbacks: [{ runtime: 'pi' }],
      allowPaidFallback: false,
      askBeforeSwitch: true,
    },
    episodes: [{ id: 'e1', runtime: 'codex', reset_at: reset, resume_at: resumeAt }],
    job: { state: 'QUEUED', lease_epoch: 0, current_attempt_id: null },
    asked: [],
    pending: [],
    ...over,
  };
}

function harness(w: World, opts: { approvals?: boolean } = {}) {
  const sql: string[] = [];
  const query = (text: string, _params: readonly unknown[] = []) => {
    sql.push(text);
    const rows = (r: unknown[]) => Promise.resolve({ rows: r, rowCount: r.length });
    if (text.includes('FROM projects WHERE id')) {
      return rows([{ usage_limit_policy: w.policy, usage_limit_updated_at: null, updated_by: null }]);
    }
    if (text.includes('FROM usage_limit_defaults')) return rows([]);
    if (text.includes('FROM usage_limit_episodes')) return rows(w.episodes);
    if (text.includes('FROM jobs WHERE id = $1 FOR UPDATE') && text.includes('lease_epoch'))
      return rows([w.job]);
    if (text.includes('FROM approval_requests') && text.includes("status = 'pending'"))
      return rows(w.pending);
    if (text.includes('FROM approval_requests')) return rows(w.asked);
    return rows([]);
  };
  const pool = { query, connect: () => Promise.resolve({ query, release: () => undefined }) };
  const opened: Record<string, unknown>[] = [];
  const withdrawn: { id: string; why: string }[] = [];
  const approvals = {
    openSwitchWithin: () => Promise.reject(new Error('not for queued jobs')),
    openQueuedSwitchWithin: (_tx: unknown, input: Record<string, unknown>) => {
      opened.push(input);
      return Promise.resolve({ outcome: 'pending' as const, requestId: 'r-new', expiresAt: reset });
    },
    withdrawSwitchWithin: (_tx: unknown, id: string, why: string) => {
      withdrawn.push({ id, why });
      return Promise.resolve(true);
    },
  };
  const audits: { action: string; metadata?: Record<string, unknown> }[] = [];
  const svc = new UsageLimitService({
    pool: pool as never,
    audit: {
      record: (e: { action: string; metadata?: Record<string, unknown> }) => {
        audits.push(e);
        return Promise.resolve({} as never);
      },
    },
    jobs: {} as never,
    quotas: {} as never,
    replay: () => ({}) as never,
    clock: () => now,
    ...(opts.approvals === false ? {} : { approvals: () => approvals }),
  });
  return { svc, sql, opened, withdrawn, audits };
}

const paused: ReasonSummary = {
  code: 'provider_paused',
  permanent: false,
  message: 'usage limit on codex',
  workers: ['w1'],
  until: resumeAt.toISOString(),
};
const busy: ReasonSummary = { code: 'no_free_slot', permanent: false, message: 'busy', workers: ['w1'] };

/** The dispatcher found pi (option 1) after passing over codex (option 0) for `reasons`. */
const onFallback = (reasons: readonly ReasonSummary[] = [paused]) => ({
  chosen: { index: 1, runtime: 'pi' },
  passed: [{ runtime: 'codex', index: 0, reasons }],
  targets: ['pi'],
});

describe('UsageLimitService.switchGate (a queued job, §13.3)', () => {
  it('setting off (or no approval service): the fallback placement goes ahead, nothing is asked', async () => {
    const off = harness(
      world({
        policy: {
          mode: 'auto',
          maxWaitHours: 0.25,
          fallbacks: [{ runtime: 'pi' }],
          allowPaidFallback: false,
        },
      }),
    );
    expect(await off.svc.switchGate(JOB, onFallback())).toEqual({ kind: 'go' });
    expect(off.opened).toEqual([]);
    const none = harness(world(), { approvals: false });
    expect(await none.svc.switchGate(JOB, onFallback())).toEqual({ kind: 'go' });
    expect(none.sql).toEqual([]);
  });

  it('on, own runtime at its usage limit: the job waits and one request is opened (bound: a day past the limit)', async () => {
    const h = harness(world());
    const gate = await h.svc.switchGate(JOB, onFallback());
    expect(gate.kind).toBe('wait');
    if (gate.kind !== 'wait') throw new Error('unreachable');
    // The console says why: the usage-limit reason with the "asked" cause.
    expect(gate.reasons).toHaveLength(1);
    expect(reasonCause(gate.reasons[0]?.code ?? '', gate.reasons[0]?.params)).toBe(SWITCH_ASKED_CAUSE);
    expect(h.opened).toEqual([
      expect.objectContaining({
        jobId: JOB.id,
        attemptId: null,
        epoch: 0,
        seq: 0,
        notAfter: new Date(resumeAt.getTime() + 24 * 3600_000),
        facts: { limitedRuntime: 'codex', resetAt: reset.toISOString(), to: ['Pi'] },
      }),
    ]);
    expect(String(h.opened[0]?.summary)).toContain('start it on Pi now?');
    expect(h.audits.map((a) => a.action)).toEqual(['job.usage_limit.switch_requested']);
    expect(h.audits[0]?.metadata).toMatchObject({ queued: true, requestId: 'r-new', to: ['Pi'] });
  });

  it('one request per job and wait: a pending, rejected or expired one keeps the job waiting without a new card', async () => {
    for (const status of ['pending', 'denied', 'expired']) {
      const h = harness(world({ asked: [{ id: 'r1', status }] }));
      const gate = await h.svc.switchGate(JOB, onFallback());
      expect(gate.kind, status).toBe('wait');
      expect(h.opened, status).toEqual([]);
      expect(h.audits, status).toEqual([]);
    }
  });

  it('approved: the fallback placement goes ahead', async () => {
    const h = harness(world({ asked: [{ id: 'r1', status: 'approved' }] }));
    expect(await h.svc.switchGate(JOB, onFallback())).toEqual({ kind: 'go' });
    expect(h.opened).toEqual([]);
  });

  it('after a withdrawn question a new limit asks again (the next key)', async () => {
    const h = harness(world({ asked: [{ id: 'r1', status: 'cancelled' }] }));
    expect((await h.svc.switchGate(JOB, onFallback())).kind).toBe('wait');
    expect(h.opened).toEqual([expect.objectContaining({ seq: 1 })]);
  });

  it('a busy own runtime (not a usage limit): no question', async () => {
    const b = harness(world());
    expect(await b.svc.switchGate(JOB, onFallback([busy]))).toEqual({ kind: 'go' });
    expect(b.opened).toEqual([]);
  });

  it('the limit ended between the placement and the gate (the reset): it waits, no switch, no card', async () => {
    // The placement saw the provider pause; by now its episode ended and its end passed.
    const ended = { ...paused, until: new Date(now.getTime() - 60_000).toISOString() };
    const h = harness(world({ episodes: [] }));
    const gate = await h.svc.switchGate(JOB, onFallback([ended]));
    expect(gate).toEqual({ kind: 'wait', reasons: [ended] });
    expect(h.opened).toEqual([]);
    // With the setting off the old behaviour stays (the fallback placement goes ahead).
    const off = harness(
      world({
        episodes: [],
        policy: {
          mode: 'auto',
          maxWaitHours: 0.25,
          fallbacks: [{ runtime: 'pi' }],
          allowPaidFallback: false,
        },
      }),
    );
    expect(await off.svc.switchGate(JOB, onFallback([ended]))).toEqual({ kind: 'go' });
  });

  it('a provider pause still running asks even when its episode is not open', async () => {
    const h = harness(world({ episodes: [] }));
    expect((await h.svc.switchGate(JOB, onFallback())).kind).toBe('wait');
    expect(h.opened).toHaveLength(1);
  });

  it('a credential / model limit (usage_limited) asks without a store episode', async () => {
    const h = harness(world({ episodes: [] }));
    const limited: ReasonSummary = { ...paused, code: 'usage_limited', workers: [] };
    expect((await h.svc.switchGate(JOB, onFallback([limited]))).kind).toBe('wait');
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]).toMatchObject({ notAfter: new Date(resumeAt.getTime() + 24 * 3600_000) });
    expect(h.opened[0]?.facts).toMatchObject({ resetAt: null });
  });

  it('the job left QUEUED meanwhile: skip', async () => {
    const h = harness(world({ job: { state: 'STARTING', lease_epoch: 1, current_attempt_id: null } }));
    expect(await h.svc.switchGate(JOB, onFallback())).toEqual({ kind: 'skip' });
    expect(h.opened).toEqual([]);
  });

  it('placed on its own runtime (the limit reset first): a pending question is withdrawn and audited', async () => {
    const h = harness(world({ pending: [{ id: 'r1' }] }));
    const gate = await h.svc.switchGate(JOB, {
      chosen: { index: 0, runtime: 'codex' },
      passed: [],
      targets: ['pi'],
    });
    expect(gate).toEqual({ kind: 'go' });
    expect(h.withdrawn.map((x) => x.id)).toEqual(['r1']);
    expect(h.withdrawn[0]?.why).toContain('reset first');
    expect(h.audits.map((a) => a.action)).toEqual(['job.usage_limit.switch_withdrawn']);
  });
});

describe('a queued job’s switch request closes (SwitchDecisionHook)', () => {
  const tx = () => {
    const calls: string[] = [];
    return {
      calls,
      tx: {
        query: (sql: string) => {
          calls.push(sql);
          return Promise.resolve({ rows: [], rowCount: 0 });
        },
      },
    };
  };
  const input = (status: 'approved' | 'denied' | 'expired' | 'cancelled') => ({
    requestId: 'r1',
    jobId: JOB.id,
    status,
    userId: status === 'approved' || status === 'denied' ? '00000000-0000-4000-8000-0000000000aa' : null,
    reason: status === 'denied' ? 'keep Codex' : null,
    queued: true,
  });

  it('is audited; nothing moves (the dispatcher reads the request on its next pass); no pause is touched', async () => {
    for (const [status, action] of [
      ['approved', 'job.usage_limit.switch_approved'],
      ['denied', 'job.usage_limit.switch_rejected'],
      ['expired', 'job.usage_limit.switch_expired'],
    ] as const) {
      const h = harness(world());
      const t = tx();
      await h.svc.onSwitchRequestClosed(t.tx as never, input(status));
      expect(t.calls, status).toEqual([]);
      expect(h.audits.map((a) => a.action)).toEqual([action]);
      expect(h.audits[0]?.metadata).toMatchObject({ queued: true, requestId: 'r1' });
    }
    const h = harness(world());
    await h.svc.onSwitchRequestClosed(tx().tx as never, input('cancelled'));
    expect(h.audits).toEqual([]);
  });
});

describe('the request row of a queued job’s question', () => {
  const req = {
    kind: 'gate' as const,
    action: 'runtime.fallback' as const,
    requested_by_type: 'system' as const,
    attempt_id: null,
    epoch: 0,
    worker_id: null,
  };
  const job = (state: string, epoch = 0, attempt: string | null = null) => ({
    state: state as never,
    current_attempt_id: attempt,
    lease_epoch: epoch,
    lease_epoch_active: null,
    lease_expires_at: null,
    lease_worker: null,
  });

  it('is told apart from a merge gate and from the parked (in-run) question', () => {
    expect(isQueuedSwitch(req)).toBe(true);
    expect(isQueuedSwitch({ ...req, action: 'git.merge' })).toBe(false);
    expect(isQueuedSwitch({ ...req, kind: 'in_run' })).toBe(false);
    expect(isQueuedSwitch({ ...req, requested_by_type: 'runtime' })).toBe(false);
  });

  it('applies while the job stays QUEUED under the same attempt and epoch, not in AWAITING_APPROVAL', () => {
    expect(staleness(req, job('QUEUED'), now)).toBeNull();
    expect(staleness(req, job('STARTING', 1), now)).toBe('job_state_changed');
    expect(staleness(req, job('CANCELLED'), now)).toBe('job_state_changed');
    expect(staleness(req, job('QUEUED', 1), now)).toBe('epoch_superseded');
    expect(staleness(req, job('QUEUED', 0, '00000000-0000-4000-8000-000000000002'), now)).toBe(
      'attempt_changed',
    );
    // A merge gate keeps its own rule.
    expect(staleness({ ...req, action: 'git.merge' }, job('QUEUED'), now)).toBe('job_state_changed');
  });
});

describe('queued switch texts', () => {
  it('the summary names the limit, the reset and the targets; the reasons carry the asked cause', () => {
    expect(queuedSwitchSummary('claude-code', reset, ['Codex', 'Pi'])).toBe(
      'Usage limit on Claude Code (resets at 2026-12-22T14:00:00.000Z). This job has not started yet: start it on Codex / Pi now? If not, it waits for the reset.',
    );
    const out = askedReasons([paused, busy]);
    expect(out[0]?.params).toEqual({ cause: SWITCH_ASKED_CAUSE });
    expect(out[1]).toBe(busy);
  });
});
