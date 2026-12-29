// @depends-on tests/helpers/svelte-source-loader.cjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import webpack from "webpack";
import { stripVTControlCharacters } from "node:util";
import { OptimizeComponentsPlugin } from "../src/plugins/OptimizeComponentsPlugin";
import { OptimizeCssPlugin } from "../src/plugins/OptimizeCssPlugin";
import { createFakeProject } from "./helpers/fake-project";

const IMPORT_BUTTON = `import { Button } from "carbon-components-svelte";`;
const SVELTE_FILE = /\.svelte$/;
const SVELTE_LOADER = path.join(
  import.meta.dir,
  "helpers/svelte-source-loader.cjs",
);
const REWROTE_AND_PRUNED =
  /^carbon-preprocess-svelte: rewrote [1-9]\d* Carbon components? and pruned their CSS\n/;
const MISSED_TOOLBAR =
  /OptimizeComponentsPlugin rewrote Carbon components before seeing lib[\\/]toolbar\.js/;

/**
 * Builds `files` under a fake project with real webpack. `.svelte` files
 * are bundled as their source text (see `svelte-source-loader.cjs`), so the
 * bundle shows what Svelte would have compiled.
 */
async function build(
  files: Record<string, string>,
  plugins: webpack.Configuration["plugins"] = [
    new OptimizeComponentsPlugin({ silent: true }),
  ],
) {
  const project = createFakeProject();
  project.linkCarbon();
  for (const [file, code] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project.root, file)), { recursive: true });
    writeFileSync(path.join(project.root, file), code);
  }
  const compiler = webpack({
    mode: "production",
    context: project.root,
    entry: "./src/index.js",
    output: { path: path.join(project.root, "out") },
    module: { rules: [{ test: SVELTE_FILE, loader: SVELTE_LOADER }] },
    optimization: { minimize: false },
    devtool: false,
    plugins,
    infrastructureLogging: { level: "none" },
  });
  const stats = await new Promise<webpack.Stats>((resolve, reject) =>
    compiler.run((error, result) =>
      result ? resolve(result) : reject(error ?? new Error("no stats")),
    ),
  );
  await new Promise((resolve) => compiler.close(resolve));
  const bundle = path.join(project.root, "out", "main.js");
  return {
    stats,
    code: stats.hasErrors() ? "" : readFileSync(bundle, "utf8"),
    dispose: () => project.dispose(),
  };
}

const APP = {
  "src/App.svelte": `<script>${IMPORT_BUTTON}</script>\n<Button kind="tertiary">Save</Button>`,
  "src/index.js": `import App from "./App.svelte";\nconsole.log(App);`,
};

describe("OptimizeComponentsPlugin", () => {
  test("hands the next loader Carbon rewritten for the app", async () => {
    const { stats, code, dispose } = await build(APP);
    try {
      expect(stats.hasErrors()).toBe(false);
      expect(code).toContain(String.raw`\"bx--btn--tertiary\"`);
      expect(code).not.toContain("<ButtonSkeleton");
    } finally {
      dispose();
    }
  });

  test("hands the count to OptimizeCssPlugin, which prints one header", async () => {
    // A stylesheet with Carbon rules, as a CSS loader would emit.
    const emitCss: webpack.WebpackPluginInstance = {
      apply(compiler) {
        compiler.hooks.thisCompilation.tap("emit-css", (compilation) => {
          compilation.hooks.processAssets.tap(
            {
              name: "emit-css",
              stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
            },
            () => {
              compilation.emitAsset(
                "styles.css",
                new webpack.sources.RawSource(
                  ".bx--btn { color: blue }\n.bx--accordion { color: red }",
                ),
              );
            },
          );
        });
      },
    };
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const { stats, dispose } = await build(APP, [
      new OptimizeComponentsPlugin(),
      new OptimizeCssPlugin(),
      emitCss,
    ]);
    const lines = log.mock.calls.map(([line]) =>
      stripVTControlCharacters(String(line)),
    );
    log.mockRestore();
    try {
      expect(stats.hasErrors()).toBe(false);
      expect(lines).toEqual([expect.stringMatching(REWROTE_AND_PRUNED)]);
    } finally {
      dispose();
    }
  });

  test("fails the build when a module outside `content` renders Carbon", async () => {
    const { stats, dispose } = await build({
      ...APP,
      "src/index.js": `${APP["src/index.js"]}\nimport "../lib/toolbar.js";`,
      "lib/toolbar.js": `${IMPORT_BUTTON}\nconsole.log(Button);`,
    });
    try {
      const errors = stats.toJson({ errors: true }).errors ?? [];
      expect(errors.map((error) => error.message).join("\n")).toMatch(
        MISSED_TOOLBAR,
      );
    } finally {
      dispose();
    }
  });
});
