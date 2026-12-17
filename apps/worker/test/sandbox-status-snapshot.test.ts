import { describe, expect, it, vi } from 'vitest';
import { sandboxReadiness } from '../src/probe/capabilities.js';
import { SandboxSettings } from '../src/sandbox/config.js';
import { ContainerCheckSnapshot } from '../src/sandbox/container-snapshot.js';
import { createSandboxRunners } from '../src/sandbox/factory.js';
import type { ProfileCapability } from '../src/sandbox/policy.js';
import { buildSandboxStatus } from '../src/sandbox/status.js';
import { tempDir } from './helpers.js';

/**
 * #30 (follow-up to #14): CAPABILITIES carry the last known container engine answer (or "checking") at once; one
 * background check at a time asks the engine, and CAPABILITIES are re-sent when the answer changes. Job admission
 * keeps awaiting the real check (`runners.container.check`, untouched here).
 */

const READY: ProfileCapability = { ready: true };
const DOWN: ProfileCapability = {
  ready: false,
  reasonCode: 'engine_unavailable',
  reason: 'docker daemon not reachable',
};

function held() {
  const pending: { rt: string | undefined; resolve: (c: ProfileCapability) => void }[] = [];
  const check = vi.fn(
    (rt?: string) =>
      new Promise<ProfileCapability>((resolve) => {
        pending.push({ rt, resolve });
      }),
  );
  return { check, pending };
}

const flush = () => new Promise<void>((r) => setImmediate(r));

describe('ContainerCheckSnapshot (#30)', () => {
  it('answers "checking" at once, runs one check at a time, and reports a change once it answers', async () => {
    const { check, pending } = held();
    const changed = vi.fn();
    let now = 0;
    const s = new ContainerCheckSnapshot({ check, onChanged: changed, ttlMs: 60_000, clock: () => now });
    expect(s.check()).toBeNull();
    expect(s.check('codex')).toBeNull();
    expect(s.check()).toBeNull();
    // One engine check at a time: the runtime's check waits for the engine's.
    expect(check).toHaveBeenCalledTimes(1);
    pending[0]?.resolve(READY);
    await flush();
    expect(check).toHaveBeenCalledTimes(2);
    expect(check.mock.calls[1]).toEqual(['codex']);
    expect(changed).not.toHaveBeenCalled();
    pending[1]?.resolve(DOWN);
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(s.check()).toEqual(READY);
    expect(s.check('codex')).toEqual(DOWN);
    expect(check).toHaveBeenCalledTimes(2); // fresh: no new check

    // Expired: the last answer at once, one background check; the same answer is not a change.
    now = 60_000;
    expect(s.check()).toEqual(READY);
    expect(s.check()).toEqual(READY);
    expect(check).toHaveBeenCalledTimes(3);
    pending[2]?.resolve(READY);
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);

    // A changed answer after invalidate() (sandbox prepare ran) is reported.
    s.invalidate();
    expect(s.check('codex')).toEqual(DOWN);
    pending[3]?.resolve(READY);
    await flush();
    expect(changed).toHaveBeenCalledTimes(2);
    expect(s.check('codex')).toEqual(READY);
  });

  it('a check that throws counts as an unreachable engine (never a crash, never "ready")', async () => {
    const changed = vi.fn();
    const s = new ContainerCheckSnapshot({
      check: () => Promise.reject(new Error('spawn docker ENOENT')),
      onChanged: changed,
    });
    expect(s.check()).toBeNull();
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(s.check()).toMatchObject({ ready: false, reasonCode: 'engine_unavailable' });
  });
});

describe('sandbox status and readiness with a container check that has not answered (#30)', () => {
  const linuxRunners = async () => {
    const root = await tempDir('sss-');
    const r = await createSandboxRunners({
      settings: SandboxSettings.parse({ container: { engine: 'podman' } }),
      workspaceRoot: root,
      dataDir: root,
      platform: 'linux',
      identity: { verified: true, username: 'remyral-worker', uid: 990, problems: [] },
      namespaces: { usable: true, detail: 'test' },
      maxParallelJobs: () => 1,
    });
    const real = vi.spyOn(r.container, 'check').mockResolvedValue(DOWN);
    return { r, root, real };
  };

  it('Linux, still checking: the Sandbox card says so, and the real engine check is not awaited', async () => {
    const { r, root, real } = await linuxRunners();
    const status = await buildSandboxStatus({
      runners: r,
      runnersError: null,
      enabledRuntimes: ['codex', 'claude-code'],
      unconfined: 'not_enabled',
      workspaceRoot: root,
      privilegedHelper: { available: true },
      freeBytes: 10 * 1024 ** 3,
      containerCheck: () => Promise.resolve(null),
    });
    expect(real).not.toHaveBeenCalled();
    expect(status.checks.find((c) => c.id === 'container_engine')).toMatchObject({
      status: 'warning',
      code: 'engine_checking',
    });
    expect(status.checks.find((c) => c.id === 'container_images')).toMatchObject({
      status: 'not_applicable',
    });
    expect(status.profiles.find((p) => p.profile === 'container')).toMatchObject({
      ready: false,
      code: 'engine_checking',
      fix: 'none',
    });
    const readiness = await sandboxReadiness(r, null, ['codex'], () => Promise.resolve(null));
    expect(real).not.toHaveBeenCalled();
    expect(readiness.find((x) => x.profile === 'container')).toMatchObject({
      ready: false,
      reason: expect.stringMatching(/checking the container engine/) as unknown,
    });
  });

  it('Linux, live: the engine once plus once per enabled runtime (not twice per runtime)', async () => {
    const { r, root, real } = await linuxRunners();
    await buildSandboxStatus({
      runners: r,
      runnersError: null,
      enabledRuntimes: ['codex', 'claude-code'],
      unconfined: 'not_enabled',
      workspaceRoot: root,
      privilegedHelper: { available: true },
      freeBytes: 10 * 1024 ** 3,
    });
    expect(real.mock.calls.map((c) => c[0])).toEqual([undefined, 'codex', 'claude-code']);
  });

  it('off Linux the container engine is never asked', async () => {
    const root = await tempDir('sss-');
    const r = await createSandboxRunners({
      settings: SandboxSettings.parse({}),
      workspaceRoot: root,
      dataDir: root,
      platform: 'darwin',
      identity: { verified: true, username: 'remyral', uid: 501, problems: [] },
    });
    const real = vi.spyOn(r.container, 'check');
    const status = await buildSandboxStatus({
      runners: r,
      runnersError: null,
      enabledRuntimes: ['codex'],
      unconfined: 'not_enabled',
      workspaceRoot: root,
      privilegedHelper: { available: true },
      freeBytes: 10 * 1024 ** 3,
    });
    expect(real).not.toHaveBeenCalled();
    expect(status.profiles.find((p) => p.profile === 'container')).toMatchObject({
      code: 'profile_unsupported_on_os',
    });
  });
});
