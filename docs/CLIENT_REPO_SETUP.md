# Setting up a client UI repository

A client UI repository holds one client's UI tools. Each tool builds into its
own release, which the repository publishes to Illustrata's staging release
bucket; an Illustrata admin then selects, tests and approves it in the admin
portal.

- **New repository:** start from the template repository (section 1).
- **Existing repository:** convert it to the SDK by hand (section 9), or, if it
  already uses the SDK, adopt the reusable CI (section 10).

Sections 2-8 describe what a finished repository contains, whichever way it
was made.

## 1. A new repository from the template

Every new client UI repository starts as a copy of the GitHub template
repository `Illustration-innovators/client-ui-template`. It is private:
Illustrata grants access to it. The template is a working sample client
(client key `example`, one tool `tools/illustration`) in the several-tools
layout (section 3), with the CI and release workflows, a weekly SDK version
check, CODEOWNERS, AGENTS.md and the local preview already in place.

1. On GitHub, open the template and choose **Use this template**. Name the
   new repository `<clientKey>-ui` (for example `acme-ui`).
2. Clone it, install, then run setup (Node 22.14 or later):

   ```bash
   npm install
   npm run init               # or: node scripts/init.mjs; --help lists the flags
   npx playwright install chromium
   npm run check
   ```

   `npm run init` asks the questions in section 2, renames the sample to the
   real client and tool, refreshes the shared AGENTS.md section
   (`npx illustrata-sdk sync`) and deletes itself. It refuses a working tree
   with uncommitted changes other than `package-lock.json` (unless given
   `--allow-dirty`), and renames the package inside `package-lock.json` too.
   `npm run check` runs every check CI runs, for every tool. Review the
   result, then commit it, including `package-lock.json`, and push to `main`.
   There is no lockfile-free mode: `client-ci.yml` and `publish-release.yml`
   install with `npm ci`, which fails without a committed
   `package-lock.json`.
3. Ask an Illustrata maintainer to add the repository to the platform's
   publisher configuration (section 7), giving its client key. They supply
   the publish role ARN, the AWS region and the release bucket.
4. Apply the GitHub settings (section 6) with the template's
   `scripts/github-setup.sh`. It needs the GitHub CLI signed in as a
   repository admin; `--dry-run` prints the changes without making them.

   ```bash
   scripts/github-setup.sh --role-arn <arn> --region <region> --bucket <bucket>
   ```

5. Check the setup:

   ```bash
   npm run doctor -- --online     # npx illustrata-check doctor --online
   ```

   It checks the manifests, workflows, CODEOWNERS, `.gitignore` and
   `.env.local` and, through npm and the GitHub CLI, the SDK version, the
   repository variables, the environment and the ruleset. It exits 1 when
   something is missing.

A merge to `main` publishes a tool once its manifest has
`publication.independent: true` and the repository variable
`ILLUSTRATA_PUBLISH_ENABLED` is `true`. Setup writes
`publication.independent: false` and `github-setup.sh` creates
`ILLUSTRATA_PUBLISH_ENABLED` as `false`, so nothing publishes until both are
turned on. Publishing never activates anything.

Until setup has run, CI fails in the copy (section 8).

Local commands in a repository made from the template:

- `npm run check`: every CI check for every tool (`-- --no-removal` skips the
  product removal checks, which need the product folders committed).
- `npm run dev -- --tool <name>`: the local preview of one tool at
  `http://localhost:5174` (without `--tool`, the first tool).
- `npm run screenshots -- --tool <name>`: release screenshots, as CI takes
  them on pull requests.
- `npm run doctor`: the setup preflight above (`-- --online` for the GitHub
  and npm checks).

## 2. What setup asks, and the rules it enforces

`npm run init` asks (or takes as flags; `--help` lists them):

- **Client key.** It must equal the client's key in the Illustrata portal:
  lowercase letters, digits and single hyphens, starting with a letter, and
  not `example`. It becomes the first part of every release name,
  `<clientKey>--<tool>`, and the publish role can write only names that start
  with `<clientKey>--`.
- **Client display name**, for example `Acme Life`. It goes into the tool's
  display name and description, the README and AGENTS.md.
- **Tool name** (default `illustration`). Lowercase letters, digits and single
  hyphens, starting with a letter. It becomes the second part of the release
  name (at most 101 characters in all) and the folder `tools/<tool>/`.
- **Mode:** Hosted Tool, embed, or both. This sets the manifest's delivery
  modes: `hosted-tool`; for embed `javascript`, `iframe` and `secure-iframe`;
  for both, all four.
- **Saved cases:** none or workspace. A tool with saved cases or a dashboard
  requires the `workspace-v1` capability, and a workspace tool can only be a
  Hosted Tool: choosing saved cases means Hosted Tool only.
- **Purpose:** real or demo. A demo tool's name must end in `-demo`, so a demo
  never takes the name the real tool will use; its description says it is not
  for production use.
- **Code owners** (default: the owners already in `.github/CODEOWNERS`). They
  replace the owners on every CODEOWNERS line.

