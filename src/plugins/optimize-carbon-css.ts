import { globSync } from "node:fs";
import path from "node:path";
import { CARBON, CSS_FAILURE } from "../carbon-library";
import { TOKEN_PREFIX } from "../constants";
import { toCssString } from "../utils";
import {
  collectedEngine,
  type CssOptimizerOptions,
  optimizeCssWithReport,
  type OptimizedCssReport,
  cssUsage,
  type CssUsage,
  type PruneOptions,
} from "./create-optimized-css";
import {
  type CarbonSheets,
  collectCarbonStylesheets,
} from "./carbon-style-pruner";
import { setFontDisplay } from "./font-display";
import { undeclaredTokens } from "./messages";
import {
  checkRemovedOptions,
  type OptimizeCssOptions,
  usageOptions,
} from "./options";
import { collectTokenNames, tokenNamesFile } from "./token-names";
import { collectCarbonTokens, readFiles, scanContent } from "./scan-content";
import { findUndeclaredTokens } from "./undeclared-tokens";

type OptimizeCarbonCssOptions = PruneOptions &
  Pick<OptimizeCssOptions, "content" | "exclude" | "assume" | "fontDisplay"> & {
    /**
     * Carbon components used by the app, as names (`"Button"`) or paths to
     * their `.svelte` source. Their styles are pruned by the props the
     * `content` files pass, so `content` must cover every file that renders
     * them; one no file renders, or every one without `content`, renders
     * with any props. An empty list returns the CSS unchanged.
     */
    components: Iterable<string>;

    /**
     * Source code to scan for literal `bx--` tokens, for example the JS output
     * of your bundler. Same detection as the plugins' `scanModules`. When
     * given, it should be everything the app ships besides this CSS: Carbon
     * tokens (`--cds-*`) that neither it nor the CSS reads are removed too.
     * Without it, every token stays.
     */
    sources?: Iterable<string>;

    /**
     * Project directory: `content` globs resolve from it, and the installed
     * `carbon-components-svelte` is resolved from it.
     * @default process.cwd()
     */
    cwd?: string;
  };

/** `optimizeCarbonCss`'s options but the ones `prune` takes. */
export type CarbonCssPrunerOptions = Omit<
  OptimizeCarbonCssOptions,
  "components" | "safelist"
>;

export type CarbonCssPruner = {
  /**
   * The sheet pruned for `components` and `safelist`, as `optimizeCarbonCss`
   * with the pruner's options returns it.
   */
  prune(
    options: Pick<OptimizeCarbonCssOptions, "components" | "safelist">,
  ): Promise<OptimizedCssReport>;
};

/**
 * Bundler-agnostic entry point for the CSS optimizer, for build tools
 * without a plugin here: the caller supplies the used components directly.
 * It reads the app's call sites from `content` itself, without what
 * `optimizeComponents` rewrote; `createCarbonOptimizer` prunes from that
 * analysis, as a Vite build with both plugins does.
 */
export async function optimizeCarbonCss(
  css: string | Uint8Array,
  options: OptimizeCarbonCssOptions,
): Promise<OptimizedCssReport> {
  checkRemovedOptions(options);
  const { components, safelist, ...rest } = options;
  const ids = [...components];
  // Without components there's nothing to analyze: skip reading `content`.
  if (ids.length === 0) {
    return {
      css: setFontDisplay(toCssString(css), options.fontDisplay),
      removed: 0,
    };
  }
  const pruner = await createCarbonCssPruner(css, rest);
  return pruner.prune({ components: ids, safelist });
}

/**
 * `optimizeCarbonCss` for one sheet pruned many ways (a page's components
 * each). The `content` and `sources` are read once, and after the first
 * `prune`, what it read of the installed Carbon is kept: a `prune` of
 * components an earlier one analyzed reads no file, and none notices
 * Carbon change.
 */
