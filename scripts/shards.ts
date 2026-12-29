import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { workerCount } from "./parallel";

/** Below this many cases, starting processes costs more than it saves. */
const MIN_SHARDED_CASES = 200;

/** The part of the cases a process started by `runSharded` evaluates. */
export type Shard = { index: number; count: number; out: string };

export function parseShard(value: string | undefined): Shard | undefined {
  return value === undefined ? undefined : (JSON.parse(value) as Shard);
}

/**
 * Evaluates every case, in order, split across processes: the calling
 * script runs again per shard with `--shard`, and hands back what its
 * `evaluate` returned. The work is single-threaded JavaScript, so
 * overlapping it in one process gains nothing.
 */
export async function runSharded<C, R>(
  cases: readonly C[],
  shard: Shard | undefined,
  evaluate: (testCase: C, n: number) => Promise<R>,
): Promise<R[]> {
  const count = workerCount();
  if (shard || count === 1 || cases.length < MIN_SHARDED_CASES) {
    const started = performance.now();
    const { index, count: step } = shard ?? { index: 0, count: 1 };
    const results: R[] = [];
    for (let n = index; n < cases.length; n += step) {
      results.push(await evaluate(cases[n], n));
      if (index === 0 && results.length % 100 === 0) {
        const seconds = ((performance.now() - started) / 1000).toFixed(0);
        console.log(`  ${n + 1}/${cases.length} (${seconds}s)`);
      }
    }
    if (!shard) return results;
    await writeFile(shard.out, JSON.stringify(results));
    process.exit(0);
  }

  const dir = await mkdtemp(path.join(tmpdir(), "cps-shards-"));
  const children: Bun.Subprocess[] = [];
  try {
    const shards = await Promise.all(
      Array.from({ length: count }, async (_, index): Promise<R[]> => {
        const out = path.join(dir, `${index}.json`);
        const child = Bun.spawn(
          [
            process.execPath,
            ...process.execArgv,
            ...process.argv.slice(1),
            "--shard",
            JSON.stringify({ index, count, out } satisfies Shard),
          ],
          { stdout: "inherit", stderr: "inherit" },
        );
        children.push(child);
        const code = await child.exited;
        if (code !== 0) throw new Error(`shard ${index} exited ${code}`);
        return JSON.parse(await readFile(out, "utf8")) as R[];
      }),
    );
    return cases.map((_, n) => shards[n % count][Math.floor(n / count)]);
  } finally {
    // After a failure, the other shards are still running.
    for (const child of children) child.kill();
    await rm(dir, { recursive: true, force: true });
  }
}
