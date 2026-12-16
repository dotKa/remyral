/**
 * Work the worker starts without awaiting it — the runtime registry rebuild after a new configuration, the runtime
 * account folder sync, the first runtime probes, cache and kept-workspace sweeps. Much of it writes into the data
 * dir, so a daemon that stopped while it ran would otherwise leave a writer behind (a removed data dir comes back
 * half-created; a test's temp dir cleanup fails with ENOTEMPTY).
 *
 * Shutdown closes the tracker (nothing new starts) and waits for what still runs, bounded: a probe that hangs past
 * the bound is reported, never waited for forever.
 */
export class BackgroundWork {
  readonly #pending = new Set<Promise<void>>();
  #closed = false;

  /** Whether shutdown closed the tracker (no new work starts). */
  get closed(): boolean {
    return this.#closed;
  }

  /** Work still running. */
  get pending(): number {
    return this.#pending.size;
  }

  /**
   * Starts `task` now (synchronously up to its first await) unless the tracker is closed. Never rejects: a failure
   * goes to `onError`.
   */
  run(task: () => Promise<unknown>, onError?: (err: unknown) => void): void {
    if (this.#closed) return;
    const p = (async (): Promise<void> => {
      try {
        await task();
      } catch (err) {
        onError?.(err);
      }
    })();
    this.#pending.add(p);
    void p.finally(() => this.#pending.delete(p));
  }

  /** No new work starts from now on. */
  close(): void {
    this.#closed = true;
  }

  /**
   * Closes the tracker and waits until all work it started has settled (work it starts meanwhile is refused), at
   * most `timeoutMs`. Returns how many are still running after the bound (0: all done).
   */
  async drain(timeoutMs: number): Promise<number> {
    this.#closed = true;
    const deadline = Date.now() + timeoutMs;
    while (this.#pending.size > 0) {
      const left = deadline - Date.now();
      if (left <= 0) return this.#pending.size;
      let timer: NodeJS.Timeout | undefined;
      const timedOut = await Promise.race([
        Promise.allSettled([...this.#pending]).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => {
            resolve(true);
          }, left);
        }),
      ]);
      clearTimeout(timer);
      if (timedOut) return this.#pending.size;
    }
    return 0;
  }
}
