/**
 * Builds a golden app (`golden/<name>`) with Vite and this package's own
 * plugins, one variant at a time, for `eval-interactions.ts`, the golden
 * sizes and the Bun parity tests:
 *
 * - `baseline`: no optimization.
 * - `css`: `optimizeCss()`.
 * - `full`: that plus `optimizeComponents()`.
 *
 * Svelte is compiled by a minimal plugin rather than
 * `@sveltejs/vite-plugin-svelte`, with this repo's Svelte 5 and, like the
 * examples, `optimizeImports` (barrel imports to direct paths): component
 * styles are injected, which is all an interaction check needs.
 */
import path from "node:path";
import { compile, compileModule, preprocess } from "svelte/compiler";
import { build, defaultClientConditions, type Plugin } from "vite";
import { optimizeComponents, optimizeCss, optimizeImports } from "../src";

export const GOLDEN_VARIANTS = ["baseline", "css", "full"];

const SVELTE_FILE = /\.svelte$/;
const SVELTE_MODULE = /\.svelte\.[jt]s$/;
const NODE_MODULES = /[\\/]node_modules[\\/]/;

type Compiled = ReturnType<typeof compile>["js"];

const compiled = new Map<string, Promise<Compiled>>();

/**
 * A `.svelte` file's client JS, its styles injected. Kept by source: the
 * golden apps' builds share most of Carbon's components, and compiling
 * them again took most of each build.
 */
export function compileSvelte(code: string, file: string): Promise<Compiled> {
  const key = `${file}\0${code}`;
  let result = compiled.get(key);
  if (!result) {
    result = compileFile(code, file);
    compiled.set(key, result);
  }
  return result;
}

async function compileFile(code: string, file: string): Promise<Compiled> {
  // Carbon's own components need no rewriting.
  const source = NODE_MODULES.test(file)
    ? code
    : (await preprocess(code, [optimizeImports()], { filename: file })).code;
  return compile(source, {
    filename: file,
    generate: "client",
    css: "injected",
  }).js;
}

/** Compiles `.svelte` files for Vite, with their styles injected. */
export function goldenSvelte(): Plugin {
  return {
    name: "golden:svelte",
    async transform(code, id) {
      const file = id.split("?")[0];
      if (SVELTE_FILE.test(file)) {
        const js = await compileSvelte(code, file);
        return { code: js.code, map: js.map };
      }
      // Vite has already stripped the TypeScript of `cart.svelte.ts`.
      if (SVELTE_MODULE.test(file)) {
        const { js } = compileModule(code, {
          filename: file,
          generate: "client",
        });
        return { code: js.code, map: js.map };
      }
      return undefined;
    },
  };
}

/** Builds `golden/<name>` as `variant` into `outDir`. */
export async function buildGolden(
  appDir: string,
  variant: string,
  outDir: string,
): Promise<void> {
  const plugins: Plugin[] = [];
  if (variant === "full") plugins.push(optimizeComponents({ silent: true }));
  plugins.push(goldenSvelte());
  if (variant !== "baseline") {
    plugins.push(optimizeCss());
  }
  await build({
    root: appDir,
    configFile: false,
    logLevel: "silent",
    mode: "production",
    resolve: {
      conditions: ["svelte", ...defaultClientConditions],
      dedupe: ["svelte"],
    },
    plugins,
    build: { outDir: path.resolve(outDir), emptyOutDir: true },
  });
}
