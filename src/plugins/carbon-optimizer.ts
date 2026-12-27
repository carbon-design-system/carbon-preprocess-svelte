import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type ComponentOptimizer,
  createComponentOptimizer,
  type LibraryImport,
  libraryPaths,
} from "svelte-prune/internal";
import { CARBON, CSS_FAILURE, SPECIALIZE_FAILURE } from "../carbon-library";
import { LOG_PREFIX } from "../constants";
import {
  errorMessage,
  isCarbonSvelteImport,
  isCssFile,
  isScannableModule,
  isSvelteFile,
  stripQuery,
} from "../utils";
import { bundledStylesheets } from "./carbon-style-pruner";
import { prepareCssPruning } from "./css-pruning";
import { contentScanWarning, NO_CARBON_IMPORTS } from "./messages";
import { optimizeAssets } from "./optimize-assets";
import { logSummary } from "./print-diff";
import type { OptimizeComponentsOptions } from "./optimize-components";
import {
  type OptimizeCssOptions,
  sharesAnalysis,
  usageOptions,
} from "./options";
import { collectTokenNames, collectTokenReads } from "./token-names";
import { collectCarbonTokens, scanContent } from "./scan-content";
import { hasOptimizableCss } from "./carbon-rules";

export type CarbonOptimizerOptions = {
  /**
   * The project root: `content` globs resolve from it, and the installed
   * `carbon-components-svelte` is resolved from it.
   * @default process.cwd()
   */
  root?: string;
  /**
   * `optimizeComponents`' options, or `false` to bundle Carbon's components
   * unchanged. `hydration: false` needs Vite, Rollup or Rolldown, and is
   * ignored here.
   * @default {}
   */
  optimizeComponents?: OptimizeComponentsOptions | false;
  /**
   * `optimizeCss`' options, or `false` to leave CSS unpruned. It prunes
   * from `optimizeComponents`' analysis when that's on, as in a Vite build
   * with both plugins.
   * @default {}
   */
  optimizeCss?: OptimizeCssOptions | false;
};

/** A module the build bundled. */
export type CarbonBuildModule = {
  /** The file's absolute path, or the bundler's name for a virtual module. */
  id: string;
  /**
   * Its source before Svelte compiles it: for a component `load` rewrote,
   * the rewritten one. Omit for a module with none (a virtual module).
   */
  code?: string;
  /**
   * The modules it imports, by `id`, with the specifier as written
   * (`"$lib/Card.svelte"`), and whether through `import()`.
   */
  imports?: Iterable<{ id: string; specifier?: string; dynamic?: boolean }>;
  /** Whether the bundler loads it directly: an entry point. */
  entry?: boolean;
};

type CarbonBuild = {
  /** Every module the build bundled. */
  modules: Iterable<CarbonBuildModule>;
  /** The CSS to prune, by name. */
  css?: Record<string, string>;
  /**
   * Everything else the build ships, by name: the Carbon tokens (`--cds-*`)
   * its JS and HTML name, and its other CSS reads, stay.
   */
  output?: Record<string, string>;
};

/** A component as `load` rewrote it, with a source map to the original. */
export type RewrittenComponent = {
  code: string;
  map: {
    version: 3;
    sources: string[];
    sourcesContent: string[];
    names: string[];
    mappings: string;
  };
};

export type CarbonOptimizer = {
  /**
   * Before the build: reads the `content` files, rewrites the Carbon
   * components they render (and the app's own wrappers) for their props,
   * and loads the index the CSS is pruned with. Call it again before each
   * rebuild. `resolve` resolves an aliased import (`$lib/Card.svelte`) the
   * way the bundler does.
   */
  prepare(
    resolve?: (
      specifier: string,
      importer: string,
    ) => Promise<string | undefined>,
  ): Promise<void>;
  /**
   * The rewritten source of `.svelte` file `id` (an absolute path), for the
   * Svelte plugin to compile instead of the file's; `undefined` to compile
   * the file as it is.
   */
  load(id: string): RewrittenComponent | undefined;
  /**
   * After the build: fails if a module the build bundled renders Carbon
   * components in a way the rewrite didn't read (outside `content`,
   * through an alias), as the Vite plugin does. Then prunes `build.css`,
   * returning it by the same names.
   */
  finish(build: CarbonBuild): Promise<Record<string, string>>;
};

// HTML and SVG can name tokens, but the module graph holds their code as
// JS, so they're read from disk.
const RE_MARKUP_FILE = /\.(?:html?|svg)$/;
const RE_CARBON_STYLESHEET = /[\\/]carbon-components-svelte[\\/]/;
const STYLE_BLOCK = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
// Relative, absolute, virtual and `svelte` specifiers can't be an alias of
// Carbon, as svelte-prune reads them, so their edges carry no specifier.
const NOT_AN_ALIAS = /^(?:\.|\/|\0|svelte(?:\/|$))/;

