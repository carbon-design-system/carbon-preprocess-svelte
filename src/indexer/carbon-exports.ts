import { type PackageExport, readPackageExports } from "svelte-prune/internal";
import { CARBON } from "../carbon-library";

// Follows re-export chains to the module that defines each name, since
// older releases go through each folder's `index.js`
// (`export { Button } from "./Button"`), and newer ones point straight at
// the `.svelte` file.
export function readCarbonExports(
  carbonRoot: string,
): Map<string, PackageExport> {
  return readPackageExports(carbonRoot, CARBON);
}
