import { stripVTControlCharacters } from "node:util";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Compiler } from "webpack";
import { CarbonSvelte } from "../src/constants";
import { resolveCarbonRoot } from "../src/indexer/resolve-carbon-root";
import {
  contentMatchedNothing,
  NO_CARBON_IMPORTS,
} from "../src/plugins/messages";
import { OptimizeCssPlugin } from "../src/plugins/OptimizeCssPlugin";
import type { OptimizeCssOptions } from "../src/plugins/options";
import { createFakeProject } from "./helpers/fake-project";

/** Carbon's Button, and an app module that renders it. */
const carbonButton = join(
  resolveCarbonRoot(process.cwd()),
  "src/Button/Button.svelte",
);
const appDir = mkdtempSync(join(tmpdir(), "optimize-css-plugin-"));
const buttonApp = join(appDir, "ButtonApp.svelte");
const BUTTON_APP = `<script>
  import { Button } from "carbon-components-svelte";
</script>
<Button>Save</Button>`;
writeFileSync(buttonApp, BUTTON_APP);
afterAll(() => rmSync(appDir, { recursive: true, force: true }));

const KIND_TERTIARY = /kind\s+"tertiary"/;

type ModuleResource =
  string | { resource: string; source?: string; throwOnSource?: boolean };

/** An app module that names a class no rendered component has. */
const ACCORDION_MODULE: ModuleResource = {
  resource: "/app/src/App.js",
  source: 'const c = "bx--accordion";',
};

// Mock webpack compiler and related types
const createMockCompiler = (
  options: {
    assets?: Record<string, unknown>;
    moduleResources?: ModuleResource[];
    mode?: "production" | "development" | "none";
    context?: string;
  } = {},
) => {
  const {
    assets = {},
    moduleResources: resources = [],
    mode = "production",
    context = process.cwd(),
  } = options;

  // With Button in the graph, the app module that renders it is too.
  const moduleResources = resources.some(
    (entry) =>
      (typeof entry === "string" ? entry : entry.resource) === carbonButton,
  )
    ? [...resources, { resource: buttonApp, source: BUTTON_APP }]
    : resources;

  let processAssetsPromise: Promise<void> | null = null;

  const compilation = {
    hooks: {
      finishModules: {
        tap: jest.fn((_, callback) => {
          callback(
            moduleResources.map((entry) => {
              if (typeof entry === "string") return { resource: entry };
              const { resource, source, throwOnSource } = entry;
              if (source === undefined && !throwOnSource) return { resource };
              return {
                resource,
                originalSource: () => {
                  if (throwOnSource) throw new Error("no source available");
                  return { source: () => source as string };
                },
              };
            }),
          );
        }),
      },
      processAssets: {
        tapPromise: jest.fn((_, callback) => {
          processAssetsPromise = callback(assets);
        }),
      },
    },
    updateAsset: jest.fn(),
    warnings: [] as Error[],
  };

  return {
    options: { mode },
    context,
    hooks: {
      thisCompilation: {
        tap: jest.fn((_, callback) => callback(compilation)),
      },
    },
    webpack: {
      Compilation: {
        PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE:
          "PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE",
      },
      sources: {
        RawSource: jest.fn((content) => ({ source: () => content })),
      },
      WebpackError: class extends Error {},
    },
    compilation,
    waitForProcessAssets: () => processAssetsPromise,
  };
};

const asCompiler = (mock: ReturnType<typeof createMockCompiler>): Compiler => {
  return mock as unknown as Compiler;
};

/** Runs a build with one `styles.css`, and Button beside `modules`. */
async function pruneCss(
  options: OptimizeCssOptions,
  source: string | Buffer,
  {
    modules = [],
    context,
  }: { modules?: ModuleResource[]; context?: string } = {},
) {
  const compiler = createMockCompiler({
    assets: { "styles.css": { source: () => source } },
    moduleResources: [carbonButton, ...modules],
    context,
  });
  new OptimizeCssPlugin(options).apply(asCompiler(compiler));
  await compiler.waitForProcessAssets();
  const { updateAsset, warnings } = compiler.compilation;
  return {
    compiler,
    warnings,
    updateAsset,
    css: updateAsset.mock.calls[0]?.[1].source(),
  };
}

