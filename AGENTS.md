# client-sdk - Agent Operating Instructions

Last updated: 2026-11-11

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
| `src/contract`, `src/products`, `src/preview`, `src/postcss`, `src/config.ts` | Types and helpers client repositories import | Breaking a type is a breaking change |
| `.github/workflows/publish-release.yml` | Reusable workflow every client repository calls | Security-relevant |
| `docs/AGENTS_SHARED.md` | Copied into every client repository's AGENTS.md | Changes what every client's agents are told |
| `docs/UI_REVIEWS.md` | Optional UI review authoring contract (the starter readiness checklist lives in the `client-ui-template` repository) | Keep platform compatibility and unimplemented client work explicit |

## Rules

- **Release format.** `release.json`, the descriptor key order and normalization,
  the inventory and the release ID must stay byte-compatible with the platform
  registrar (Illustrata monorepo `packages/db/src/calculator-definition.ts`
  and `packages/db/src/calculator-releases.ts`). Never add a field. A format
  change is a platform change first, in the registrar, the admin's staging
  approval import, the backend and the production maintenance image.
- **Runtime.** The runtime was copied from the calculators repository's
  `tooling/widget-runtime` and must stay equal to it until the calculators
  repository adopts this SDK (`illustrata-check drift`). Change both, or
  neither. Runtime changes are runtime contract changes when they alter what
  the host sends or what a UI receives.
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
  `preview-role-arn`); every other ref is refused. A build without
  `--channel`/`--channel-from-ref` must stay byte-identical to a build from
  before channels. `KNOWN_RELEASE_CHANNELS` follows the platform's list
  (monorepo `packages/db/src/release-names.ts`): add a channel there first.
  Channel builds never carry a server module.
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
