// Request-contract setup check. A product-backed tool whose code declares
// request contracts (it sends PDF products' requests) must be built with
// `requestContracts: true`: without it the runtime drops `contract`, so a
// PDF-shaped body goes out unmarked and, if the product runs on Spark (for
// example after it is switched back mid-session), reaches Spark under the
// wrong names. `buildRelease` therefore refuses such a build (no release can
// be built, checked or published), and `illustrata-check doctor` reports it.
// The reverse (the option on, nothing declaring a contract) is a warning.
//
// What counts as declaring: any of the tokens below in the tool's own source
// files the build read (its module graph, so only code that is bundled),
// with comments removed. A contract can only come from the product's
// `requestContract` (`requestContractOf(product)`, `product.requestContract`,
// a destructured `{ requestContract }`) or be written out with
// `definitionKey`, so a module that passes `{ contract }` to `calculate`
// names one of them. False positives: a string literal holding one of the
// tokens (such as UI text) also counts; the message names the file. Files in
// node_modules and the SDK's own code are not read.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { SDK_ROOT } from '../sdk.mjs';
import { stripJsComments } from './boundaries.mjs';

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
/** `requestContract` also matches `requestContractOf` and `requestContracts`. */
const DECLARES = /\brequestContract|\busesEngine\b|\bdefinitionKey\b/;
/** On Windows a build reports forward slashes and Node's path functions backslashes. */
const slashed = path => path.replaceAll('\\', '/');
/** The SDK's own code, read by a build that imports it by path (the SDK's fixtures). */
const SDK_CODE = ['src', 'lib', 'dist', 'bin'].map(dir => `${slashed(resolve(SDK_ROOT, dir))}/`);

function isClientSource(file) {
  const path = slashed(file);
  return SOURCE_FILE.test(path) && !path.split('/').includes('node_modules') && !SDK_CODE.some(dir => path.startsWith(dir));
}

/** The tool's source files (repository-relative, sorted) that declare request contracts. */
export function declaringFiles(files, { root = process.cwd(), read = path => readFileSync(path, 'utf8') } = {}) {
  return [...new Set(files.map(path => path.split('?')[0]))].filter(isClientSource).filter(path => {
    try { return DECLARES.test(stripJsComments(read(path))); } catch { return false; }
  }).map(path => relative(root, path).split(sep).join('/')).sort();
}

/** The error for code that declares contracts in a tool built without `requestContracts: true`, or null. */
export function requestContractError({ files, requestContracts, productBacked, root = process.cwd(), read }) {
  if (!productBacked || requestContracts) return null;
  const declaring = declaringFiles(files, { root, read });
  if (!declaring.length) return null;
  return `${declaring.join(', ')} ${declaring.length === 1 ? 'declares' : 'declare'} request contracts (requestContract, requestContractOf, usesEngine or definitionKey), but illustrata.config does not set requestContracts: true. A release built so drops every declared contract: the platform refuses those calls (409 PRODUCT_NOT_SUPPORTED), and a product that runs on Spark would get a PDF product's request. Set requestContracts: true in the tool's illustrata.config.`;
}

/** Warnings for a tool built with `requestContracts: true` whose code declares nothing. */
export function requestContractWarnings({ files, requestContracts, productBacked, root = process.cwd(), read }) {
  if (!productBacked || !requestContracts) return [];
  if (declaringFiles(files, { root, read }).length) return [];
  return ['illustrata.config sets requestContracts: true, but no source of this tool mentions requestContract, requestContractOf, usesEngine or definitionKey. Every call that sends a PDF product\'s request must declare it ({ contract: requestContractOf(product) }); a call that declares none is sent without a contract and refused for such a product.'];
}

/** Every source file in a tool's `src/` and the folders it may import (shared, contracts), for checks that do not build. */
export function toolSourceFiles(root, tool, layout = {}) {
  const folders = [join(root, tool, 'src')];
  if (tool !== '.' && layout.sharedDir) folders.push(join(root, layout.sharedDir));
  if (layout.contractsDir) folders.push(join(root, layout.contractsDir));
  const files = [];
  const walk = dir => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue;
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (SOURCE_FILE.test(entry)) files.push(resolve(path));
    }
  };
  for (const folder of folders) walk(folder);
  return [...new Set(files)].sort();
}
