---
"@illustrata/client-sdk": minor
---

Support several tools in one client repository (`tools/<tool>/` with a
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
