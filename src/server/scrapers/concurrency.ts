/**
 * Runs work across `items` with a bounded pool of `concurrency` async workers.
 * Each item runs inside its own worker invocation so failures should be handled per item.
 */
export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let nextIdx = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      await worker(items[idx]);
    }
  });

  await Promise.all(runners);
}
