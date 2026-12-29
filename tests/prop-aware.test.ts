import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OptimizeCssPlugin, optimizeCarbonCss } from "carbon-preprocess-svelte";
import type { Rollup } from "vite";
import { resolveCarbonRoot } from "../src/indexer/resolve-carbon-root";
import { optimizeComponents } from "../src/plugins/optimize-components";
import { optimizeCss } from "../src/plugins/optimize-css";

const carbonRoot = resolveCarbonRoot(process.cwd());
const BUTTON = "Button/Button.svelte";
const IMPORT_BUTTON = `import { Button } from "carbon-components-svelte";`;

function app(script: string, markup: string): string {
  return `<script>\n${script}\n</script>\n\n${markup}\n`;
}

type Hooks = {
  configResolved(config: object): void;
  buildStart(this: object, options?: object): Promise<void>;
  transform(code: string, id: string): void;
  buildEnd(this: object): Promise<void>;
  generateBundle(
    this: object,
    options: unknown,
    bundle: Rollup.OutputBundle,
  ): Promise<void>;
};

/** Runs `generateBundle` on one stylesheet, and returns what it left. */
async function cssBundle(plugin: Hooks, ctx: object, source: string) {
  const bundle = {
    "styles.css": { type: "asset", source },
  } as unknown as Rollup.OutputBundle;
  await plugin.generateBundle.call(ctx, {}, bundle);
  return (bundle["styles.css"] as Rollup.OutputAsset).source;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "prop-aware-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pruning by props", () => {
  const BUTTON_CSS =
    ".bx--btn{a:1}.bx--btn--tertiary{a:2}.bx--btn--danger{a:3}.bx--btn--sm{a:4}.bx--accordion{a:5}";

  test("optimizeCarbonCss prunes variants the `content` files never use", async () => {
    writeFileSync(
      join(dir, "App.svelte"),
      app(IMPORT_BUTTON, `<Button kind="tertiary">Hi</Button>`),
    );
    const options = {
      components: ["Button"],
      content: [join(dir, "*.svelte")],
    };

    const excluded = await optimizeCarbonCss(BUTTON_CSS, {
      ...options,
      exclude: ["Button"],
    });
    expect(excluded.css).toContain(".bx--btn--danger");

    const result = await optimizeCarbonCss(BUTTON_CSS, options);
    expect(result.css).toBe(".bx--btn{a:1}.bx--btn--tertiary{a:2}");
  });

  test("optimizeCarbonCss keeps the tokens its `sources` name, and every one without them", async () => {
    writeFileSync(
      join(dir, "App.svelte"),
      app(IMPORT_BUTTON, `<Button kind="tertiary">Hi</Button>`),
    );
    const css = `:root{--cds-ai-border-start:1;--cds-ai-aura-start:2;--cds-ai-aura-hover-start:3}${BUTTON_CSS}.bx--btn{color:var(--cds-ai-border-start)}`;
    const options = {
      components: ["Button"],
      content: [join(dir, "*.svelte")],
    };

    // Nothing says what the build reads: every token stays.
    const without = await optimizeCarbonCss(css, options);
    expect(without.css).toContain("--cds-ai-aura-hover-start");

    const named = await optimizeCarbonCss(css, {
      ...options,
      sources: ['<p style="color: var(--cds-ai-aura-start)">'],
    });
    expect(named.css).toContain("--cds-ai-border-start:1");
    expect(named.css).toContain("--cds-ai-aura-start:2");
    expect(named.css).not.toContain("--cds-ai-aura-hover-start");
  });

  test("the Vite plugin keeps a component imported in a way it can't read", async () => {
    const appFile = join(dir, "App.svelte");
    const buttonFile = join(carbonRoot, "src", BUTTON);
    // `@carbon` is a bundler alias for `carbon-components-svelte`.
    const code = app(
      `import { Button } from "@carbon";`,
      `<Button kind="tertiary">Hi</Button>`,
    );
    writeFileSync(appFile, code);
    const plugin = optimizeCss({
      silent: true,
    }) as unknown as Hooks;
    const ctx = {
      warn: jest.fn(),
      getModuleIds: () => [appFile, buttonFile][Symbol.iterator](),
      getModuleInfo: (id: string) => ({
        importers: id === buttonFile ? [appFile] : [],
        dynamicImporters: [],
      }),
      resolve: () => Promise.resolve(null),
    };
    await plugin.buildStart.call(ctx);
    plugin.transform(code, appFile);
    plugin.transform("", buttonFile);
    await plugin.buildEnd.call(ctx);

    // Every variant stays, as for an excluded component.
    expect(await cssBundle(plugin, ctx, BUTTON_CSS)).toBe(
      ".bx--btn{a:1}.bx--btn--tertiary{a:2}.bx--btn--danger{a:3}.bx--btn--sm{a:4}",
    );
  });

  test("the Vite plugin keeps the tokens the module graph's markup and modules read", async () => {
    const appFile = join(dir, "App.svelte");
    const htmlFile = join(dir, "index.html");
    const buttonFile = join(carbonRoot, "src", BUTTON);
    const source = app(IMPORT_BUTTON, `<Button kind="tertiary">Hi</Button>`);
    writeFileSync(appFile, source);
    writeFileSync(htmlFile, '<p style="color: var(--cds-ai-aura-start)"></p>');
    const plugin = optimizeCss({ silent: true }) as unknown as Hooks;
    const modules: Record<string, string> = {
      [appFile]: `${source}\nconst style = "--cds-ai-aura-end";`,
      [buttonFile]: "",
      [htmlFile]: "",
    };
    const ctx = {
      warn: jest.fn(),
      getModuleIds: () => Object.keys(modules)[Symbol.iterator](),
      getModuleInfo: (id: string) => ({
        code: modules[id],
        importers: [],
        dynamicImporters: [],
      }),
    };
    await plugin.buildStart.call(ctx);
    plugin.transform(modules[appFile], appFile);
    plugin.transform("", buttonFile);
    const css = await cssBundle(
      plugin,
      ctx,
      `:root{--cds-ai-aura-start:1;--cds-ai-aura-end:2;--cds-ai-aura-hover-start:3}${BUTTON_CSS}`,
    );
    expect(css).toContain("--cds-ai-aura-start:1");
    expect(css).toContain("--cds-ai-aura-end:2");
    expect(css).not.toContain("--cds-ai-aura-hover-start");
  });

  test.each([
    ["by default", {}, ".bx--btn{a:1}.bx--btn--tertiary{a:2}"],
    [
      "keeping every variant of an `exclude`d component",
      { exclude: ["Button"] },
      ".bx--btn{a:1}.bx--btn--tertiary{a:2}.bx--btn--danger{a:3}.bx--btn--sm{a:4}",
    ],
  ] as const)(
    "the Vite plugin reads call sites from each `.svelte` module's source %s",
    async (_, options, expected) => {
      const appFile = join(dir, "App.svelte");
      const buttonFile = join(carbonRoot, "src", BUTTON);
      writeFileSync(
        appFile,
        app(IMPORT_BUTTON, `<Button kind="tertiary">Hi</Button>`),
      );
      const plugin = optimizeCss({
        silent: true,
        ...options,
      }) as unknown as Hooks;
      const ctx = { warn: jest.fn() };
      await plugin.buildStart.call(ctx);
      // The plugin sees compiled JS; the source is read from disk.
      plugin.transform(
        `import { Button } from "carbon-components-svelte";`,
        appFile,
      );
      plugin.transform("", buttonFile);

      expect(await cssBundle(plugin, ctx, BUTTON_CSS)).toBe(expected);
      expect(ctx.warn).not.toHaveBeenCalled();
    },
  );

  test("optimizeCarbonCss without `content` keeps every variant", async () => {
    const result = await optimizeCarbonCss(BUTTON_CSS, {
      components: ["Button"],
    });
    expect(result.css).toBe(
      ".bx--btn{a:1}.bx--btn--tertiary{a:2}.bx--btn--danger{a:3}.bx--btn--sm{a:4}",
    );
  });

  test("`propAware`, removed in 0.14.0, throws", async () => {
    const removed = { propAware: false } as object;
    expect(() => optimizeCss(removed)).toThrow("`propAware` was removed");
    expect(() => new OptimizeCssPlugin(removed)).toThrow(
      "`propAware` was removed",
    );
    await expect(
      optimizeCarbonCss(BUTTON_CSS, { components: ["Button"], ...removed }),
    ).rejects.toThrow("`propAware` was removed");
  });

  test.each([
    [
      "with `optimizeComponents` in the build",
      true,
      ".bx--btn{a:1}.bx--btn--tertiary{a:2}",
    ],
    // Its own collector saw no call site of Button: nothing of it renders.
    ["alone, without the app's module", false, ""],
  ] as const)(
    "the Vite plugin prunes from `optimizeComponents`' analysis %s",
    async (_, both, expected) => {
      const appFile = join(dir, "App.svelte");
      const buttonFile = join(carbonRoot, "src", BUTTON);
      writeFileSync(
        appFile,
        app(IMPORT_BUTTON, `<Button kind="tertiary">Hi</Button>`),
      );
      const config = {
        root: dir,
        command: "build",
        logger: { info: () => {} },
      };
      const ctx = {
        warn: jest.fn(),
        info: jest.fn(),
        resolve: () => Promise.resolve(null),
      };
      if (both) {
        const components = optimizeComponents({
          silent: true,
          content: ["App.svelte"],
        }) as unknown as Hooks;
        components.configResolved(config);
        await components.buildStart.call(ctx);
      }
      const css = optimizeCss({ silent: true }) as unknown as Hooks;
      css.configResolved(config);
      await css.buildStart.call(ctx, { plugins: [] });
      // Only Carbon's module: the call sites come from the shared analysis.
      css.transform("", buttonFile);
      expect(await cssBundle(css, ctx, BUTTON_CSS)).toBe(expected);
      expect(ctx.warn).not.toHaveBeenCalled();
    },
  );
});
