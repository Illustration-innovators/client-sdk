# @illustrata/client-sdk

## 0.10.0

### Minor Changes

- 87aa372: A product-backed tool (`integration.type: "illustrata-products"`) can publish a server Calculator API module (`"api": { "entry": "src/api.ts" }`), as a standalone tool already could. Its module also exports `productRequests`, which names the product calls it needs; the platform makes them and passes the answers to `calculate` (`docs/HOST_CONTRACT.md`, "The server Calculator API module"). The release build now refuses a module that does not export `contractVersion` and `calculate`, and, for a product-backed tool, `productRequests`; the platform already refused to run a module without the first two. Preview and Dev builds still refuse server modules. Tools without `api` build the same bytes as before, apart from the SDK version comment.

  Release note: a product-backed module needs the platform's support for product calls in the Calculator API (illustrata_monorepo PR 1328) in each environment that serves it.

### Patch Changes

- c136f4a: Release builds work on Windows. The builder recognises its generated entry by a path with backslashes, so `illustrata-release build` and `illustrata-check release` no longer fail there with `Could not resolve entry module "__widget_entry__.js"`. The request-contract check skips `node_modules` and the SDK's own code by either kind of path, so on Windows it no longer refuses a tool that only imports `@illustrata/client-sdk/products`. Builds on macOS and Linux are unchanged.

## 0.9.0

### Minor Changes

- ce8783d: Optionally report verified component publications to a dedicated staging bucket.
- ffe773e: Declare supported engine versions per screen and reject unsupported calculation calls before sending.

### Patch Changes

- 660ed43: A manual run of the Dev workflow no longer cancels a push's verify and build jobs on the same branch and tool: `publish-release.yml` keeps separate cancellation groups for pushes and manual runs. Dev publishes still share one queue, and the Dev publish job now publishes only when its commit is still the head of its branch; an overtaken run, or one whose branch was deleted, ends green with the notice "Dev build not published". `main` and `preview/<channel>` runs behave as before.
- d78cb90: Show the stored release ID and original build number for reused Live screen builds.

  Release note: a screen that sets `engineContracts` needs the platform's staging registrar and backend to know `assets/engine-contracts.json` first. Publish such a release only after the registrar is updated. Without `engineContracts` nothing new is needed.

## 0.8.0

### Minor Changes

