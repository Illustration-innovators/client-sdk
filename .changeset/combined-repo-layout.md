---
"@illustrata/client-sdk": minor
---

Support a client repository that holds its screens and its PDF products
together. Every new setting defaults to today's behaviour; release bytes and
release IDs are unchanged.

- `layout` in the root `illustrata.config.ts`: `toolsDir` (default: a tool at
  the root, else `tools/`), `sharedDir` (default `shared`) and `contractsDir`
  (default none). `illustrata-check tools`, `template-guard`, `doctor` and the
  reusable CI find tools in `<toolsDir>/<tool>/`; `boundaries --dir` uses
  `sharedDir` as the shared zone. Only the root config may set `layout`.
- With `contractsDir` set (for example `contracts`), every zone of a tool and
  the shared folder may import it, and it imports only itself: no packages,
  `node:` built-ins or `#` imports. Every other import from outside the tool,
  including PDF products, stays refused. The shared and contracts folders are
  never tools (even with a manifest); a layout that puts them inside a tool,
  the contracts folder among the tools, or any folder in `node_modules` is
  refused.
- The boundaries check walks `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts`
  files as well as `.ts`/`.tsx`, sees imports after other code or comments,
  `require`, template-literal dynamic imports, `new URL(..., import.meta.url)`
  and `import.meta.glob`, and decides zones on real paths, so a symbolic link
  cannot relabel a folder.
- Module-graph check: `illustrata-release build` and `illustrata-check release`
  check every file the build read (modules, CSS `@import`, assets, files
  Tailwind scanned) against the tool, the shared and contracts folders,
  `node_modules` and the SDK runtime. An error when the root config sets
  `layout` (nothing is written), a warning otherwise. Release bytes are
  unchanged.
- New `illustrata-check styles --dir <tool>`: every Tailwind import and
  `@tailwind` directive carries exactly `source(none)`, and `@source`,
  relative `@import`, `@plugin`, `@config` and `@reference` stay inside the
  tool, shared and contracts folders. Runs in `client-ci.yml` per tool and in
  `publish-release.yml`'s build job; an error with `layout`, a warning without.
- `publish-release.yml`'s build job (no credentials) runs the boundaries check
  for its tool, so publishing no longer depends on the caller's `ci` script
  including it. A repository whose boundaries check fails can no longer
  publish.
- Boundary violations now end with the rule they break
  (`rule: a tool imports only its own folder, ui/shared/ and contracts/; ...`),
  and report the line of the import itself (an import after the first line was
  reported one line early).
- `checks.removal.typecheckCommand` and `testCommand` (default
  `npm run check-types` and `npm test`) choose the commands the removal check
  runs, so it can run UI-only scripts such as `npm run ui:test`.
- `client-ci.yml` and `publish-release.yml` take a `ci-command` input (default
  `npm run ci`) for the verify job, for example `npm run ui:ci`, so UI CI never
  needs Typst.
- `illustrata-check doctor` runs the stylesheet check for every tool in a
  subfolder (MISSING with `layout`, INFO without).
- The documented workflow callers use block-style YAML (`branches:` then
  `- main`), which the PDF toolkit's workflow check requires.
- `illustrata-check tools`, `template-guard` and `doctor` now read the root
  config. Without a config file the default folders apply; a config file that
  cannot be loaded is an error (MISSING in `doctor`).
- The `ci-command` input refuses an empty or whitespace-only command.

The shared AGENTS.md section changes: run `npx illustrata-sdk sync` after
upgrading.

Follow-ups in the same change:

- `layout` requires `layout.toolsDir`; with `layout` set the repository root
  is never a tool.
- The module-graph check counts `node_modules` only as the repository's own
  `node_modules/` (by real path) or anything outside the repository, so a
  package under `pdf/node_modules/` is refused. It also checks every
  `illustrata.config.*` the build loaded and what it imports (a file in
  `pdf/` refuses the build). With `layout` set, Vite no longer searches for a
  PostCSS config: the config's inline `css.postcss` is used, or none, and a
  root `postcss.config.*`, `.postcssrc*` or `package.json` `"postcss"` is
  refused.
  `illustrata-check screenshots` builds with the same check.
- The stylesheet check also follows `url()` and `image-set()` files.
- The boundaries check ignores comments, and lets a tool in a subfolder
  import its own folder outside `src/` (calculators' PathWay GLWB
  `../standalone/index.html?raw`). Without `layout`, findings the 0.4.0 check
  would not have made are warnings, so nothing that passed before fails.
