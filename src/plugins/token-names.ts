// Carbon token (`--cds-*`) names in sources, for svelte-prune's pruner.

import { existsSync, readFileSync } from "node:fs";
import { TOKEN_PREFIX } from "../constants";
import { isCssFile, isSvelteFile, stripQuery } from "../utils";

// Matches a bare `--cds-` too, since code that builds names
// (`` `--cds-${name}` ``) names every token.
const TOKEN_LITERAL = /--cds-[A-Za-z0-9_-]*/g;

const RE_SCRIPT_OR_MARKUP = /\.(?:[cm]?js|html?|svg)(?:\?|$)/;

export function canNameTokens(id: string): boolean {
  return RE_SCRIPT_OR_MARKUP.test(id);
}

const VAR_READ = /var\(\s*(--cds-[A-Za-z0-9_-]+)/g;

export function collectTokenReads(css: string, into: Set<string>): void {
  if (!css.includes(TOKEN_PREFIX)) return;
  for (const match of css.matchAll(VAR_READ)) into.add(match[1]);
}

// svelte-prune's pruner keeps the custom properties its files name, so
// each name is written as `--cds-x`, and a bare `--cds-` (code that
// builds names) as a template that builds them.
export function tokenNamesFile(names: Iterable<string>): { code: string } {
  const lines: string[] = [];
  for (const name of new Set(names)) {
    lines.push(name === TOKEN_PREFIX ? `\`${name}\${name}\`` : name);
  }
  return { code: lines.join("\n") };
}

// A token a script only sets or removes inline
// (`style.setProperty(`--cds-${name}`, value)`, as Carbon's `Theme` does)
// needs no declaration: the inline value stands on its own, and a read
// anywhere keeps the declaration anyway. Matches minified code too.
const TOKEN_WRITE = /\.(?:set|remove)Property\(\s*[`'"](--cds-[A-Za-z0-9_-]*)/g;

// Names `source` only sets or removes (`setProperty`, `removeProperty`)
// go to `written` instead. The `includes` check is the fast path, since
// most code names no token.
export function collectTokenNames(
  source: string,
  into: Set<string>,
  written?: Set<string>,
): void {
  if (!source.includes(TOKEN_PREFIX)) return;
  const reads = source.replace(TOKEN_WRITE, (write: string, name: string) => {
    written?.add(name);
    return write.slice(0, -name.length);
  });
  for (const name of reads.match(TOKEN_LITERAL) ?? []) into.add(name);
}

// HTML and SVG can name tokens, but the module graph holds their code as
// JS, so they're read from disk.
const RE_MARKUP_FILE = /\.(?:html?|svg)$/;
const RE_CARBON_STYLESHEET = /[\\/]carbon-components-svelte[\\/]/;
const STYLE_BLOCK = /<style\b[^>]*>[\s\S]*?<\/style>/gi;

export type ModuleTokens = {
  /** Named by scripts and markup, which may set them at run time. */
  names: Set<string>;
  /** Named by the app's own CSS, which can't. */
  styles: Set<string>;
  /** Only set or removed by scripts and markup. */
  written: Set<string>;
};

export function collectModuleTokens(
  modules: Iterable<{ id: string; code?: string | null | undefined }>,
): ModuleTokens {
  const names = new Set<string>();
  const styles = new Set<string>();
  const written = new Set<string>();
  for (const { id, code } of modules) {
    // A stylesheet names the tokens it defines too: only its reads count,
    // and not Carbon's own, whose pruned rules' reads don't.
    // Most modules name no token, so this skips the regexes below.
    const named = code?.includes(TOKEN_PREFIX) ? code : undefined;
    if (named && isCssFile(stripQuery(id))) {
      if (!RE_CARBON_STYLESHEET.test(id)) collectTokenReads(named, styles);
    } else if (named) {
      let source = named;
      if (isSvelteFile(id)) {
        for (const [style] of named.matchAll(STYLE_BLOCK)) {
          collectTokenNames(style, styles);
        }
        source = named.replace(STYLE_BLOCK, "");
      }
      collectTokenNames(source, names, written);
    }
    if (RE_MARKUP_FILE.test(id) && existsSync(id)) {
      collectTokenNames(readFileSync(id, "utf8"), names, written);
    }
  }
  return { names, styles, written };
}
