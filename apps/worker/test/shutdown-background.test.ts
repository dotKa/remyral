import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MasterToWorker, workerConfigHash, type WorkerConfigDocument } from '@remyral/protocol';
import { describe, expect, it, vi } from 'vitest';
import { BackgroundWork } from '../src/daemon/background.js';
import type { WorkerDaemon } from '../src/daemon/daemon.js';
import { runWorker } from '../src/daemon/run.js';
import { ManualSignals } from '../src/daemon/signals.js';
import { MemoryTransport } from '../src/transport/memory.js';
import { captureLines, nodeOps, pathHost, tempDir } from './helpers.js';

const WAIT = { timeout: 15_000 };

function master(type: string, payload: unknown): MasterToWorker {
  return MasterToWorker.parse({
    protocolVersion: '1.0',
    type,
    messageId: randomUUID(),
    seq: 0,
    ts: '2026-12-16T00:00:00.000Z',
    correlationId: 'c-1',
    workerId: 'w-1',
    payload,
  });
}

describe(
  'worker shutdown waits for background work that writes into the data dir',
  { timeout: 60_000 },
  () => {
    // CI flake (vault-live.test.ts): ENOTEMPTY removing <dataDir>. A configuration change (APPLY_WORKER_CONFIG, or a
    // vault credential that changes the effective configuration) rebuilt the runtime registry without anyone awaiting
    // it; the rebuild created <dataDir>/runtime-state/<runtime>/reference after runWorker had already returned.
    it('a registry rebuild started by a new configuration ends before runWorker returns; nothing writes after', async () => {
      const dir = await tempDir();
      const dataDir = join(dir, 'data');
      await mkdir(join(dir, 'work'), { recursive: true });
      await chmod(join(dir, 'work'), 0o700);
      const configPath = join(dir, 'config.json');
      await writeFile(
        configPath,
        JSON.stringify({
          masterUrl: 'ws://127.0.0.1:3000/v1/worker',
          workspaceRoot: join(dir, 'work'),
          dataDir,
        }),
        { mode: 0o600 },
      );
      // Runtime lookup held open once the gate is armed: the rebuild is still running when the daemon stops.
      let armed = false;
      let held = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const transport = new MemoryTransport();
      const signals = new ManualSignals();
      const log = captureLines();
      let daemon: WorkerDaemon | undefined;
      const running = runWorker({
        ops: nodeOps(),
        host: pathHost(),
        signals,
        transport,
        logSink: log.sink,
        configPath,
        locateRuntime: async () => {
          if (!armed) return null;
          held++;
          await gate;
          return null;
        },
        capabilities: (maxParallelJobs) =>
          Promise.resolve({ runtimes: [], sandboxProfiles: [], maxParallelJobs, tools: [] }),
        onStarted: (d) => {
          daemon = d;
        },
      });
      let returned = false;
      void running.then(() => {
        returned = true;
      });
      await vi.waitFor(() => {
        expect(daemon).toBeDefined();
      }, WAIT);
      transport.emit({ kind: 'connected', enrolled: false });
      transport.emit({
        kind: 'message',
        message: master('ENROLL_APPROVED', { workerId: 'w-1', approvedAt: '2026-12-16T00:00:01.000Z' }),
      });
      transport.emit({
        kind: 'message',
        message: master('SESSION_ESTABLISHED', {
          negotiatedVersion: '1.0',
          sessionExpiresAt: '2026-12-16T01:00:00.000Z',
          resumeFromSeq: 0,
        }),
      });
      await vi.waitFor(() => {
        expect(transport.sent.some((m) => m.type === 'CAPABILITIES')).toBe(true);
      }, WAIT);

      armed = true;
      const doc: WorkerConfigDocument = {
        schemaVersion: 1,
        projects: {},
        allowedRuntimes: ['pi'],
        maxParallelJobs: 1,
        sandboxProfiles: ['container'],
        workspace: {},
        labels: {},
        runtimes: {},
      };
      transport.emit({
        kind: 'message',
        message: master('APPLY_WORKER_CONFIG', {
          generation: 1,
          documentHash: workerConfigHash(doc),
          issuedAt: '2026-12-16T00:00:02.000Z',
          document: doc,
        }),
      });
      await vi.waitFor(() => {
        const st = transport.sent.find((m) => m.type === 'WORKER_CONFIG_STATUS');
        expect(st?.payload).toMatchObject({ outcome: 'applied' });
        expect(held).toBeGreaterThan(0);
      }, WAIT);

      signals.trigger('SIGTERM');
      await vi.waitFor(() => {
        expect(log.lines.some((l) => l.includes('worker daemon stopped'))).toBe(true);
      }, WAIT);
      // The daemon core has stopped; the worker has not returned while the rebuild still runs.
      await new Promise((r) => setTimeout(r, 200));
      expect(returned).toBe(false);
      expect(existsSync(join(dataDir, 'runtime-state', 'pi', 'reference'))).toBe(false);

      release();
      await running;
      // The rebuild finished before runWorker returned ...
      expect(existsSync(join(dataDir, 'runtime-state', 'pi', 'reference'))).toBe(true);
      // ... and nothing writes into the data dir afterwards (the temp dir cleanup of the flaky test).
      await rm(dataDir, { recursive: true });
      await new Promise((r) => setTimeout(r, 200));
      expect(existsSync(dataDir)).toBe(false);
    });
  },
);

describe('BackgroundWork', () => {
  it('drain waits for running work, refuses new work once closed and reports what outlives the bound', async () => {
    const bg = new BackgroundWork();
    let finish: () => void = () => undefined;
    const errors: unknown[] = [];
    let ran = 0;
    bg.run(
      () =>
        new Promise<void>((resolve) => {
          ran++;
          finish = resolve;
        }),
    );
    bg.run(
      () => Promise.reject(new Error('boom')),
      (err) => errors.push(err),
    );
    expect(ran).toBe(1);
    // Bounded: the held task is still running after the bound.
    expect(await bg.drain(30)).toBe(1);
    expect(bg.closed).toBe(true);
    expect(errors).toHaveLength(1);
    bg.run(() => {
      ran++;
      return Promise.resolve();
    });
    expect(ran).toBe(1);
    const drained = bg.drain(5_000);
    finish();
    expect(await drained).toBe(0);
    expect(bg.pending).toBe(0);
  });
});
