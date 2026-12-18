# client-sdk - Agent Operating Instructions

Last updated: 2026-12-15

This repository is shared by every Illustrata client UI repository and, later,
the calculators repository. A change here reaches every client that upgrades.
Read this file before changing anything.

## What lives where

| Path | What it is | Change risk |
| --- | --- | --- |
| `src/runtime/` | Runtime compiled into every release (bootstrap, Shadow DOM mount, theme, platform HTTP and workspace clients) | Highest: changes release bytes and behaviour for every client |
| `lib/descriptor.mjs`, `lib/release.mjs` | Manifest rules, canonical descriptor, release identity | Must match the platform registrar exactly |
| `lib/build.mjs` | The release builder | Changes release bytes |
| `lib/publish.mjs` | The staging publisher | Security-relevant |
| `lib/channel.mjs` | Release channel names, the ref rule and the publish guard | Security-relevant; must match the platform's `release-names.ts` |
| `lib/checks/` | Boundaries, styles (Tailwind and stylesheet scope), sources (the release build's module-graph and config-input check), removal, smoke test, sync, drift | Client CI and the publish workflow depend on them |
| `src/runtime/request-contracts.ts` | Runtime addition compiled only into a tool with `requestContracts: true`: `?contract=` on calls for products with `requestContract` | Changes what those releases send; must leave a product without the field untouched |
| `src/contract`, `src/products`, `src/calls`, `src/preview`, `src/postcss`, `src/config.ts` | Types and helpers client repositories import | Breaking a type is a breaking change |
| `.github/workflows/publish-release.yml` | Reusable workflow every client repository calls | Security-relevant |
| `docs/AGENTS_SHARED.md` | Copied into every client repository's AGENTS.md | Changes what every client's agents are told |
| `docs/UI_REVIEWS.md` | Optional UI review authoring contract (the starter readiness checklist lives in the `client-ui-template` repository) | Keep platform compatibility and unimplemented client work explicit |

## Rules

- **Release format.** `release.json`, the descriptor key order and normalization,
  the inventory and the release ID must stay byte-compatible with the platform
  registrar (Illustrata monorepo `packages/db/src/calculator-definition.ts`
  and `packages/db/src/calculator-releases.ts`). Never add a field the
  platform does not already define or ignore. A format change is a platform
  change first, in the registrar, the admin's staging approval import, the
  backend and the production maintenance image. The two optional fields
  0.8.0 writes: `source` on Dev builds (the platform's `validateReleaseSource`
  shape, which needs `dev` support there) and `mergedFrom` on opt-in plain
  builds (`validateArtifactManifest` keeps only the fields it knows, so the
  registrar ignores it until the platform reads it; never inside `build` or
  `source`, whose keys it checks strictly).
- **Runtime.** The runtime was copied from the calculators repository's
  `tooling/widget-runtime` and must stay equal to it until the calculators
  repository adopts this SDK (`illustrata-check drift`). Change both, or
  neither. Runtime changes are runtime contract changes when they alter what
  the host sends or what a UI receives.
- **Opt-in runtime additions.** A runtime feature that changes what a release
  sends goes in its own module, compiled in only when the tool's
  `illustrata.config` asks for it (as `requestContracts` does in
  `lib/build.mjs`), and is listed in `OPT_IN_RUNTIME_MODULES`
  (`lib/checks/drift.mjs`), which the drift check reports as a note while
  the calculators repository lacks it. Helpers client code imports
  (`src/products`, `src/calls`) only gain new exports: never change what an
  existing export does or bundles, so a UI that does not use the new ones
  bundles the same bytes. An SDK upgrade alone must change no release bytes
  but the version comment. Verify both ways: the pinned fixture release IDs
  in `tests/request-contracts.test.mjs` (including `fixtures/products-client`,
  which imports the products helpers), and real client repositories built
  with the previous and the new SDK each installed from `npm pack` into the
  repository's `node_modules` (a build that imports `lib/build.mjs` from a
  checkout uses the client's installed helpers, not the new ones, and proves
  only the builder and runtime). Record the result in `docs/VERIFICATION.md`.
- **Byte identity.** After any change to `src/runtime` or `lib/build.mjs`,
  rebuild every calculator in the calculators repository with this SDK and with
  the calculators builder, and compare release IDs (docs/VERIFICATION.md). A
  difference must be intended and recorded.
- **Workflows.** Pin every action to a full commit SHA with a `# vX.Y.Z`
  comment. Grant `id-token: write` only to the job that assumes a role. Install
  with `npm ci --ignore-scripts` on any runner that will hold credentials.
  The publish workflow must never take or pass secrets.
- **Public repository.** This repository and package are public. Never commit
  credentials, AWS account IDs, bucket names, role ARNs, internal hostnames
  beyond the public API, or client data. Client names appear only in examples
  that are already public.
- **Channels.** The channel, the GitHub environment and the AWS role are
  chosen from the run's own ref (`github.ref` / `GITHUB_REF`), never from a
  workflow input or a repository file: `refs/heads/main` publishes plain
  names (`staging-candidates`, `role-arn`); `refs/heads/preview/<channel>`
  publishes `<clientKey>--<channel>--<tool>` (`staging-preview-screens`,
  `preview-role-arn`); any other branch publishes the Dev build
  `<clientKey>--dev--<tool>` (`staging-dev`, `dev-role-arn`; without it the
  build is checked, not published); tags, pull request refs and
  `pull_request_target` are refused. A build without
  `--channel`/`--channel-from-ref` must stay byte-identical to a build from
  before channels, and plain and `next` builds byte-identical to 0.7.0's
  (the pinned IDs in `tests/dev-lane.test.mjs`). `KNOWN_RELEASE_CHANNELS`
  follows the platform's list (monorepo `packages/db/src/release-names.ts`):
  add a channel there first. Channel builds never carry a server module.
- **Dev builds.** The Dev branch rule (`devRefProblem` in `lib/channel.mjs`),
  its messages and its test table are shared with the platform and the PDF
  toolkit; change all three together. Only a Dev build carries
  `assets/build-source.json` (exactly `{"version":1,"ref":"refs/heads/<branch>"}`
  and a newline) and `source`; repeat-push comparison ignores `source` like
  `build` and `sourceCommit`. `mergedFrom` (plain builds, opt-in) stays
  outside the inventory. Branch text in any message or log is escaped
  (`escapeRefusedCharacters`); in the run summary also Markdown-escaped.
- **Versions.** Every user-visible change gets a changeset (`npx changeset`).
  Breaking changes are majors, with the required platform change named.
- **No client code.** Nothing specific to one client belongs here. Client
  behaviour lives in that client's repository; platform behaviour in the
  Illustrata monorepo.
- **UI review guidance.** Keep the fixture/event/marker contract in
  `docs/UI_REVIEWS.md` and shared agent requirements in `docs/AGENTS_SHARED.md`.
  The starter checklist now lives in the template repository
  (`client-ui-template`, `docs/UI_REVIEWS.md`), not in this package. Document
  platform prerequisites and distinguish generated guidance from implemented
  client review support. Do not change runtime or release contracts as part of
  a documentation-only update.

## Verification

```bash
npm run ci          # typecheck, build, tests (including a real Tailwind fixture build and smoke test)
npm pack --dry-run  # package contents
```
