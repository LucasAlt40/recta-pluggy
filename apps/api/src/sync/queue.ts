/**
 * Work that touches every transaction (matching, rules, recurring series, insights, pending
 * entries) runs one at a time: two syncs of different banks finishing together, or the owner
 * closing a pending entry during one, would otherwise race on the same rows.
 */
let queue: Promise<unknown> = Promise.resolve();

export function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}
