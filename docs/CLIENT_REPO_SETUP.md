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

Two layouts are supported. `npx illustrata-check tools` prints which tools a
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
(`--dir .` is the root layout, identical to leaving it out). The tool's own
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

## 4. Workflows

Both workflows call reusable workflows in this repository. The `@v...` tag in
every example below must equal the installed SDK version (`0.4.0` here;
`client-ci.yml` needs 0.4.0 or later). `npx illustrata-sdk upgrade <version>`
and `npx illustrata-sdk sync` keep the tags and the installed version
together, and `illustrata-check sync --strict` fails CI when they differ.

### CI: `.github/workflows/ci.yml`

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  ci:
    uses: Illustration-innovators/client-sdk/.github/workflows/client-ci.yml@v0.4.0
    permissions:
      contents: read
```

`client-ci.yml` finds the tools itself and runs `npm run ci`,
`illustrata-check sync --strict` and the template guard (section 8), then per
tool the boundaries check, manifest validation and release smoke test, a
removal check per product folder (`<tool>/src/products/<product>/`) and, on
pull requests, screenshots at phone and desktop width for the products in
`checks.smoke.products`. Inputs: `tools` (a JSON array; empty finds them),
`node-version`, `screenshots`. Every job is read-only, with no secrets and no
cloud credentials.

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
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
jobs:
  release-quotes:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/client-sdk/.github/workflows/publish-release.yml@v0.4.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: ${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: tools/quotes
  release-dashboard:
    # the same, with tool-dir: tools/dashboard
```

Artifacts are named after the tool directory (`release-tools-<tool>`), so the
jobs do not collide. Each call runs the repository's `npm run ci` in its
verify job, so it runs once per tool. Optional inputs: `smoke-products`,
`node-version`.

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

- **Environment** `staging-candidates`, deployments from `main` only. The
  publish job runs in it.
- **Repository variables.** The script sets them as repository variables:
  - `ILLUSTRATA_PUBLISH_ENABLED`: created as `false` when absent; an existing
    value is left alone. Set it to `true` once the repository should publish.
  - `ILLUSTRATA_PUBLISH_ROLE_ARN` (`--role-arn`): this repository's publish
    role, from Illustrata.
  - `ILLUSTRATA_AWS_REGION` (`--region`) and `ILLUSTRATA_RELEASE_BUCKET`
    (`--bucket`): from Illustrata, the same for every client repository.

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
`widget/releases/<clientKey>--*`, and the maintainer supplies its ARN with the
shared region and bucket for `github-setup.sh` (section 6). Until it is
applied the publish job is refused by AWS.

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
