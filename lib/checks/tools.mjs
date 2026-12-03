// Finds the tools of a client repository, for CI matrices and `doctor`.
//
// A repository holds either one tool at its root (calculator.manifest.json at
// the root) or several under tools/<tool>/. Tool directories are returned
// relative to the repository root with forward slashes: "." for the root tool.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MANIFEST_FILE } from '../descriptor.mjs';

/** The clientKey of a repository copied from the template before its setup script ran. */
export const TEMPLATE_CLIENT_KEY = 'example';

/** Default product folder of a tool; `illustrata-check removal` uses the same. */
export const PRODUCTS_DIR = 'src/products';

function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** "./tools/a/" and "tools/a" both become "tools/a"; the root is ".". */
export function normalizeToolDir(dir) {
  const trimmed = String(dir).trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  return trimmed === '' ? '.' : trimmed;
}

/**
 * Tool directories of the repository at `root`: `["."]` when the root has a
 * calculator.manifest.json, otherwise every `tools/<tool>/` holding one,
 * sorted. Throws when there is none.
 */
export function discoverTools(root = process.cwd()) {
  const rootDir = resolve(root);
  if (existsSync(join(rootDir, MANIFEST_FILE))) return ['.'];
  const toolsDir = join(rootDir, 'tools');
  const tools = isDirectory(toolsDir)
    ? readdirSync(toolsDir).filter(name => isDirectory(join(toolsDir, name)) && existsSync(join(toolsDir, name, MANIFEST_FILE))).sort().map(name => `tools/${name}`)
    : [];
  if (!tools.length) throw new Error(`No tool found in ${rootDir}: expected ${MANIFEST_FILE} at the repository root or in tools/<tool>/.`);
  return tools;
}

/**
 * The tool list a check runs on: `list` (a JSON array of tool directories, as
 * the reusable CI workflow's `tools` input passes it) when given and not
 * empty, otherwise `discoverTools`. Every listed directory must hold a
 * manifest and stay inside the repository.
 */
export function resolveTools(root = process.cwd(), list = '') {
  const rootDir = resolve(root);
  if (list === undefined || list === null || String(list).trim() === '') return discoverTools(rootDir);
  let parsed;
  try { parsed = JSON.parse(list); } catch { throw new Error(`tools must be a JSON array of tool directories, for example ["tools/quotes"]; got ${list}`); }
  if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) throw new Error(`tools must be a JSON array of tool directories; got ${list}`);
  if (!parsed.length) return discoverTools(rootDir);
  const tools = [...new Set(parsed.map(normalizeToolDir))];
  for (const tool of tools) {
    const rel = relative(rootDir, resolve(rootDir, tool));
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`Tool directory ${tool} is outside the repository`);
    if (!existsSync(join(rootDir, tool, MANIFEST_FILE))) throw new Error(`No ${MANIFEST_FILE} in tool directory ${tool}`);
  }
  return tools;
}

/** Product folders (directories only) under `<tool>/src/products/`, sorted. */
export function productFolders(root, tool) {
  const dir = join(resolve(root), tool, ...PRODUCTS_DIR.split('/'));
  if (!isDirectory(dir)) return [];
  return readdirSync(dir).filter(name => isDirectory(join(dir, name))).sort();
}

/** `[{ tool, product }]` for every product folder of every tool; empty when there is none. */
export function removalMatrix(root, tools) {
  return tools.flatMap(tool => productFolders(root, tool).map(product => ({ tool, product })));
}

/**
 * Problems when a tool still carries the template's placeholder clientKey,
 * meaning the repository was copied from the template and its setup script
 * has not run. A repository that is itself a GitHub template is exempt.
 */
export function templateGuard(root, tools, { isTemplate = false } = {}) {
  if (isTemplate) return [];
  const problems = [];
  for (const tool of tools) {
    const path = join(resolve(root), tool, MANIFEST_FILE);
    let clientKey;
    try { clientKey = JSON.parse(readFileSync(path, 'utf8')).clientKey; } catch { continue; }
    if (clientKey === TEMPLATE_CLIENT_KEY) {
      problems.push(`${relative(resolve(root), path).split(sep).join('/')} has clientKey "${TEMPLATE_CLIENT_KEY}": this repository was copied from the template and its setup script has not been run.`);
    }
  }
  return problems;
}

/** Reads a GitHub-style boolean ("true"/"false"/""); anything but "true" is false. */
export function truthy(value) {
  return String(value ?? '').trim().toLowerCase() === 'true';
}