It then writes the tool's manifest (`embedType` `<clientKey>--<tool>`,
`calculatorKey` `<tool>`, product contract key `<clientKey>-<tool>`,
`publication.independent: false`), renames `package.json` to
`<clientKey>-ui` (and the package name in `package-lock.json`, when there is
one), points the release job at `tools/<tool>`, updates
CODEOWNERS, the preview launch configuration, README.md and the client section
of AGENTS.md, and deletes `scripts/init.mjs` and its templates. If the SDK is
installed (after `npm install`) it also runs `npx illustrata-sdk sync`.

The release name and its contract (among others the client key, product
binding, compatible product types, delivery modes and required capabilities)
are permanent after the first publish. A later release that changes any of them is refused, so a
change needs a new name (`<clientKey>--<tool>-v2`). A demo or pilot gets its
own name rather than borrowing the real tool's. See
[RELEASE_PATH.md](RELEASE_PATH.md) "Release identity".

## 3. Layouts

Two layouts are supported, and a repository that also holds PDF products
moves either into its own folders (see "Screens and PDF products in one
repository" below). `npx illustrata-check tools` prints which tools a
repository has, and the reusable CI finds them the same way.

**One tool at the root:** `calculator.manifest.json`, `illustrata.config.ts`
and `src/` (`template/`, `products/`, `contract/`, `demo/`, `index.ts`) at the
repository root.

**Several tools** (the template's layout; use it even for one tool when more
may follow): each tool is still its own release with its own
`calculator.manifest.json` and `embedType`.

```text
package.json, illustrata.config.ts, tsconfig.json   shared by every tool
shared/          brand tokens, theme, primitives; never imports a tool
tools/<tool>/    calculator.manifest.json, src/ (template/, products/, demo/, index.ts), tests/
```

Pass `--dir tools/<tool>` to `illustrata-release validate` and `build` and to
`illustrata-check boundaries`, `removal`, `release` and `screenshots`
(`--dir .` is the root layout, identical to leaving it out). The folder
names `tools/` and `shared/` are the defaults; `layout` in the root config
changes them (below). The tool's own
`illustrata.config` is used if it has one, otherwise the root one; paths under
`checks` resolve from the tool directory. With `--dir`, every zone of a tool
except `contract` may import `shared/`, `shared/` may import only `shared/`
(it is checked too), and a tool never imports another tool. `removal --dir`
runs the boundaries check and build for that tool and `npm run check-types`
and `npm test` for the whole repository.

### `illustrata.config.ts`

The one place for build settings that vary by repository. The release builder
reads it; point the repository's own Vite configs at it too.

```ts
import tailwindcss from "@tailwindcss/vite";
import { defineIllustrataConfig } from "@illustrata/client-sdk/config";
import { shadowPropertyFallback } from "@illustrata/client-sdk/postcss";

export default defineIllustrataConfig({
  plugins: [tailwindcss()],
  css: { postcss: { plugins: [shadowPropertyFallback()] } },
  // checks: { smoke: { products: "tests/fixtures/products.json" } },
});
```

Do not include `@vitejs/plugin-react`; the builder adds it.
`checks.smoke.products` is a JSON file of host-shaped products that the
release smoke test and the CI screenshots mount the release with. Example
`vite.preview.config.ts` sharing the same settings and adding the staging
bridge:

```ts
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { illustrataDevelopmentBridge } from "@illustrata/client-sdk/preview/bridge";
import illustrata from "./illustrata.config";

export default defineConfig({
  root: "src/demo",
  plugins: [react(), ...(illustrata.plugins ?? []), illustrataDevelopmentBridge()],
  css: illustrata.css,
  server: { port: 5174 },
});
```

### Tailwind in several tools

Tailwind scans the whole repository by default, so every tool would ship
every tool's classes. Limit each tool's stylesheet (`tools/<tool>/src/styles.css`;
`@source` paths are relative to the stylesheet) to the tool's `src/` and
`shared/`, and leave out the tool's local preview (`src/demo/`), so a class
used only in the preview or in `tests/` never reaches the release
(`@source not` needs Tailwind 4.1 or later):

```css
@import "tailwindcss" source(none);
@source "./";
@source not "./demo";
@source "../../../shared";
@import "../../../shared/theme.css";
```

### Screens and PDF products in one repository

A client repository can hold its screens (this SDK) and its PDF products
(`@illustrata/illustrations-kit`) together, with one `package.json`:

```text
contracts/       plain data and types both sides agree on (product codes,
                 value codes, field names, fixtures); no packages, no code that runs
pdf/<key>/       PDF products, built and checked by the PDF toolkit
ui/<tool>/       calculator.manifest.json, tsconfig.json, src/, tests/
ui/shared/       UI code shared by the tools
package.json, illustrata.config.ts, tsconfig.json
```

Tell the SDK where things are with `layout` in the root
`illustrata.config.ts` (only the root config may set it; a tool's config that
sets it is refused):

```ts
export default defineIllustrataConfig({
  plugins: [tailwindcss()],
  css: { postcss: { plugins: [shadowPropertyFallback()] } },
  layout: {
    toolsDir: "ui",           // tools are ui/<tool>/
    sharedDir: "ui/shared",   // the shared zone
    contractsDir: "contracts" // tools and ui/shared/ may import it
  },
  checks: {
    removal: {
      typecheckCommand: "npm run ui:check-types",
      testCommand: "npm run ui:test",
    },
  },
});
```

| Setting | Default (every existing repository) | What it changes |
| --- | --- | --- |
| `layout.toolsDir` | the root when it holds `calculator.manifest.json`, else `tools/` | `illustrata-check tools`, `template-guard`, `doctor` and the reusable CI find every `<toolsDir>/<tool>/` with a manifest, and nothing else |
| `layout.sharedDir` | `shared` | the folder `boundaries --dir`, `styles` and the module-graph check treat as the shared zone; never a tool, even with a manifest |
| `layout.contractsDir` | none | adds a `contracts` zone: every zone of a tool and the shared folder may import it; it imports only other contracts files (no packages, `node:` built-ins or `#` imports) and is checked too. Never a tool. Without it an import from `contracts/` is refused like any folder outside the tool |
| `checks.removal.typecheckCommand` | `npm run check-types` | the type check `illustrata-check removal` runs without the product |
| `checks.removal.testCommand` | `npm test` | the tests `illustrata-check removal` runs without the product |

Folders are relative to the repository root, without `..`, a leading `-` or
a leading or trailing slash, and never `node_modules` or inside it. The shared
folder may sit beside the tools (`ui/shared`) but not inside a tool
(`ui/<tool>/shared`), and the contracts folder never sits in the tools folder.
Zones are decided on real paths, so a symbolic link cannot relabel a folder.
A tool's own folder outside `src/` (for example `standalone/index.html?raw`)
may be imported by the tool. Comments are ignored; import-like text inside a
string is still read as an import. Without `layout`, findings the 0.4.0 check
did not make (`.js` files, `require`, `import.meta.glob` and the like) are
warnings, so nothing that passed before fails.
A tool never imports `pdf/`, and a refused import names the rule it breaks,
for example `rule: a tool imports only its own folder, ui/shared/ and
contracts/`.

Setting `layout` also turns two checks from warnings into errors:

- `illustrata-check styles --dir <tool>`: the stylesheet scope rules below.
- The module-graph check of `illustrata-release build` and
  `illustrata-check release`: every file the build read (each module, CSS
  `@import`, `new URL` asset, `import.meta.glob` match, `#` import, workspace
  package and file Tailwind scanned) must be in the tool, the shared folder,
  the contracts folder, `node_modules` or the SDK runtime. A refused build
  writes nothing. Without `layout` (every repository before it existed) both
  only print a warning.

A release's bytes, and so its ID, depend on everything the build reads: the
tool's files, what it imports from the shared and contracts folders, its
packages and the SDK runtime, every file its stylesheet lets Tailwind scan,
and the root and tool `illustrata.config.*` with everything they import. The
root config files are part of every screen's build inputs: a change there
(or in a root-level file a config imports) can change every tool's release.
That is why the stylesheet must limit Tailwind's sources, and why, with
`layout` set:

- the build checks what each illustrata.config imports: the config files,
  files directly in the repository root, the tool, shared and contracts
  folders, the repository's `node_modules` and anything outside the
  repository are allowed; a file in another folder (`pdf/`) refuses the
  build. A config that reads files itself (`readFileSync`) is not seen:
  don't;
- Vite no longer searches for a PostCSS config file. The config's own
  inline `css.postcss` is used, or none; a `css.postcss` path, and a
  `postcss.config.*`, `.postcssrc*` or `package.json` `"postcss"` at the
  repository root, are refused. Without `layout` both behave as before, so existing releases are
  unchanged;
- `node_modules` counts only as the repository's own `node_modules/` (by
  real path): a package under `pdf/node_modules/` is a PDF file.

