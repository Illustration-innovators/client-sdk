---
"@illustrata/client-sdk": minor
---

A product-backed tool (`integration.type: "illustrata-products"`) can publish a server Calculator API module (`"api": { "entry": "src/api.ts" }`), as a standalone tool already could. Its module also exports `productRequests`, which names the product calls it needs; the platform makes them and passes the answers to `calculate` (`docs/HOST_CONTRACT.md`, "The server Calculator API module"). The release build now refuses a module that does not export `contractVersion` and `calculate`, and, for a product-backed tool, `productRequests`; the platform already refused to run a module without the first two. Preview and Dev builds still refuse server modules. Tools without `api` build the same bytes as before, apart from the SDK version comment.

Release note: a product-backed module needs the platform's support for product calls in the Calculator API (illustrata_monorepo PR 1328) in each environment that serves it.
