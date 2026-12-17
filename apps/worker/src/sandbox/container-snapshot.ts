import type { RuntimeKind } from '@remyral/protocol';
import type { ProfileCapability } from './policy.js';

/**
 * #30 (follow-up to #14): the container engine's answer for CAPABILITIES without waiting for it.
 *
 * `ContainerSandboxRunner.check()` runs `docker info` (15 s timeout) plus `image inspect` per runtime. CAPABILITIES
 * (the sandbox readiness and the Sandbox card) used to await it every time they were built, so a slow or starting
 * engine delayed them by up to 15 s × (1 + enabled runtimes). Same rule as the tool inventory and the code-node
 * readiness (`readySnapshot`): the last answer at once (`null` = not answered yet, "checking"), one background check
 * at a time when an answer is missing or expired, and `onChanged` (re-send CAPABILITIES) when an answer changed.
 * Job admission does not use this: it keeps awaiting the runner's own check.
 */

/** The engine (`undefined`) or one runtime's image; `null` while the first answer is still being checked. */
export type ContainerCheck = (runtime?: RuntimeKind) => Promise<ProfileCapability | null>;

export interface ContainerCheckSnapshotOptions {
  readonly check: (runtime?: RuntimeKind) => Promise<ProfileCapability>;
  readonly onChanged: () => void;
  /** How long an answer counts as fresh (default 60 s, as the code-node readiness). */
  readonly ttlMs?: number;
  readonly clock?: () => number;
}

const ENGINE = '';

export class ContainerCheckSnapshot {
  readonly #o: ContainerCheckSnapshotOptions;
  readonly #last = new Map<string, { at: number; cap: ProfileCapability }>();
  /** Keys to (re-)check, in request order; the running background check drains it. */
  readonly #wanted = new Set<string>();
  #running = false;
  /** The key the background check is asking about right now (not queued again meanwhile). */
  #current: string | null = null;

  constructor(o: ContainerCheckSnapshotOptions) {
    this.#o = o;
  }

  /** The last answer for the engine / `runtime` (null: none yet); starts a background check when it is due. */
  check(runtime?: RuntimeKind): ProfileCapability | null {
    const key = runtime ?? ENGINE;
    const hit = this.#last.get(key);
    const due = hit === undefined || this.#now() - hit.at >= (this.#o.ttlMs ?? 60_000);
    if (due && key !== this.#current) {
      this.#wanted.add(key);
      this.#start();
    }
    return hit?.cap ?? null;
  }

  /** Every answer becomes due (kept and shown until re-checked): the engine or its images may have changed. */
  invalidate(): void {
    for (const v of this.#last.values()) v.at = Number.NEGATIVE_INFINITY;
    // A check that started before the change is asked again once it answers.
    if (this.#current !== null) this.#wanted.add(this.#current);
  }

  #now(): number {
    return this.#o.clock?.() ?? Date.now();
  }

  #start(): void {
    if (this.#running) return;
    this.#running = true;
    void this.#drain().then((changed) => {
      this.#running = false;
      if (changed) this.#o.onChanged();
      // Asked for while the last answer was being stored.
      if (this.#wanted.size > 0) this.#start();
    });
  }

  async #drain(): Promise<boolean> {
    let changed = false;
    for (const key of this.#wanted) {
      this.#wanted.delete(key);
      this.#current = key;
      let cap: ProfileCapability;
      try {
        cap = await this.#o.check(key === ENGINE ? undefined : (key as RuntimeKind));
      } catch (err) {
        cap = {
          ready: false,
          reasonCode: 'engine_unavailable',
          reason: `container engine check failed: ${err instanceof Error ? err.message : String(err)}`.slice(
            0,
            300,
          ),
        };
      }
      this.#current = null;
      const before = this.#last.get(key)?.cap;
      this.#last.set(key, { at: this.#now(), cap });
      if (before === undefined || JSON.stringify(before) !== JSON.stringify(cap)) changed = true;
    }
    return changed;
  }
}
