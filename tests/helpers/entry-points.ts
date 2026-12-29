import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createCarbonOptimizer,
  OptimizeCssPlugin,
  optimizeCarbonCss,
  optimizeCss,
} from "carbon-preprocess-svelte";
import type { Compiler } from "webpack";

const CLI = path.join(import.meta.dir, "../../src/cli.ts");
const CONTENT = ["content/*.txt"];

export type App = {
  root: string;
  /** The module graph: code by absolute id, `null` for a file read as is. */
  modules: Record<string, string | null>;
  /** The Carbon component file the app imports, and by what specifier. */
  button: string;
  specifier: string;
  css: Record<string, string>;
  /** What the build writes besides `css`. */
  output: Record<string, string>;
};

type Pruned = { css: Record<string, string>; warnings: string };

type EntryPoint = {
  name: string;
  /** Places in an app whose token names this entry point can't read. */
  blind: readonly string[];
  /**
   * An instance that prunes one build after another, as in watch mode.
   * `changed` names the modules a rebuild transforms again.
   */
  create: () => (app: App, changed?: readonly string[]) => Promise<Pruned>;
};

type ViteHooks = {
  configResolved(config: object): void;
  buildStart(this: object, options: object): Promise<void>;
  transform(code: string, id: string): void;
  buildEnd(this: object): Promise<void>;
  generateBundle(this: object, options: object, bundle: object): Promise<void>;
};

const vite: EntryPoint = {
  name: "optimizeCss",
  blind: ["output-js", "output-html", "output-css"],
  create() {
    const plugin = optimizeCss({
      content: CONTENT,
    }) as unknown as ViteHooks;
    let resolved = false;
    return async (app, changed) => {
      const warnings: string[] = [];
      const ids = [...Object.keys(app.modules), app.button];
      const context = {
        warn: (message: string) => warnings.push(message),
        getModuleIds: () => ids.values(),
        getModuleInfo: (id: string) => ({
          code: app.modules[id] ?? "",
          importers: id === app.button ? [path.join(app.root, APP)] : [],
          dynamicImporters: [],
        }),
        resolve: (specifier: string) =>
          Promise.resolve(
            specifier === app.specifier ? { id: app.button } : null,
          ),
      };
      if (!resolved) {
        plugin.configResolved({ root: app.root, logger: { info() {} } });
        resolved = true;
      }
      await plugin.buildStart.call(context, { plugins: [] });
      for (const id of changed ?? ids) {
        plugin.transform(app.modules[id] ?? "", id);
      }
      await plugin.buildEnd.call(context);
      const bundle = Object.fromEntries(
        Object.entries(app.css).map(([name, source]) => [
          name,
          { type: "asset", source },
        ]),
      );
      await plugin.generateBundle.call(context, {}, bundle);
      return {
        css: Object.fromEntries(
          Object.entries(bundle).map(([name, { source }]) => [name, source]),
        ),
        warnings: warnings.join("\n"),
      };
    };
  },
};

