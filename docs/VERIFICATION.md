# Verification

Evidence that this SDK reproduces the calculators repository's releases. Rerun
after any change to `src/runtime` or `lib/build.mjs`.

## 2026-12-29, server modules for product-backed tools (unreleased, after 0.9.0)

**Change under test:** `lib/descriptor.mjs` accepts `api.entry` for
`illustrata-products` tools and gains `serverModuleExportProblem`;
`lib/build.mjs` applies it to the built server module. No file in `src/`
changed, and the Vite settings of both builds are unchanged.

**Method.** `npm pack` of `main` (`2720d3e`) and of this change. Each
package's `buildRelease` built every calculator of calculators `5de245c`, and
the four tools of the Knighthead client repository (`3514c38`) with the
package installed in its `node_modules`, without and with the version stamp.
Both builders also built the five fixture tools. All on Windows, in throwaway
clones.

| Sources | Result |
| --- | --- |
| Fixtures, `main` vs this change | 5 of 5 identical, plain and stamped, and equal to the pinned IDs |
| calculators without `api`, `main` vs this change | 3 of 3 identical, plain and stamped |
| calculators' Knighthead GLWB (`api`, product-backed) | refused by `main`; this change builds `a9530219…ac9d` |
| calculators, their own builder vs this change | 4 of 4 identical, Knighthead GLWB and its server module included |
| calculators, this change with `NODE_ENV=development` | 4 of 4 identical |
| Knighthead client repository, `main` vs this change | 4 of 4 identical, plain and stamped |

The calculators repository now holds four calculators; the others have moved.
Its own builder does not run on Windows (the entry-path problem fixed here in
PR 17), so its clone carried that one-line fix for this comparison.

**A product-backed module in a client repository.** With
`"api": { "entry": "src/api.js" }` added to `ui/glwb` in the clone,
`illustrata-release build` lists `assets/server/api.mjs` in `release.json`;
the module exports `contractVersion` 1, `calculate` and `productRequests`,
names one product call, and throws from `calculate` without its answer.
`illustrata-check release` passes, and a `dev` build is refused.

**Runtime drift.** None (10 files); the two opt-in modules are noted.

**Tests on Windows.** 11 tests and the setup of one suite (`module-graph check on real
builds`, 13 tests skipped with it) fail on Windows, on `main` and with this
change alike. The fixture ID that suite pins was checked in the fixture
comparison above.

**Not provable here:** publishing with a real role, registration, and the
module running on the platform with live product answers.

## 2026-12-15, the Dev lane (0.8.0)

**Change under test:** the `dev` channel (`lib/channel.mjs`), the branch
identity file and Dev `source` (`lib/release.mjs`, `lib/build.mjs`), the Dev
publish path (`lib/publish.mjs`), the optional `mergedFrom`, and
`publish-release.yml`. No file in `src/` changed. A plain or `next` build
takes the same code path as before: no new file, no new `release.json` key
and the same build summary.

**Method 1: installed packages.** `npm pack` of 0.7.0 (`fdd2355`) and of this
change, each unpacked into `node_modules/@illustrata/client-sdk` of a copy of
a client repository (here `acme`) at its `main`, then `ui/illustration` built with that
package's `buildRelease`:

| Build | 0.7.0 | 0.8.0 |
| --- | --- | --- |
| plain, no stamp | `19e767cd…b0a2` | `19e767cd…b0a2` (same as 0.6.0) |
| `next`, no stamp | `7dde1fb6…d361` | `7dde1fb6…d361` |
| stamped | smoke test passes | smoke test passes; IDs differ only by the version comment |
| `dev` (`ledger-columns`) | refused (unknown channel) | `acme--dev--illustration`, files `assets/build-source.json`, `assets/calculator.json`, `widget.js`; smoke test mounts it |

