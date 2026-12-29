// Request contracts (`requestContracts: true` in illustrata.config): what a
// release sends for a product that answers from its PDF product, on every
// credential the runtime knows (embed token, iframe session, Hosted Tool),
// and proof that everything else is unchanged: a build without the option is
// byte-for-byte the 0.6.0 build, and a product without `requestContract` is
// called with the same URL, body and headers either way.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { afterAll, describe, expect, it } from 'vitest';
import { buildRelease } from '../lib/build.mjs';
import { validateConfig } from '../lib/config.mjs';
import { smokeTestRelease } from '../lib/checks/smoke.mjs';
import { requestContractError, requestContractWarnings, toolSourceFiles } from '../lib/checks/contracts.mjs';
import { checkRuntimeDrift, OPT_IN_RUNTIME_MODULES } from '../lib/checks/drift.mjs';
import { COMMIT, SDK, tempDir } from './support.mjs';

const BASE = join(SDK, `fixtures/.graph-contracts-${process.pid}`);
const API_BASE = 'https://api.example.test';
afterAll(() => rmSync(BASE, { recursive: true, force: true }));

function write(root, path, text) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

const MANIFEST = (embedType, integration) => JSON.stringify({
  schemaVersion: 1, runtimeContractVersion: 1, embedType, clientKey: 'fixture', calculatorKey: embedType.split('--').pop(),
  displayName: 'Contract fixture', description: 'Test fixture.',
  integration: integration ?? { type: 'illustrata-products', productBinding: 'multiple', productContractKeys: ['fixture-products'], endpointRoles: ['primary', 'rates'], compatibleProductTypes: ['illustration-demo'] },
  deliveryModes: ['javascript', 'iframe', 'hosted-tool'], publication: { independent: true },
});

// A tool that, once mounted, makes the calls listed in window.__calls through
// runtime.calculate and records the outcome of each.
const CALLER = `import { createElement, useEffect } from "react";
export const CALCULATOR_CSS = "";
export function Calculator({ runtime }) {
  useEffect(() => {
    (async () => {
      const outcomes = [];
      // Without a list (the smoke test), call each product once.
      const calls = window.__calls ?? runtime.products.map((product) => ({ slug: product.slug, inputs: {} }));
      for (const call of calls) {
        try { outcomes.push({ ok: await runtime.calculate(call.slug, call.inputs, call.options) }); }
        catch (error) { outcomes.push({ error: { name: error.name, status: error.status, category: error.category, message: error.message } }); }
      }
      window.__outcomes = outcomes;
    })();
  }, []);
  return createElement("p", null, runtime.products.map((product) => product.slug).join(","));
}
`;

/** A product-backed tool in its own repository folder; `config` is the illustrata.config body, or null for none. */
function callerRepo(name, config, extra = {}) {
  const root = join(BASE, name);
  write(root, 'package.json', JSON.stringify({ name, private: true, type: 'module' }));
  if (config !== null) write(root, 'illustrata.config.mjs', `export default ${config};\n`);
  write(root, 'calculator.manifest.json', MANIFEST(`fixture--${name}`));
  write(root, 'src/index.ts', CALLER);
  for (const [path, text] of Object.entries(extra)) write(root, path, text);
  return root;
}

