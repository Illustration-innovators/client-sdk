# Host contract

What a client UI receives from the Illustrata host, and what it may do. This
is runtime contract version 1.

## How a release runs

1. A page (or Illustrata Hosted Tool) loads the stable Illustrata loader with a
   credential: an embed token, a frame session or a Hosted Tool slug.
2. The loader asks the platform which release is selected for that credential
   and loads its `widget.js`, checked against its SHA-384 integrity.
3. The runtime inside `widget.js` fetches the tool's config (products, theme,
   optional launch context, user and workspace), checks the release name
   matches, creates an open Shadow DOM, applies the theme as CSS variables and
   renders `Calculator` with a `runtime` prop.

## What the UI exports

`src/index.ts` (or the `entry` in `illustrata.config.ts`) exports:

- `Calculator`: a React component taking `{ runtime, host }`.
- `CALCULATOR_CSS`: one string with every style the UI needs.

## What the UI receives: `runtime`

```ts
interface IllustrataCalculatorRuntime {
  products: CalculatorProduct[];             // the products linked in the portal
  launchContext?: Record<string, unknown> | null; // secure launches only
  workspace?: CalculatorWorkspace;           // saved cases, when the tool provides them
  calculate<T>(productSlug: string, inputs: Record<string, unknown>,
               options?: { endpoint?: string; format?: "json" | "pdf" | "both"; signal?: AbortSignal }): Promise<T>;
  reportError(error: unknown, context?: Record<string, unknown>): void;
}
```

Types: `@illustrata/client-sdk/contract`.

- `calculate` posts the inputs (the whole JSON body) to the product's
  endpoint on the platform. For a product without `requestContract` the
  platform sends them to Spark unchanged: screens (embeds, iframes, Hosted
  Tools) get no input mappings, so the UI sends Spark's own input names. It
  applies the product's output mappings and, for PDF formats, merges PDFs.
  `format: "pdf"` is sent as `both`, so the answer is always JSON (with
  `pdf.data` for a PDF). A product with `requestContract` answers from its
  PDF product instead (below). The UI never sees Spark or its credentials.
- `endpoint` names a role configured on the product in the portal. Without
  it, the call uses the product's main endpoint (role `primary`, the admin's
  "PDF Endpoint URL"). A role the manifest does not declare will not be
  configured. PORTAL_SETUP.md maps roles to admin fields.
- `workspace` exists only when the tool's access mode supplies it:
  - Internal Hosted Tools opened by Illustrata staff: `persistence: "server"`,
    the signed-in staff user, cases saved on the platform.
  - Public Hosted Tools: `persistence: "browser"`, user `Guest`. Cases live in
    the visitor's browser tab only; a refresh or new tab starts empty and
    nothing reaches the platform. List, search, filters, sorting and the
    dashboard columns behave as on the server.
  - Embeds and SAML Hosted Tools: none.

  `requiredCapabilities` in the manifest restricts where a UI may be selected:
  `workspace-v1` allows public and internal Hosted Tools, `staff-workspace-v1`
  internal ones only. A later release may change `staff-workspace-v1` to
  `workspace-v1` under the same name; no other capability change is allowed.

## Products that answer from their PDF product

Only where the platform has this enabled: today that is staging only, behind
a release flag, for staff-only tools with made-up data. It is not generally
available. Everywhere else no product carries the field below, and every
product behaves exactly as before.

A product can answer from its connected PDF product (the Illustrata engine)
instead of from Spark directly. Its entry in `runtime.products` then carries:

```ts
requestContract?: {
  definitionKey: string;   // the connected PDF release, such as "example--next--myga"
  contractVersion: string; // that release's contractVersion
}
```

- **Choosing per product.** A product module's adapter reads
  `requestContractOf(product)` (`@illustrata/client-sdk/products`) from the
  runtime's product object (`runtime.products`; `parseProduct`'s result does
  not carry it). With a contract it sends the PDF product's own request as
  the body, as is (no wrapper such as `inputs`; `printIllustration` and
  `resultDisposition` are dropped, `case` and `resultContext` are refused).
  Without one it sends Spark's input names, as today. One module can serve
  both kinds of product.
- **Every call declares its contract.** Every module and every code path
  that sends a PDF product's request passes the contract on that call:

  ```ts
  const contract = requestContractOf(product);
  runtime.calculate(product.slug, contract ? pdfRequest : sparkInputs, { format: "json", contract });
  ```

  A release built with `requestContracts: true` in `illustrata.config.ts`
  then adds `?contract=<definitionKey>&contractVersion=<contractVersion>`. A
  call that declares no contract is sent exactly as before, even with the
  option on and even for a product that has a contract (the platform then
  refuses it, below). A call that declares a contract the product does not
  have (none, another key or another version) is rejected before anything
  is sent, with an error named `RequestContractError`: that body would
  otherwise reach Spark under the wrong names. Without the option nothing is
  added and `contract` is ignored (as by any earlier runtime), and the
  release is byte-for-byte what earlier SDK versions built apart from the
  version comment; so a tool whose code declares contracts cannot be built
  without it (below).
