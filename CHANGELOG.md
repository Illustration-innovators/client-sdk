# @illustrata/client-sdk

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