**Method 2: builder from a checkout.** 0.7.0 (`origin/main`, unpacked) and
this change built the five fixture tools (`tailwind-client`,
`multi-tool-client` alpha and beta, `combined-client` `ui/illustration`,
`products-client`), plain and `next`, with and without the version stamp:
20 of 20 identical byte for byte (stamped: identical apart from the comment).
`buildMetadataFromGithub` and `createRelease` gave identical build metadata
and `release.json` on five commit titles, including a pull request merge,
control characters, an over-long title and emoji. The unstamped IDs are
pinned in `tests/dev-lane.test.mjs`.

**Dev builds** (`tests/dev-lane.test.mjs`): two branches with identical
files get two release IDs; the same branch built twice (another run and
commit) gets the same ID, and its publish writes nothing and logs `Same as
build 41: nothing new to publish. In the portal, switch to branch
ledger-columns and pick build 41.`; every row of the shared branch table; a refused branch
fails CI with the escaped message; a Dev build publishes only from its own
branch. Workflow rules (`tests/channels.test.mjs`): the target job's script
run under bash for main, `preview/next`, Dev branches with and without the
role, a fork, tags, pull request refs and `pull_request_target`; no
`${{ }}` inside any `run:`; actions pinned; `id-token: write` only on the
publishing jobs.

**Not provable here:** registration of a Dev build (needs the platform's
`dev` support), the environment `staging-dev`, the Dev role, and a real
run's concurrency cancelling.

## 2026-12-14, request contracts (0.7.0)

**Change under test:** `requestContracts` in `illustrata.config`; the new
runtime module `src/runtime/request-contracts.ts`, compiled in only when a
tool sets it (`lib/build.mjs` generates the same entry as before when the
option is absent or false); new exports in `@illustrata/client-sdk/products`
(`requestContractOf`, `usesEngine`) and the new `@illustrata/client-sdk/calls`.
No existing runtime file and no existing export's behaviour changed.

**Method 1: installed packages.** `npm pack` of 0.6.0 (`2322274`) and of this
change, each copied into `node_modules/@illustrata/client-sdk` of a copy of
the client repository at `origin/main` (its other dependencies as installed
locally), then built with that package's `buildRelease`, without and with
the version stamp. This exercises everything a client upgrade changes: the
builder, the runtime and the helpers the UI imports.

| Sources | Release ID without the stamp (0.6.0 = 0.7.0) | Stamped |
| --- | --- | --- |
| `avocet` `ff925c5`, `ui/illustration` (imports `@illustrata/client-sdk/products`) | `19e767cd…b0a2` both | differ only in the version comment |
| `mutualofomaha-ui` `fc8fa10` | `6bcc287a…b848` both | differ only in the version comment |

A first version of this change made `parseProduct` read `requestContract`;
method 1 showed that Avocet's bundle grew by 482 bytes. `parseProduct` was
restored to 0.6.0, and the helpers moved to separate exports, which a UI
that does not call them does not bundle.

**Method 2: builder and runtime from a checkout.** Both SDK checkouts'
`buildRelease` on the same sources, with the client's installed helpers.
The fixtures, including `fixtures/products-client`, which imports
`parseProducts` and `resolveProductModule` by path, so this does cover the
products module. 5 of 5 are identical and pinned in
`tests/request-contracts.test.mjs`. Calculators `d6b9ed3`: 14 of 14 that built
are identical, stamped builds differ only in the comment. Illustrata demos
GLWB and Knighthead GLWB did not build with either SDK in this checkout
(`pdf-lib` not installed), so they are unchecked. The calculators import no
SDK package, so method 2 covers what an upgrade would change for them.

The build's request-contract check (code that mentions `requestContract`,
`usesEngine` or `definitionKey` needs `requestContracts: true`) finds
nothing in these repositories: Avocet and `mutualofomaha-ui` build with no
new error under method 1, and the calculators (no `illustrata.config`) build
under method 2.

A build with `requestContracts: true` differs, as intended: it carries the
contract module. Avocet's tool built that way passed the release smoke test
with a product carrying `requestContract`.