Setting `layout` requires `layout.toolsDir`: a repository that sets it never
has a tool at its root.

The PDF tests need Typst, which the UI's CI runners do not have. Give the
repository namespaced scripts and point the UI's checks at the UI-only ones:
`ui:check-types` and `ui:test` for the removal check (above), and a `ui:ci`
script (for example `npm run ui:check-types && npm run ui:test`) for the
`ci-command` input of `client-ci.yml` and `publish-release.yml` (section 4).
Root `npm test` can still run both sides locally.

Unless the stylesheet limits it, Tailwind scans the whole repository, so a
class-like word in a PDF product's file reaches the UI bundle and changes its
build ID. `illustrata-check styles` (in `client-ci.yml` per tool and in
`publish-release.yml`'s build job; `doctor` reports the same) checks every
stylesheet of the tool, the shared folder and the contracts folder, comments
ignored:

- every `@import` of `tailwindcss` or `tailwindcss/*` (split imports too) and
  every `@tailwind` directive carries exactly `source(none)`;
- every `@source` path (`@source not` and `@source inline(...)` aside),
  every relative `@import`, `@plugin`, `@config` and `@reference`, and every
  file named in `url()` or `image-set()` (`/x` means the repository root)
  stays inside the tool, the shared folder or the contracts folder.

It applies to every tool in a subfolder; in a several-tools repository
without `layout` a problem is a warning, with `layout` an error.

```css
/* ui/<tool>/src/styles.css */
@import "tailwindcss" source(none);
@source "./";
@source not "./demo";
@source "../../shared";
@import "../../shared/theme.css";
```

## 4. Workflows

Both workflows call reusable workflows in this repository. The `@v...` tag in
every example below must equal the installed SDK version (`0.6.0` here;
`client-ci.yml` needs 0.4.0 or later, preview channels 0.6.0 or later). `npx illustrata-sdk upgrade <version>`
and `npx illustrata-sdk sync` keep the tags and the installed version
together, and `illustrata-check sync --strict` fails CI when they differ.

### CI: `.github/workflows/ci.yml`

```yaml
name: CI
on:
  push:
    branches:
      - main
      - 'preview/**'
  pull_request:
permissions:
  contents: read
jobs:
  ci:
    uses: Illustration-innovators/client-sdk/.github/workflows/client-ci.yml@v0.6.0
    permissions:
      contents: read
```

`'preview/**'` runs CI on pushes to preview channel branches (section 12); it
does nothing in a repository without one.

`client-ci.yml` finds the tools itself and runs `npm run ci`,
`illustrata-check sync --strict` and the template guard (section 8), then per
tool the boundaries check, the stylesheet scope check, manifest validation
and the release build (with its module-graph check) and smoke test, a
removal check per product folder (`<tool>/src/products/<product>/`) and, on
pull requests, screenshots at phone and desktop width for the products in
`checks.smoke.products`. Inputs: `tools` (a JSON array; empty finds them),
`node-version`, `screenshots`, `ci-command` (default `npm run ci`). Every job
is read-only, with no secrets and no cloud credentials.

A repository that also holds PDF products (section 3) runs only the UI's
checks, from `.github/workflows/ui-ci.yml`. Give it its own concurrency group:
the PDF toolkit's caller uses `pdf-ci-...`, and two workflows with the same
group cancel each other.

```yaml
name: UI CI
on:
  push:
    branches:
      - main
      - 'preview/**'
  pull_request:
permissions:
  contents: read
concurrency:
  group: ui-ci-${{ github.ref }}
  cancel-in-progress: true
jobs:
  ci:
    uses: Illustration-innovators/client-sdk/.github/workflows/client-ci.yml@v0.6.0
    permissions:
      contents: read
    with:
      ci-command: npm run ui:ci
```

Write workflow files in block style, as here: the PDF toolkit's workflow
check refuses flow collections (`[main]`, `{ ... }`). In a repository that
also holds PDF products, put the UI callers in files of their own,
`.github/workflows/ui-ci.yml` (the `ci` job above) and
`.github/workflows/ui-release.yml` (the release jobs below): the PDF toolkit
requires each workflow file that calls one of its reusable workflows to hold
that one job, so the two toolkits' callers never share a file.

The repository needs a committed `package-lock.json` (every job installs
with `npm ci`), a `ci` script that runs its own checks (for example
`npm run check-types && npm test`) and `playwright` as a dev dependency for
the screenshots. Locally: `npx playwright install chromium`, then
`npx illustrata-check screenshots [--dir tools/<tool>]` (in a repository from
the template, `npm run check` and `npm run screenshots`, section 1).

### Publish: `.github/workflows/release.yml`

One job per tool, each calling `publish-release.yml`. A root-layout repository
has one job and leaves out `tool-dir`.

```yaml
name: Release
on:
  push:
    branches:
      - main
      - 'preview/**'
  workflow_dispatch:
permissions:
  contents: read
jobs:
  release-quotes:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/client-sdk/.github/workflows/publish-release.yml@v0.6.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      preview-role-arn: ${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: ${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: tools/quotes
  release-dashboard:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/client-sdk/.github/workflows/publish-release.yml@v0.6.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      preview-role-arn: ${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: ${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: tools/dashboard
```

A repository without a preview channel may leave out `'preview/**'` and
`preview-role-arn`; it then publishes from `main` only, as before 0.6.0.
Write every `with` value as literal text or exactly `${{ vars.<NAME> }}`:
the PDF toolkit's workflow check accepts nothing else in a UI publish caller,
and its triggers must be exactly a push to `main` (and `'preview/**'`) plus,
optionally, `workflow_dispatch`.

A repository that also holds PDF products puts its UI publish jobs in
`.github/workflows/ui-release.yml`:

```yaml
name: UI Release
on:
  push:
    branches:
      - main
      - 'preview/**'
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: ui-release-${{ github.ref }}
  cancel-in-progress: false
jobs:
  release-illustration:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/client-sdk/.github/workflows/publish-release.yml@v0.6.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      preview-role-arn: ${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: ${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: ui/illustration
      ci-command: npm run ui:ci
```

Artifacts are named after the tool directory (`release-tools-<tool>`), so the
jobs do not collide. Each call runs the repository's `npm run ci` (the
`ci-command` input) in its verify job, so it runs once per tool. Its build
job, which holds no credentials, runs the tool's boundaries and stylesheet
checks itself and the build's module-graph check, so publishing never depends
on what `ci-command` includes. Optional
inputs: `smoke-products`, `node-version`, `ci-command`. A repository that also
holds PDF products passes `tool-dir: ui/<tool>` and `ci-command: npm run ui:ci`.