async function build(root, options = {}) {
  return buildRelease({ root, dir: '.', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', versionStamp: false, ...options });
}

const ENGINE = { slug: 'engine-myga', name: 'Engine MYGA', allowedStates: null, variants: [{ id: 'e1', displayName: 'MYGA 5', sparkProductCode: 'MYGA5', kind: 'myga', displayOrder: 1, allowedStates: null }], requestContract: { definitionKey: 'fixture--next--myga', contractVersion: '1' } };
const LEGACY = { slug: 'legacy-fia', name: 'Legacy FIA', allowedStates: null, variants: [{ id: 'l1', displayName: 'FIA 7', sparkProductCode: 'FIA7', kind: 'fia-accum', displayOrder: 1, allowedStates: null }] };

const CREDENTIALS = {
  embed: { dataset: { embedToken: 'tok-1' }, config: `${API_BASE}/api/embed/tok-1`, product: slug => `${API_BASE}/api/embed/tok-1/${slug}`, credentials: 'omit' },
  iframe: { dataset: { frameSession: 'sess-1' }, config: `${API_BASE}/api/embed-frame/session/sess-1`, product: slug => `${API_BASE}/api/embed-frame/session/sess-1/${slug}`, credentials: 'omit' },
  'hosted-tool': { dataset: { hostedToolSlug: 'tool-1' }, config: `${API_BASE}/api/hosted-tools/tool-1`, product: slug => `${API_BASE}/api/hosted-tools/tool-1/${slug}`, credentials: 'same-origin' },
};

/**
 * Loads widget.js the way a page does, with the given credential, answers the
 * config with `products`, makes `calls`, and returns every product request as
 * sent (URL, method, credentials, headers, body) and each call's outcome.
 */
async function run(bytes, embedType, credential, products, calls, answer = () => ({ status: 200, body: { status: 'Success', response_data: { outputs: { A: 1 } } } })) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM('<!doctype html><html><body><div id="illustrata-embed"></div></body></html>', { url: 'https://client.example.test/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole });
  const { window } = dom;
  const cred = CREDENTIALS[credential];
  const requests = [];
  const respond = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: new window.Headers({ 'content-type': 'application/json', ...headers }), json: async () => body });
  try {
    window.__calls = calls;
    window.navigator.sendBeacon = () => true;
    window.fetch = async (input, init = {}) => {
      const url = String(input);
      if (url === cred.config) return respond(200, { embedType, products, colors: {}, fonts: null });
      requests.push({ url, method: init.method, credentials: init.credentials, headers: init.headers, body: init.body });
      const { status, body, headers } = answer(url);
      return respond(status, body, headers);
    };
    const script = window.document.createElement('script');
    Object.assign(script.dataset, cred.dataset, { apiBase: API_BASE });
    script.textContent = bytes.toString('utf8');
    window.document.body.appendChild(script);
    const deadline = Date.now() + 10_000;
    while (!window.__outcomes && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (errors.length) throw new Error(errors.join('\n'));
    if (!window.__outcomes) throw new Error('the calls did not finish');
    return { requests, outcomes: JSON.parse(JSON.stringify(window.__outcomes)) };
  } finally {
    window.close();
  }
}

const CONTRACT = ENGINE.requestContract;
const Q = 'contract=fixture--next--myga&contractVersion=1';
const declared = (options = {}) => ({ ...options, contract: CONTRACT });

// Calls a module makes. Each engine call that sends the PDF product's
// request declares its contract; #4 is a module that does not.
const CALLS = [
  { slug: 'engine-myga', inputs: { IssueAge: 60, Premium: 100000 }, options: declared() },
  { slug: 'engine-myga', inputs: { IssueAge: 60 }, options: declared({ format: 'json' }) },
  { slug: 'engine-myga', inputs: { IssueAge: 60 }, options: declared({ format: 'pdf' }) },
  { slug: 'engine-myga', inputs: { IssueAge: 60 }, options: declared({ format: 'both', endpoint: 'primary' }) },
  { slug: 'engine-myga', inputs: { OwnAge: '61' }, options: { format: 'json' } },
  { slug: 'engine-myga', inputs: { State: 'TX' }, options: { endpoint: 'rates', format: 'json' } },
  { slug: 'legacy-fia', inputs: { OwnAge: '61' } },
  { slug: 'legacy-fia', inputs: { OwnAge: '61' }, options: { format: 'json', contract: null } },
  { slug: 'legacy-fia', inputs: { OwnAge: '61' }, options: { format: 'pdf', endpoint: 'secondary' } },
  { slug: 'legacy-fia', inputs: { State: 'TX' }, options: { endpoint: 'rates' } },
  { slug: 'unknown-slug', inputs: {} },
];
const UNDECLARED = CALLS.filter(call => !call.options?.contract);

// Calls that declare a contract the product cannot take: never sent.
const REFUSED = [
  [{ slug: 'engine-myga', inputs: { State: 'TX' }, options: declared({ endpoint: 'rates' }) }, /^The rates call to engine-myga \(endpoint "rates"\) declares contract fixture--next--myga \(contract version 1\); rates calls take Spark's input names and never a contract\. It was not sent\.$/],
  // The platform trims and lowercases the role, so every spelling of rates is refused.
  [{ slug: 'engine-myga', inputs: { State: 'TX' }, options: declared({ endpoint: 'Rates' }) }, /^The rates call to engine-myga \(endpoint "Rates"\) declares contract/],
  [{ slug: 'engine-myga', inputs: { State: 'TX' }, options: declared({ endpoint: ' rates ', format: 'json' }) }, /^The rates call to engine-myga \(endpoint " rates "\) declares contract/],
  [{ slug: 'engine-myga', inputs: { State: 'TX' }, options: declared({ endpoint: 'RATES' }) }, /^The rates call to engine-myga \(endpoint "RATES"\) declares contract/],
  [{ slug: 'legacy-fia', inputs: { IssueAge: 60 }, options: declared() }, /^The call to legacy-fia declares contract fixture--next--myga \(contract version 1\), but the product has no requestContract: it answers from Spark, which needs Spark's input names\. It was not sent\.$/],
  [{ slug: 'unknown-slug', inputs: {}, options: declared() }, /but the product has no requestContract/],
  [{ slug: 'engine-myga', inputs: {}, options: { contract: { ...CONTRACT, contractVersion: '2' } } }, /^The call to engine-myga declares contract fixture--next--myga \(contract version 2\), but the product answers from fixture--next--myga \(contract version 1\)\. It was not sent\.$/],
  [{ slug: 'engine-myga', inputs: {}, options: { contract: { definitionKey: 'fixture--myga', contractVersion: '1' } } }, /but the product answers from fixture--next--myga/],
  [{ slug: 'engine-myga', inputs: {}, options: { contract: { definitionKey: 'fixture--next--myga' } } }, /declares a contract that is not \{ definitionKey, contractVersion \}; it was not sent\./],
];

describe('requestContracts config', () => {
  it('is an optional boolean', () => {
    expect(validateConfig({ requestContracts: true })).toEqual({ requestContracts: true });
    expect(validateConfig({ requestContracts: false })).toEqual({ requestContracts: false });
    expect(() => validateConfig({ requestContracts: 'yes' }, 'x.ts')).toThrow('x.ts: requestContracts must be true or false');
  });

  it('is refused on a standalone tool', async () => {
    const root = callerRepo('standalone', '{ requestContracts: true }');
    write(root, 'calculator.manifest.json', MANIFEST('fixture--standalone', { type: 'standalone' }));
    await expect(build(root)).rejects.toThrow(/requestContracts needs a tool with integration "illustrata-products"; fixture--standalone is standalone/);
  });
});

describe('a build without requestContracts is unchanged', () => {
  // Release IDs of the fixtures built by SDK 0.6.0 (origin/main 2322274),
  // without the version comment. A build that leaves the option out, or sets
  // it to false, must keep them. products-client imports parseProducts and
  // resolveProductModule from the products module, which gained exports.
  const RELEASE_IDS_0_6_0 = [
    ['products-client', '.', 'a52d94258ff48fed32c035332eb9f2ddc04b42df4b43cde8ca18f53dde6a0054'],
    ['tailwind-client', '.', '72f3c53f356b9a5bff8ce6b359ade9ec02fce564a7a89c9097afd70b50d65433'],
    ['multi-tool-client', 'tools/alpha', '4bad32b18493e85894dcefc7bb61f77745b7fbf624ff77a169123ae4ebc60b30'],
    ['multi-tool-client', 'tools/beta', '0e68dab50b9d0c96396244b88acf49b707881efa8260b37664031d27ceec2bae'],
    ['combined-client', 'ui/illustration', 'a9ecaaaac623c6b0207cd86b7fe41cfb0e28a1154e3ba4e75dc48283156b4e13'],
  ];

  it.each(RELEASE_IDS_0_6_0)('fixtures/%s %s keeps its 0.6.0 release ID', async (fixture, dir, releaseId) => {
    const built = await buildRelease({ root: join(SDK, 'fixtures', fixture), dir, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', versionStamp: false });
    expect(built.release.releaseId).toBe(releaseId);
  });

  it('the products fixture mounts and parses its products', async () => {
    const root = join(SDK, 'fixtures/products-client');
    const { directory } = await buildRelease({ root, dir: '.', sourceCommit: COMMIT, env: {}, logLevel: 'silent', outDir: join(BASE, 'products-out') });
    const result = await smokeTestRelease({ directory, products: [ENGINE, LEGACY] });
    expect(result.elements).toBe(3); // the list and one item per product
  });

  it('requestContracts: false builds the same bytes as no option; true does not', async () => {
    const none = await build(callerRepo('opt-none', '{}'));
    const off = await build(callerRepo('opt-off', '{ requestContracts: false }'));
    const on = await build(callerRepo('opt-on', '{ requestContracts: true }'));
    // Same sources apart from the release name compiled in.
    const strip = (bytes, name) => bytes.toString('utf8').replaceAll(`fixture--${name}`, 'NAME');
    expect(strip(off.bytes, 'opt-off')).toBe(strip(none.bytes, 'opt-none'));
    expect(strip(on.bytes, 'opt-on')).not.toBe(strip(none.bytes, 'opt-none'));
    expect(none.bytes.toString('utf8')).not.toContain('illustrata.requestContract');
    expect(on.bytes.toString('utf8')).toContain('illustrata.requestContract');
  });
});

describe('a release built with requestContracts', () => {
  let plain;
  let contracts;
  const built = async () => {
    plain ??= await build(callerRepo('calls-plain', null));
    contracts ??= await build(callerRepo('calls-contracts', '{ requestContracts: true }'));
    return { plain, contracts };
  };

  it.each(Object.keys(CREDENTIALS))('%s: adds contract and contractVersion only to calls that declare the product\'s contract', async (credential) => {
    const { contracts } = await built();
    const { requests, outcomes } = await run(contracts.bytes, contracts.release.embedType, credential, [ENGINE, LEGACY], CALLS);
    const product = CREDENTIALS[credential].product;
    expect(requests.map(request => request.url)).toEqual([
      `${product('engine-myga')}?${Q}`,
      `${product('engine-myga')}?format=json&${Q}`,
      `${product('engine-myga')}?format=both&${Q}`,
      `${product('engine-myga')}?endpoint=primary&format=both&${Q}`,
      // The option is on, but this module does not declare: nothing is added.
      `${product('engine-myga')}?format=json`,
      `${product('engine-myga')}?endpoint=rates&format=json`,
      product('legacy-fia'),
      `${product('legacy-fia')}?format=json`,
      `${product('legacy-fia')}?endpoint=secondary&format=both`,
      `${product('legacy-fia')}?endpoint=rates`,
      product('unknown-slug'),
    ]);
    // The body is the inputs as given; nothing is added to it or the headers.
    expect(requests.map(request => request.body)).toEqual(CALLS.map(call => JSON.stringify(call.inputs)));
    for (const request of requests) {
      expect(request.method).toBe('POST');
      expect(request.credentials).toBe(CREDENTIALS[credential].credentials);
      expect(request.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json' });
    }
    expect(outcomes.every(outcome => outcome.ok?.status === 'Success')).toBe(true);
  });

  it.each(Object.keys(CREDENTIALS))('%s: rejects a declared contract the product does not have, before sending anything', async (credential) => {
    const { contracts } = await built();
    const { requests, outcomes } = await run(contracts.bytes, contracts.release.embedType, credential, [ENGINE, LEGACY], REFUSED.map(([call]) => call));
    expect(requests).toEqual([]);
    REFUSED.forEach(([, message], index) => {
      expect(outcomes[index].error.name).toBe('RequestContractError');
      expect(outcomes[index].error.message).toMatch(message);
    });
  });

  it.each(Object.keys(CREDENTIALS))('%s: a call that declares no contract is sent exactly as by a release without the option', async (credential) => {
    const { plain, contracts } = await built();
    // Both builds see the same config: no product carrying a contract, and a
    // Spark product alongside one that has a contract.
    for (const products of [[LEGACY], [ENGINE, LEGACY]]) {
      const a = await run(plain.bytes, plain.release.embedType, credential, products, UNDECLARED);
      const b = await run(contracts.bytes, contracts.release.embedType, credential, products, UNDECLARED);
      expect(b.requests.length).toBe(UNDECLARED.length);
      expect(JSON.stringify(b.requests).replaceAll('calls-contracts', 'calls-plain')).toBe(JSON.stringify(a.requests));
      expect(b.outcomes).toEqual(a.outcomes);
    }
  });

  it('a release without the option ignores a declared contract, as a 0.6.0 runtime does', async () => {
    const { plain } = await built();
    const { requests } = await run(plain.bytes, plain.release.embedType, 'embed', [ENGINE], CALLS.slice(0, 3));
    expect(requests.map(request => request.url)).toEqual([
      CREDENTIALS.embed.product('engine-myga'),
      `${CREDENTIALS.embed.product('engine-myga')}?format=json`,
      `${CREDENTIALS.embed.product('engine-myga')}?format=both`,
    ]);
  });

  it('errors are the runtime\'s own, with the platform body for describeCalculationError', async () => {
    const { plain, contracts } = await built();
    const answer = () => ({ status: 409, body: { success: false, error: 'This product is not available in this tool yet.', message: 'x', code: 'PRODUCT_NOT_SUPPORTED', requestId: 'r-1' } });
    const a = await run(plain.bytes, plain.release.embedType, 'embed', [ENGINE], CALLS.slice(0, 1), answer);
    const b = await run(contracts.bytes, contracts.release.embedType, 'embed', [ENGINE], CALLS.slice(0, 1), answer);
    expect(b.outcomes).toEqual(a.outcomes);
    expect(b.outcomes[0].error).toEqual({ name: 'EmbedApiError', status: 409, category: 'unknown', message: 'This product is not available in this tool yet.' });
  });

  it('composes with the tool\'s own buildQuery hook', async () => {
    const root = callerRepo('calls-hook', '{ requestContracts: true, buildQuery: { from: "src/query.mjs", export: "buildQuery" } }', {
      'src/query.mjs': 'export function buildQuery(options = {}) { const q = new URLSearchParams(); q.set("custom", options.format ?? "none"); return q; }\n',
    });
    const hooked = await build(root);
    const { requests } = await run(hooked.bytes, hooked.release.embedType, 'embed', [ENGINE, LEGACY], [CALLS[0], CALLS[2], CALLS[4], CALLS[6]]);
    expect(requests.map(request => request.url)).toEqual([
      `${CREDENTIALS.embed.product('engine-myga')}?custom=none&${Q}`,
      `${CREDENTIALS.embed.product('engine-myga')}?custom=pdf&${Q}`,
      `${CREDENTIALS.embed.product('engine-myga')}?custom=json`,
      `${CREDENTIALS.embed.product('legacy-fia')}?custom=none`,
    ]);
  });

  it('passes the release smoke test with products that carry requestContract', async () => {
    // A module that declares each product's contract, as a real one does.
    const root = callerRepo('calls-smoke', '{ requestContracts: true }');
    write(root, 'src/index.ts', CALLER.replace('runtime.products.map((product) => ({ slug: product.slug, inputs: {} }))', 'runtime.products.map((product) => ({ slug: product.slug, inputs: {}, options: { contract: product.requestContract ?? null } }))'));
    const { directory } = await buildRelease({ root, dir: '.', sourceCommit: COMMIT, env: {}, logLevel: 'silent', outDir: join(root, 'out') });
    // The smoke test answers product calls with 404; the caller records them.
    const result = await smokeTestRelease({ directory, products: [ENGINE, LEGACY] });
    expect(result.requests).toContain(`https://api.smoke.illustrata.test/api/embed/smoke-token/engine-myga?${Q}`);
    expect(result.requests).toContain('https://api.smoke.illustrata.test/api/embed/smoke-token/legacy-fia');
  });
});

describe('request contract setup check', () => {
  const tool = (files) => {
    const root = tempDir();
    for (const [path, text] of Object.entries(files)) write(root, path, text);
    return root;
  };
  const check = (root, requestContracts, productBacked = true) => {
    const options = { files: toolSourceFiles(root, '.'), requestContracts, productBacked, root };
    return { error: requestContractError(options), warnings: requestContractWarnings(options) };
  };

  it('counts every way a module can declare a contract, and ignores comments', () => {
    const cases = {
      'import { requestContractOf } from "@illustrata/client-sdk/products";\nexport const c = requestContractOf;\n': true,
      'export const send = (runtime, product, body) => runtime.calculate(product.slug, body, { contract: product.requestContract });\n': true,
      'export function f({ requestContract }) { return requestContract; }\n': true,
      'export const engine = (product) => usesEngine(product);\n': true,
      'export const contract = { definitionKey: "x--myga", contractVersion: "1" };\n': true,
      '// requestContractOf is not used here\n/* usesEngine, definitionKey */\nexport const a = 1;\n': false,
      // Avocet-like code: a contracts folder, data named contract, readers from /calls.
      'import { readOutputs } from "@illustrata/client-sdk/calls";\nexport const contract = { term: 5 };\nexport const r = readOutputs;\n': false,
    };
    for (const [text, declares] of Object.entries(cases)) {
      const root = tool({ 'src/index.ts': text });
      const { error, warnings } = check(root, false);
      expect(error === null ? false : error.startsWith('src/index.ts declares request contracts'), text).toBe(declares);
      expect(warnings).toEqual([]);
      // Never for a standalone tool.
      expect(check(root, false, false).error).toBe(null);
    }
  });

  it('with the option on, warns only when nothing declares a contract', () => {
    expect(check(tool({ 'src/index.ts': 'export const c = (p) => p.requestContract;\n' }), true)).toEqual({ error: null, warnings: [] });
    const { error, warnings } = check(tool({ 'src/index.ts': 'export const a = 1;\n' }), true);
    expect(error).toBe(null);
    expect(warnings[0]).toMatch(/^illustrata.config sets requestContracts: true, but no source of this tool mentions requestContract/);
  });

  it('reads a tool\'s shared and contracts folders, never node_modules or the SDK\'s own code', () => {
    const root = tool({ 'ui/q/src/index.ts': '', 'ui/shared/engine.ts': 'usesEngine(product);', 'contracts/x.ts': '', 'ui/q/node_modules/x/index.js': 'requestContractOf', 'pdf/myga/request.ts': 'requestContractOf' });
    const files = toolSourceFiles(root, 'ui/q', { sharedDir: 'ui/shared', contractsDir: 'contracts' });
    expect(files.map(path => path.slice(root.length + 1).split(sep).join('/'))).toEqual(['ui/q/src/index.ts', 'ui/shared/engine.ts', 'contracts/x.ts'].sort());
    expect(requestContractError({ files, requestContracts: false, productBacked: true, root })).toMatch(/^ui\/shared\/engine.ts declares request contracts/);
    // A build's sources include the SDK's own files when a fixture imports it by path.
    expect(requestContractError({ files: [join(SDK, 'src/products/index.ts')], requestContracts: false, productBacked: true, root: SDK })).toBe(null);
  });

  it('skips node_modules and the SDK\'s own code by a POSIX or a Windows path', () => {
    const sdkFile = join(SDK, 'src/products/index.ts');
    const files = ['/repo/node_modules/x/index.js', 'C:/repo/node_modules/x/index.js', 'C:\\repo\\node_modules\\x\\index.js', sdkFile.replaceAll('\\', '/'), sdkFile.replaceAll('/', '\\')];
    for (const file of files) {
      expect(requestContractError({ files: [file], requestContracts: false, productBacked: true, read: () => 'requestContractOf(product);' }), file).toBe(null);
    }
  });

  it('the build refuses code that declares contracts without the option; only bundled code counts', async () => {
    const declaring = callerRepo('refuse-build', '{}', { 'src/engine.ts': 'export const contractOf = (product) => product.requestContract;\n' });
    write(declaring, 'src/index.ts', `${CALLER}export { contractOf } from "./engine";\n`);
    await expect(build(declaring)).rejects.toThrow(/^src\/engine.ts declares request contracts \(requestContract, requestContractOf, usesEngine or definitionKey\), but illustrata.config does not set requestContracts: true\./);
    write(declaring, 'illustrata.config.mjs', 'export default { requestContracts: true };\n');
    await expect(build(declaring)).resolves.toBeTruthy();
    // A file the build never reads (not imported) does not count.
    const unused = callerRepo('refuse-unused', '{}', { 'src/unused.ts': 'export const c = (p) => p.requestContract;\n' });
    await expect(build(unused)).resolves.toBeTruthy();
  });

  it('illustrata-check release fails and doctor reports MISSING; the reverse is a warning', async () => {
    const root = callerRepo('warn-cli', '{}', { 'src/engine.ts': 'export const uses = (p) => usesEngine(p);\n' });
    write(root, 'src/index.ts', `${CALLER}export { uses } from "./engine";\n`);
    const { spawnSync } = await import('node:child_process');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'GITHUB_ACTIONS' && key !== 'GITHUB_SHA'));
    const cli = (...args) => spawnSync(process.execPath, [join(SDK, 'bin/illustrata-check.mjs'), ...args], { cwd: root, encoding: 'utf8', env: { ...env, ILLUSTRATA_IS_TEMPLATE: '' } });
    const release = cli('release');
    expect(release.status).toBe(1);
    expect(release.stderr).toContain('src/engine.ts declares request contracts');
    const doctor = cli('doctor');
    expect(doctor.status).toBe(1);
    expect(doctor.stdout).toMatch(/MISSING[\s\S]*\.: src\/engine.ts declares request contracts/);
    // The reverse: option on, nothing declares.
    write(root, 'src/index.ts', CALLER);
    write(root, 'illustrata.config.mjs', 'export default { requestContracts: true };\n');
    const reverse = cli('release');
    expect(reverse.status).toBe(0);
    expect(reverse.stderr).toContain('Warning: illustrata.config sets requestContracts: true, but no source of this tool mentions requestContract');
  });
});

describe('runtime drift', () => {
  it('reports opt-in runtime modules missing from the other copy as notes, not drift', () => {
    const other = tempDir();
    const runtime = join(SDK, 'src/runtime');
    cpSync(runtime, other, { recursive: true });
    rmSync(join(other, 'request-contracts.ts'));
    expect([...OPT_IN_RUNTIME_MODULES]).toEqual(['request-contracts.ts', 'engine-contracts.ts']);
    const result = checkRuntimeDrift(other);
    expect(result.differences).toEqual([]);
    expect(result.notes).toEqual(['only in the SDK (opt-in module, compiled in only when a tool\'s config asks for it): request-contracts.ts']);
    // A copy that has it must match it.
    writeFileSync(join(other, 'request-contracts.ts'), '// changed\n');
    expect(checkRuntimeDrift(other).differences).toEqual(['differs: request-contracts.ts']);
    // Any other missing file is still drift.
    rmSync(join(other, 'mount.ts'));
    expect(checkRuntimeDrift(other).differences).toContain('only in the SDK: mount.ts');
  });
});

describe('an independently versioned engine screen', () => {
  const support = { definitionKey: 'fixture--myga', requestVersions: ['1.0','2.0','3.0'], responseVersions: ['1.0','2.0'] };
  it('rejects declarations outside registrar limits before publishing', async () => {
    const { engineDeclaration } = await import('../lib/engine-contracts.mjs');
    const check = products => engineDeclaration(products, 'fixture', 'dev');
    expect(() => check(Array.from({ length: 51 }, (_, i) => ({ ...support, definitionKey: 'fixture--p' + i })))).toThrow();
    expect(() => check([{ ...support, definitionKey: 'fixture--' + 'a'.repeat(190) }])).toThrow();
    for (const requestVersions of [['1234567.0'], Array.from({ length: 21 }, (_, i) => i + '.1')])
      expect(() => check([{ ...support, requestVersions }])).toThrow();
  });
  const config = (product = support) => JSON.stringify({ requestContracts: true, engineContracts: [product] });
  it('binds the product line to the release, blocks copied unsupported versions and keeps Legacy and rates usable', async () => {
    const { loadVerifiedRelease } = await import('../lib/publish.mjs');
    const root = callerRepo('paired', config());
    const saved = await build(root, { write: true });
    const releases = join(root, 'dist/widget-releases');
    expect(loadVerifiedRelease(releases, COMMIT).releaseId).toBe(saved.release.releaseId);
    const dev = await build(root, { channel: 'dev', ref: 'refs/heads/topic', outDir: 'dev-out', write: true });
    const devFiles = loadVerifiedRelease(join(root, 'dev-out'), COMMIT).extraFiles;
    expect(JSON.parse(devFiles.find(f => f.path === 'assets/engine-contracts.json').bytes.toString()).products[0].definitionKey).toBe('fixture--dev--myga');
    expect(dev.release.releaseId).not.toBe(saved.release.releaseId);
    for (const contractVersion of ['1.0','2.0','3.0','4.0']) {
      const contract = { definitionKey: support.definitionKey, contractVersion };
      const engine = { ...ENGINE, requestContract: contract };
      const call = { slug: engine.slug, inputs: {} };
      const { requests, outcomes } = await run(saved.bytes, saved.release.embedType, 'hosted-tool', [engine, LEGACY], [
        { ...call, options: { contract } }, call, { ...call, options: { endpoint: 'rates' } }, { ...call, slug: LEGACY.slug },
      ]);
      const allowed = ['1.0','2.0'].includes(contractVersion);
      expect(requests).toHaveLength(allowed ? 3 : 2);
      expect(Boolean(outcomes[0].error)).toBe(!allowed);
      expect(outcomes[1].error.message).toContain('not sent');
      expect(outcomes[2].error).toBeUndefined();
      expect(outcomes[3].error).toBeUndefined();
    }
    writeFileSync(join(saved.directory, 'assets/engine-contracts.json'), '{}');
    expect(() => loadVerifiedRelease(releases, COMMIT)).toThrow();
  });
  it('refuses a foreign definition key', async () => {
    await expect(build(callerRepo('foreign', config({ ...support, definitionKey: 'different--myga' })))).rejects.toThrow('same client');
  });
});
