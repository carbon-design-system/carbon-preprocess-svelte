// @depends-on src/** package.json tsconfig.json
import { watch } from "node:fs";
import { chmod, cp, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { $, build } from "bun";
import { bundleDts } from "./bundle-dts";

const SVELTE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*)["']svelte["'/]/;
const STATIC_IMPORT = /\b(?:from|import)\s*["']\.\/([^"']+)["']/g;
const SHEBANG = "#!/usr/bin/env node\n";
const JS_FILE = /\.js$/;
const STRIP_PKG_FIELDS = new Set(["devDependencies", "scripts", "files"]);
const DIST_PREFIX = /^\.\/dist\//;

const isWatchMode =
  process.argv.includes("-w") || process.argv.includes("--watch");
const root = resolve(import.meta.dir, "..");
process.chdir(root);
const outDir = resolve(root, "dist");

await $`rm -rf ${outDir}; mkdir ${outDir}`;

// Copy assets over first, before any generated file lands in `dist/`, so a
// build failure never leaves a half-written manifest sitting next to missing
// assets. `package.json` gets slimmed in place afterward.
await Promise.all(
  ["README.md", "LICENSE", "package.json"].map((asset) =>
    cp(resolve(root, asset), resolve(outDir, asset)),
  ),
);

async function emitTypeDeclarations() {
  try {
    await bundleDts({
      root,
      source: resolve(root, "src/index.ts"),
      outFile: resolve(outDir, "index.d.ts"),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    if (!isWatchMode) {
      process.exit(1);
    }
  }
}

type Manifest = {
  [field: string]: unknown;
  bin: Record<string, string>;
};

async function slimPackageManifest() {
  const manifestPath = resolve(outDir, "package.json");
  const pkg = (await Bun.file(manifestPath).json()) as Manifest;

  for (const key of STRIP_PKG_FIELDS) {
    delete pkg[key];
  }

  // Paths point into dist/ from the repository, and at the package root
  // once published from it.
  pkg.exports = JSON.parse(
    JSON.stringify(pkg.exports).replaceAll('"./dist/', '"./'),
  ) as unknown;
  for (const [name, path] of Object.entries(pkg.bin)) {
    pkg.bin[name] = path.replace(DIST_PREFIX, "");
  }

  await writeFile(manifestPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

async function buildProject() {
  const result = await build({
    entrypoints: [
      "./src/index.ts",
      "./src/cli.ts",
      // An entry of its own: `OptimizeComponentsPlugin` hands webpack/Rspack
      // its path.
      "./src/optimize-components-loader.ts",
    ],
    outdir: outDir,
    format: "esm",
    target: "node",
    minify: true,
    splitting: true,
    // Never bundle svelte: an import of it fails the check below instead.
    external: ["svelte", "svelte/*"],
    // Watch mode prints the errors and waits for the next save.
    throw: false,
  });

  if (!result.success) {
    console.error("Build failed");
    for (const log of result.logs) {
      console.error(log);
    }
    if (!isWatchMode) {
      process.exit(1);
    }
    return;
  }

  // The analysis parses Svelte with the bundled `svelte-ast`, so nothing
  // in dist/ may import svelte: it would load the consumer's compiler, or
  // fail where none resolves. Scan every emitted file because code splitting
  // can put the import in a shared chunk.
  const outFiles = await readdir(outDir);
  const jsFiles = outFiles.filter((file) => JS_FILE.test(file));
  const bundles = await Promise.all(
    jsFiles.map(async (file) => ({
      file,
      text: await readFile(resolve(outDir, file), "utf8"),
    })),
  );
  const offender = bundles.find(({ text }) => SVELTE_IMPORT.test(text));
  if (offender) {
    console.error(
      `Build failed: dist/${offender.file} imports svelte. Parse with svelte-ast instead.`,
    );
    if (!isWatchMode) {
      process.exit(1);
    }
    return;
  }

  // Every tool that loads `svelte.config.js` imports the entry, so it may
  // not load svelte-ast's parser: the plugins import it when a build starts.
  // Walk the chunks it imports statically for the template parser.
  const texts = new Map(bundles.map(({ file, text }) => [file, text]));
  const pending = ["index.js"];
  const seen = new Set<string>();
  for (let file = pending.pop(); file; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = texts.get(file) ?? "";
    if (text.includes("svelte:boundary")) {
      console.error(
        `Build failed: dist/index.js loads the parser (through dist/${file}). Import it lazily.`,
      );
      if (!isWatchMode) {
        process.exit(1);
      }
      return;
    }
    for (const [, next] of text.matchAll(STATIC_IMPORT)) {
      pending.push(next);
    }
  }

  // The published binary needs a shebang.
  const cliPath = resolve(outDir, "cli.js");
  const cli = await readFile(cliPath, "utf8");
  await writeFile(cliPath, SHEBANG + cli);
  await chmod(cliPath, 0o755);

  await emitTypeDeclarations();
  await slimPackageManifest();
  console.log("✓ Build completed");
}

if (isWatchMode) {
  console.log("Watching for changes...\n");

  await buildProject();

  let debounceTimer: Timer | null = null;
  let isBuilding = false;
  let savedWhileBuilding = false;

  async function rebuild() {
    isBuilding = true;
    do {
      savedWhileBuilding = false;
      await buildProject();
    } while (savedWhileBuilding);
    isBuilding = false;
  }

  const watcher = watch(
    "./src",
    { recursive: true },
    (_eventType, filename) => {
      if (!filename) return;
      if (isBuilding) {
        savedWhileBuilding = true;
        return;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        console.log(`\nFile changed: ${filename}`);
        void rebuild();
      }, 100);
    },
  );

  process.on("SIGINT", () => {
    console.log("\nStopping watch mode...");
    watcher.close();
    process.exit(0);
  });
} else {
  await buildProject();
}
