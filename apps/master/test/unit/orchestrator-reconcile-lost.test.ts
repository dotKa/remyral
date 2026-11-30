import { describe, expect, it } from 'vitest';
import type { LeaseRecord } from '../../src/jobs/store.js';
import { Orchestrator, type OrchestratorDeps } from '../../src/orchestration/orchestrator.js';
import type { RunningJobReport } from '../../src/orchestration/session.js';

/**
 * p4-recovery, issue #4 (gitflow "stale-epoch" integration test, red on CI): `reconcileLost` read the worker's running
 * jobs before an await (the approval-pause `lapsedResume` lookup) and whether the worker had reported after it. A
 * reconnecting worker's first HEARTBEAT handled in between made the reconciler combine "not running" (old) with "has
 * reported" (new) and retry an attempt the worker still ran; the retry's ASSIGN_JOB was then declined. Here the fake
 * pause lookup delivers that HEARTBEAT during its await, deterministically.
 */

const NOW = new Date('2026-10-12T12:00:31.000Z');
const JOB = 'job-1';
const ATTEMPT = 'att-1';
const WORKER = 'wrk_reconnecting';

function harness(opts: { reportDuringAwait: readonly RunningJobReport[] }) {
  // The worker's session: reconnected (connected), first HEARTBEAT not handled yet.
  let reported = false;
  let running: readonly RunningJobReport[] = [];
  const calls: string[] = [];
  const lostRow = {
    id: JOB,
    attempt_id: ATTEMPT,
    number: 1,
    worker_id: WORKER,
    since: NOW,
    url: 'https://example.com/repo.git',
    cancel_requested: false,
    ran: true,
    result_outcome: null,
    result_late: null,
    result_epoch: null,
    lease_epoch: 1,
    summary: null,
    workspace: false,
  };
  const deps = {
    pool: {
      query: (sql: string) =>
        Promise.resolve({ rows: sql.includes("j.state = 'LOST'") ? [lostRow] : [], rowCount: 0 }),
    },
    jobs: {
      acquireLease: (jobId: string, workerId: string) => {
        calls.push(`acquireLease:${jobId}:${workerId}`);
        const lease: LeaseRecord = {
          id: 'lease-2',
          jobId,
          attemptId: ATTEMPT,
          workerId,
          epoch: 2,
          acquiredAt: NOW,
          expiresAt: new Date(NOW.getTime() + 30_000),
          releasedAt: null,
          releaseReason: null,
        };
        return Promise.resolve({ lease });
      },
      transition: (jobId: string, trigger: string) => {
        calls.push(`transition:${jobId}:${trigger}`);
        return Promise.resolve({});
      },
    },
    audit: { record: () => Promise.resolve() },
    signer: { sign: () => 'signed-token' },
    replay: () => ({
      enqueue: (workerId: string, type: string) => {
        calls.push(`enqueue:${workerId}:${type}`);
        return Promise.resolve();
      },
    }),
    sessions: () => ({
      isConnectedWorker: (w: string) => w === WORKER,
      hasReported: (w: string) => w === WORKER && reported,
      runningJobs: (w: string) => (w === WORKER ? running : []),
    }),
    inspector: { inspect: () => Promise.resolve('absent') },
    pause: () => ({
      lapsedResume: async () => {
        await Promise.resolve();
        // The reconnecting worker's first HEARTBEAT is handled while the reconciler waits here.
        running = opts.reportDuringAwait;
        reported = true;
        return false;
      },
    }),
    clock: () => NOW,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
    timing: { leaseTtlMs: 30_000, reconnectGraceMs: 60_000, maxAttempts: 3 },
  } as unknown as OrchestratorDeps;
  return { orchestrator: new Orchestrator(deps), calls };
}

describe('reconcileLost: the worker reconnects while a LOST job is reconciled (issue #4)', () => {
  it('resumes the attempt the first HEARTBEAT reports, never retries it', async () => {
    const { orchestrator, calls } = harness({
      reportDuringAwait: [{ jobId: JOB, attemptId: ATTEMPT, epoch: 1 }],
    });
    await orchestrator.reconcileLost();
    expect(calls).toEqual([`acquireLease:${JOB}:${WORKER}`, `enqueue:${WORKER}:RENEW_LEASE`]);
  });

  it('retries at once when the first HEARTBEAT does not list the attempt (no grace wait)', async () => {
    const { orchestrator, calls } = harness({ reportDuringAwait: [] });
    await orchestrator.reconcileLost();
    expect(calls).toContain(`transition:${JOB}:reconcile_retry`);
    expect(calls.some((c) => c.startsWith('acquireLease'))).toBe(false);
  });
});
