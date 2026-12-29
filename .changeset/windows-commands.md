---
"@illustrata/client-sdk": patch
---

More of the commands work on Windows. Builds and checks on macOS and Linux are unchanged.

- `illustrata-sdk upgrade` and the npm version check of `illustrata-check doctor --online` start npm there; before, `upgrade` failed with `spawnSync npm ENOENT` and `doctor` said npm was not available.
- The release build's module-graph check and the boundaries check compare long path names in their stored letter case. Before, a repository reached through a short name (`C:\Users\LONGNA~1\...`) passed the module-graph check whatever the release read, and one reached in another letter case had its own `illustrata.config` refused.
- `illustrata-check styles` refuses a stylesheet path on another drive.
- `illustrata-check sync`, `drift` and `doctor` accept files checked out with CRLF line endings, and `illustrata-sdk sync` keeps a file's line endings.
- `illustrata-check removal --dir` prints its paths with forward slashes.