- The Dev lane: every branch other than `main` (and `preview/**`) builds and publishes its own Dev build to staging, for staff to switch the client's Dev tool to in the portal ("Switch to branch…"). Plain (`main`) and `next` builds are byte-for-byte what 0.7.0 built, apart from the SDK version comment.

  - New channel `dev`, beside `next`. A run on any branch except `main` and `preview/**` builds each tool as `<clientKey>--dev--<tool>`. All branches share that name; a Dev build adds `assets/build-source.json`, exactly `{"version":1,"ref":"refs/heads/<branch>"}` and a newline, to the hashed inventory, so two branches with identical files get two release IDs and the same branch built twice gets the same one. Its `release.json` also records `source` (`channel`, `ref`, `repositoryId`, `runId`, `runAttempt`), the platform's shape. A Dev build carries no server module.
  - The Dev branch rule (shared with the platform and the PDF toolkit): the ref starts with `refs/heads/`, the branch is 1 to 200 characters, not `main`, does not start with `preview/`, and has no control, format (bidirectional, zero-width), surrogate, line or paragraph separator character. A refused branch fails with `Branch "<name>" cannot publish a Dev build: <reason>. Rename the branch and push again.`, refused characters written as `\u{hex}`. Tags and pull request refs are still refused.
  - A Dev build's summary (commit title) drops those same characters, so an emoji or a bidirectional mark in a title never fails a build. Plain and `next` summaries are unchanged.
  - `--channel dev --branch <name>` on `illustrata-release validate`/`build` and `illustrata-check release`/`screenshots`; `--channel-from-ref` takes both from `GITHUB_REF`. `--branch` is refused without `--channel dev`.
  - `illustrata-release publish` publishes a Dev build only from the branch in its `assets/build-source.json`, and writes the next step to the run summary: In the staging portal, open the client's Dev tool, press "Switch to branch…" and pick `<branch>`. Pushing the same files again publishes nothing and logs, and writes to the run summary, `Same as build <N>: nothing new to publish. In the portal, switch to branch <branch> and pick build <N>.` (without a number: `Already published: nothing new to publish. In the portal, switch to branch <branch> and check the commit it shows.`); the comparison ignores `source` as it ignores `build` and `sourceCommit`.
  - `publish-release.yml`: new optional input `dev-role-arn` (`ILLUSTRATA_DEV_PUBLISH_ROLE_ARN`) and a `publish-dev` job in the environment `staging-dev`. Without the role, a Dev run checks and builds and skips publishing with a notice, so the caller can merge before the role exists; a fork never publishes a Dev build. The Dev branch rule runs first in the verify job. On a Dev branch a newer push cancels an older run's verify and build jobs; Dev publishes queue per workflow, branch and tool and are never cancelled once started. Leave tools with a server module or a grandfathered name out of the Dev caller; their Dev build fails saying so. Branch names that differ only in letter case may share a GitHub concurrency group (GitHub compares group names case-insensitively). `pull_request_target` runs are refused on every ref. `main` and `preview/<channel>` runs behave as before. Callers: a separate workflow on `push: branches: ['**', '!main', '!preview/**', '!gh-readonly-queue/**', '!dependabot/**', '!renovate/**']` plus `workflow_dispatch`, no path filters (`docs/CLIENT_REPO_SETUP.md` section 4).
  - Optional, for the portal's later "Merged from" note: `--merge-source` (workflow input `merge-source: true`, `main` only, off by default) records, on a build of a merge commit, `mergedFrom: { commit, ref? }`: the second parent, and the merged branch when the merge title names one of this repository's own branches (a pull request from another owner records the commit only). It is not in the inventory, so the release ID and repeat pushes are unaffected, and the platform's registrar ignores it.
  - A Dev build whose file paths contain `--dev--` or `--next--` is refused. Plain and `next` builds get no new refusal.
  - `illustrata-check doctor --online`, for a repository whose workflows pass `dev-role-arn`: `ILLUSTRATA_DEV_PUBLISH_ROLE_ARN` and the `staging-dev` environment (deployment branches exactly `*` and `**/*`, no tags). A missing variable is a note; a missing `staging-dev` is a note until the variable is set and a failure after; other deployment branches always fail.
  - Dev caller jobs carry `if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')`, so a manual run on `main` or `preview/**` publishes nothing; `illustrata-check doctor` fails a job that passes `dev-role-arn` without it, recognises Dev callers (no longer reporting them as a tool's release job or as preview workflows) and notes tools with no Dev job. Without a Dev role a run says: "This workflow passes no dev-role-arn (or passes ILLUSTRATA_DEV_PUBLISH_ROLE_ARN, which is empty), so the Dev build was checked but not published."
  - `KNOWN_RELEASE_CHANNELS` is `next, dev`; the new `PREVIEW_RELEASE_CHANNELS` (`next`) is what `preview/<channel>` and `illustrata-check doctor` use.

  Release note: publish 0.8.0 only after the platform's staging registrar accepts `dev` names and a Dev `source` (`packages/db/src/release-names.ts`: `dev` in `KNOWN_RELEASE_CHANNELS`, and `validateReleaseSource` taking `refs/heads/<branch>` for `dev`); until then a Dev build is refused at registration. Plain and `next` releases need nothing new. The shared AGENTS.md section changes: run `npx illustrata-sdk sync` after upgrading.

## 0.7.0

### Minor Changes

