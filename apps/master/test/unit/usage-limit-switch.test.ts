import { describe, expect, it } from 'vitest';
import { classifyAction, PLATFORM_POLICY, resolveRule } from '../../src/approvals/policy.js';
import { staleness } from '../../src/approvals/service.js';
import { AUTONOMY_ACTIONS } from '../../src/security-policy/model.js';
import { switchSummary, UsageLimitService } from '../../src/usage-limits/service.js';

/**
 * p11-usage-limit-fallback §13.2 ("ask before switching runtime"), the master's pure pieces and the decision hook against
 * a scripted transaction: approve → the pause resumes with the stored fallback options; reject / expiry → it keeps
 * waiting for the reset; a closure that no longer applies changes nothing. The full flow (real Postgres, workers) is
 * in test/integration/usage-limit-fallback.test.ts.
 */

const attempt = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-12-20T12:00:00Z');

describe('the runtime.fallback approval action', () => {
  it('always asks a person (platform default and floor), operators may decide, no step-up by default', () => {
    const rule = resolveRule('runtime.fallback');
    expect(rule).toMatchObject({
      outcome: 'require_approval',
      approverRole: 'operator',
      stepUp: false,
      risk: 'medium',
      expiresInSec: 24 * 3600,
    });
    expect(PLATFORM_POLICY['runtime.fallback'].floor.outcome).toBe('require_approval');
    // A project cannot relax it to "allow" (clamped to the floor).
    const relaxed = resolveRule('runtime.fallback', {
      project: { version: 3, rules: { 'runtime.fallback': { outcome: 'allow' } } },
    });
    expect(relaxed.outcome).toBe('require_approval');
  });

  it('is never let through by the owner’s autonomy setting (the project asked for a person)', () => {
    expect(AUTONOMY_ACTIONS).not.toContain('runtime.fallback');
    const rule = resolveRule('runtime.fallback', {
      job: 'allow-all',
      autonomy: new Set(AUTONOMY_ACTIONS),
      autoMode: true,
    });
    expect(rule.outcome).toBe('require_approval');
  });

  it('is a catalog action (the evaluate path maps a runtime-reported one to a dangerous tool)', () => {
    expect(classifyAction('runtime.fallback')).toBe('runtime.fallback');
  });
});

describe('staleness of a runtime switch request (an in-run request of the paused attempt)', () => {
  const req = {
    kind: 'in_run' as const,
    attempt_id: attempt,
    epoch: 2,
    worker_id: 'w1',
    pause_requested_at: now,
  };
  const job = (state: 'PAUSED' | 'RESERVED' | 'QUEUED' | 'RUNNING', epoch = 2, a = attempt) => ({
    state,
    current_attempt_id: a,
    lease_epoch: epoch,
    lease_epoch_active: null,
    lease_expires_at: null,
    lease_worker: null,
  });

  it('applies while the job stays PAUSED under its attempt and epoch', () => {
    expect(staleness(req, job('PAUSED'), now)).toBeNull();
  });

  it('goes stale once the attempt resumed (new epoch) or restarted elsewhere (new attempt / QUEUED)', () => {
    expect(staleness(req, job('RESERVED', 3), now)).not.toBeNull();
    expect(staleness(req, job('QUEUED', 2, '00000000-0000-4000-8000-000000000002'), now)).not.toBeNull();
  });
});

describe('switchSummary', () => {
  it('names the limit, the reset and the targets', () => {
    expect(switchSummary('claude-code', new Date('2026-12-22T12:00:00Z'), ['Codex', 'Pi'])).toBe(
      'Usage limit on Claude Code (resets at 2026-12-22T12:00:00.000Z). Continue this job on Codex / Pi in the same workspace now? If not, it keeps waiting for the reset.',
    );
    expect(switchSummary('codex', null, [])).toContain('reset time not reported');
  });
});

// ------------------------------------------------------------------------------------------- the decision hook

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** A transaction that answers the hook's reads from `pause` / `job` and records every statement. */
function scriptedTx(
  pause: Record<string, unknown> | null,
  job: { state: string; current_attempt_id: string },
) {
  const calls: Call[] = [];
  const tx = {
    query: (sql: string, params: readonly unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('FROM job_pauses') && sql.includes('switch_request_id = $1'))
        return Promise.resolve({ rows: pause === null ? [] : [pause], rowCount: pause === null ? 0 : 1 });
      if (sql.includes('FROM jobs WHERE id')) return Promise.resolve({ rows: [job], rowCount: 1 });
      return Promise.resolve({ rows: [], rowCount: 1 });
    },
  };
  return { tx, calls };
}

