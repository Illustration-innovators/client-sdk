// The optional server Calculator API module (`api.entry`), built for real: a
// product-backed tool may carry one, it must export what the platform calls,
// and preview and Dev builds still refuse it.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildRelease } from '../lib/build.mjs';
import { SERVER_MODULE_PATH } from '../lib/descriptor.mjs';
import { loadVerifiedRelease, publishRelease } from '../lib/publish.mjs';
import { COMMIT, fakeS3, SDK, tempDir } from './support.mjs';

const BASE = join(SDK, `fixtures/.graph-server-${process.pid}`);
afterAll(() => rmSync(BASE, { recursive: true, force: true }));

const PRODUCTS = { type: 'illustrata-products', productBinding: 'single', productContractKeys: ['fixture-api'], endpointRoles: ['calculation'], compatibleProductTypes: ['illustration-demo'] };
const VERSION = 'export const contractVersion = 1;\n';
const REQUESTS = 'export function productRequests(inputs, { products }) { return { ok: true, requests: [{ product: products[0].slug, endpoint: "calculation", inputs }] }; }\n';
const CALCULATE = 'import { double } from "./engine";\nexport async function calculate(inputs, { productResponses }) { return { ok: true, inputs, results: { value: double(productResponses?.[0].rate ?? inputs.rate) } }; }\n';

/** A tool with a server module (`api` is its source, or null for none). */
function tool(name, api, integration = PRODUCTS) {
  const root = join(BASE, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  const write = (path, text) => writeFileSync(join(root, path), text);
  write('package.json', JSON.stringify({ name, private: true, type: 'module' }));
  write('calculator.manifest.json', JSON.stringify({
    schemaVersion: 1, runtimeContractVersion: 1, embedType: 'fixture--api', clientKey: 'fixture', calculatorKey: 'api',
    displayName: 'API fixture', description: 'Test fixture.', integration, deliveryModes: ['javascript'],
    publication: { independent: true }, ...(api === null ? {} : { api: { entry: 'src/api.ts' } }),
  }));
  write('src/index.ts', 'import { createElement } from "react";\nexport const CALCULATOR_CSS = "";\nexport function Calculator() { return createElement("p", null, "API fixture"); }\n');
  write('src/engine.ts', 'export const double = (value: number) => value * 2;\n');
  if (api !== null) write('src/api.ts', api);
  return root;
}

const build = (root, options = {}) => buildRelease({ root, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', ...options });

describe('server Calculator API module', () => {
  it('is built into a product-backed release, listed in release.json, and publishable from main', async () => {
    const outDir = tempDir();
    const built = await build(tool('products', VERSION + REQUESTS + CALCULATE), { write: true, outDir });
    const release = JSON.parse(readFileSync(join(built.directory, 'release.json'), 'utf8'));
    expect(release.files.map(file => file.path)).toEqual(['assets/calculator.json', SERVER_MODULE_PATH, 'widget.js']);
    expect(release.files.find(file => file.path === SERVER_MODULE_PATH).contentType).toBe('text/javascript');
    // Source-manifest-only: the descriptor never names the module.
    expect(release.calculator).not.toHaveProperty('api');
    expect(release.calculator.integration.type).toBe('illustrata-products');

    const api = await import(/* @vite-ignore */ pathToFileURL(join(built.directory, SERVER_MODULE_PATH)).href);
    expect(Object.keys(api).sort()).toEqual(['calculate', 'contractVersion', 'productRequests']);
    expect(api.contractVersion).toBe(1);
    expect(api.productRequests({ age: 60 }, { products: [{ slug: 'fia' }] }).requests).toEqual([{ product: 'fia', endpoint: 'calculation', inputs: { age: 60 } }]);
    expect((await api.calculate({}, { productResponses: [{ rate: 4 }] })).results).toEqual({ value: 8 });

    expect(loadVerifiedRelease(outDir).release.releaseId).toBe(release.releaseId);
    const s3 = fakeS3();
    publishRelease({ releasesRoot: outDir, bucket: 'illustrata-test-bucket', expectedCommit: COMMIT, ref: 'refs/heads/main', aws: s3.aws, log: () => {} });
    expect([...s3.objects.keys()].some(key => key.endsWith(`/${SERVER_MODULE_PATH}`))).toBe(true);
  });

  it('is refused without the exports the platform calls', async () => {
    await expect(build(tool('no-requests', VERSION + CALCULATE))).rejects.toThrow('fixture--api: Calculator API module must export productRequests (src/api.ts)');
    await expect(build(tool('no-calculate', VERSION + REQUESTS))).rejects.toThrow(/must export calculate \(/);
    await expect(build(tool('standalone-no-version', CALCULATE, { type: 'standalone' }))).rejects.toThrow(/must export contractVersion \(/);
  });

  it('needs no productRequests in a standalone tool', async () => {
    const built = await build(tool('standalone', VERSION + CALCULATE, { type: 'standalone' }));
    expect(built.release.files.map(file => file.path)).toContain(SERVER_MODULE_PATH);
  });

  it('is still refused in a preview or Dev build of a product-backed tool', async () => {
    const root = tool('channels', VERSION + REQUESTS + CALCULATE);
    await expect(build(root, { channel: 'next' })).rejects.toThrow(/has a server module.*Build it from main only/);
    await expect(build(root, { channel: 'dev', ref: 'refs/heads/fix-x' })).rejects.toThrow(/has a server module.*Build it from main only/);
  });

  it('leaves widget.js unchanged, and is absent without api', async () => {
    const withApi = await build(tool('with-api', VERSION + REQUESTS + CALCULATE));
    const without = await build(tool('without-api', null));
    expect(without.bytes.equals(withApi.bytes)).toBe(true);
    expect(without.release.files.map(file => file.path)).toEqual(['assets/calculator.json', 'widget.js']);
  });
});
