import { availableParallelism, totalmem } from "node:os";

const GIB = 2 ** 30;

/**
 * How many builds, browsers or eval processes to run at once: one per
 * core, with 4 GiB of memory each, so an 8 GB laptop runs 2.
 */
export function workerCount(): number {
  return Math.max(
    1,
    Math.min(availableParallelism(), Math.round(totalmem() / (4 * GIB))),
  );
}

/** `Promise.all(items.map(run))`, at most `workerCount()` at a time. */
export async function mapParallel<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const queue = items.entries();
  await Promise.all(
    Array.from({ length: workerCount() }, async () => {
      for (const [i, item] of queue) results[i] = await run(item);
    }),
  );
  return results;
}
