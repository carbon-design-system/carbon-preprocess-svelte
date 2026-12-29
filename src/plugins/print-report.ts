import { BYTES_PER_KB, PACKAGE_NAME } from "../constants";
import type { AssetSize } from "./print-diff";

// perf: made on first use, like `print-diff.ts`'s, since an
// `Intl.NumberFormat` costs milliseconds at import.
let countFormatter: Intl.NumberFormat | undefined;
let sizeFormatter: Intl.NumberFormat | undefined;

const COLUMN_GAP = "   ";

export type AssetReport = AssetSize & { removed: number };

export type OptimizeCssReportInput = {
  /** The Carbon components that can render. */
  components: string[];
  /** Tokens from the bundler module scan; omitted by the CLI, which has none. */
  moduleTokens?: number;
  contentTokens: number;
  safelistEntries: number;
  assets: AssetReport[];
  dryRun?: boolean;
  /** Lines printed after the asset table: each component's props. */
  extra?: string[];
};

function toKB(bytes: number): string {
  sizeFormatter ??= new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sizeFormatter.format(bytes / BYTES_PER_KB)} kB`;
}

function padColumn(values: string[]): string[] {
  const width = Math.max(0, ...values.map((value) => value.length));
  return values.map((value) => value.padEnd(width));
}

export function printReport(input: OptimizeCssReportInput): void {
  const { components, moduleTokens, assets, dryRun } = input;
  countFormatter ??= new Intl.NumberFormat("en-US");
  const counts = countFormatter;
  const count = (n: number) => counts.format(n);

  const sources = [
    ...(moduleTokens === undefined
      ? []
      : [`module scan ${count(moduleTokens)} tokens`]),
    `content ${count(input.contentTokens)} tokens`,
    `safelist ${count(input.safelistEntries)} entries`,
  ];

  console.log("");
  console.log(`${PACKAGE_NAME} report`);
  console.log(
    `  Components that can render (${components.length}): ${components.join(", ") || "none"}`,
  );
  console.log(`  Kept whatever renders: ${sources.join(", ")}`);
  console.log(`  Assets:${dryRun ? " (dry run, assets unchanged)" : ""}`);

  const ids = padColumn(assets.map((asset) => asset.id));
  const statuses = padColumn(
    assets.map((asset) =>
      asset.removed > 0
        ? `${count(asset.removed)} rules removed`
        : "nothing to prune",
    ),
  );
  const sizes = assets.map((asset) =>
    asset.removed > 0
      ? `${toKB(asset.before)} -> ${toKB(asset.after)}`
      : toKB(asset.before),
  );

  for (const [index, id] of ids.entries()) {
    console.log(
      `    ${id}${COLUMN_GAP}${statuses[index]}${COLUMN_GAP}${sizes[index]}`,
    );
  }

  for (const line of input.extra ?? []) console.log(line);
}