### Dev builds: `.github/workflows/ui-dev.yml`

Dev builds (section 12, "The Dev lane") come from a second caller, separate
from the `main` one so that `main` keeps its own triggers and filters. It runs
on every push to any branch but `main`, `preview/**`, the merge queue's
(`gh-readonly-queue/**`) and the dependency bots', with no path filters, so every push builds every tool and the portal
always finds a full set for the branch. Needs SDK 0.8.0 or later.

```yaml
name: UI Dev build
on:
  push:
    branches:
      - '**'
      - '!main'
      - '!preview/**'
      - '!gh-readonly-queue/**'
      - '!dependabot/**'
      - '!renovate/**'
  workflow_dispatch:
permissions:
  contents: read
jobs:
  dev-illustration:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')
    uses: Illustration-innovators/client-sdk/.github/workflows/publish-release.yml@v0.10.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      dev-role-arn: ${{ vars.ILLUSTRATA_DEV_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: ${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: ui/illustration
      ci-command: npm run ui:ci
```

Every job carries that condition after the enable variable, so a manual run
of this file on `main` or `preview/**` publishes nothing (`illustrata-check
doctor` fails a Dev caller job without it). Branches that get no Dev build:
`main`, `preview/…`, `gh-readonly-queue/…` (the merge queue),
`dependabot/…` and `renovate/…`. A branch cut before this file was merged
into `main` does not have it: merge `main` into the branch first. After
checking a hotfix on a shared Dev tool, switch the tool back to the branch
it was on.