- **What the platform refuses.** An engine call without the matching
  `contract` and `contractVersion`, or from a screen on another release
  channel (a `<clientKey>--next--...` screen against a plain release, or the
  reverse), gets 409 `PRODUCT_NOT_SUPPORTED`. The platform refuses any call
  carrying `contract` that would run on Spark, rates included, whatever its
  flag says.
- **Endpoints.** No `endpoint` (or `primary`, `default`, `illustration`,
  `calculation`) runs the PDF product. `rates` still goes to Spark's rates
  address, with Spark's input names. A rates call never carries a contract:
  the toolkit rejects one that declares it, however `rates` is written (the
  platform trims and ignores case, and so does the toolkit). Any other role
  is refused with 400.
- **Formats.** `json` (the default) and `both` (what `format: "pdf"` sends).

**If every engine call answers 409 `PRODUCT_NOT_SUPPORTED` in staging:** the
tool was built without `requestContracts: true`, or the call does not pass
`{ contract: requestContractOf(product) }`, or the screen and the PDF
release are on different channels.

**The build refuses a tool that declares contracts without the option.**
For a product-backed tool, `illustrata-release build` (and so
`illustrata-check release`, `screenshots`, `removal` and publishing) fails
when the code it bundles mentions `requestContract` (which covers
`requestContractOf`), `usesEngine` or `definitionKey`, outside comments, and
the tool's config does not set `requestContracts: true`; `illustrata-check
doctor` reports it as missing. A contract can only come from the product's
`requestContract` or be written out with `definitionKey`, so a module that
passes `{ contract }` names one of them. A string holding one of these words
(such as UI text) also counts; rename it. The reverse, the option set but
nothing mentioning them, is a warning.

### The answer

Read it with `readCalculationAnswer`, `readOutputs` and `readPdf` from
`@illustrata/client-sdk/calls`; they also read a Spark answer.

| Release | Shape |
| --- | --- |
| Version 1 | `status`, `response_data.outputs` (Spark's names unless the release renames them), `response_data.warnings`/`errors` when Spark sent them, `response_meta.call_id` |
| Version 2 | `status` and `runs.<run>`, each one version 1 shaped answer; no top-level `response_data`. `illustrata.runOrder` gives the order |

Both add a short `illustrata` header (`requestId`, `definition: { key,
releaseNumber, contractVersion }`, `preparedOn`, `outputs`, optional `data`)
for support and display only. With `both`, `pdf: { fileName, data,
pageCount }`. Output mappings do not apply to these products.

### Errors

`calculate` throws the runtime's error (`status`, `category`, `requestId`,
`rawBody`). `describeCalculationError(error, { signal })` from
`@illustrata/client-sdk/calls` turns it into a `kind`, the public `code`,
`retryable`, `retryAfterSeconds` and `fieldErrors`, so a template words each
case itself without reading server text. It decides by the public code
first, then the status.

| Answer | `kind` | Retry |
| --- | --- | --- |
| 400 or 422, any code (`INVALID_REQUEST`: the release refused the request, or the body, format or role; `UPSTREAM_REJECTED`: Spark refused the inputs), `errors` per field | `invalid-request` | no |
| 413 body over 1 MiB | `too-large` | no |
| `PRODUCT_NOT_SUPPORTED` (409): not available in this tool or this build, contract or channel mismatch | `not-supported` | no |
| 429 `RATE_LIMITED` (a per-tool limit) | `rate-limited` | after 5 s |
| 429 without `RATE_LIMITED` (the per-minute request limit) | `rate-limited` | after 60 s |
| 503 `SERVICE_UNAVAILABLE` (busy) or another 503 | `busy` | after 30 s unless the platform says (it says 5 s when busy) |
| 503 `DEFINITION_NOT_READY`: no connected PDF release | `not-ready` | no: it clears only when someone connects a release, and never in production while the feature is off there |
| `UPSTREAM_REJECTED` with any other status: a Spark-backed product passes Spark's 403, 404, 409 and other refusals on with it; 502 when Spark's answer could not be used (too large, missing output, version mismatch) | `upstream-rejected` | no |
| 502 `UPSTREAM_REFUSED`: Spark refused for a reason of its own setup | `upstream-refused` | no |
| 500 `INTERNAL_ERROR` (fixed text; the release's own text stays in the request log) | `server-error` | no |
| 504 `UPSTREAM_TIMEOUT` (50 s) | `timeout` | yes |
| 401 | `session-expired` | no |
| 403 without a code | `origin-blocked` | no; a browser usually reports a blocked embed origin as a network error instead, because that refusal carries no CORS headers |
| No answer | `network` | yes |
| No answer, and the call's own `signal` was aborted | `aborted` | no; pass the signal, because the released runtime reports a cancelled call as a network error. An answer that arrived keeps its kind |
| `RequestContractError`: the call declared a contract the product does not have, so it was not sent | `contract-mismatch` | no; a bug in the module, not something to word for a user |

`retryAfterSeconds` is, in order: the error body's `retryAfterSeconds` when
the platform sends one (it reaches every surface through `rawBody`); the
error's own value (the preview reads `Retry-After`); the defaults above
(`retryAfterDefault`, `RETRY_AFTER_DEFAULTS`). A released runtime does not
read the `Retry-After` header (a cross-origin embed cannot). `fieldErrors`
messages may come from the client's PDF release or from Spark; show them
only where that is acceptable.

### Local preview

The preview runtime (`createLiveRuntime`, `StagingPreview`) sends
`format: "pdf"` as `both`, like a release. Pass the tool's setting
(`createLiveRuntime(..., { requestContracts: true })` or
`<StagingPreview requestContracts />`) and it treats declared contracts as
the release will: it adds them, and rejects a contract the product does not
have before sending, also when it answers from sample data. Without it,
`contract` is ignored, as by a release without the option. The preview calls
the API-key route, which ignores `contract`, runs any product with a
connected release, and returns a longer `illustrata` header; the preview's
product list must supply `requestContract` itself (the products panel
accepts it).

## Theme

The host sets these on the Shadow DOM host element when the portal theme has
them; they inherit into the shadow tree:

`--illustrata-accent`, `--illustrata-accent-font`, `--illustrata-button`,
`--illustrata-button-font`, `--illustrata-hover`, `--illustrata-hover-font`,
`--illustrata-base`, `--illustrata-base-font`, `--illustrata-secondary`,
`--illustrata-secondary-font`, `--illustrata-eyebrow`,
`--illustrata-font-heading`, `--illustrata-font-body`.

Fonts are loaded by the host from Google Fonts. A UI must look right when none
of these are set.

## The server Calculator API module

Optional. A tool may also answer the platform's Calculator API
(`POST /api/calculators/:calculatorId`), which runs without a browser. Declare
`"api": { "entry": "src/api.ts" }` in `calculator.manifest.json` (one file
directly in `src/`, `.ts`, `.js` or `.mjs`). The release build bundles it as
one self-contained ES module, `assets/server/api.mjs`, with no imports left,
not even `node:` built-ins. Like every release file it is publicly readable,
so it must hold nothing `widget.js` does not already expose. Preview and Dev
builds refuse it: such a tool publishes from `main` only, and its publisher
role must allow server modules.

The platform runs the module in an isolated process with no environment, no
file access and a timeout. The module interface, version 1:

```js
export const contractVersion = 1;