- Products that answer from their PDF product, where the platform has it enabled (staging only today, behind a release flag, for staff-only tools with made-up data). Such a product carries `requestContract: { definitionKey, contractVersion }` in the tool's config; a screen module then sends that PDF product's own request and reads its answer. A product without the field behaves exactly as before.

  - `CalculatorProduct.requestContract?`, `CalculatorRequestContract`, and a `contract?: CalculatorRequestContract | null` option on `runtime.calculate`, in `@illustrata/client-sdk/contract`.
  - `requestContracts: true` in `illustrata.config.ts` builds the runtime that adds `?contract=<definitionKey>&contractVersion=<contractVersion>` to a call that declares `{ contract }` matching the product's own `requestContract`, and rejects a declared contract the product does not have (none, another key or version, or a rates call) before sending, with a `RequestContractError`. A call that declares no contract is sent with the same URL, body and headers as before, whatever the product. Without the option `contract` is ignored and the release is byte-for-byte what 0.6.0 built, apart from the SDK version comment. Product-backed tools only.
  - `@illustrata/client-sdk/products`: `requestContractOf(product)` and `usesEngine(product)`. `parseProduct` is unchanged.
  - New entry point `@illustrata/client-sdk/calls`: `readCalculationAnswer`, `readOutputs`, `readPdf` read a Spark answer and a PDF release's answer (version 1 `response_data.outputs`, version 2 `runs.<run>`). `describeCalculationError(error, { signal })` maps what `calculate` throws to a `kind` (by public code first: `not-supported` only for `PRODUCT_NOT_SUPPORTED`, `upstream-rejected` for Spark's refusals passed on, `busy`, `rate-limited`, `not-ready`, `aborted` only when no answer arrived, `contract-mismatch` for a `RequestContractError`, ...), the code, `retryable`, `retryAfterSeconds` (the body's value, then the error's, then `retryAfterDefault`: 5 s for `RATE_LIMITED`, 60 s for another 429, 30 s for a 503) and `fieldErrors`, without reading server text.
  - The release build refuses a product-backed tool whose bundled code declares request contracts (mentions `requestContract`, `requestContractOf`, `usesEngine` or `definitionKey` outside comments) when its config does not set `requestContracts: true`, so no such release can be built, checked or published; `illustrata-check doctor` reports it as missing. The option on with nothing declaring is a warning. A rates call that declares a contract is rejected however `rates` is written (trimmed, any case).
  - `illustrata-check drift` reports an opt-in runtime module the other copy lacks (`request-contracts.ts`) as a note, not drift.
  - Preview: `createLiveRuntime` sends `format: "pdf"` as `both`, like a release (it used to pass `pdf` through and fail on the binary answer). With the new `{ requestContracts: true }` argument (`<StagingPreview requestContracts />`) it treats declared contracts as such a release does; without it, it ignores them. Its errors carry `status`, `code`, `rawBody`, `requestId` and `retryAfterSeconds`. The products panel accepts `requestContract`; the development bridge forwards `Retry-After`.
  - Docs: `HOST_CONTRACT.md` "Products that answer from their PDF product" (requests, answers, errors, the 409 symptom). Corrected: screens get no input mappings (the UI sends Spark's own input names), in `HOST_CONTRACT.md` and `PORTAL_SETUP.md`.

  Release note: publish 0.7.0 only after the platform side (request contracts on the screen routes, refusing `contract` on any call that would run on Spark) is deployed to staging.

  Upgrading changes no release bytes but the version comment: checked by installing 0.6.0 and 0.7.0 from `npm pack` into two client repositories, and on the fixtures and 14 calculators (`docs/VERIFICATION.md`). The shared AGENTS.md section changes: run `npx illustrata-sdk sync` after upgrading.

## 0.6.0

### Minor Changes

- Release channels. A run on `preview/<channel>` (known channels: `next`) builds and publishes each tool as `<clientKey>--<channel>--<tool>` (in `release.json`, `assets/calculator.json` and the name compiled into `widget.js`, so the release ID differs from `main`'s), in the GitHub environment `staging-preview-screens` with the new `preview-role-arn` input (`ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN`). `publish-release.yml` picks the channel, environment and role from the run's own ref and refuses any ref but `main` and `preview/<channel>`; `illustrata-release publish` now needs `GITHUB_REF` and refuses a release whose name does not match it. New `--channel <name>` and `--channel-from-ref` options on `illustrata-release validate`/`build` and `illustrata-check release`/`screenshots`; without them every build is the plain name, and its files match 0.5.0 apart from the SDK version comment at the top of `widget.js` (so the release ID changes, as with every SDK version). Channel builds refuse grandfathered names and server modules, and every build refuses a manifest whose `embedType` already reads as a channel name. `client-ci.yml` also validates and smoke-tests each tool as the channel build on a push to `preview/<channel>` or a pull request into one. `illustrata-check doctor` checks the preview triggers, `preview-role-arn`, and with `--online` the preview variable and both environments' deployment branches (`staging-candidates`: exactly `main`; `staging-preview-screens`: exactly the known channels' branches, recommended, or `preview/*` with a warning). Callers run CI and publishing on pushes to `preview/**`. Needs the platform's release-channel support live in staging and production, and the repository's preview role, before a preview branch publishes.

## 0.5.0

### Minor Changes

- 27023c9: Support a client repository that holds its screens and its PDF products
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

## 0.4.0

### Minor Changes

- dc6b2f9: Add the reusable CI workflow `client-ci.yml` and `illustrata-check doctor`.
  A client repository's `ci.yml` now calls `client-ci.yml` (about ten lines)
  instead of copying the CI: it finds the tools (`illustrata-check tools`, the
  root or every `tools/<tool>/`), runs `npm run ci`, `illustrata-check sync
--strict` and a template guard (`illustrata-check template-guard`: fails while a
  tool keeps the template's clientKey `example`, unless the repository is a
  GitHub template), then per tool the boundaries check, manifest validation and
  release smoke test, a removal check per product folder, and screenshots on pull
  requests. `illustrata-check doctor` is a setup preflight (manifests, the CI and
  per-tool release workflows, CODEOWNERS, `.gitignore`, `.env.local`; with
  `--online`, the SDK version on npm and the repository's variables, environment
  and ruleset through the GitHub CLI). `illustrata-check sync` already keeps the
  `client-ci.yml@v<version>` reference in step. `boundaries --dir .` now checks
  exactly like `boundaries` without `--dir`.
- dc6b2f9: Support several tools in one client repository (`tools/<tool>/` with a
  root `shared/` folder). `illustrata-check boundaries`, `removal`, `release`
  and `screenshots` take `--dir <tool dir>`: the tool's config is used before
  the root one, `checks` paths resolve from the tool, and `removal` runs the
  boundaries check and build for that tool. With `--dir`, the boundaries check
  adds a `shared` zone (any tool zone except `contract` may import it; it imports
  only itself and is checked too) and still forbids importing another tool.
  `publish-release.yml` names its artifact after `tool-dir`, so one workflow run
  can publish several tools, and `pr-screenshots.yml` gains a `tool-dir` input.
  Without `--dir` every command behaves as before; release bytes and format are
  unchanged.
- dc6b2f9: Remove the `create-client-ui` command and its starter files (`templates/client-ui/`).
  This removes a published bin: `npx -p @illustrata/client-sdk create-client-ui`
  no longer works. New client UI repositories start from the GitHub template
  repository `Illustration-innovators/client-ui-template` instead ("Use this
  template", then `npm install` and `npm run init`); `docs/CLIENT_REPO_SETUP.md`
  is rewritten around it and still covers converting an existing repository and
  adopting `client-ci.yml`. Existing client repositories are unaffected: they
  never depended on the bin at runtime, and the runtime, builder and release bytes
  are unchanged.
- dc6b2f9: Move the generic client UI rules into the shared AGENTS.md section
  (`docs/AGENTS_SHARED.md`): repository layouts (one tool at the root, or
  `tools/<tool>/` with `shared/`), the import zone table including `shared`,
  product module rules, more host contract detail (theme tokens, container
  queries, `shadowPropertyFallback()`, head-writing style libraries, per-tool
  Tailwind sources), delivery modes and saved cases, the placeholder contract
  policy, UI review markers and state bridge, pull request rules and where to
  read the SDK docs. A client repository's own AGENTS.md section can then hold
  only client-specific facts. Run `npx illustrata-sdk sync` after upgrading;
  documentation only, release bytes are unchanged.

### Patch Changes

- dc6b2f9: `illustrata-release build` and `illustrata-check release` in a repository with
  no commits now say "A release build needs at least one commit: the release
  records its source commit. Commit first." instead of git's raw `ambiguous
argument 'HEAD'` error. Commit resolution, `GITHUB_SHA` precedence and release
  bytes are unchanged.
- 6912980: Document staging live Hosted Tool reviews, real calculation access and review-only state restoration without changing runtime or release formats.
- 36e7f08: Document optional synthetic UI review authoring: stable semantic markers,
  versioned fixture/state contracts, access boundaries and scrolling/viewport
  verification. Add shared agent guidance; the readiness checklist a new
  repository starts with lives in the client UI template repository.
  This documentation-only change does not alter the runtime, builder, manifest or
  release bytes, and does not require existing client UIs to adopt the optional
  review feature. Review creation requires support in the target platform.

## 0.3.0

### Minor Changes

- 7e9bb4f: Public Hosted Tools get a browser-only workspace. When the platform sends
  `browserWorkspace` (public Hosted Tools), the runtime supplies
  `runtime.workspace` with `persistence: "browser"` and a `Guest` user: cases live
  in the visitor's tab only and match the server workspace's list, search,
  filters, sorting and dashboard columns. The server workspace now reports
  `persistence: "server"`. Manifests may declare the new `workspace-v1`
  capability (public or internal Hosted Tools). Needs the Illustrata platform
  release that accepts `workspace-v1` and sends `browserWorkspace` before any
  release declaring it is published.

## 0.2.0

- `create-client-ui <clientKey>`: writes a new client UI repository (template,
  example product module, preview, tests, CI with screenshots, release
  workflow, CODEOWNERS, AGENTS.md with the shared section) pinned to this SDK
  version. SDK CI scaffolds one and runs its checks on every change.
- `illustrata-check screenshots`: builds the release and saves a full-page PNG
  per product at phone and desktop width in real Chromium, with every request
  answered locally. Needs the new optional peer dependency `playwright`.
- Reusable `pr-screenshots.yml` workflow: runs it on pull requests and uploads
  the PNGs as an artifact linked from the run summary.
- `illustrata-check sync` and `illustrata-sdk sync` now keep every SDK workflow
  reference on the installed version, not only `publish-release.yml`.

## 0.1.1

- First release published by the `Publish SDK to npm` workflow through npm
  trusted publishing (OIDC, no token), with provenance. No code changes from
  0.1.0.
- The publish workflow skips a version that is already on npm, so pushing the
  tag of a hand-published version is harmless.

## 0.1.0

First release, extracted from the Illustrata calculators repository
(`main`, 2026-11-04) and the Mutual of Omaha client UI repository.

- Runtime, contract types, release format and publisher ported unchanged.
- Builder reads a tool directory instead of the calculators workspace layout,
  applies the repository's own Vite plugins and CSS options from
  `illustrata.config.ts`, replaces the PathWay special case with a
  `buildQuery` config hook, forces production mode regardless of `NODE_ENV`,
  and stamps each `widget.js` with the SDK version.
- Byte-identical releases to the calculators builder for all 16 calculators
  (docs/VERIFICATION.md).
- Checks: import boundaries, product removal, release smoke test in a
  simulated browser, workflow and AGENTS.md sync, runtime drift.
- Preview: Shadow DOM mount helper, staging bridge and staging preview panel,
  Tailwind Shadow DOM PostCSS fallback, product parsing and module resolution.
- Reusable `publish-release.yml` workflow and `illustrata-sdk upgrade`.
