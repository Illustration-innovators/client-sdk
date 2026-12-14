# Portal setup for a client UI

How a client's products and tools are configured in the Illustrata admin
portal so its UI release can run. All of this is configuration, not code.

## 1. Client

The client's key in the portal must equal `clientKey` in the UI repository's
`calculator.manifest.json`, and the release name starts with it
(`<clientKey>--<tool>`).

## 2. Products

One product per illustrated product, under that client:

- **Product type:** one listed in the manifest's `compatibleProductTypes`
  (today usually `illustration-demo`).
- **Coherent connection:** the client's Spark connection. Credentials stay in
  the platform.
- **Endpoints:** one per role the manifest's `endpointRoles` declares, and
  release activation checks that each exists on every linked product. The
  roles map to the admin's product fields like this:

  | Manifest role | Admin field | Used when the UI calls |
  | --- | --- | --- |
  | `primary` (also `default`, `illustration`, `calculation`) | PDF Endpoint URL (required) | `runtime.calculate(slug, inputs)` with no `endpoint` |
  | `pdf` (also `secondary`) | Calculation Endpoint URL (optional) | `{ endpoint: "pdf" }` |
  | `rates` | Rates Endpoint URL (optional) | `{ endpoint: "rates" }` |

  Most UIs declare only `primary`. Declare another role only if the UI calls
  it.

## 3. Variants

One per contract option. Each has a display name, display order, Spark
product code, allowed states and a **kind** (`myga`, `fia-accum`, `fia-bonus`,
`fia-glwb`, `spia`, `dia`). UIs built on `@illustrata/client-sdk/products`
pick the product module from the kinds (or an explicit product profile) and
show a configuration error when nothing fits; they never guess.

## 4. Mappings

Screens (embeds, iframes, Hosted Tools) get no input mappings: the UI sends
Spark's own input names, and the platform passes them to Spark unchanged.
Input mappings apply only to API-key callers. The UI repository lists its
payload keys per product; the person configuring the product and the UI owner
agree on them before the first staging test. Output mappings shape the JSON
the UI's results read.

Only where the platform has it enabled (staging only today, staff-only tools
with made-up data): a product set up for the Illustrata engine with a
connected PDF release answers screens from that release instead. Its config
then carries `requestContract`, the UI sends the PDF product's own request
and declares the contract on each such call, and neither input nor output
mappings apply (HOST_CONTRACT.md "Products that answer from their PDF
product"). Its screen must be built with `requestContracts: true`, and a
Live screen must use a Live release (a Next screen a Next release); the
platform refuses a mismatch with 409.

## 5. Delivery

- **Embed** (script or iframe on a website): link the products, set allowed
  domains and the theme.
- **Hosted Tool** (a page Illustrata hosts): link the products, choose the
  access mode and theme. A UI that requires `workspace-v1` runs on a public or
  internal Hosted Tool: public visitors keep their cases in their own browser
  tab only, staff save them on the platform. A UI that requires
  `staff-workspace-v1` runs only on an internal Hosted Tool.

## 6. Release selection

Releases appear in the global tool catalog under their release name once
registered. Under **Tools > Calculator Releases**, choose the client, the
tool, the staging targets, review and activate. Test. Approve. A production
Admin then imports the approval and deploys.

## Checklist before the first staging test

- [ ] Client key matches the manifest
- [ ] Products exist with every declared endpoint role
- [ ] Every variant has a kind the UI supports
- [ ] The UI's payload keys are Spark's input names (or, for a product with a
      PDF release, the PDF product's request)
- [ ] A test embed or Hosted Tool links the products and has a theme
- [ ] The release is registered and selected for that target
- [ ] Someone has run it end to end and opened the PDF