export async function createCarbonCssPruner(
  css: string | Uint8Array,
  options: CarbonCssPrunerOptions,
): Promise<CarbonCssPruner> {
  checkRemovedOptions(options);
  const sheet = toCssString(css);
  const cwd = path.resolve(options.cwd ?? process.cwd());

  const scan = scanContent(options.content, cwd);
  const contentClasses = new Set(scan.classes);
  const tokenNames = options.sources ? new Set(scan.tokens) : undefined;
  // What `sources` only set or remove: declared at run time, so the
  // warning counts them, but pruning doesn't need them.
  const written = new Set<string>();
  // The Carbon stylesheets the app's files and `sources` name are all
  // the pruner needs to read; with none named, it reads every one.
  const stylesheets = new Set<string>();
  for (const source of options.sources ?? []) {
    collectCarbonTokens(source, contentClasses);
    if (tokenNames) collectTokenNames(source, tokenNames, written);
    collectCarbonStylesheets(source, stylesheets);
  }
  const content = options.content ?? [];
  const files =
    content.length > 0 ? [...readFiles(globSync(content, { cwd }), cwd)] : [];
  for (const { code } of files) collectCarbonStylesheets(code, stylesheets);
  // Without `sources`, nothing says which tokens the build reads: every one
  // stays. A bare `--cds-` keeps them all.
  const namedTokens = tokenNamesFile(tokenNames ?? [TOKEN_PREFIX]);
  const analyzer = await import("svelte-prune/internal/analysis");
  // The first `prune` reads Carbon as it is; the rest trust what it read.
  let first = true;
  const sheets = new Map<string, CarbonSheets>();

  return {
    async prune({ components, safelist }) {
      const ids = [...components];
      if (ids.length === 0) {
        return {
          css: setFontDisplay(sheet, options.fontDisplay),
          removed: 0,
        };
      }
      const recheck = first;
      first = false;
      const analyzed = await analyze(analyzer, {
        options,
        ids,
        cwd,
        files,
        namedTokens,
        stylesheets,
        sheets,
        recheck,
      });
      const report = optimizeCssWithReport({
        source: sheet,
        contentClasses,
        safelist,
        preserveAllIBMFonts: options.preserveAllIBMFonts,
        analysis: analyzed?.usage,
        engine: analyzed?.engine,
      });
      // Only `sources` says what else the build ships, so only with it can a
      // read be known to resolve to nothing.
      if (tokenNames) {
        const undeclared = findUndeclaredTokens(
          [report.css],
          [...tokenNames, ...written],
        );
        if (undeclared.length > 0) console.warn(undeclaredTokens(undeclared));
      }
      return {
        ...report,
        css: setFontDisplay(report.css, options.fontDisplay),
      };
    },
  };
}

// Without `content` files, each of `components` renders with any props,
// so every variant stays and only what they never render goes.
// `undefined` (CSS unpruned, warned) if it fails.
async function analyze(
  analyzer: typeof import("svelte-prune/internal/analysis"),
  input: {
    options: CarbonCssPrunerOptions;
    ids: string[];
    cwd: string;
    files: Array<{ file: string; code: string }>;
    namedTokens: { code: string };
    stylesheets: ReadonlySet<string>;
    sheets: Map<string, CarbonSheets>;
    recheck: boolean;
  },
): Promise<
  { usage: CssUsage; engine: CssOptimizerOptions["engine"] } | undefined
> {
  const { cwd, files, recheck } = input;
  const result = await analyzer.analyzeFiles({
    library: CARBON,
    failure: CSS_FAILURE,
    projectRoot: cwd,
    files,
    components: input.ids,
    options: usageOptions(input.options),
    recheck,
  });
  if ("warning" in result) {
    console.warn(result.warning);
    return undefined;
  }
  return {
    usage: cssUsage(result, analyzer),
    engine: {
      ...collectedEngine(result, analyzer, cwd, [...files, input.namedTokens]),
      stylesheets: [...input.stylesheets].sort(),
      // The analysis just checked Carbon's files, or trusts an earlier one.
      recheck: false,
      sheets: input.sheets,
    },
  };
}
