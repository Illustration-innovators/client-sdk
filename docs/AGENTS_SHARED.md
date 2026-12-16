## Illustrata platform rules (shared by every client UI repository)

This section is maintained in `@illustrata/client-sdk` (`docs/AGENTS_SHARED.md`)
and copied here by `npx illustrata-sdk sync`. Do not edit it in this
repository; CI fails when it drifts from the installed SDK. Keep only facts
specific to this client outside it.

### What this repository is

A client UI plug-in for the Illustrata platform. Each tool builds into one
browser bundle that the platform verifies, lets an admin select for an embed or
Hosted Tool, and mounts for end users. The platform hands the bundle a
`runtime`; the bundle renders products and calls the platform only through
that runtime.

| This repository owns | The Illustrata platform owns |
| --- | --- |
| Screens, layout, brand, copy | Clients, products, variants, Spark connections, mappings |
| Core inputs every product shares | API keys, embed tokens, allowed domains |
| Product modules: fields, validation, payloads, results, styles | Calling Spark, merging PDFs, request logging |
| Module resolution rules (fail closed) | SSO/SAML, sessions, case storage, entitlements |
| Its own tests, preview and design docs | Hosting, release verification, selection, approval, rollback |

A task that needs anything in the right-hand column is platform work in the
Illustrata monorepo. Do not approximate it here. Describe it under "Platform
follow-ups" in the pull request and stop at the boundary.

### Where to read more

Read this file, `README.md`, then this repository's docs for the area you
touch. SDK docs are in `node_modules/@illustrata/client-sdk/docs/`:
`HOST_CONTRACT.md` (what the bundle receives and may do), `RELEASE_PATH.md`,
`PORTAL_SETUP.md` (portal configuration), `UI_REVIEWS.md` and
`CLIENT_REPO_SETUP.md` (setup, layouts). Platform documentation lives in the
Illustrata monorepo for those with access. Never edit the SDK or the monorepo
from a task here.

### Repository layout

- **One tool at the root:** `calculator.manifest.json`, `src/` and `tests/` at
  the repository root. Commands run without `--dir`.
- **Several tools:** each in `tools/<tool>/` with its own
  `calculator.manifest.json` (its own release), `src/` and `tests/`; `shared/`
  at the root holds brand tokens, theme and primitives. `package.json`,
  `illustrata.config.ts` and `tsconfig.json` stay at the root (a tool's own
  `illustrata.config.ts` wins). Pass `--dir tools/<tool>` to
  `illustrata-release build` and `validate` and to `illustrata-check
  boundaries`, `removal`, `release` and `screenshots`.
- **Screens and PDF products in one repository:** the root
  `illustrata.config.ts` sets `layout` (for example `toolsDir: "ui"`,
  `sharedDir: "ui/shared"`, `contractsDir: "contracts"`). Tools live in
  `ui/<tool>/`, shared UI code in `ui/shared/`, plain data and types both
  sides agree on in `contracts/`, and PDF products in `pdf/` (built and
  checked by the PDF toolkit, never imported by a tool). Pass
  `--dir ui/<tool>`. The UI's checks run through the repository's UI-only
  scripts (`npm run ui:ci`), so they never need the PDF tooling.

Paths below (`src/`, the manifest) are relative to the tool directory. Where
a rule says `shared/`, read the repository's `layout.sharedDir`.

### Import zones

`illustrata-check boundaries` (part of `npm run ci`) fails on a forbidden
relative import. The zones exist so that any product, or any tool, can be
deleted without touching the rest.

| Zone | Path | May import |
| --- | --- | --- |
| contract | `src/contract/` | contract |
| template | `src/template/` | template, contract, shared |
| products-root | `src/products/*.ts(x)` except the registry | products-root, template, contract, shared |
| registry | `src/products/registry.ts` | any product, products-root, template, contract, shared |
| product | `src/products/<key>/` | its own folder, products-root, template, contract, shared |
| root | `src/*.ts(x)` | root, registry, products-root, template, contract, shared, the manifest |
| demo | `src/demo/` | anything; nothing outside demo imports demo |
| shared | `shared/` (several-tools layout, checked with `--dir`) | shared only (and contracts) |
| contracts | `layout.contractsDir`, such as `contracts/` (only when set) | contracts only |

