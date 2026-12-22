# @illustrata/client-sdk

Tools for building client UIs that run on the Illustrata platform: the runtime
every release ships with, the release builder and publisher, the contract
types, local preview with live staging results, and the checks that keep a
client repository safe to change.

A client UI repository (for example `mutualofomaha-ui`) installs this package,
builds its UI into one self-contained bundle, and publishes it to Illustrata's
staging release bucket. An Illustrata admin then selects, tests and approves
the release in the admin portal. Nothing here can activate a release or reach
production.

## Install

```bash
npm install --save-dev --save-exact @illustrata/client-sdk
```

It installs from the public npm registry with no token. React 18, Vite 7 and
`@vitejs/plugin-react` 4 are peer dependencies: the client repository provides
them.

## Commands

| Command | What it does |
| --- | --- |
| `illustrata-release validate` | Checks `calculator.manifest.json` and `illustrata.config.ts` against the platform's rules |
| `illustrata-release build` | Builds `widget.js`, `assets/calculator.json` and `release.json` under `dist/widget-releases/<embedType>/<releaseId>/`; every file the build read must come from the tool, the shared and contracts folders, `node_modules` or the SDK runtime (an error once `layout` is set, else a warning) |
| `illustrata-release publish` | Uploads one built release to the staging bucket, write-once, `release.json` last (CI only); from `main` only plain names, from `preview/<channel>` only that channel's names, from any other branch only that branch's Dev build |
| `--channel <name>` (`--branch <name>` with `dev`), `--channel-from-ref` | On `illustrata-release validate`/`build` and `illustrata-check release`/`screenshots`: build the channel name `<clientKey>--<channel>--<tool>`, named or taken from `GITHUB_REF`. Without either, always the plain name (see Channels and the Dev lane) |
| `illustrata-release build --merge-source` | On a plain build of a merge commit, also record the merged branch's commit (and name, when the merge title gives it and it is this repository's own branch, not a fork's) as `mergedFrom` in `release.json`. Information only; the release ID is unchanged |
| `illustrata-check release` | Builds the release and mounts it in a simulated browser: Shadow DOM, stylesheet, no uncaught errors |
| `illustrata-check screenshots` | Builds the release and saves a full-page PNG per product at phone and desktop width in Chromium (needs `playwright` as a dev dependency) |
| `illustrata-check boundaries` | Import rules: the template never imports a product, products never import each other; with `--dir`, tools import only `shared/` and never each other; with `layout.contractsDir`, tools and `shared/` may also import the contracts folder. Each refusal names the rule |
| `illustrata-check styles` | A tool's stylesheets (and the shared and contracts folders') limit Tailwind with `source(none)` and import nothing from outside them; with `--dir` (a warning unless `layout` is set) |
| `illustrata-check removal <product>` | Deletes a product module and proves the UI still typechecks, tests and builds (`checks.removal.typecheckCommand` / `testCommand` choose the commands) |
| `--dir <tool dir>` | On `illustrata-release validate`/`build` and `illustrata-check boundaries`/`removal`/`release`/`screenshots`/`styles`: run for one tool of a multi-tool repository (`tools/<tool>/`). Without it the tool is the repository root |
| `illustrata-check tools [--json] [--products]` | Lists the repository's tool directories (`.` for a root tool, else `tools/<tool>`, or `<layout.toolsDir>/<tool>`); `--products` pairs each with its product folders. The CI matrices come from it |
| `illustrata-check template-guard` | Fails while a tool keeps the template's placeholder clientKey `example` (setup script not run); a template repository passes `--template` |
| `illustrata-check doctor [--online]` | Setup preflight: manifests, CI and release workflows per tool, CODEOWNERS, `.gitignore`, `.env.local`. `--online` also checks the SDK version on npm and, through the GitHub CLI, the repository variables, environment and ruleset; with a preview channel also `ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN` and that `staging-candidates` and `staging-preview-screens` deploy only from `main` and the channel branches (`preview/next`; `preview/*` is accepted with a warning); with Dev builds (a workflow passing `dev-role-arn`) also `ILLUSTRATA_DEV_PUBLISH_ROLE_ARN` and that `staging-dev` deploys from the branch patterns `*` and `**/*` only. A missing variable is a note; a missing `staging-dev` is a note until that variable is set, then a failure. Exits 1 when something is missing |
| `illustrata-check sync` | The SDK workflow references and AGENTS.md shared section match the installed SDK |
| `illustrata-check drift <dir>` | The SDK runtime matches another copy of it (the calculators repository's, until it migrates); an opt-in runtime module the other copy lacks (`request-contracts.ts`) is a note, not drift |
| `illustrata-sdk upgrade <version>` | Installs an exact SDK version and updates the workflow reference and AGENTS.md together |
| `illustrata-sdk sync` | Rewrites the workflow reference and AGENTS.md shared section to the installed version |

## The Dev lane: branch, build, switch

Every branch other than `main` (and `preview/**`) builds and publishes its
own Dev build to staging, without touching what is live:

1. **Branch and push.** `git switch -c ledger-columns`, commit, push. The
   repository's Dev workflow (section 4 of
   [docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md)) runs the checks and
   builds each tool as `<clientKey>--dev--<tool>`, for example
   `acme--dev--illustration`. All branches share that one Dev name; the
   build keeps the branch in a small file, `assets/build-source.json`
   (`{"version":1,"ref":"refs/heads/ledger-columns"}`), so each branch has its
   own release ID.
