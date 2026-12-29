// @depends-on scripts/build.ts
// Packs dist/, installs the tarball into a scratch project next to Vite and
// Svelte, and checks it the way a consumer would: every export loading in
// Node, the CLI running, and the types resolving through `exports` with
// nothing but what a Svelte project has installed.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

const DECLARED_EXPORT =
  /^export (?:declare )?(?:type|class|function|const|interface) (\w+)/gm;
const NODE_RANGE = /^>=(\d+)$/;

const root = resolve(import.meta.dir, "..");
const dir = await mkdtemp(join(tmpdir(), "carbon-preprocess-svelte-package-"));

try {
  await $`bun run build`.cwd(root).quiet();

  const manifest = JSON.parse(
    await readFile(join(root, "dist/package.json"), "utf8"),
  ) as { engines: { node: string }; [field: string]: unknown };
  for (const field of ["dependencies", "peerDependencies"]) {
    if (manifest[field]) throw new Error(`dist/package.json has ${field}`);
  }

  const packed = await $`npm pack --pack-destination ${dir} --silent`
    .cwd(join(root, "dist"))
    .text();
  const tarball = join(dir, packed.trim());

  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  // No bundler yet: a webpack project has none of Vite, Rollup or Rolldown.
  await $`npm install ${tarball} svelte @types/node --no-audit --no-fund --silent`.cwd(
    dir,
  );

  await writeFile(
    join(dir, "smoke.js"),
    `import assert from "node:assert/strict";
import * as cps from "carbon-preprocess-svelte";

assert.deepEqual(Object.keys(cps).sort(), ["OptimizeComponentsPlugin", "OptimizeCssPlugin", "createCarbonCssPruner", "createCarbonOptimizer", "optimizeCarbonBun", "optimizeCarbonCss", "optimizeComponents", "optimizeCss", "optimizeImports"]);
import.meta.resolve("carbon-preprocess-svelte/package.json");
assert.equal(typeof cps.optimizeImports().script, "function");
assert.equal(cps.optimizeCss().name, "vite:carbon:optimize-css");
assert.equal(cps.optimizeComponents().apply, "build");
assert.equal(typeof cps.createCarbonOptimizer().finish, "function");
assert.equal(typeof cps.optimizeCarbonBun().setup, "function");
const taps = [];
new cps.OptimizeCssPlugin().apply({
  options: { mode: "production" },
  webpack: { Compilation: {}, sources: {} },
  hooks: { thisCompilation: { tap: (name) => taps.push(name) } },
});
assert.deepEqual(taps, ["OptimizeCssPlugin"]);
`,
  );
  await $`node smoke.js`.cwd(dir);
  // The oldest Node.js `engines` claims, since an API newer than it fails
  // the whole package on load.
  const oldest = NODE_RANGE.exec(manifest.engines.node)?.[1];
  if (!oldest) throw new Error(`can't read engines ${manifest.engines.node}`);
  await $`npx --yes node@${oldest}.0.0 smoke.js`.cwd(dir).quiet();
  await $`node ${join(dir, "node_modules/carbon-preprocess-svelte/cli.js")} --help`.quiet();

  const IMPORTS = `import {
  type CarbonBunOptions,
  type CarbonBunPlugin,
  type CarbonCssPruner,
  type CarbonOptimizer,
  type CarbonOptimizerOptions,
  createCarbonCssPruner,
  createCarbonOptimizer,
  optimizeCarbonBun,
  OptimizeComponentsPlugin,
  type OptimizeComponentsOptions,
  OptimizeCssPlugin,
  type OptimizeCssOptions,
  optimizeCarbonCss,
  optimizeComponents,
  optimizeCss,
  optimizeImports,
  type SafelistEntry,
} from "carbon-preprocess-svelte";
import type { PreprocessorGroup } from "svelte/compiler";
`;
  const OPTIONS = `const safelist: SafelistEntry[] = ["bx--grid", /^\\.bx--col/];
const css: OptimizeCssOptions = {
  safelist,
  content: ["src/**/*.svelte"],
  exclude: ["Modal"],
  assume: { Button: { kind: ["ghost"] } },
};
const components: OptimizeComponentsOptions = { unwrap: false, report: true, hydration: false };
const preprocess: PreprocessorGroup[] = [optimizeImports()];
const webpack = [new OptimizeCssPlugin(css), new OptimizeComponentsPlugin(components)];
const report = await optimizeCarbonCss("", { components: ["Button"] });
const cssPruner: CarbonCssPruner = await createCarbonCssPruner("", { preserveAllIBMFonts: true });
const page = await cssPruner.prune({ components: ["Button"], safelist });
const both: CarbonOptimizerOptions = { root: ".", optimizeComponents: components, optimizeCss: css };
const optimizer: CarbonOptimizer = createCarbonOptimizer(both);
await optimizer.prepare();
const rewritten: string | undefined = optimizer.load("/src/App.svelte")?.code;
const pruned: Record<string, string> = await optimizer.finish({
  modules: [{ id: "/src/App.svelte", code: "", imports: [{ id: "/x.svelte", specifier: "./x.svelte" }] }],
  css: { "style.css": "" },
  output: { "index.js": "" },
});
const bunOptions: CarbonBunOptions = { optimizeCss: false };
const bun: CarbonBunPlugin = optimizeCarbonBun(bunOptions);
const renamed: Record<string, string> = await bun.pruneBuild({ outputs: [], metafile: { inputs: {}, outputs: {} } });
`;
  // A public type is a decision, not a side effect: one the consumer
  // doesn't import is either untested or exported by accident.
  const types = await readFile(join(root, "dist/index.d.ts"), "utf8");
  for (const [, name] of types.matchAll(DECLARED_EXPORT)) {
    if (!IMPORTS.includes(` ${name},\n`)) {
      throw new Error(`index.d.ts exports ${name}, which no consumer checks`);
    }
  }
  const tsconfig = (file: string) =>
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        module: "nodenext",
        moduleResolution: "nodenext",
        target: "es2022",
        lib: ["esnext", "dom"],
        skipLibCheck: false,
        types: ["node"],
      },
      files: [file],
    });
  const tsc = join(root, "node_modules/.bin/tsc");

  await writeFile(join(dir, "webpack.ts"), `${IMPORTS}\n${OPTIONS}`);
  await writeFile(join(dir, "tsconfig.webpack.json"), tsconfig("webpack.ts"));
  await $`${tsc} -p tsconfig.webpack.json`.cwd(dir);

  await $`npm install vite --no-audit --no-fund --silent`.cwd(dir);
  await writeFile(
    join(dir, "vite.ts"),
    `${IMPORTS}import type { Plugin } from "vite";\n\n${OPTIONS}const plugins: Plugin[] = [optimizeCss(css), optimizeComponents(components)];\n`,
  );
  await writeFile(join(dir, "tsconfig.json"), tsconfig("vite.ts"));
  // The types name no Svelte's, so each major's own must accept them.
  // Svelte 3's own types don't check with `skipLibCheck: false`.
  for (const svelte of ["5", "4"]) {
    await $`npm install svelte@${svelte} --no-audit --no-fund --silent`.cwd(
      dir,
    );
    await $`${tsc} -p tsconfig.json`.cwd(dir);
  }

  console.log(
    "✓ Every export loads in Node, the CLI runs, and the types check for webpack and Vite consumers on Svelte 4 and 5",
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
