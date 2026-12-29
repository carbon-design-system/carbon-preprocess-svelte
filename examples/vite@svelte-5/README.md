# vite@svelte-5

Used for end-to-end testing and development. Svelte 5 with `optimizeCss`.

Each entry is a small app built around a few Carbon components. Pick one with `ENTRY` or the matching script.

## Entries

| Entry | Components |
| --- | --- |
| datatable-toolbar | TableContainer, Toolbar, ToolbarSearch, DataTable |
| datatable-overflowmenu | DataTable, OverflowMenu, Link |
| datepicker | DatePicker, DatePickerInput |
| timepicker-bundle | TimePicker, TimePickerSelect |
| modal | Modal |
| composed-modal-bundle | ComposedModal, ModalHeader, ModalBody, ModalFooter |
| uishell | Header, SideNav, SideNavItems, Content |
| tabs-bundle | Tabs, Tab, TabContent |
| select-pagination | Select (inline), Pagination |
| dropdown | Dropdown |
| textinput | TextInput |
| multiselect | MultiSelect |

## Quick start

From the repo root:

```sh
bun run build
bun link
```

In this folder:

```sh
bun i
```

Run one entry in dev (optimizeImports only):

```sh
bun run dev:modal
bun run dev:uishell
```

Build one entry (optimizeImports + optimizeCss):

```sh
bun run build:datatable-toolbar
```

Build all entries (what e2e uses):

```sh
bun run build
# or
bun run build:all
```

Default dev/build target is `datatable-toolbar`.

## Layout

```
entries/<name>/
  index.html
  App.svelte
entries.manifest.json   # list for e2e
vite.config.ts          # root = entries/<ENTRY>
dist/<name>/            # per-entry build output
```