function service() {
  const audits: { action: string; metadata?: Record<string, unknown> }[] = [];
  const svc = new UsageLimitService({
    pool: {} as never,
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
  });
  return { svc, audits };
}

const OPTIONS = [
  { runtime: 'pi', index: 1, origin: 'policy' },
  { runtime: 'codex', index: 0, origin: 'job', limited: true },
];
const pauseRow = (status = 'paused') => ({
  id: 'p1',
  job_id: 'j1',
  attempt_id: attempt,
  status,
  switch_options: OPTIONS,
});
const PAUSED = { state: 'PAUSED', current_attempt_id: attempt };
const input = (status: 'approved' | 'denied' | 'expired' | 'cancelled') => ({
  requestId: 'r1',
  jobId: 'j1',
  status,
  userId: status === 'approved' || status === 'denied' ? '00000000-0000-4000-8000-0000000000aa' : null,
  reason: status === 'denied' ? 'keep Claude' : null,
});

describe('UsageLimitService.onSwitchRequestClosed', () => {
  it('approved: the pause resumes now with the stored fallback options (the fallback path)', async () => {
    const { svc, audits } = service();
    const { tx, calls } = scriptedTx(pauseRow(), PAUSED);
    await svc.onSwitchRequestClosed(tx as never, input('approved'));
    const upd = calls.find((c) => c.sql.includes("SET status = 'resuming'"));
    expect(upd).toBeDefined();
    expect(JSON.parse(String(upd?.params[1]))).toEqual(OPTIONS);
    expect(upd?.params[3]).toBe('00000000-0000-4000-8000-0000000000aa');
    expect(upd?.sql).toContain('"action":"fallback","switch":"approved"');
    expect(audits.map((a) => a.action)).toEqual(['job.usage_limit.switch_approved']);
    expect(audits[0]?.metadata).toMatchObject({ requestId: 'r1', to: ['pi'] });
  });

  it('denied / expired: nothing resumes — the job keeps waiting for the reset', async () => {
    for (const [status, action] of [
      ['denied', 'job.usage_limit.switch_rejected'],
      ['expired', 'job.usage_limit.switch_expired'],
    ] as const) {
      const { svc, audits } = service();
      const { tx, calls } = scriptedTx(pauseRow(), PAUSED);
      await svc.onSwitchRequestClosed(tx as never, input(status));
      expect(calls.some((c) => c.sql.includes("status = 'resuming'"))).toBe(false);
      expect(calls.some((c) => c.sql.includes('resume_options'))).toBe(false);
      const mark = calls.find((c) => c.sql.includes("jsonb_build_object('switch'"));
      expect(mark?.params[1]).toBe(status === 'denied' ? 'rejected' : 'expired');
      expect(audits.map((a) => a.action)).toEqual([action]);
      expect(audits[0]?.metadata).toMatchObject({ waitsUntil: 'reset' });
    }
  });

  it('cancelled (no longer applies) or no open pause: nothing changes', async () => {
    const { svc, audits } = service();
    const a = scriptedTx(pauseRow(), PAUSED);
    await svc.onSwitchRequestClosed(a.tx as never, input('cancelled'));
    expect(a.calls.filter((c) => c.sql.startsWith('UPDATE'))).toEqual([]);
    const b = scriptedTx(null, PAUSED);
    await svc.onSwitchRequestClosed(b.tx as never, input('approved'));
    expect(b.calls.filter((c) => c.sql.startsWith('UPDATE'))).toEqual([]);
    expect(audits).toEqual([]);
  });

  it('approved after the job moved on (resumed / restarted): not applied, it does not resume', async () => {
    const { svc, audits } = service();
    const { tx, calls } = scriptedTx(pauseRow(), { state: 'QUEUED', current_attempt_id: attempt });
    await svc.onSwitchRequestClosed(tx as never, input('approved'));
    expect(calls.some((c) => c.sql.includes("status = 'resuming'"))).toBe(false);
    expect(audits.map((a) => a.action)).toEqual(['job.usage_limit.switch_not_applied']);
  });
});