/** preparedOn: ISO date (YYYY-MM-DD) for document dates; never read the clock. */
export async function calculate(inputs, { preparedOn }) {
  // invalid inputs:
  //   return { ok: false, errors: [{ field: "age", message: "Enter an age from 40 to 85." }] };
  return { ok: true, inputs: normalized, results, pdf: { fileName, bytes /* Uint8Array */ } }; // pdf optional
}
```

A product-backed tool (`integration.type: "illustrata-products"`) must also
export `productRequests`. The module gets no `runtime` and no credentials, so
it names the product calls it needs, and the platform makes them:

```js
/** products: the embed's linked products, [{ slug, name }]. */
export function productRequests(inputs, { preparedOn, products }) {
  // invalid inputs: return { ok: false, errors }, before any product is called
  return { ok: true, requests: [{ product: products[0].slug, endpoint: "calculation", inputs: { /* Spark inputs */ } }] };
}

/** productResponses: the answers, in the order requested. */
export async function calculate(inputs, { preparedOn, products, productResponses }) { /* as above */ }
```

At most 4 requests, each naming a linked product, an endpoint role from the
manifest's `endpointRoles` and at least one input. Each answer is the JSON that
`runtime.calculate(slug, inputs, { endpoint })` gives the UI. A failed product
call ends the API call with an error; `calculate` never runs without its
answers. Products that answer from their PDF product are not supported here.

The build refuses a module that lacks one of these exports. Keep inputs and
results backward compatible (add optional fields only): other systems call
this API. `contractVersion` is the version of this interface, not of the
tool's inputs; the platform accepts only `1`.

## What the UI must not do

- Call the platform directly, build platform URLs, or read, store or log
  credentials.
- Write outside its Shadow DOM: no `document.head`, global styles, or changes
  to the host page.
- Fetch scripts, styles, fonts or images at runtime. Everything is inlined in
  the one bundle.
- Assume a delivery mode: the same release can run in an embed, an iframe or a
  Hosted Tool unless its manifest restricts it.


## Synthetic UI review frames

A platform supporting Hosted Tool UI reviews can run the same immutable release
against frozen synthetic config and responses. It supplies no live Hosted Tool
credential, launch identity or cases. This optional frame mode does not change
`IllustrataCalculatorRuntime` or the release manifest; see
[UI_REVIEWS.md](UI_REVIEWS.md) for the separate DOM marker/state event contract,
fixture bounds and required checks. The SDK runtime/build output is unchanged
by this documentation. Confirm platform support before using the review flow.