One job per tool, as in the `main` caller, except tools that cannot have a
Dev build: a tool with a server module (`api.entry`; Dev roles may not write
`assets/server/*`) and a grandfathered tool whose name has no
`<clientKey>--` prefix (a Dev name is `<clientKey>--dev--<tool>`). Leave
those out of this file: their build fails on every branch with a message
saying so. Do not add `paths:` filters, and do not add a workflow-level
`concurrency` with `cancel-in-progress`: the reusable workflow already lets a
newer push cancel an older push's verify and build jobs on the same branch and
tool, and a newer manual run an older manual run's. A manual run never cancels
a push's verify and build jobs, nor a push a manual run's. A publish that has
started is never cancelled. Publishes, from pushes and manual runs together,
queue per workflow, branch and tool, and each first asks GitHub for the
branch's head: a run whose commit is no longer the head, or whose branch was
deleted, ends green with the notice "Dev build not published" and publishes
nothing, so an older commit's build is never published after a newer one's.
GitHub keeps one waiting publish per queue: a newer one, manual runs included,
replaces it. A manual run reports no publication, so while a push's publish is
waiting, do not start one; if it was replaced, re-run the push's run. GitHub
compares
concurrency group names without regard to letter case, so two branches whose
names differ only in case (`Fix-x` and `fix-x`) share a group: a push to one
can cancel the other's checks and build, and their publishes queue behind
each other. Their Dev builds stay separate (branch names are compared
exactly everywhere else); avoid such pairs. Until `ILLUSTRATA_DEV_PUBLISH_ROLE_ARN` is set, each run checks and
builds the branch and skips publishing with the notice "This workflow passes
no dev-role-arn (or passes ILLUSTRATA_DEV_PUBLISH_ROLE_ARN, which is
empty), so the Dev build was checked but not published.", so this file can merge
before the Dev role exists. A run on a tag, a pull request ref or a
`pull_request_target` event never publishes, and a fork's run never
publishes a Dev build.

`merge-source: true` on the `main` caller (not this one) records, on a build
of a merge commit, the merged branch's commit and (for this repository's
own branches, not a fork's) its name as `mergedFrom` in
`release.json` (information only, for the portal's "Merged from" note; the
release ID does not change). It is off by default.

## 5. AGENTS.md, CODEOWNERS, `.gitignore`