When `layout.contractsDir` is set, every zone above may also import it.
Without it, an import from `contracts/` is refused like any other folder
outside the tool. Each refused import names the rule it breaks.

- The template never imports a product: not a type, a constant or a results
  component.
- No product imports another product. If two products need the same thing, it
  moves up into `src/template/` under a name with no product in it.
- `src/products/registry.ts` is the only file that names product folders. Keep
  one module per line ending in `// products/<key>`, with its import on its own
  line; the removal check edits it mechanically.
- In the several-tools layout a tool never imports another tool, and
  `shared/` never imports a tool. Code two tools need moves into `shared/`.
- A tool never imports a PDF product (`pdf/`). What the screen and the PDF
  product must agree on (product codes, value codes, field names, fixtures)
  goes in `contracts/` as plain data and types. Enforced: a contracts file
  imports only other contracts files (no packages, `node:` built-ins or `#`
  imports). Convention, not checked: no code that runs (functions, side
  effects); keep it to constants and types.

### Product module rules

- **No default product.** `resolveProductModule` (`@illustrata/client-sdk/products`)
  fails closed when no module, or more than one, supports a product's variant
  kinds. Never add a fallback; the admin sees a configuration error.
- **Modules are peers.** The first product built has no special status.
- **Removal is a test.** `npx illustrata-check removal <key>` deletes a product
  folder and runs typecheck, boundaries, tests and a release build without it.
  Keep it green for every product.
- **Selection is configuration.** A module is chosen by the product's variant
  kinds or by an explicit product profile set in the portal. Never by product
  name, slug or display text.
- **One owner per variant kind.** Two modules that need the same kind are a
  design decision: the products then need a product profile naming the module.
- **Product options.** When a module's rules differ between variants of one
  kind, it recognises each variant by Spark product code (`sparkProductCode`)
  in one table, never by display name, and fails closed on codes it does not
  know.
- **Core inputs stay core.** The template's core inputs are only those every
  product of this client collects. A field one product needs lives in that
  product.
- **Prefix product CSS.** Products style with utilities. A rule that must be a
  stylesheet goes in `src/products/<key>/styles.css`, plain CSS, every selector
  starting with this repository's class prefix and the product key. Tailwind
  directives (`@theme`, `@apply`) belong only in the template stylesheet.

### Host contract

- `src/index.ts` exports `Calculator` and `CALCULATOR_CSS`. Renaming either
  breaks the release build.
- `Calculator` receives `runtime` (types in `@illustrata/client-sdk/contract`).
  Read products from `runtime.products`, call the platform only through
  `runtime.calculate` (and `runtime.workspace` when present), report failures
  through `runtime.reportError`. Never `fetch` the platform directly, build API
  URLs, or read or store tokens.
- The bundle runs inside a Shadow DOM. All styling goes through
  `CALCULATOR_CSS`. Do not touch `document.head`, global styles or the host
  page. Fonts come from the portal theme.
- Branding arrives as `--illustrata-*` CSS variables on the host element. Each
  theme token resolves to one with a fallback, so a design must work when the
  host supplies none. Style with Tailwind utilities and theme tokens; never
  hard-code a brand colour.
- The bundle is embedded at whatever width the host gives it, so make the
  template root a CSS container and use container query variants, not viewport
  breakpoints.
- Chrome ignores `@property` rules inside a shadow root, which blanks
  Tailwind's defaults (borders, shadows, rings, outlines).
  `shadowPropertyFallback()` from `@illustrata/client-sdk/postcss`, set in
  `illustrata.config.ts`, re-declares them. Keep it.
- Never add a styling library that writes into the page head (CSS-in-JS, MUI,
  Bootstrap). A headless component library (Radix, React Aria) is fine when
  its portals render inside the shadow root.