/**
 * `optimizeComponents` and `optimizeCss` for a build without their Vite or
 * webpack hooks: `prepare` before it, `load` from the Svelte plugin's load
 * step, and `finish` with the module graph and CSS after it. The CSS loses
 * the same rules as in a Vite build of the same app with both plugins.
 */
export function createCarbonOptimizer(
  options: CarbonOptimizerOptions = {},
): CarbonOptimizer {
  const root = path.resolve(options.root ?? process.cwd());
  const componentOptions =
    options.optimizeComponents === false
      ? undefined
      : (options.optimizeComponents ?? {});
  const cssOptions =
    options.optimizeCss === false ? undefined : (options.optimizeCss ?? {});
  const silent = cssOptions?.silent === true;
  const warn = (message: string) => {
    if (!silent) console.warn(message);
  };
  const library = libraryPaths(CARBON);

  const components: ComponentOptimizer | undefined =
    componentOptions &&
    createComponentOptimizer(
      CARBON,
      // Removing Svelte's hydration code needs the bundler to transform
      // its runtime and hand over its chunks: Vite's plugin does.
      { ...componentOptions, hydration: undefined },
      { plugin: "optimizeComponents", failure: SPECIALIZE_FAILURE },
    );
  // For the summary's header; 0 when `optimizeComponents` is silent, so
  // the header doesn't count its rewrites.
  let rewritten = 0;
  let analyzer: typeof import("svelte-prune/internal/analysis") | undefined;

  function checkComponents(modules: CarbonBuildModule[]): void {
    if (!components) return;
    // An entry's importer is `undefined`, since the bundler imports it.
    const graph = new Map<
      string,
      { importers: Array<string | undefined>; dynamic: string[] }
    >();
    const node = (id: string) => {
      let found = graph.get(id);
      if (!found) graph.set(id, (found = { importers: [], dynamic: [] }));
      return found;
    };
    for (const module of modules) {
      if (module.code !== undefined) components.check(module.id, module.code);
      if (module.entry) node(module.id).importers.push(undefined);
      for (const edge of module.imports ?? []) {
        if (edge.id === module.id) continue;
        const target = node(edge.id);
        if (edge.dynamic) target.dynamic.push(module.id);
        else target.importers.push(module.id);
      }
    }
    for (const edge of libraryEdges(modules)) {
      components.checkLibraryImport(edge);
    }
    for (const [id, { importers, dynamic }] of graph) {
      if (id.endsWith(".js") && components.load(id)) {
        components.checkScriptImporters(id, [...importers, ...dynamic]);
      }
      if (components.isClosed(id)) {
        components.checkImporters(id, importers, dynamic.length > 0);
      }
    }
    const error = components.error();
    if (error) throw new Error(error);
  }

  // Read as svelte-prune's `libraryImports` reads a Vite graph, so both
  // builds check the same edges; only one that may be an alias keeps
  // its specifier.
  function libraryEdges(modules: CarbonBuildModule[]): LibraryImport[] {
    const edges: LibraryImport[] = [];
    for (const module of modules) {
      if (library.moduleKey(stripQuery(module.id))) continue;
      for (const { id, specifier } of module.imports ?? []) {
        if (!library.importKey(id)) continue;
        const aliased =
          specifier !== undefined &&
          !library.isSpecifier(specifier) &&
          !NOT_AN_ALIAS.test(specifier);
        edges.push(
          aliased
            ? { id, importer: module.id, specifier }
            : { id, importer: module.id },
        );
      }
    }
    return edges;
  }

  async function pruneCss(
    modules: CarbonBuildModule[],
    build: CarbonBuild,
    rewritten: number,
  ): Promise<{ css: Record<string, string>; logged: boolean }> {
    const css = { ...build.css };
    const skip = { css, logged: false };
    if (!cssOptions || Object.keys(css).length === 0) return skip;

    const ids = new Set(
      modules.map(({ id }) => id).filter((id) => isCarbonSvelteImport(id)),
    );
    if (ids.size === 0) {
      if (Object.values(css).some((source) => hasOptimizableCss(source))) {
        warn(NO_CARBON_IMPORTS);
      }
      return skip;
    }

    const moduleClasses = new Set<string>();
    // Collected as `optimizeCss` reads Vite's graph, so both builds keep
    // the same tokens.
    const codeTokens = new Set<string>();
    const markupTokens = new Set<string>();
    // What the app's own CSS names. It stays, but no script sets it, so the
    // warning still covers it.
    const styleTokens = new Set<string>();
    // What scripts and markup only set or remove: declared at run time, so
    // the warning counts them, but pruning doesn't need them.
    const writtenTokens = new Set<string>();
    const sources: Array<{ id: string; code: string }> = [];
    for (const { id, code } of modules) {
      if (code !== undefined) {
        // A stylesheet names the tokens it defines too: only its reads
        // count, and not Carbon's own, whose pruned rules' reads don't.
        if (isCssFile(stripQuery(id))) {
          if (!RE_CARBON_STYLESHEET.test(id))
            collectTokenReads(code, styleTokens);
        } else {
          let source = code;
          if (isSvelteFile(id)) {
            for (const [style] of code.matchAll(STYLE_BLOCK)) {
              collectTokenNames(style, styleTokens);
            }
            source = code.replace(STYLE_BLOCK, "");
          }
          collectTokenNames(source, codeTokens, writtenTokens);
        }
        if (isScannableModule(id) && !isCarbonSvelteImport(id)) {
          sources.push({ id, code });
          if (cssOptions.scanModules !== false) {
            collectCarbonTokens(code, moduleClasses);
          }
        }
      }
      if (RE_MARKUP_FILE.test(id) && existsSync(id)) {
        collectTokenNames(
          readFileSync(id, "utf8"),
          markupTokens,
          writtenTokens,
        );
      }
    }

    // Only what the rest of the build ships counts: the names its JS and HTML
    // hold, and what its other CSS reads. Not CSS with Carbon's rules, which
    // reads every token they do, pruned or not.
    const outputTokens = new Set<string>();
    const outputReads = new Set<string>();
    for (const [name, code] of Object.entries(build.output ?? {})) {
      if (!isCssFile(name))
        collectTokenNames(code, outputTokens, writtenTokens);
      else if (!hasOptimizableCss(code)) collectTokenReads(code, outputReads);
    }

    const scan = scanContent(cssOptions.content, root);
    const warning = contentScanWarning(cssOptions.content, root, scan);
    if (warning) warn(warning);

    const loaded = analyzer;
    const shared =
      components && sharesAnalysis(cssOptions)
        ? () => components.shared
        : undefined;
    const { optimizer, usage } = await prepareCssPruning({
      options: cssOptions,
      root,
      classes: [...scan.classes, ...moduleClasses],
      namedTokens: [
        ...scan.tokens,
        ...codeTokens,
        ...markupTokens,
        ...styleTokens,
        ...outputTokens,
        ...outputReads,
      ],
      analyzer: loaded,
      stylesheets: bundledStylesheets(modules.map(({ id }) => id)),
      shared,
      collect:
        loaded && !shared
          ? async () => {
              const collector = (() => {
                try {
                  return loaded.createUsageCollector(CARBON, root, CSS_FAILURE);
                } catch (error) {
                  warn(
                    `${LOG_PREFIX} Carbon CSS is left unpruned in this build (${errorMessage(error)}).`,
                  );
                  return undefined;
                }
              })();
              if (!collector) return undefined;
              for (const { id, code } of sources) collector.add(id, code);
              return {
                result: await collector.analyze(
                  ids,
                  usageOptions(cssOptions),
                  libraryEdges(modules),
                ),
                // What the app's modules name stays, unless `scanModules`
                // is off.
                files:
                  cssOptions.scanModules === false
                    ? []
                    : sources.map(({ code }) => ({ code })),
              };
            }
          : undefined,
      warn,
    });

    const logged = optimizeAssets({
      rewritten,
      assets: Object.entries(css).map(([id, source]) => ({
        id,
        source,
        write: (pruned: string) => {
          css[id] = pruned;
        },
      })),
      optimizer,
      options: cssOptions,
      moduleTokens: moduleClasses.size,
      contentTokens: scan.classes.length,
      tokenNames: [
        ...scan.tokens,
        ...codeTokens,
        ...markupTokens,
        ...outputTokens,
        ...writtenTokens,
      ],
      warn,
      reportExtra: () =>
        usage?.report?.(optimizer.usage.prunedByProps, root) ?? [],
    });
    return { css, logged };
  }

  return {
    async prepare(resolve) {
      if (componentOptions?.hydration === false && !componentOptions.silent) {
        console.warn(
          `${LOG_PREFIX} optimizeComponents ignored \`hydration: false\`, which needs Vite, Rollup or Rolldown.`,
        );
      }
      if (components) {
        const { warning, summary, report } = await components.prepare(
          root,
          resolve,
        );
        rewritten = componentOptions?.silent ? 0 : (summary?.components ?? 0);
        if (warning) console.warn(warning);
        for (const line of report ?? []) console.log(line);
      }
      if (cssOptions) {
        analyzer ??= await import("svelte-prune/internal/analysis");
      }
    },
    load(id) {
      return components?.load(id);
    },
    async finish(build) {
      const modules = [...build.modules];
      checkComponents(modules);
      const { css, logged } = await pruneCss(modules, build, rewritten);
      if (rewritten > 0 && !logged) logSummary({ assets: [], rewritten });
      return css;
    },
  };
}
