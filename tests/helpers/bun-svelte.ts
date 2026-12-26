import { compileModule } from "svelte/compiler";
import type { BunPlugin } from "bun";
import type { CarbonBunPlugin } from "carbon-preprocess-svelte";
import { compileSvelte } from "../../scripts/golden-build";

const SVELTE_FILE = /\.svelte$/;
const SVELTE_MODULE = /\.svelte\.ts$/;

/**
 * Compiles `.svelte` files for `Bun.build`, with their styles injected,
 * from what `carbon.load` returns: the Svelte plugin an app using
 * `optimizeCarbonBun` writes.
 */
export function bunSvelte(carbon?: CarbonBunPlugin): BunPlugin {
  return {
    name: "test:svelte",
    setup(build) {
      build.onLoad({ filter: SVELTE_FILE }, async ({ path }) => {
        const source =
          carbon?.load(path)?.code ?? (await Bun.file(path).text());
        const { code } = await compileSvelte(source, path);
        return { contents: code, loader: "js" };
      });
      build.onLoad({ filter: SVELTE_MODULE }, async ({ path }) => {
        const ts = new Bun.Transpiler({ loader: "ts" });
        const code = ts.transformSync(await Bun.file(path).text());
        const { js } = compileModule(code, {
          filename: path,
          generate: "client",
        });
        return { contents: js.code, loader: "js" };
      });
    },
  };
}
