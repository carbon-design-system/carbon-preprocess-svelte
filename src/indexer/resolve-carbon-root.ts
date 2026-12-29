import { requirePackageDir } from "svelte-prune/internal";
import { CarbonSvelte } from "../constants";

export function resolveCarbonRoot(from: string): string {
  return requirePackageDir(CarbonSvelte.Components, from);
}
