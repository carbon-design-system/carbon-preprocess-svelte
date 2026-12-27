import { CarbonSvelte } from "../src/constants";
import {
  isCarbonSvelteImport,
  isCssFile,
  isScannableModule,
} from "../src/utils";

describe("isCssFile", () => {
  test("returns true for .css files", () => {
    expect(isCssFile("styles.css")).toBe(true);
    expect(isCssFile("path/to/styles.css")).toBe(true);
    expect(isCssFile("./styles.css")).toBe(true);
  });

  test("returns false for non-css files", () => {
    expect(isCssFile("styles.scss")).toBe(false);
    expect(isCssFile("styles.less")).toBe(false);
    expect(isCssFile("styles")).toBe(false);
    expect(isCssFile("styles.css.js")).toBe(false);
  });
});

describe("isCarbonSvelteImport", () => {
  test("returns true for Carbon Svelte component imports", () => {
    expect(
      isCarbonSvelteImport(
        `node_modules/${CarbonSvelte.Components}/Button.svelte`,
      ),
    ).toBe(true);
    expect(
      isCarbonSvelteImport(`${CarbonSvelte.Components}/Button.svelte`),
    ).toBe(true);
  });

  test("accepts backslash paths, as webpack reports on Windows", () => {
    expect(
      isCarbonSvelteImport(
        `C:\\app\\node_modules\\${CarbonSvelte.Components}\\src\\Button\\Button.svelte`,
      ),
    ).toBe(true);
  });

  test("returns false for non-Carbon Svelte imports", () => {
    expect(isCarbonSvelteImport("Button.svelte")).toBe(false);
    expect(isCarbonSvelteImport(`${CarbonSvelte.Icons}/Button.svelte`)).toBe(
      false,
    );
    expect(isCarbonSvelteImport(`${CarbonSvelte.Components}/Button.js`)).toBe(
      false,
    );
    expect(isCarbonSvelteImport("other-lib/Button.svelte")).toBe(false);
  });

  test("returns false when the package name is only a substring of a path segment", () => {
    expect(
      isCarbonSvelteImport(`my-${CarbonSvelte.Components}-fork/Button.svelte`),
    ).toBe(false);
    expect(
      isCarbonSvelteImport(
        `apps/${CarbonSvelte.Components}-clone/Button.svelte`,
      ),
    ).toBe(false);
  });
});

describe("isScannableModule", () => {
  test("returns false for virtual modules", () => {
    expect(isScannableModule("\0virtual:x")).toBe(false);
  });

  test("returns false for Svelte style sub-modules", () => {
    expect(
      isScannableModule("/app/App.svelte?svelte&type=style&lang.css"),
    ).toBe(false);
    expect(isScannableModule("/app/App.svelte?svelte&type=style")).toBe(false);
  });

  test("returns true when 'type=style' appears outside the query string", () => {
    expect(isScannableModule("/app/src/sometype=style-guide.js")).toBe(true);
  });

  test("returns false for stylesheets of any flavor", () => {
    expect(isScannableModule("/app/styles.css")).toBe(false);
    expect(isScannableModule("/app/styles.css?inline")).toBe(false);
    // A preprocessor entry reaches `transform` as compiled CSS with
    // `@import`s inlined, so scanning it would allowlist the whole theme.
    expect(isScannableModule("/app/src/app.scss")).toBe(false);
    expect(isScannableModule("/app/src/app.less")).toBe(false);
    expect(isScannableModule("/app/src/app.styl")).toBe(false);
    expect(isScannableModule("/app/src/app.pcss")).toBe(false);
  });

  test("returns false for carbon-components-svelte sources", () => {
    expect(
      isScannableModule(
        `/n/node_modules/${CarbonSvelte.Components}/src/Button/Button.js`,
      ),
    ).toBe(false);
  });

  test("returns true for app sources", () => {
    expect(isScannableModule("/app/src/App.svelte")).toBe(true);
  });

  test("returns true for other node_modules packages", () => {
    expect(isScannableModule("/n/node_modules/some-lib/dist/index.js")).toBe(
      true,
    );
  });

  test("returns true when the package name is only a substring of a path segment", () => {
    expect(
      isScannableModule(
        `/n/node_modules/my-${CarbonSvelte.Components}-fork/Button.js`,
      ),
    ).toBe(true);
    expect(
      isScannableModule(
        `/repo/apps/${CarbonSvelte.Components}-clone/src/App.svelte`,
      ),
    ).toBe(true);
  });
});