2. **Build.** When the checks pass the build is published to staging, and the
   run summary says: In the staging portal, open the client's Dev tool, press
   "Switch to branch…" and pick `ledger-columns`. Push again with the same
   files (for example after undoing a change) and nothing new is published:
   "Same as build 41: nothing new to publish. In the portal, switch to
   branch ledger-columns and pick build 41." The branch's newest build in
   the portal is then not your latest push, so pick the build it names.
   Push a change and you get a new build of the same branch. A
   newer push cancels an older push's checks and build, never a publish that
   has started; a manual run never cancels a push's checks and build. A run
   whose commit is no longer the branch's head publishes nothing.
3. **Switch.** In the staging portal, open the client's Dev tool, press
   "Switch to branch…" and pick the branch. The screens (and the PDF
   products, when the repository has them) move to that branch's newest
   build. Reload the Dev tool to see it.
4. **Ship.** When the work is approved, merge it into `main`. `main` builds
   the Live release (`<clientKey>--<tool>`), which staff check on the staging
   Live tool and approve for production as before. Dev builds never reach
   production.

Branch names: 1 to 200 characters, not `main`, not `preview/…`, and no
control, bidirectional, zero-width or other invisible formatting characters.
A refused name fails the run with `Branch "<name>" cannot publish a Dev build:
<reason>. Rename the branch and push again.` Branch names and commit titles
are shown in the portal: never put client people's names or data in them.
Branches that get no Dev build: `main`, `preview/…`, `gh-readonly-queue/…`,
`dependabot/…` and `renovate/…`. A branch cut before the repository's Dev
workflow was merged into `main` needs `main` merged in first. After checking
a hotfix on a shared Dev tool, switch the tool back. Until the repository has
its Dev role (`ILLUSTRATA_DEV_PUBLISH_ROLE_ARN`), a branch push is checked
and built but not published, with a notice.

## Channels

`main` publishes each tool under its plain name, `<clientKey>--<tool>`. Any
other branch publishes a Dev build, `<clientKey>--dev--<tool>` (above). A
preview branch `preview/<channel>` (known channels: `next`) publishes it as
`<clientKey>--<channel>--<tool>`, for example `avocet--next--illustration`:
a separate tool in staging that production refuses. The reusable publish
workflow takes the channel, the GitHub environment (`staging-candidates`,
`staging-preview-screens` or `staging-dev`) and the AWS role (`role-arn`,
`preview-role-arn` or `dev-role-arn`) from the run's own branch, and refuses
tags and pull request refs; the publisher checks the name (and for a Dev
build, the branch in `assets/build-source.json`) against the branch again. A
build without `--channel`/`--channel-from-ref` is byte-for-byte what it was
before channels, and plain and `next` builds are byte-for-byte what 0.7.0
built. See [docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md)
section 12.

## Package entry points

| Import | For |
| --- | --- |
| `@illustrata/client-sdk/contract` | `IllustrataCalculatorRuntime`, manifest and workspace types |
| `@illustrata/client-sdk/products` | Variant kinds, product parsing and module resolution that fails closed; `requestContractOf` / `usesEngine` for products that answer from their PDF product |
| `@illustrata/client-sdk/calls` | Reading what `runtime.calculate` returns (`readCalculationAnswer`, `readOutputs`, `readPdf`: Spark answers and PDF releases of version 1 and 2) and throws (`describeCalculationError`) |
| `@illustrata/client-sdk/config` | `defineIllustrataConfig` for `illustrata.config.ts` |
| `@illustrata/client-sdk/postcss` | `shadowPropertyFallback()`, needed for Tailwind v4 inside a Shadow DOM |
| `@illustrata/client-sdk/preview` | `mountPreview`, `StagingPreview`, `createLiveRuntime` for the local preview page |
| `@illustrata/client-sdk/preview/bridge` | `illustrataDevelopmentBridge()` Vite plugin that sends preview calculations to staging |

The runtime itself (`src/runtime`) is not imported by client code. The builder
compiles it into every release.

## Products that answer from their PDF product

Only where the platform has this enabled (staging only today, behind a
release flag, for staff-only tools with made-up data). A product linked to a
tool may then answer from its connected PDF product instead of from Spark
directly; its entry in `runtime.products` carries
`requestContract: { definitionKey, contractVersion }`. Every other product
behaves as before.