describe("OptimizeCssPlugin", () => {
  test("leaves CSS unpruned when Carbon can't be read", async () => {
    const project = createFakeProject();
    project.installBrokenCarbon();

    try {
      const { warnings, updateAsset } = await pruneCss(
        {},
        ".bx--btn{color:red}.bx--accordion{color:blue}",
        { context: project.root },
      );

      expect(updateAsset).not.toHaveBeenCalled();
      expect(warnings).toHaveLength(1);
      expect(warnings[0].message).toContain("Carbon CSS is left unpruned");
    } finally {
      project.dispose();
    }
  });

  test("warns about tokens the CSS reads but no stylesheet declares", async () => {
    const { warnings } = await pruneCss(
      {},
      ":root{--cds-a:1}.bx--btn{color:var(--cds-a)}.app{color:var(--cds-text-01)}",
    );

    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain(
      "  --cds-text-01: a v10 name, now --cds-text-primary",
    );
  });

  test("skips processing in development mode", () => {
    const plugin = new OptimizeCssPlugin();
    const mockCompiler = createMockCompiler({
      assets: { "styles.css": { source: () => ".bx--btn { color: blue; }" } },
      moduleResources: ["node_modules/carbon-components-svelte/Button.svelte"],
      mode: "development",
    });

    plugin.apply(asCompiler(mockCompiler));
    expect(mockCompiler.hooks.thisCompilation.tap).not.toHaveBeenCalled();
  });

  test("warns when no Carbon component was imported", async () => {
    const plugin = new OptimizeCssPlugin();
    const mockCompiler = createMockCompiler({
      assets: { "styles.css": { source: () => ".bx--btn { color: red; }" } },
      moduleResources: [],
    });

    plugin.apply(asCompiler(mockCompiler));
    await mockCompiler.waitForProcessAssets();

    expect(mockCompiler.compilation.warnings).toHaveLength(1);
    const [warning] = mockCompiler.compilation.warnings;
    expect(warning).toBeInstanceOf(mockCompiler.webpack.WebpackError);
    expect(warning.message).toEqual(NO_CARBON_IMPORTS);
    expect(mockCompiler.compilation.updateAsset).not.toHaveBeenCalled();
  });

  test("silent suppresses the no-imports warning", async () => {
    const plugin = new OptimizeCssPlugin({ silent: true });
    const mockCompiler = createMockCompiler({
      assets: { "styles.css": { source: () => ".bx--btn { color: red; }" } },
      moduleResources: [],
    });

    plugin.apply(asCompiler(mockCompiler));
    await mockCompiler.waitForProcessAssets();

    expect(mockCompiler.compilation.warnings).toEqual([]);
  });

  test("does not warn when no asset contains Carbon CSS", async () => {
    // A second compiler in a multi-config setup that never imports Carbon
    // should not warn.
    const plugin = new OptimizeCssPlugin();
    const mockCompiler = createMockCompiler({
      assets: { "styles.css": { source: () => "body { color: red; }" } },
      moduleResources: [],
    });

    plugin.apply(asCompiler(mockCompiler));
    await mockCompiler.waitForProcessAssets();

    expect(mockCompiler.compilation.warnings).toEqual([]);
    expect(mockCompiler.compilation.updateAsset).not.toHaveBeenCalled();
  });

  test("processes CSS files when Carbon Svelte imports are found", async () => {
    const plugin = new OptimizeCssPlugin();
    const mockCompiler = createMockCompiler({
      assets: {
        "styles.css": {
          source: () =>
            ".bx--btn { color: blue; } .bx--accordion { color: red; }",
        },
        // Nothing to prune: the asset and its source map stay as they are.
        "app.css": { source: () => "body { color: red; }" },
      },
      moduleResources: [carbonButton],
    });

    plugin.apply(asCompiler(mockCompiler));
    await mockCompiler.waitForProcessAssets();
    expect(mockCompiler.compilation.warnings).toEqual([]);

    expect(mockCompiler.compilation.updateAsset).toHaveBeenCalledTimes(1);
    const [[id, written]] = mockCompiler.compilation.updateAsset.mock.calls;
    expect(id).toBe("styles.css");
    expect(written.source()).toBe(".bx--btn { color: blue; }");
  });

  test("removes Carbon tokens nothing in the build reads", async () => {
    const plugin = new OptimizeCssPlugin({ silent: true });
    const mockCompiler = createMockCompiler({
      assets: {
        "styles.css": {
          source: () =>
            ":root{--cds-ai-aura-start:1;--cds-ai-aura-end:2;--cds-ai-aura-hover-start:3}.bx--btn{color:var(--cds-ai-aura-start)}",
        },
        "main.js": { source: () => 'const token = "--cds-ai-aura-end";' },
      },
      moduleResources: [carbonButton],
    });

    plugin.apply(asCompiler(mockCompiler));
    await mockCompiler.waitForProcessAssets();

    const [[id, written]] = mockCompiler.compilation.updateAsset.mock.calls;
    expect(id).toBe("styles.css");
    expect(written.source()).toBe(
      ":root{--cds-ai-aura-start:1;--cds-ai-aura-end:2}.bx--btn{color:var(--cds-ai-aura-start)}",
    );
  });

  test("reads call sites from each .svelte module's source", async () => {
    const consoleSpy = jest.spyOn(console, "log").mockImplementation();
    const dir = mkdtempSync(join(tmpdir(), "cps-webpack-prop-aware-"));
    try {
      const app = join(dir, "App.svelte");
      writeFileSync(
        app,
        '<script>\n  import { Button } from "carbon-components-svelte";\n</script>\n<Button kind="tertiary">Save</Button>\n',
      );
      const plugin = new OptimizeCssPlugin({
        silent: true,
        report: true,
      });
      const mockCompiler = createMockCompiler({
        assets: {
          "styles.css": {
            source: () =>
              ".bx--btn{a:1}.bx--btn--tertiary{a:2}.bx--btn--danger{a:3}",
          },
        },
        moduleResources: [
          // The loader's output; the plugin reads the source from disk.
          {
            resource: app,
            source:
              'import Button from "carbon-components-svelte/src/Button/Button.svelte";',
          },
          `node_modules/${CarbonSvelte.Components}/src/Button/Button.svelte`,
        ],
      });

      plugin.apply(asCompiler(mockCompiler));
      await mockCompiler.waitForProcessAssets();

      expect(mockCompiler.compilation.warnings).toEqual([]);
      const [, updated] = mockCompiler.compilation.updateAsset.mock.calls[0];
      expect(updated.source()).toBe(".bx--btn{a:1}.bx--btn--tertiary{a:2}");
      const printed = consoleSpy.mock.calls.flat().join("\n");
      expect(printed).toContain("Props the app passes:");
      expect(printed).toMatch(KIND_TERTIARY);
      expect(printed).toContain("Classes pruned by props: 1");
    } finally {
      consoleSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("handles Buffer input correctly", async () => {
    const { css, warnings } = await pruneCss(
      {},
      Buffer.from(".bx--btn { color: blue; } .bx--accordion { color: red; }"),
    );

    expect(warnings).toEqual([]);
    expect(css).toBe(".bx--btn { color: blue; }");
  });

  test("logs the size summary", async () => {
    const consoleSpy = jest.spyOn(console, "log").mockImplementation();
    const { warnings } = await pruneCss(
      {},
      `* { box-sizing: border-box }
.bx--btn { color: blue }
.bx--accordion { background: yellow }`,
    );

    expect(warnings).toEqual([]);
    expect(
      stripVTControlCharacters(String(consoleSpy.mock.calls[0][0])),
    ).toContain("carbon-preprocess-svelte: pruned Carbon CSS\n  styles.css");
    consoleSpy.mockRestore();
  });

  test("says there was nothing to prune when nothing is removed", async () => {
    const consoleSpy = jest.spyOn(console, "log").mockImplementation();
    // Button is imported and .bx--btn is the only Carbon class, so nothing is
    // pruned even though Carbon imports exist (e.g. a secondary stylesheet).
    const { warnings } = await pruneCss(
      {},
      `* { box-sizing: border-box }
.bx--btn { color: blue }`,
    );

    expect(warnings).toEqual([]);
    expect(
      consoleSpy.mock.calls.map(([line]) =>
        stripVTControlCharacters(String(line)),
      ),
    ).toEqual(["carbon-preprocess-svelte: nothing to prune in 1 stylesheet"]);
    consoleSpy.mockRestore();
  });

  test("prunes legacy single-hyphen Carbon selectors by default", async () => {
    const { css, warnings } = await pruneCss(
      { silent: true },
      `.bx--btn { color: blue }
.bx-slider-text-input { appearance: textfield }`,
    );

    expect(warnings).toEqual([]);
    expect(css).toEqual(".bx--btn { color: blue }");
  });

  test("keeps literal bx-- classes found in app modules", async () => {
    const { css, warnings } = await pruneCss(
      { silent: true },
      `.bx--btn { color: blue }
.bx--accordion { background: yellow }
.bx--data-table { background: red }`,
      { modules: [ACCORDION_MODULE] },
    );

    expect(warnings).toEqual([]);
    expect(css).toEqual(
      `.bx--btn { color: blue }
.bx--accordion { background: yellow }`,
    );
  });

  test("content globs resolve from compiler.context", async () => {
    const dir = mkdtempSync(join(tmpdir(), "optimize-css-plugin-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(
        join(dir, "src", "App.svelte"),
        '<div class="bx--accordion"></div>',
      );

      const { css, warnings } = await pruneCss(
        { content: ["src/**/*.svelte"] },
        `.bx--btn { color: blue }
.bx--accordion { background: yellow }
.bx--data-table { background: red }`,
        { context: dir },
      );

      expect(warnings).toEqual([]);
      expect(css).toEqual(
        `.bx--btn { color: blue }
.bx--accordion { background: yellow }`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scanModules: false ignores app modules", async () => {
    const { css, warnings } = await pruneCss(
      { silent: true, scanModules: false },
      `.bx--btn { color: blue }
.bx--accordion { background: yellow }`,
      { modules: [ACCORDION_MODULE] },
    );

    expect(warnings).toEqual([]);
    expect(css).toEqual(".bx--btn { color: blue }");
  });

  test("does not scan CSS modules, virtual modules, or Carbon's own sources", async () => {
    const { css, warnings } = await pruneCss(
      { silent: true },
      `.bx--btn { color: blue }
.bx--accordion { background: yellow }`,
      {
        modules: [
          { resource: "/app/styles.css", source: "bx--accordion" },
          { resource: "\0virtual:thing", source: "bx--accordion" },
          {
            resource: `node_modules/${CarbonSvelte.Components}/src/utils/x.js`,
            source: "bx--accordion",
          },
        ],
      },
    );

    expect(warnings).toEqual([]);
    expect(css).toEqual(".bx--btn { color: blue }");
  });

  test("ignores a module whose originalSource() throws", async () => {
    const { css, warnings } = await pruneCss(
      { silent: true },
      ".bx--btn { color: blue }\n.bx--accordion { color: red }",
      { modules: [{ resource: "/app/src/Broken.js", throwOnSource: true }] },
    );

    expect(warnings).toEqual([]);
    expect(css).toEqual(".bx--btn { color: blue }");
  });

  test("dryRun does not call updateAsset", async () => {
    const { updateAsset, warnings } = await pruneCss(
      { dryRun: true, silent: true },
      ".bx--btn { color: blue }\n.bx--accordion { background: yellow }",
    );

    expect(warnings).toEqual([]);
    expect(updateAsset).not.toHaveBeenCalled();
  });

  test("report prints detected components and assets", async () => {
    const consoleSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    await pruneCss(
      { report: true, silent: true },
      `.bx--btn { color: blue }
.bx--accordion { background: yellow }
.bx--data-table { background: red }`,
      { modules: [ACCORDION_MODULE] },
    );

    const lines = consoleSpy.mock.calls.map((call) => call.join(" "));

    expect(
      lines.some(
        (line) =>
          line.includes("Components that can render") &&
          line.includes("Button"),
      ),
    ).toEqual(true);
    expect(lines.some((line) => line.includes("module scan 1 tokens"))).toEqual(
      true,
    );
    expect(
      lines.some(
        (line) => line.includes("styles.css") && line.includes("rules removed"),
      ),
    ).toEqual(true);
    expect(lines.some((line) => line.includes(" → "))).toEqual(false);

    consoleSpy.mockRestore();
  });

  test("warns when content globs match nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "optimize-css-plugin-"));
    try {
      const { compiler, css, warnings } = await pruneCss(
        { content: ["nope/**/*.svelte"] },
        `.bx--btn { color: blue }
.bx--accordion { background: yellow }`,
        { context: dir },
      );

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toBeInstanceOf(compiler.webpack.WebpackError);
      expect(warnings[0].message).toEqual(
        contentMatchedNothing(["nope/**/*.svelte"], dir),
      );
      expect(css).toEqual(".bx--btn { color: blue }");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("silent suppresses the content-globs-matched-nothing warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "optimize-css-plugin-"));
    try {
      const { warnings } = await pruneCss(
        { silent: true, content: ["nope/**/*.svelte"] },
        ".bx--btn { color: blue }",
        { context: dir },
      );

      expect(warnings).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
