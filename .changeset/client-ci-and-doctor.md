---
"@illustrata/client-sdk": minor
---

Add the reusable CI workflow `client-ci.yml` and `illustrata-check doctor`.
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
