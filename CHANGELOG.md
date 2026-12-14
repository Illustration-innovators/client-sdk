# @illustrata/client-sdk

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
