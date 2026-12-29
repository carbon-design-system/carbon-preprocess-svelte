// Every way into the CSS optimizer, on one app: a fix that reaches only one
// of them, or an input only one collects, fails here.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createFakeProject } from "./helpers/fake-project";
import {
  APP,
  type App,
  ENTRY_POINTS,
  WITH_GRAPH,
} from "./helpers/entry-points";

const TOKENS = [
  "script",
  "html",
  "style",
  "content",
  "output-js",
  "output-html",
  "output-css",
];
const token = (name: string) => `--cds-${name}`;
const declare = (names: readonly string[]) =>
  `:root{${names.map((name) => `${token(name)}:1`).join(";")}}`;

const CARBON_CSS = `${declare([...TOKENS, "unread"])}
.bx--btn{a:1}
.bx--btn--tertiary{a:2}
.bx--btn--danger{a:3}
.bx--accordion{a:4}
.bx--tag{a:5}
.bx--body--with-modal-open{a:6}
.bx--header__global{a:7}
.bx--side-nav-collapse-icon{a:8}
.bx--side-nav-expand-icon{a:9}`;

/** A file each: a removal that goes uncounted leaves its file unwritten. */
const PRUNED: Record<string, [css: string, pruned: string]> = {
  "selector.css": [".bx--tag, .mine{a:1}", ".mine{a:1}"],
  "font.css": [
    '@font-face{font-family:"IBM Plex Sans";font-weight:700;src:local(x)}.mine{a:1}',
    ".mine{a:1}",
  ],
  "flatpickr.css": [".flatpickr-day, .mine{a:1}", ".mine{a:1}"],
  "keyframes.css": ["@keyframes fpFadeInDown{to{a:1}}.mine{a:1}", ".mine{a:1}"],
};

/** CSS that looks like Carbon's, or shares a build with it, and isn't. */
const KEPT: Record<string, string> = {
  "boxicons.css": ".bx{a:1}.bx-home:before{a:2}.bx-tag{a:3}",
  "charts.css": ".bx--cc--tooltip{a:1}.bx--chart-holder .bx--cc--title{a:2}",
  "tailwind.css": ".md\\:flex{a:1}.lg\\:mb-3{a:2}.hidden{a:3}",
  "scoped.css": "img.svelte-1x2y3z{a:1}.svelte-1x2y3z .bx--btn{a:2}",
  "fonts.css":
    '@font-face{font-family:Mine;font-weight:700;src:local(x)}@font-face{font-family:"IBM Plex Sans Condensed";font-weight:700;src:local(x)}@font-face{font-family:IBM Plex Serif;font-weight:700;src:local(x)}',
  "ancestors.css":
    ".bx--body--with-modal-open .bx--btn{a:1}.bx--header__global .bx--btn{a:2}.bx--side-nav-collapse-icon .bx--btn{a:3}.bx--side-nav-expand-icon .bx--btn{a:4}",
};

let project: ReturnType<typeof createFakeProject>;
beforeEach(() => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  project = createFakeProject();
  project.installTinyCarbon();
  const carbon = path.join(
    project.root,
    "node_modules/carbon-components-svelte",
  );
  writeFileSync(
    path.join(carbon, "src/Button/Button.svelte"),
    '<script>export let kind = "primary";</script>\n<button class="bx--btn bx--btn--{kind}"><slot /></button>\n',
  );
  // Not every Carbon release ships `white.css`.
  rmSync(path.join(carbon, "css/white.css"));
  writeFileSync(path.join(carbon, "css/g10.css"), CARBON_CSS);
  mkdirSync(path.join(project.root, "src"));
  mkdirSync(path.join(project.root, "content"));
});
afterEach(() => {
  jest.restoreAllMocks();
  project.dispose();
});