- Several-tools layout, and any repository that also holds PDF products:
  each tool's stylesheet uses `@import "tailwindcss" source(none);` plus
  `@source` for the tool's `src/` and the shared folder only, with
  `@source not "./demo"` for the local preview. Otherwise Tailwind scans the
  whole repository: every tool ships every tool's classes, and a word in a
  PDF product's file changes the UI build (`CLIENT_REPO_SETUP.md` section 3).
  `illustrata-check styles --dir <tool>` checks this (in CI and before
  publishing); with `layout` set, so does the release build, which refuses
  any file read from outside the tool, the shared and contracts folders,
  `node_modules` and the SDK runtime.
- Screens get no input mappings: a product's payload uses Spark's own input
  names. Only where the platform has it enabled (staging only today), a
  product whose config carries `requestContract` answers from its PDF
  product instead: its module sends that PDF product's request and reads its
  answer, choosing per product with `requestContractOf(product)` on the
  runtime's product (`@illustrata/client-sdk/products`). Every module and
  code path that sends a PDF product's request declares it on the call:
  `runtime.calculate(slug, body, { contract: requestContractOf(product) })`,
  and the tool sets `requestContracts: true` in `illustrata.config.ts`
  (the release build refuses code that declares contracts without it). A call
  that declares no contract is sent without one and refused for such a
  product (409 `PRODUCT_NOT_SUPPORTED`); never send a PDF product's request
  undeclared, or to a product without `requestContract`. Read answers and
  errors with `@illustrata/client-sdk/calls` (`HOST_CONTRACT.md` "Products
  that answer from their PDF product").
- `launchContext`, `hostedToolUser` and `workspace` are optional. Treat them as
  absent unless the delivery mode provides them. Using one for a new feature is
  a design decision to make with the platform team.
- Build settings that vary (Tailwind, PostCSS) live in `illustrata.config.ts`
  and nowhere else. Do not add `@vitejs/plugin-react` there; the builder adds it.

### Delivery modes and saved cases

- A tool's manifest decides where it may run: embed modes (`javascript`,
  `iframe`, `secure-iframe`), `hosted-tool`, or both. A tool that requires
  `workspace-v1` or `staff-workspace-v1` must list only `hosted-tool`; a
  workspace tool can never be an embed.
- A Hosted Tool UI must work in every access mode its manifest allows. A UI
  with saved cases or a dashboard declares `workspace-v1` (public and internal
  Hosted Tools) unless it truly needs cases saved on the platform
  (`staff-workspace-v1`, internal only). Check `runtime.workspace.persistence`:
  `"browser"` means a public visitor whose cases live in this tab only, so say
  that in the UI. Never build your own storage (localStorage, IndexedDB,
  cookies) for cases.
- Embeds and SAML (SSO) Hosted Tools receive no workspace. Saved cases for
  SSO-signed-in client users are not available from the platform yet: do not
  approximate them.

### Placeholder contract

- Until confirmed against the product's Spark service (or its PDF product's
  request) and its output mappings, payload keys and output names in code are
  marked `PLACEHOLDER CONTRACT`. Remove the marker only once confirmed.
- Never invent endpoint roles. Declare a role in the manifest only when the UI
  calls it (`{ endpoint: "<role>" }`) and the portal product has that endpoint;
  `primary` is the main endpoint (`PORTAL_SETUP.md` maps roles to admin fields).
- Results show only what the response returns. Never show guessed or sample
  numbers as results; a sample must be labelled as a sample on screen.

### Release identity

- `calculator.manifest.json` names the release (`embedType`,
  `<clientKey>--<tool>`) and its contract: client key, product binding,
  compatible product types, delivery modes and required capabilities. In the
  several-tools layout each tool is its own release.
- The first release under a name fixes that contract permanently. Changing any
  of those fields needs a new name (`<clientKey>--<tool>-v2`); the one
  exception is changing `staff-workspace-v1` to `workspace-v1`. A demo or pilot
  gets its own name. Changes to the manifest need a code-owner review.
- `publication.independent: true` lets a merge to `main` publish a release to
  staging. Publishing never activates anything: a person selects, tests and
  approves each release in the admin portal.