- `npx illustrata-sdk sync` adds or refreshes the shared platform section of
  AGENTS.md (from this SDK's `docs/AGENTS_SHARED.md`). Keep client-specific
  rules outside its markers.
- `.github/CODEOWNERS` covers only the files that change a tool's identity,
  trust or build:

  ```
  /tools/*/calculator.manifest.json   @benrutt99 @ianmartens23
  /tools/*/illustrata.config.*        @benrutt99 @ianmartens23
  /illustrata.config.ts               @benrutt99 @ianmartens23
  /package.json                       @benrutt99 @ianmartens23
  /package-lock.json                  @benrutt99 @ianmartens23
  /.github/                           @benrutt99 @ianmartens23
  ```

  This is the template's file. A root-layout repository adds
  `/calculator.manifest.json`.

- `.gitignore` includes `.env.local` and `dist/`.
- A preview that uses the staging bridge (`illustrataDevelopmentBridge`, as
  the template's does) reads the local staging test key from `.env.local` as
  `ILLUSTRATA_STAGING_API_KEY`, never from code. It is needed only for live
  staging results in the local preview; without it the preview uses its demo
  data.

## 6. GitHub settings

The template's `scripts/github-setup.sh` applies these and is safe to run
again; set them by hand in a repository that did not come from the template.

- **Environment** `staging-candidates`, deployment branches limited to
  `main` (selected branches, not "protected branches"). The publish job of a
  run on `main` runs in it.
- **Environment** `staging-preview-screens`, only for a repository with a
  preview channel (section 12): deployment branches limited to exactly the
  channel branches, `preview/next` (one selected-branch entry per channel).
  The publish job of a run on `preview/<channel>` runs in it. Do not use the
  pattern `preview/*`: anyone with write access can create a branch such as
  `preview/x` that matches it, and a workflow of their own on that branch
  could then run in this environment and publish channel names with the
  preview role. Protecting `preview/next` does not stop that, because the
  rule matches the sibling branch, not `preview/next`. Also add a ruleset that
  restricts creating `preview/**` branches to repository admins. Keep both
  environment limits on from the start: the publish roles' trust names the
  environment, not the branch, so these limits are what keep a preview branch
  from the `main` role and `main` from the preview role. (`doctor --online`
  accepts `preview/*` but reports it.)
- **Environment** `staging-dev`, only for a repository with Dev builds
  (section 12): deployment branches limited to branches only, by the
  patterns `*` and `**/*` (type branch), never tags. `staging-candidates`
  stays exactly `main`: that limit is what keeps a branch from the `main`
  role. The Dev publish job runs in `staging-dev`, and the Dev role trusts
  only that environment.
- **Repository variables.** The script sets them as repository variables:
  - `ILLUSTRATA_PUBLISH_ENABLED`: created as `false` when absent; an existing
    value is left alone. Set it to `true` once the repository should publish.
  - `ILLUSTRATA_PUBLISH_ROLE_ARN` (`--role-arn`): this repository's publish
    role, from Illustrata.
  - `ILLUSTRATA_AWS_REGION` (`--region`) and `ILLUSTRATA_RELEASE_BUCKET`
    (`--bucket`): from Illustrata, the same for every client repository.
  - `ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN`, only with a preview channel: the
    repository's preview publish role
    (`illustrata-dev-screens-publisher-<name>-preview`), from Illustrata.
    The template's `scripts/github-setup.sh` does not create it or the
    `staging-preview-screens` environment yet; add both by hand.
  - `ILLUSTRATA_DEV_PUBLISH_ROLE_ARN`, only with Dev builds: the repository's
    Dev publish role (`illustrata-dev-screens-publisher-<name>-dev`), from
    Illustrata. While it is not set, Dev runs build without publishing.

  Each value is required unless that repository variable is already set.
  Organization variables with the same names also work for the workflows
  (a repository variable takes precedence), but the script checks and sets
  only repository variables.
- **Ruleset `main`** on the default branch: pull request required with code
  owner review (no other approval required, so changes outside CODEOWNERS
  merge on green CI), the check `ci / Typecheck, tests, SDK sync, template
  setup` required (the `client-ci.yml` verify job, called from a job named
  `ci`), no force push, no deletion. Organization admins may bypass it.

## 7. Illustrata platform

An Illustrata maintainer adds the repository to the publisher configuration
in the platform's Terraform (its immutable repository ID and its client keys)
and applies it. That creates the repository's publish role, limited to
`widget/releases/<clientKey>--*` and denied the names of the channels listed
for that publisher (`<clientKey>--<channel>--*`; a publisher with no
`channels` is denied none), and the
maintainer supplies its ARN with the shared region and bucket for
`github-setup.sh` (section 6). Until it is applied the publish job is refused
by AWS. A publisher entry that lists `channels` (for example `["next"]`) also
gets a preview role, `illustrata-dev-screens-publisher-<name>-preview`, which
may write only `widget/releases/<clientKey>--<channel>--*`, write-once, and
never a server module. A publisher entry with Dev builds gets a Dev role,
`illustrata-dev-screens-publisher-<name>-dev`, trusting only the
`staging-dev` environment, which may write only
`widget/releases/<clientKey>--dev--*`, write-once, and never a server module;
the `main` role is denied `--dev--` names.

## 8. The template guard

The client key `example` is reserved for the template. `client-ci.yml` runs
`illustrata-check template-guard`, which fails while any tool still has
`clientKey: "example"`: a copy fails CI until `npm run init` has run (the
template's `npm run check` and `illustrata-check doctor` run the same guard).
The template repository itself is exempt (GitHub marks it as a template;
locally, pass `--template`, as in `npm run check -- --template`, or set
`ILLUSTRATA_IS_TEMPLATE=true`).

## 9. Converting an existing repository to the SDK

For a root-layout repository that builds its UI without the SDK. Afterwards,
section 10 replaces its CI with the reusable one.

1. Install the SDK at an exact version:

   ```bash
   npm install --save-dev --save-exact @illustrata/client-sdk
   ```

   Add a `ci` script that runs the repository's own checks, for example
   `"ci": "npm run check-types && npx illustrata-check boundaries && npm test && npx illustrata-release validate"`.
   Commit `package-lock.json`: the reusable workflows install with `npm ci`.
2. Add `illustrata.config.ts` and point the repository's Vite configs at it
   (section 3).
3. Replace any vendored copy of the contract with
   `@illustrata/client-sdk/contract`, and any local product parsing or module
   resolution with `@illustrata/client-sdk/products`.
4. Add the CI and release workflows (section 4).
5. AGENTS.md, CODEOWNERS and `.gitignore` (section 5).
6. The Illustrata side (section 7), then the GitHub settings (section 6),
   then `npx illustrata-check doctor --online`.

To move to several tools later, move the tool into `tools/<tool>/` and shared
code into `shared/`, scope Tailwind (section 3) and give each tool its own
release job.

## 10. Adopting `client-ci.yml` in an existing repository

For a repository that already uses the SDK but carries its own copy of the CI:

1. Upgrade to 0.4.0 or later: `npx illustrata-sdk upgrade <version>`.
2. Replace `.github/workflows/ci.yml` with the caller in section 4. Remove a
   separate `pr-screenshots.yml` job, because `client-ci.yml` takes
   screenshots itself, and move its `products` input to
   `checks.smoke.products` in `illustrata.config.ts`.
3. Make sure `npm run ci` exists and `playwright` is a dev dependency.
4. If the ruleset's required checks named the old jobs, require the new one
   instead: `ci / Typecheck, tests, SDK sync, template setup` when the caller
   job is named `ci` (section 6).
5. Run `npx illustrata-check doctor` and `npx illustrata-check sync --strict`.

## 11. Annotation review readiness

For a UI that will be reviewed through a Hosted Tool review link, follow
[UI_REVIEWS.md](UI_REVIEWS.md). Confirm support in the target platform. The
template repository carries a client-owned `docs/UI_REVIEWS.md` readiness
checklist, but it does not implement a fixture exporter, application state
bridge or review links.

Add stable screen and leaf-control markers while building the UI. Before review,
export synthetic product/variant scenarios and implement capture/restore without
calculation, autosave or other side effects. Verify the actual built release's
select/comment/reopen loop, viewport preservation and continuous scrolling.
Keep live authentication/integration validation separate from synthetic UI review.

## 12. Channels

A channel is the branch a build is published from. `main` publishes the
plain name, `<clientKey>--<tool>`. A **preview channel** is a protected
branch `preview/<channel>`, normally `preview/next`, and publishes the same
tool under its own name, `<clientKey>--<channel>--<tool>` (for example
`avocet--next--illustration`). Production refuses every channel name, so
preview work never reaches it; staging treats each channel name as a separate
tool ("Illustration (Next)") with its own builds and selections.

- **Known channels:** `next` (preview branches) and `dev` (every other
  branch, below). A channel is a lower-case letter then up to 15
  lower-case letters or digits, never `main`, and must be known to the
  platform first; the SDK refuses others with the list.
- **What changes in a channel build:** `embedType` in `release.json` and
  `assets/calculator.json`, the release folder, and the name compiled into
  `widget.js`, so the release ID differs from `main`'s. `clientKey`,
  `calculatorKey`, `displayName` and `description` are unchanged (the portal
  adds the channel label). The source manifest always keeps the plain name.
- **Refused on a channel:** a grandfathered name without `<clientKey>--`, a
  tool name containing `--`, and a server module (`api.entry`,
  `assets/server/*`; `HOST_CONTRACT.md`, "The server Calculator API module").
- **Where the channel comes from.** Never implicitly. Without an option every
  command builds the plain name, on any branch, so CI and local runs behave
  as before. `--channel <name>` (on `illustrata-release validate` and
  `build`, `illustrata-check release` and `screenshots`) builds a channel
  locally; `--channel-from-ref` takes it from `GITHUB_REF`
  (`refs/heads/main`: none; `refs/heads/preview/<channel>`: that channel;
  any other branch: `dev`, see "The Dev lane" below; tags and pull request
  refs refused). Commands print the release name they used.
- **Publishing.** `publish-release.yml` decides from the run's own ref:
  `main` builds plain, publishes in `staging-candidates` with `role-arn`;
  `preview/<channel>` builds with `--channel-from-ref`, publishes in
  `staging-preview-screens` with `preview-role-arn`; any other branch is a
  Dev build (below); a tag or a pull request ref fails before anything
  builds. `illustrata-release publish` derives the channel
  from `GITHUB_REF` again and refuses a release whose name does not match it
  (a plain name from a preview branch, a channel name from `main`).
- **Setting one up:** the platform lists the channel for the repository's
  publisher (section 7); the repository gets the `staging-preview-screens`
  environment and `ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN` (section 6) and the
  `'preview/**'` triggers and `preview-role-arn` (section 4); then a repo
  admin creates `preview/next` from `main` with the same branch rules, and a
  ruleset that lets only admins create `preview/**` branches.
  `npx illustrata-check doctor --online` checks the triggers, the variable,
  and both environments' deployment branches.
- **How work moves:** branch from `main`, merge into `preview/next` for early
  feedback, then open a pull request from the same branch into `main`. Never
  merge a preview branch into a feature branch or into `main`.

### The Dev lane

`dev` is the branch channel: every branch other than `main` and
`preview/**` publishes `<clientKey>--dev--<tool>`. The Dev lane replaces
`preview/next` for day-to-day work.

- **One Dev name, one release per branch.** All branches share the Dev name;
  a Dev build adds one file to the release, `assets/build-source.json`,
  holding exactly `{"version":1,"ref":"refs/heads/<branch>"}` and a newline.
  It is in the hashed inventory, so two branches with the same files get two
  release IDs and the same branch built twice gets the same one. It holds the
  branch only, never a commit, time or build number. `release.json` also
  records `source`: `{ "channel": "dev", "ref", "repositoryId", "runId",
  "runAttempt" }`, the platform's shape.
- **Branch names.** 1 to 200 characters, not `main`, not starting with
  `preview/`, and no control, format (bidirectional, zero-width), surrogate,
  line or paragraph separator characters. A refused branch fails the run
  first thing in the verify job: `Branch "<name>" cannot publish a Dev build:
  <reason>. Rename the branch and push again.` (refused characters printed as
  `\u{hex}`).
- **Commit titles.** A Dev build's summary drops those same characters
  (emoji stay), so a title never fails a build. Plain and `next` summaries are
  as before.
- **Locally.** `--channel dev --branch <name>` on `illustrata-release
  validate`/`build` and `illustrata-check release`/`screenshots` builds the
  Dev name for that branch; `--channel-from-ref` takes both from
  `GITHUB_REF`. A Dev build mounts exactly like a `next` build: the bundle
  checks the name the host serves.
- **Publishing.** The Dev caller (section 4) passes `dev-role-arn`; the
  workflow runs the publish job in `staging-dev` with that role.
  `illustrata-release publish` refuses a Dev build from any branch but its
  own (the branch in `assets/build-source.json` must be the run's). The run
  summary then says: In the staging portal, open the client's Dev tool,
  press "Switch to branch…" and pick `<branch>`.
- **Pushing the same files again** (for example after undoing work)
  publishes nothing and logs, and writes to the run summary, `Same as build
  <N>: nothing new to publish. In the portal, switch to branch <branch> and
  pick build <N>.` (without a known number: `Already published: nothing new
  to publish. In the portal, switch to branch <branch> and check the commit
  it shows.`). The branch's newest build is then not its latest push, so
  pick the named build in the switch. The comparison ignores `source`, `build` and `sourceCommit`, as it always
  ignored the last two; everything else must match.
- **Refused in a Dev build:** a server module (`assets/server/*`), a
  grandfathered name, and any release file path containing `--dev--` or
  `--next--`.
- **Setting it up:** the platform gives the repository's publisher a Dev
  role (section 7); the repository gets the `staging-dev` environment and
  `ILLUSTRATA_DEV_PUBLISH_ROLE_ARN` (section 6) and the Dev caller
  (section 4).

### Checking a Live build after a revert

Read the publish job summary on main. A reused release keeps its original
build number when available. Match the full release ID in the staging portal
before selecting it. A newer upload may contain the change you reverted.
Publishing alone leaves the current selection in place.

### Optional publication history

The reusable workflows forward the caller repository variable `ILLUSTRATA_PUBLICATION_BUCKET` only on Live and Dev push publish steps. An empty or absent variable disables tracking. Upgrade both the workflow and the installed toolkit before enabling it.

Set `ILLUSTRATA_PUBLICATION_BUCKET` on the GitHub Actions branch push publish
step only after the platform team provisions the separate staging bucket,
scoped role permissions and reader. Leave it unset for older workflows,
preview channels, manual dispatches and local use. After read-back the publisher emits a GitHub notice with the component, release ID and reuse result for comparison with the stored record. Tracking requires the
workflow and matching push identity from GitHub Actions.

After verifying each component the publisher writes one version 1 record at
`v1/<repository-id>/<live|dev>/<screen|pdf>/<release-name>/<run-id>/<attempt>.json`.
This records the run and the stored release ID even when the bytes were reused.
The record cannot select a build or approve it. A failed record write or
read-back fails the publish step. The artifact can already exist. Check the
reported ID and rerun the failed job while its commit is current. A new attempt
has its own record. Never overwrite a record to resolve a conflict.

### Declaring supported PDF contracts

For a product-backed screen, set both options in its own `illustrata.config`.
Use the plain definition key. The builder derives the Dev key for branch builds.

```ts
requestContracts: true,
engineContracts: [{
  definitionKey: 'example--annuity',
  requestVersions: ['1.0', '2.0'],
  responseVersions: ['1.0', '2.0'],
}],
```

List only versions tested by this screen. The engine currently advertises
one version for both directions. A normal engine call must supply its matching
`contract` and support that version in both lists. Rates and Legacy retain
their own input rules. The release binds the declaration into the widget and
`assets/engine-contracts.json`. Changing it changes the release ID. Deploy
platform support before publishing these releases. When upgrading an engine,
release a screen supporting both versions first and retain the old version
until rollback no longer needs it. Test representative results as well as
version strings. Matching versions alone cannot detect a change in meaning.