- A product module's adapter branches on `requestContractOf(product)` (the
  runtime's product): with a contract it sends the PDF product's own request,
  without one Spark's input names as today.
- Every call that sends a PDF product's request declares it:
  `runtime.calculate(slug, body, { contract: requestContractOf(product) })`.
  With `requestContracts: true` in `illustrata.config.ts` the release adds
  `?contract=<definitionKey>&contractVersion=<contractVersion>` to exactly
  those calls, and rejects a declared contract the product does not have
  before sending. A call that declares none is sent as before. Without the
  option the release is byte-for-byte what 0.6.0 built (apart from the
  version comment) and ignores `contract`.
- `@illustrata/client-sdk/calls` reads either answer and maps errors
  (including 409 `PRODUCT_NOT_SUPPORTED` and the busy 429/503 answers) to a
  `kind` and a retry delay.
- A product-backed tool whose bundled code declares contracts (mentions
  `requestContract`, `usesEngine` or `definitionKey`) cannot be built
  without the option; `doctor` reports it. The option on with nothing
  declaring is a warning.

See [docs/HOST_CONTRACT.md](docs/HOST_CONTRACT.md) "Products that answer from
their PDF product".

## Setting up a client repository

A new client UI repository starts as a copy of the private template repository
`Illustration-innovators/client-ui-template` (Illustrata grants access): use
the template, `npm install`, `npm run init`, `npm run check`, commit (with
`package-lock.json`), Illustrata adds the repository's publish role, then
apply the GitHub settings. See
[docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md), which also covers
converting an existing repository. A finished repository has an
`illustrata.config.ts` with its build plugins, a ten-line CI workflow that
calls this repository's [`client-ci.yml`](.github/workflows/client-ci.yml)
(verify, per-tool checks, product removal, pull request screenshots), a
release workflow with one job per tool calling
[`publish-release.yml`](.github/workflows/publish-release.yml), a GitHub
environment and variables (a second environment and role variable for a
preview channel), a ruleset on `main`, and the shared AGENTS.md
section from `npx illustrata-sdk sync`.

### Screens and PDF products in one repository

A client repository can also hold its PDF products
(`@illustrata/illustrations-kit`). The root `illustrata.config.ts` then sets
`layout` (`toolsDir`, `sharedDir`, `contractsDir`, for example `ui`,
`ui/shared`, `contracts`) and `checks.removal.typecheckCommand` /
`testCommand`, and its workflows pass `ci-command: npm run ui:ci`, so UI CI
never needs the PDF tooling. Every setting defaults to today's behaviour. See
[docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md) section 3.

## Guarantees

- **Same bytes as the calculators repository.** For identical sources the
  builder produces byte-identical releases to the calculators repository's own
  builder. Checked on all 16 calculators: [docs/VERIFICATION.md](docs/VERIFICATION.md).
- **Same release format the platform verifies.** `release.json`, the
  descriptor and the inventory are unchanged from the platform's runtime
  contract version 1.
- **Opt-in runtime changes.** A runtime addition that changes what a release
  sends (`requestContracts`) is compiled only into a tool that opts in, and
  new helper exports are tree-shaken from a UI that does not use them, so
  upgrading to 0.7.0 or 0.8.0 alone changes no release bytes but the version comment
  (checked on installed packages: [docs/VERIFICATION.md](docs/VERIFICATION.md)).
- **Every release says which SDK built it.** `widget.js` starts with
  `/*! @illustrata/client-sdk <version> */`.

## Versioning

Semantic versions, managed with Changesets (`npx changeset`). A major version
means a runtime contract change or a change that needs a newer platform; its
changelog entry says which platform change must ship first. Any runtime or
builder change changes release bytes for repositories that upgrade, so client
repositories pin an exact version and upgrade deliberately.

## Docs

| File | Covers |
| --- | --- |
| [docs/UI_REVIEWS.md](docs/UI_REVIEWS.md) | Optional annotation-review authoring: markers, synthetic fixtures, state restoration and readiness checks |
| [docs/HOST_CONTRACT.md](docs/HOST_CONTRACT.md) | What a client UI receives from the host and may do |
| [docs/RELEASE_PATH.md](docs/RELEASE_PATH.md) | From merge to production, and who does what |
| [docs/PORTAL_SETUP.md](docs/PORTAL_SETUP.md) | Configuring a client's products and tools in the admin portal |
| [docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md) | Starting a client UI repository from the template, or converting one |
| [docs/AGENTS_SHARED.md](docs/AGENTS_SHARED.md) | The shared section every client repository's AGENTS.md carries |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | Evidence that the builder matches the calculators repository byte for byte |
| [AGENTS.md](AGENTS.md) | Rules for changing this repository |
