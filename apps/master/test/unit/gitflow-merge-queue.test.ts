import { describe, expect, it } from 'vitest';
import { approvalOrderSql, MergeQueue } from '../../src/gitflow/merge-queue.js';

/**
 * Issue #4 (p22-output-delivery §2): approved merges of one project + target land in approval order, whatever order
 * the triggers (the gate hook after each approval, the git-flow loop, a retry) reach the queue in. A small in-memory
 * stand-in for git_merge_requests and the target branch: two requests write the same file, so the second one to
 * run is refused "conflicts: shared.txt" — exactly what the bulk approval integration test saw when c2 ran first.
 */
interface Row {
  readonly id: string;
  readonly key: string;
  readonly seq: number;
  readonly file: string;
  readonly content: string;
  status: 'approved' | 'executing' | 'merged' | 'refused';
  /** Released back to approved (CI still running): not eligible until its backoff passes. */
  backoff?: boolean;
  reason?: string;
}

function world(rows: Row[], opts: { keyDelayMs?: Record<string, number>; failOn?: string } = {}) {
  const target = new Map<string, string>();
  const ran: string[] = [];
  const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const queue = new MergeQueue<Row | null>({
    keyOf: async (id) => {
      await tick(opts.keyDelayMs?.[id] ?? 0);
      return rows.find((r) => r.id === id)?.key ?? null;
    },
    eligible: async (key) => {
      await tick(0);
      return rows
        .filter((r) => r.key === key && r.status === 'approved' && r.backoff !== true)
        .sort((a, b) => a.seq - b.seq)
        .map((r) => r.id);
    },
    run: async (id) => {
      const row = rows.find((r) => r.id === id) ?? null;
      if (row === null || row.status !== 'approved') return row; // the claim fails: a no-op
      row.status = 'executing';
      await tick(1);
      if (id === opts.failOn) {
        row.status = 'approved';
        throw new Error('database unavailable');
      }
      ran.push(id);
      const had = target.get(row.file);
      if (had !== undefined && had !== row.content) {
        row.status = 'refused';
        row.reason = `conflicts: ${row.file}`;
      } else {
        target.set(row.file, row.content);
        row.status = 'merged';
      }
      return row;
    },
  });
  return { queue, target, ran };
}

const bulk = (): Row[] => [
  { id: 'a', key: 'p|main', seq: 1, file: 'a.txt', content: 'alpha', status: 'approved' },
  { id: 'b', key: 'p|main', seq: 2, file: 'b.txt', content: 'beta', status: 'approved' },
  { id: 'c1', key: 'p|main', seq: 3, file: 'shared.txt', content: 'one', status: 'approved' },
  { id: 'c2', key: 'p|main', seq: 4, file: 'shared.txt', content: 'two', status: 'approved' },
];

describe('merge queue: approved merges of one target run in approval order (issue #4)', () => {
  it('the later approval triggered first (the loop picked c2 before c1) still merges after the earlier one', async () => {
    const rows = bulk();
    const { queue, target, ran } = world(rows);
    await Promise.all(['c2', 'c1', 'b', 'a'].map((id) => queue.execute(id)));
    expect(ran).toEqual(['a', 'b', 'c1', 'c2']);
    expect(target.get('shared.txt')).toBe('one');
    expect(rows.find((r) => r.id === 'c1')?.status).toBe('merged');
    expect(rows.find((r) => r.id === 'c2')).toMatchObject({
      status: 'refused',
      reason: 'conflicts: shared.txt',
    });
  });

  it('triggers in approval order whose lookups finish out of order (the gate hook race) keep the order', async () => {
    const rows = bulk();
    // c1's trigger started first but its lookups answer last; c2's reaches the queue first.
    const { queue, target, ran } = world(rows, { keyDelayMs: { a: 30, b: 20, c1: 10, c2: 0 } });
    await Promise.all(['a', 'b', 'c1', 'c2'].map((id) => queue.execute(id)));
    expect(ran).toEqual(['a', 'b', 'c1', 'c2']);
    expect(target.get('shared.txt')).toBe('one');
  });

  it('a single trigger for the last approval runs the whole earlier queue first, each request once', async () => {
    const rows = bulk();
    const { queue, ran } = world(rows);
    const last = await queue.execute('c2');
    expect(ran).toEqual(['a', 'b', 'c1', 'c2']);
    expect(last).toMatchObject({ id: 'c2', status: 'refused' });
    // The other triggers arrive afterwards: their claims fail, nothing runs twice.
    await Promise.all(['a', 'b', 'c1'].map((id) => queue.execute(id)));
    expect(ran).toEqual(['a', 'b', 'c1', 'c2']);
  });

  it('a released earlier request (waiting for CI) does not hold the later ones back', async () => {
    const rows = bulk();
    const c1 = rows.find((r) => r.id === 'c1');
    if (c1 !== undefined) c1.backoff = true;
    const { queue, ran } = world(rows);
    await queue.execute('c2');
    expect(ran).toEqual(['a', 'b', 'c2']);
    expect(c1?.status).toBe('approved');
  });

  it('an earlier request that throws stops the later one: it stays approved for the loop to retry in order', async () => {
    const rows = bulk();
    const { queue, ran } = world(rows, { failOn: 'c1' });
    await expect(queue.execute('c2')).rejects.toThrow('database unavailable');
    expect(ran).toEqual(['a', 'b']);
    expect(rows.find((r) => r.id === 'c2')?.status).toBe('approved');
  });

  it('other targets do not wait and are not drained', async () => {
    const rows = [
      ...bulk(),
      { id: 'x', key: 'p|release', seq: 5, file: 'shared.txt', content: 'x', status: 'approved' as const },
    ];
    const { queue, ran } = world(rows);
    await queue.execute('x');
    expect(ran).toEqual(['x']);
  });

  it('a request that is gone runs alone (its claim decides)', async () => {
    const { queue, ran } = world(bulk());
    expect(await queue.execute('missing')).toBeNull();
    expect(ran).toEqual([]);
  });

  it('orders by the approval sequence, not by the approval time alone', () => {
    expect(approvalOrderSql()).toBe('approval_seq NULLS FIRST, approved_at, id');
    expect(approvalOrderSql('m')).toBe('m.approval_seq NULLS FIRST, m.approved_at, m.id');
  });
});
