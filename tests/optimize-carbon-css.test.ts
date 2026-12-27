import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCarbonCssPruner,
  optimizeCarbonCss,
} from "carbon-preprocess-svelte";
import { createFakeProject } from "./helpers/fake-project";
import { resolvePackageRoot } from "./helpers/resolve-package-root";

const BX_TAG = /^\.bx--tag/;

describe("optimizeCarbonCss: Carbon can't be read", () => {
  test.each([
    ["by default", {}],
    ["with `exclude`", { exclude: ["Button"] }],
  ] as const)("warns and returns the CSS unpruned %s", async (_, options) => {
    const project = createFakeProject();
    project.installBrokenCarbon();
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const css = ".bx--btn{color:red}.bx--accordion{color:blue}";

    try {
      const result = await optimizeCarbonCss(css, {
        components: ["Button"],
        cwd: project.root,
        ...options,
      });

      expect(result).toEqual({ css, removed: 0 });
      expect(warn.mock.calls[0][0]).toContain("Carbon CSS is left unpruned");
    } finally {
      warn.mockRestore();
      project.dispose();
    }
  });
});

describe("optimizeCarbonCss", () => {
  test("keeps classes of named components", async () => {
    const result = await optimizeCarbonCss(
      ".bx--btn{color:red}.bx--accordion{color:blue}",
      { components: ["Button"] },
    );
    expect(result.css).toEqual(".bx--btn{color:red}");
    expect(result.removed).toBeGreaterThan(0);
  });

  test("accepts component paths", async () => {
    const result = await optimizeCarbonCss(
      ".bx--btn{color:red}.bx--accordion{color:blue}",
      {
        components: [
          "/n/node_modules/carbon-components-svelte/src/Button/Button.svelte",
        ],
      },
    );
    expect(result.css).toEqual(".bx--btn{color:red}");
    expect(result.removed).toBeGreaterThan(0);
  });

  test("counts a selector removed from a rule that stays", async () => {
    // Bundlers and the CLI write a file only when something was removed.
    expect(
      await optimizeCarbonCss(".bx--tag,.mine{color:red}", {
        components: ["Button"],
      }),
    ).toEqual({ css: ".mine{color:red}", removed: 1 });
  });

  test("`fontDisplay` sets IBM Plex's", async () => {
    const css =
      "@font-face{font-display:auto;font-family:IBM Plex Mono}.bx--btn{color:red}";
    const result = await optimizeCarbonCss(css, {
      components: ["Button"],
      fontDisplay: "swap",
    });
    expect(result.css).toContain("font-display:swap");
  });

  test("returns the input unchanged for an empty component list", async () => {
    const css = ".bx--btn{color:red}";

    const fromString = await optimizeCarbonCss(css, { components: [] });
    expect(fromString).toEqual({ css, removed: 0 });

    const fromBytes = await optimizeCarbonCss(new TextEncoder().encode(css), {
      components: [],
    });
    expect(fromBytes).toEqual({ css, removed: 0 });
  });

  test("`sources` keeps literal tokens", async () => {
    const result = await optimizeCarbonCss(
      ".bx--btn{color:red}.bx--accordion{color:blue}",
      {
        components: ["Button"],
        sources: ['const c = "bx--accordion";'],
      },
    );
    expect(result.css).toEqual(".bx--btn{color:red}.bx--accordion{color:blue}");
    expect(result.removed).toBe(0);
  });

  test("`sources` lets it remove Carbon tokens nothing reads", async () => {
    const css =
      ":root{--cds-ai-aura-start:1;--cds-ai-aura-end:2}.bx--btn{color:var(--cds-ai-aura-start)}";
    expect((await optimizeCarbonCss(css, { components: ["Button"] })).css).toBe(
      css,
    );
    const pruned = await optimizeCarbonCss(css, {
      components: ["Button"],
      sources: [""],
    });
    expect(pruned.css).toBe(
      ":root{--cds-ai-aura-start:1}.bx--btn{color:var(--cds-ai-aura-start)}",
    );
  });

  test("`sources` lets it warn about tokens nothing declares", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const css =
        ":root{--cds-layer-01:#fff}.bx--btn{background:var(--cds-layer-01);color:var(--cds-text-01)}";
      await optimizeCarbonCss(css, { components: ["Button"] });
      expect(warn).not.toHaveBeenCalled();

      await optimizeCarbonCss(css, { components: ["Button"], sources: [""] });
      expect(warn.mock.calls[0]?.[0]).toContain(
        "  --cds-text-01: a v10 name, now --cds-text-primary",
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("`content` resolves from `cwd`", async () => {
    const dir = mkdtempSync(join(tmpdir(), "optimize-carbon-css-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(
        join(dir, "src", "App.svelte"),
        '<div class="bx--accordion"></div>',
      );

      const result = await optimizeCarbonCss(
        ".bx--btn{color:red}.bx--accordion{color:blue}",
        {
          components: ["Button"],
          content: ["src/*.svelte"],
          cwd: dir,
        },
      );
      expect(result.css).toEqual(
        ".bx--btn{color:red}.bx--accordion{color:blue}",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("`safelist` and `preserveAllIBMFonts` pass through", async () => {
    const grid = ".bx--grid{display:grid}";
    const safelisted = await optimizeCarbonCss(grid, {
      components: ["Button"],
      safelist: [".bx--grid"],
    });
    expect(safelisted.css).toEqual(grid);

    const fontRules = `@font-face {
  font-family: IBM Plex Sans;
  font-style: italic;
  font-weight: 400;
}`;
    const withFonts = await optimizeCarbonCss(fontRules, {
      components: ["Button"],
      preserveAllIBMFonts: true,
    });
    expect(withFonts.css).toEqual(fontRules);
  });
});

describe("createCarbonCssPruner", () => {
  test("prunes each page as `optimizeCarbonCss` does", async () => {
    const css = readFileSync(
      join(resolvePackageRoot("carbon-components-svelte"), "css/white.css"),
      "utf8",
    );
    const options = {
      preserveAllIBMFonts: true,
      sources: ['el.className = "bx--btn--ghost";'],
    };
    const pages = [
      { components: ["Button", "Modal"], safelist: ["bx--grid"] },
      { components: ["Accordion", "Tag"], safelist: [BX_TAG] },
      { components: ["Button"] },
      { components: ["Button", "Modal"], safelist: [".bx--col"] },
      { components: [] },
    ];
    const pruner = await createCarbonCssPruner(css, options);
    const pruned = [];
    for (const page of pages) {
      // eslint-disable-next-line no-await-in-loop -- one page after another, as a docs build prunes them
      pruned.push(await pruner.prune(page));
    }
    const expected = await Promise.all(
      pages.map((page) => optimizeCarbonCss(css, { ...options, ...page })),
    );
    expect(pruned).toEqual(expected);
  });

  test("reads Carbon once: a later `prune` doesn't see it change", async () => {
    const project = createFakeProject();
    project.installTinyCarbon();
    const css = ".bx--btn{color:red}.bx--tag{color:blue}";
    try {
      const pruner = await createCarbonCssPruner(css, { cwd: project.root });
      const first = await pruner.prune({ components: ["Button"] });
      expect(first.css).toBe(".bx--btn{color:red}");

      // Button now renders `bx--tag` too: reading it again would keep it.
      const button = join(
        project.root,
        "node_modules/carbon-components-svelte/src/Button/Button.svelte",
      );
      writeFileSync(button, '<div class="bx--btn bx--tag"><slot /></div>\n');
      const later = new Date(Date.now() + 60_000);
      utimesSync(button, later, later);

      expect(await pruner.prune({ components: ["Button"] })).toEqual(first);
      const fresh = await optimizeCarbonCss(css, {
        components: ["Button"],
        cwd: project.root,
      });
      expect(fresh.css).toBe(css);
    } finally {
      project.dispose();
    }
  });
});