### Channels

- `main` publishes each tool as `<clientKey>--<tool>` (Live). Every other
  branch, where the repository has the Dev workflow, publishes a Dev build,
  `<clientKey>--dev--<tool>`, which staff switch the client's Dev tool to
  ("Switch to branch…") in the staging portal. A preview branch
  `preview/<channel>` (normally `preview/next`), where the repository has
  one, publishes `<clientKey>--<channel>--<tool>`. Production refuses Dev and
  channel names. The release workflow chooses the name, environment and role
  from the branch; nothing in this repository does.
- Dev branch names: 1 to 200 characters, not `main` or `preview/…`, no
  invisible or bidirectional characters. Branch names and commit titles are
  shown in the portal: never put client people's names or data in them.
- Merge into `main` only when the work is approved: `main` is what goes live.
  Never put a branch name, channel or release name into a workflow input.
- The manifest always keeps the plain name. Never write a channel into
  `embedType`, and never add a channel or a release name to a workflow.
- A feature branches from `main`, may merge into `preview/next` for early
  feedback, then reaches `main` by its own pull request. Never merge a preview
  branch into a feature branch or into `main`.
- Locally, `--channel next` (or `--channel dev --branch <name>`) on
  `illustrata-release build` or `illustrata-check release` builds the channel
  name; without it every command builds the plain name.

### Hosted Tool UI reviews

- For a new or substantially changed Hosted Tool UI, follow the SDK's
  `UI_REVIEWS.md` and keep a client-owned `docs/UI_REVIEWS.md` checklist.
  Confirm platform staging live-review support; the checklist a repository
  starts with does not make it ready.
- Give each screen a stable `data-illustrata-review-screen` key and put
  `data-illustrata-review-target` on the actual input, button or cell, not only
  its card. Do not derive keys from display copy, user data, generated IDs or
  mutable ordering. Cover every supported product, variant and conditional
  state.
- Supply a versioned review-only state bridge, installed only for the
  `hosted-live-v1` or legacy `synthetic-v1` document marker. Live reviews
  calculate through the supplied runtime; no fixture upload is required. Never
  capture credentials, session tokens or case IDs, and do not expose the bridge
  as a case API.
- Restoring a review state must not calculate, autosave, submit or emit events.
  Ordinary delivery installs no review listeners.
- Verify select, comment and reopen on the built release, with dialogs,
  repeated controls, viewport changes and scrolling both ways at desktop,
  tablet and mobile widths. Record unsupported screens.

### Before opening a pull request

```bash
npm run ci                          # npm run ui:ci in a repository with PDF products
npx illustrata-release build        # add --dir tools/<tool> for each tool
npx illustrata-check release        # add --dir tools/<tool> for each tool
npx illustrata-check styles --dir tools/<tool>   # each tool in a subfolder
npx illustrata-check removal <key>  # each changed product, on a clean tree; --dir as above
```

`npx illustrata-check doctor` diagnoses setup problems. For visual changes,
check every product and the configuration-error state with `npm run dev`. If
the repository's CI calls `client-ci.yml` or `pr-screenshots.yml`, the pull
request run attaches phone and desktop screenshots of the built release;
otherwise attach your own.

- One zone per pull request where possible. A template or `shared/` change
  affects every product or tool: say so and check each.
- Update `README.md` and `docs/` in the same pull request when behaviour,
  structure or design rules change. Do not leave conventions in chat.
- Never commit `dist/`. Releases are content-addressed; there is no version to
  bump.
- Include a "Platform follow-ups" section, even when the answer is "none".

### Secrets

Never commit credentials, API keys, embed tokens, Spark credentials, SAML
metadata or real environment URLs. The local staging test key lives only in the
git-ignored `.env.local` (`ILLUSTRATA_STAGING_API_KEY`). `VITE_*` variables are
visible in the browser and are not for secrets. The preview uses demo data only.

### Updating the SDK

```bash
npx illustrata-sdk upgrade <version>
```

That installs the exact version and updates the publish workflow reference
and this section together.
