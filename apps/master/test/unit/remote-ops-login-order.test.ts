import type { RemoteOpsReport } from '@remyral/protocol';
import { describe, expect, it } from 'vitest';
import type { Pool } from '../../src/db/pool.js';
import { RemoteOpsService } from '../../src/remote-ops/service.js';
import type { WorkerSession } from '../../src/workers/types.js';

/**
 * p5-claude-auth-health (CI flake 2026-12-08, remote-ops integration "a finished Check updates the stored login state
 * at once"): the panel re-reads the machine's login as soon as it sees the operation finished. The login state must
 * therefore be stored before the operation's final state — the update used to write `worker_ops.state = succeeded`
 * first and the stored report a few queries later, so a read in between saw the old login.
 */

const NOW = new Date('2026-12-08T20:00:00Z');
const WORKER = 'w-login-order';
const OP = '6f2c1d0e-4b5a-4c3d-8e9f-0a1b2c3d4e5f';

const REPORT: RemoteOpsReport = {
  runtimes: [],
  login: [{ runtime: 'claude-code', status: 'logged_out' }],
  service: { manager: 'systemd', restartable: false },
  logs: { available: true, bytes: 0 },
};

/** A pool with the two rows the update touches; records what the stored login was when the op became terminal. */
function fakeDb(account?: string): { pool: Pool; seenAtFinish: unknown[] } {
  let remoteOps: unknown = REPORT;
  let accountLogin: string | null = null;
  const seenAtFinish: unknown[] = [];
  const pool = {
    query(sql: string, params: unknown[] = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (q.startsWith('SELECT kind, last_seq, state, params FROM worker_ops')) {
        return Promise.resolve({
          rows: [{ kind: 'login.status', last_seq: 0, state: 'running', params: {} }],
          rowCount: 1,
        });
      }
      if (q.startsWith('SELECT remote_ops FROM workers')) {
        return Promise.resolve({ rows: [{ remote_ops: remoteOps }], rowCount: 1 });
      }
      if (q.startsWith('UPDATE workers SET remote_ops')) {
        remoteOps = JSON.parse(params[1] as string) as unknown;
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (q.startsWith('UPDATE runtime_accounts SET login_status')) {
        accountLogin = params[3] as string;
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      if (q.startsWith('UPDATE worker_ops')) {
        if (params[2] === 'succeeded') {
          seenAtFinish.push(
            account === undefined
              ? (remoteOps as RemoteOpsReport).login[0]
              : { account, status: accountLogin },
          );
        }
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as Pool;
  return { pool, seenAtFinish };
}

function service(pool: Pool): RemoteOpsService {
  const noop = (): void => undefined;
  return new RemoteOpsService({
    pool,
    audit: { record: () => Promise.resolve() } as never,
    clock: () => NOW,
    log: { info: noop, warn: noop, error: noop, debug: noop } as never,
    signer: {} as never,
    limiter: {} as never,
    session: () => undefined,
  });
}

const session = { workerId: WORKER } as WorkerSession;

describe('remote operations: a finished login check (p5-claude-auth-health)', () => {
  it('stores the login state before the operation reads as finished', async () => {
    const { pool, seenAtFinish } = fakeDb();
    await service(pool).onUpdate(session, {
      commandId: OP,
      seq: 1,
      kind: 'login.status',
      state: 'succeeded',
      login: { runtime: 'claude-code', expectsCode: false, status: 'expired', reason: 'login_expired' },
    });
    expect(seenAtFinish).toEqual([
      {
        runtime: 'claude-code',
        status: 'expired',
        reason: 'login_expired',
        checkedAt: NOW.toISOString(),
      },
    ]);
  });

  it('stores an added account’s login state before the operation reads as finished', async () => {
    const { pool, seenAtFinish } = fakeDb('a1');
    await service(pool).onUpdate(session, {
      commandId: OP,
      seq: 1,
      kind: 'login.status',
      state: 'succeeded',
      login: { runtime: 'claude-code', account: 'a1', expectsCode: false, status: 'logged_in' },
    });
    expect(seenAtFinish).toEqual([{ account: 'a1', status: 'logged_in' }]);
  });
});