/** An app of one tertiary `Button`, naming a Carbon token in each place. */
function createApp({ specifier = "carbon-components-svelte" } = {}): App {
  const { root } = project;
  const file = (name: string, text: string) => {
    writeFileSync(path.join(root, name), text);
    return path.join(root, name);
  };
  const svelte = `<script>
  import { Button } from "${specifier}";
</script>
<Button kind="tertiary">Hi</Button>
<style>
  p { color: var(${token("nohow")}); }
</style>`;
  const script = `export const color = "var(${token("script")})";`;
  const style = `.app{color:var(${token("style")});background:var(${token("nowhere")})}`;
  file("content/page.txt", `bx--accordion var(${token("content")})`);
  return {
    root,
    specifier,
    button: path.join(
      root,
      "node_modules/carbon-components-svelte/src/Button/Button.svelte",
    ),
    modules: {
      [file(APP, svelte)]: svelte,
      [file("src/theme.js", script)]: script,
      [file("src/app.css", style)]: style,
      [file("index.html", `<p style="color:var(${token("html")})">`)]: null,
    },
    css: {
      "carbon.css": CARBON_CSS,
      "app.css": `${style}p{color:var(${token("nohow")})}`,
      ...KEPT,
      ...Object.fromEntries(
        Object.entries(PRUNED).map(([name, [css]]) => [name, css]),
      ),
    },
    output: {
      "main.js": `el.style.color="var(${token("output-js")})"`,
      "page.html": `<p style="color:var(${token("output-html")})">`,
      "vendor.css": `.vendor{color:var(${token("output-css")})}`,
    },
  };
}

describe.each(ENTRY_POINTS)("$name", ({ name, blind, create }) => {
  test("prunes Carbon's CSS, and only that", async () => {
    const app = createApp();
    const { css } = await create()(app);
    const { "carbon.css": carbon, "app.css": own, ...rest } = css;

    expect(rest).toEqual({
      ...KEPT,
      ...Object.fromEntries(
        Object.entries(PRUNED).map(([file, [, pruned]]) => [file, pruned]),
      ),
    });
    expect(own).toBe(app.css["app.css"]);
    expect(carbon).toContain(".bx--btn--tertiary");
    expect(carbon).toContain(".bx--accordion");
    expect(carbon).not.toContain(".bx--btn--danger");
    expect(carbon).not.toContain(".bx--tag");
    expect(TOKENS.filter((at) => !carbon.includes(`${token(at)}:`))).toEqual([
      ...blind,
    ]);
    expect(carbon.includes(`${token("unread")}:`)).toBe(name === "CLI");
  });
});

describe.each(WITH_GRAPH)("$name", ({ create }) => {
  test("keeps every variant of a component imported through an alias", async () => {
    const { css } = await create()(createApp({ specifier: "@carbon" }));
    expect(css["carbon.css"]).toContain(".bx--btn--danger");
    expect(css["carbon.css"]).not.toContain(".bx--tag");
  });

  test("warns about tokens only the app's own CSS reads", async () => {
    const { warnings } = await create()(createApp());
    expect(warnings).toContain(token("nowhere"));
    expect(warnings).toContain(token("nohow"));
  });

  test("prunes a rebuild as a fresh build", async () => {
    const app = createApp();
    const prune = create();
    const before = await prune(app);

    const appFile = path.join(app.root, APP);
    const source = (app.modules[appFile] ?? "").replace("tertiary", "danger");
    writeFileSync(appFile, source);
    writeFileSync(path.join(app.root, "content/page.txt"), "bx--tag");
    const { [path.join(app.root, "src/theme.js")]: _, ...modules } =
      app.modules;
    // An upgrade of Carbon, whose Button renders another class.
    const carbon = path.join(app.root, "node_modules/carbon-components-svelte");
    writeFileSync(
      path.join(carbon, "package.json"),
      JSON.stringify({ name: "carbon-components-svelte", version: "0.0.1" }),
    );
    const css = `${CARBON_CSS}.bx--btn--new{a:1}.bx--gone{a:1}`;
    writeFileSync(path.join(carbon, "css/g10.css"), css);
    writeFileSync(
      app.button,
      '<script>export let kind = "primary";</script>\n<button class="bx--btn--new bx--btn--{kind}"><slot /></button>\n',
    );
    const edited = {
      ...app,
      modules: { ...modules, [appFile]: source },
      css: { ...app.css, "carbon.css": css },
    };

    const rebuilt = await prune(edited, [appFile]);
    expect(rebuilt).toEqual(await create()(edited));
    expect(rebuilt.css["carbon.css"]).not.toBe(before.css["carbon.css"]);
    expect(rebuilt.css["carbon.css"]).toContain(".bx--btn--new");
    expect(rebuilt.css["carbon.css"]).not.toContain(".bx--gone");
  });
});
