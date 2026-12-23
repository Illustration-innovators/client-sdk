---
"@illustrata/client-sdk": patch
---

Release builds work on Windows. The builder recognises its generated entry by a path with backslashes, so `illustrata-release build` and `illustrata-check release` no longer fail there with `Could not resolve entry module "__widget_entry__.js"`. The request-contract check skips `node_modules` and the SDK's own code by either kind of path, so on Windows it no longer refuses a tool that only imports `@illustrata/client-sdk/products`. Builds on macOS and Linux are unchanged.
