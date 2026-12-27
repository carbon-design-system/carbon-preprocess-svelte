import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectCarbonTokens,
  scanContent,
} from "carbon-preprocess-svelte/plugins/scan-content";

describe("collectCarbonTokens", () => {
  test("adds nothing when the source has no bx-- token", () => {
    const classes = new Set<string>();
    collectCarbonTokens("const x = 1;", classes);
    expect(classes.size).toBe(0);
  });

  test("adds every literal bx-- token as a class selector", () => {
    const classes = new Set<string>();
    collectCarbonTokens('class="bx--grid bx--row"', classes);
    expect([...classes].sort()).toEqual([".bx--grid", ".bx--row"]);
  });

  test("keeps the trailing hyphen for a template literal prefix", () => {
    const classes = new Set<string>();
    collectCarbonTokens("`bx--btn--" + "$" + "{kind}`", classes);
    expect([...classes]).toEqual([".bx--btn--"]);
  });
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "scan-content-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("scanContent().classes", () => {
  test("returns an empty array when no content is provided", () => {
    expect(scanContent().classes).toEqual([]);
    expect(scanContent([]).classes).toEqual([]);
  });

  test("extracts literal bx-- tokens from matched files", () => {
    writeFileSync(
      join(dir, "App.svelte"),
      `<div class="bx--grid">\n  <button class={\`bx--btn--\${kind}\`} />\n</div>`,
    );
    writeFileSync(join(dir, "ignore.txt"), "no carbon here");

    const classes = scanContent([join(dir, "*.svelte")]).classes.sort();
    expect(classes).toEqual([".bx--btn--", ".bx--grid"]);
  });

  test("resolves relative globs from `cwd`", () => {
    mkdirSync(join(dir, "src"));
    writeFileSync(
      join(dir, "src", "App.svelte"),
      '<div class="bx--grid"></div>',
    );

    expect(scanContent(["src/*.svelte"], dir).classes).toEqual([".bx--grid"]);
    expect(scanContent(["src/*.svelte"]).classes).toEqual([]);
  });
});

describe("scanContent", () => {
  test("reports matchedFiles on a hit", () => {
    writeFileSync(join(dir, "App.svelte"), '<div class="bx--grid"></div>');
    writeFileSync(join(dir, "Other.svelte"), '<div class="bx--row"></div>');

    const scan = scanContent([join(dir, "*.svelte")]);
    expect(scan.matchedFiles).toBe(2);
    expect(scan.classes.sort()).toEqual([".bx--grid", ".bx--row"]);
    expect(scan.error).toBeUndefined();
  });

  test("collects literal Carbon token names", () => {
    writeFileSync(join(dir, "theme.css"), ".x{color:var(--cds-layer)}");
    expect(scanContent([join(dir, "*.css")]).tokens).toEqual(["--cds-layer"]);
  });

  test("reports matchedFiles: 0 on a miss", () => {
    const scan = scanContent([join(dir, "*.svelte")]);
    expect(scan.matchedFiles).toBe(0);
    expect(scan.classes).toEqual([]);
    expect(scan.error).toBeUndefined();
  });

  test("populates error when a glob pattern is invalid", () => {
    // `globSync` requires every pattern to be a string and throws a
    // TypeError otherwise; there's no string glob syntax that Bun's
    // globSync rejects, so this exercises the error branch via a
    // type-violating element instead.
    const invalidContent = [null] as unknown as string[];

    const scan = scanContent(invalidContent);
    expect(scan.classes).toEqual([]);
    expect(scan.matchedFiles).toBe(0);
    expect(scan.error).toBeDefined();
  });
});