**Runtime drift.** No runtime file the calculators repository has changed.
`illustrata-check drift` against its `tooling/widget-runtime` passes and
notes `request-contracts.ts` as an opt-in module only in the SDK.

## 2026-12-11, combined-repository support (unreleased, after 0.4.0)

**Change under test:** folder settings (`layout`), the contracts zone, the
stylesheet and module-graph checks. `lib/build.mjs` gained a read-only plugin
that records what the build read, and, only when the root config sets
`layout`, an explicit `css.postcss`.

**Method.** The SDK at `9b543da` (0.4.0, `main`) and this change, each
installed from `npm pack`, built the same sources with
`npx illustrata-release build --dir <tool> --no-version-stamp` (and, for the
client repositories, once more with the version stamp). The calculators were
also built with their own builder (`node scripts/build-widget.mjs`), and this
change once more with `NODE_ENV=development`.

**Result:**

| Sources | Identical release IDs |
| --- | --- |
| calculators `d6b9ed3`: old SDK vs this change | 16 of 16, both server Calculator API modules included (Illustrata demos GLWB, Knighthead GLWB) |
| calculators: this change with `NODE_ENV=development` | 16 of 16 |
| calculators: their own builder vs this change | 16 of 16 |
| `mutualofomaha-ui` `fc8fa10` | identical without and with the version stamp |
| `avocet` `3d42c84` | identical without and with the version stamp (`d9c48eaf…0b15` stamped) |

None of these repositories sets `layout`, so the new checks only warn there
and nothing that passed before fails. PathWay GLWB's `src/Calculator.jsx`
imports `../standalone/index.html?raw`, inside its own tool folder; the
boundaries check allows that import.

## 2026-11-06, SDK 0.1.0

**Sources:** calculators `main` at `3c81124` (2026-11-04), with its locked
dependencies (Vite 7.3.6, `@vitejs/plugin-react` 4.7.0, React 18.3.1).

**Method.** In a clean clone of the calculators repository:

1. Built every calculator with its own builder:
   `node scripts/build-widget.mjs <client>/<calculator>`.
2. Installed this SDK from `npm pack` and built the same calculators with
   `npx illustrata-release build --dir clients/<client>/calculators/<name> --no-version-stamp`.
   PathWay GLWB used an `illustrata.config.mjs` with
   `buildQuery: { from: "widget/runtime-query.mjs", export: "buildPathwayGlwbQuery" }`
   in place of the old hard-coded case.
3. Compared release IDs (the SHA-256 of the full file inventory, so equal IDs
   mean every file is byte-identical).
4. Repeated step 2 with `NODE_ENV=development` set.

**Result:**

| Run | Identical release IDs |
| --- | --- |
| `NODE_ENV` unset | 16 of 16 |
| `NODE_ENV=development` | 16 of 16 |

Covered: standalone tools, product-backed tools, the staff-workspace dashboard,
PathWay GLWB's query builder, a server Calculator API module (Knighthead GLWB),
and the four older names without a client prefix.

**Smoke test.** `illustrata-check release` passed on all 16 releases. PathWay
GLWB warns that `CALCULATOR_CSS` is empty, which is intended for that
calculator.

**Tailwind repository.** The Mutual of Omaha UI built through the SDK with an
`illustrata.config.ts` containing its Tailwind and PostCSS settings includes
its compiled utilities and the Shadow DOM fallback. Built without the config,
as the calculators builder would, the bundle contains the raw
`@tailwind utilities` directive and none of its utility classes. The release
smoke test passed on the configured build.

**Runtime drift.** `illustrata-check drift` against the calculators
`tooling/widget-runtime`: no drift (9 files).

**Found and fixed during verification.** With `NODE_ENV` set to anything other
than `production` (a test runner or a developer shell), the React plugin
compiled development JSX that production React cannot run. The builder now
forces production mode; with `NODE_ENV` unset this is what Vite already did,
so release bytes are unchanged (table above). The calculators builder has the
same latent issue.
