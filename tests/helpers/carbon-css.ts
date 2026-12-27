import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

/** The installed Carbon's compiled CSS for `theme`. */
export function resolveCarbonCss(theme = "white"): string {
  // A literal specifier, so knip sees the dependency used.
  const pkg = require.resolve("carbon-components-svelte/package.json");
  return readFileSync(join(dirname(pkg), "css", `${theme}.css`), "utf-8");
}
