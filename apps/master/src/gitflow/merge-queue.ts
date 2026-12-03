/**
 * p22-output-delivery §2 (docs/design/p22-output-delivery.md), issue #4: approved merges into one target run one after
 * another AND in the order they were approved.
 *
 * An execution is triggered from several places that race: the gate hook right after a person's approval (scheduled
 * while the decide transaction is still open, so it can run before or after that commit), the git-flow loop
 * (`executeApproved`) and a retry. Serialising the calls alone made the order "whichever call reached the chain first",
 * so a later approval of the same file could merge first and refuse the earlier one with "conflicts: …". Here every
 * execution of a request first runs the requests of the same project + target that were approved before it and may run
 * now (`eligible`, in approval order), then its own — whatever the trigger order, the merges land in approval order.
 * Several master replicas: the chain is per process; the claim and the provider's sha guard still keep a racing merge
 * from landing twice or merging a conflict.
 */

/**
 * The approval order of `git_merge_requests` rows: the approval sequence (migration 0223; NULL = approved before it,
 * first), then the approval time and the id. `approved_at` alone ties (one clock instant for a whole bulk approval).
 */
export function approvalOrderSql(alias?: string): string {
  const c = (col: string) => (alias === undefined ? col : `${alias}.${col}`);
  return `${c('approval_seq')} NULLS FIRST, ${c('approved_at')}, ${c('id')}`;
}

export interface MergeQueueDeps<T> {
  /** The serialisation key of a request (project + target), or null when the request or its job is gone. */
  keyOf(id: string): Promise<string | null>;
  /** The requests of `key` that are approved and may run now, oldest approval first. */
  eligible(key: string): Promise<readonly string[]>;
  /** Runs one request (claims it; a request that is not approved any more is a no-op). */
  run(id: string): Promise<T>;
}

export class MergeQueue<T> {
  readonly #chains = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: MergeQueueDeps<T>) {}

  /** Runs `id` after the earlier-approved requests of its target, one at a time per target in this process. */
  async execute(id: string): Promise<T> {
    const key = await this.deps.keyOf(id);
    if (key === null) return this.#serially(id, () => this.deps.run(id));
    return this.#serially(key, async () => {
      const queue = await this.deps.eligible(key);
      const at = queue.indexOf(id);
      // An earlier one that throws stops here: `id` stays approved and the loop retries both in order.
      for (const earlier of at > 0 ? queue.slice(0, at) : []) await this.deps.run(earlier);
      return this.deps.run(id);
    });
  }

  /** Runs `fn` after every earlier call with the same key (in this process) has settled. */
  async #serially<R>(key: string, fn: () => Promise<R>): Promise<R> {
    const prev = this.#chains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.#chains.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.#chains.get(key) === tail) this.#chains.delete(key);
    }
  }
}
