/**
 * Run `fn` over `items` with at most `limit` in flight, results in input order.
 *
 * Promise.all would launch every request at once; a pool keeps a long list from
 * turning into a burst against a single upstream. Results stay index-aligned so
 * callers can rely on ordering even though completion order won't match.
 *
 * Shared rather than copied. It started in lib/auto-settle, and the fan-outs
 * that most needed it — ESPN's finals, which walk one slug per soccer league —
 * were in lib/espn-odds and stayed sequential because the helper was not
 * reachable from there.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    // Each worker claims the next index until the list runs out. `cursor++` is
    // atomic here because JS won't interleave it with another worker's read.
    for (let i = cursor++; i < items.length; i = cursor++) {
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}