const webpack: EntryPoint = {
  name: "OptimizeCssPlugin",
  // It reads the HTML the build emits instead.
  blind: ["html"],
  create() {
    const plugin = new OptimizeCssPlugin({ content: CONTENT });
    return async (app) => {
      const css = { ...app.css };
      const warnings: Error[] = [];
      const button = { resource: app.button };
      const modules = [
        button,
        ...Object.entries(app.modules).map(([resource, code]) => ({
          resource,
          originalSource: () => ({ source: () => code ?? "" }),
        })),
      ];
      let done: Promise<void> | undefined;
      const compilation = {
        warnings,
        updateAsset(name: string, source: { source(): string }) {
          css[name] = source.source();
        },
        moduleGraph: {
          getIncomingConnections: (module: object) =>
            module === button
              ? [
                  {
                    originModule: { resource: path.join(app.root, APP) },
                    dependency: { request: app.specifier },
                  },
                ]
              : [],
        },
        hooks: {
          finishModules: {
            tap: (_: string, run: (all: object[]) => void) => run(modules),
          },
          processAssets: {
            tapPromise(_: object, run: (assets: object) => Promise<void>) {
              done = run(
                Object.fromEntries(
                  Object.entries({ ...app.css, ...app.output }).map(
                    ([name, text]) => [name, { source: () => text }],
                  ),
                ),
              );
            },
          },
        },
      };
      plugin.apply({
        // No `mode`: webpack applies plugins before it fills that in.
        options: {},
        context: app.root,
        hooks: {
          thisCompilation: {
            tap: (_: string, run: (value: object) => void) => run(compilation),
          },
        },
        webpack: {
          Compilation: { PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE: 400 },
          sources: {
            RawSource: class {
              private readonly text: string;
              constructor(text: string) {
                this.text = text;
              }
              source() {
                return this.text;
              }
            },
          },
          WebpackError: Error,
        },
      } as unknown as Compiler);
      await done;
      return { css, warnings: warnings.map((w) => w.message).join("\n") };
    };
  },
};

/** Runs `prune`, collecting what it prints as warnings. */
async function withWarnings(
  prune: () => Promise<Record<string, string>>,
): Promise<Pruned> {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const css = await prune();
    return { css, warnings: warn.mock.calls.flat().join("\n") };
  } finally {
    warn.mockRestore();
  }
}

const optimizer: EntryPoint = {
  name: "createCarbonOptimizer",
  blind: [],
  create() {
    let carbon: ReturnType<typeof createCarbonOptimizer> | undefined;
    return (app) =>
      withWarnings(async () => {
        carbon ??= createCarbonOptimizer({
          root: app.root,
          optimizeComponents: false,
          optimizeCss: { content: CONTENT },
        });
        await carbon.prepare();
        return carbon.finish({
          modules: [
            { id: app.button },
            ...Object.entries(app.modules).map(([id, code]) => ({
              id,
              code: code ?? undefined,
              imports: id.endsWith(APP)
                ? [{ id: app.button, specifier: app.specifier }]
                : [],
            })),
          ],
          css: app.css,
          output: app.output,
        });
      });
  },
};

const carbonCss: EntryPoint = {
  name: "optimizeCarbonCss",
  blind: ["html", "style"],
  create: () => (app) =>
    withWarnings(async () => {
      const pruned = await Promise.all(
        Object.entries(app.css).map(async ([name, css]) => {
          const result = await optimizeCarbonCss(css, {
            cwd: app.root,
            components: ["Button"],
            content: ["src/*.svelte", ...CONTENT],
            sources: [
              ...Object.entries(app.modules).flatMap(([id, code]) =>
                code !== null && id.endsWith(".js") ? [code] : [],
              ),
              ...Object.values(app.output),
            ],
          });
          return [name, result.css] as const;
        }),
      );
      return Object.fromEntries(pruned);
    }),
};

const cli: EntryPoint = {
  name: "CLI",
  // It sees no build output, so it keeps every token.
  blind: [],
  create: () => (app) => {
    const dist = path.join(app.root, "dist");
    mkdirSync(dist, { recursive: true });
    for (const [name, css] of Object.entries(app.css)) {
      writeFileSync(path.join(dist, name), css);
    }
    const args = ["optimize-css", "dist/*.css", "--cwd", app.root];
    for (const glob of ["src/*", ...CONTENT]) args.push("--content", glob);
    const { status, stderr } = spawnSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
    });
    if (status !== 0) throw new Error(stderr);
    return Promise.resolve({
      css: Object.fromEntries(
        Object.keys(app.css).map((name) => [
          name,
          readFileSync(path.join(dist, name), "utf8"),
        ]),
      ),
      warnings: stderr,
    });
  },
};

export const APP = path.join("src", "App.svelte");
/** Reads the module graph, so it sees an import the source hides. */
export const WITH_GRAPH = [vite, webpack, optimizer];
export const ENTRY_POINTS = [...WITH_GRAPH, carbonCss, cli];
