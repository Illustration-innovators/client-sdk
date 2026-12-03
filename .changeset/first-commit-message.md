---
"@illustrata/client-sdk": patch
---

`illustrata-release build` and `illustrata-check release` in a repository with
no commits now say "A release build needs at least one commit: the release
records its source commit. Commit first." instead of git's raw `ambiguous
argument 'HEAD'` error. Commit resolution, `GITHUB_SHA` precedence and release
bytes are unchanged.
