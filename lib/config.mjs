// Loads a repository's illustrata.config.{ts,mts,js,mjs}.
//
// The config holds the build settings that vary per repository (Vite plugins
// such as Tailwind, CSS options) and the optional per-repository hooks. Vite
// bundles a TypeScript config the same way it bundles vite.config.ts.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const CONFIG_FILES = ['illustrata.config.ts', 'illustrata.config.mts', 'illustrata.config.mjs', 'illustrata.config.js'];

const ALLOWED_KEYS = new Set(['plugins', 'css', 'entry', 'buildQuery', 'checks', 'layout', 'requestContracts', 'engineContracts']);
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Keys of `layout`, the repository's folder settings. */
const LAYOUT_KEYS = new Set(['toolsDir', 'sharedDir', 'contractsDir']);
/** A folder relative to the repository root: plain segments, no `.`/`..`, no leading or trailing slash. */
const REPO_FOLDER = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;

/** The default shared folder of a several-tools repository. */
export const DEFAULT_SHARED_DIR = 'shared';
/** The default tools folder when the repository root holds no tool. */
export const DEFAULT_TOOLS_DIR = 'tools';

export function findConfigFile(...directories) {
  for (const directory of directories) {
    for (const name of CONFIG_FILES) {
      const path = join(directory, name);
      if (existsSync(path)) return path;
    }
  }
  return null;
}

export function validateConfig(config, path = 'illustrata config') {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`${path} must export an object`);
  const unknown = Object.keys(config).filter(key => !ALLOWED_KEYS.has(key));
  if (unknown.length) throw new Error(`${path} has unsupported keys: ${unknown.join(', ')}`);
  if (config.plugins !== undefined && !Array.isArray(config.plugins)) throw new Error(`${path}: plugins must be an array`);
  for (const plugin of (config.plugins ?? []).flat(Infinity)) {
    if (plugin && typeof plugin === 'object' && typeof plugin.name === 'string' && plugin.name.startsWith('vite:react')) {
      throw new Error(`${path}: do not include @vitejs/plugin-react; the SDK builder adds it`);
    }
  }
  if (config.css !== undefined && (!config.css || typeof config.css !== 'object')) throw new Error(`${path}: css must be an object`);
  if (config.entry !== undefined && (typeof config.entry !== 'string' || !/^src\/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs)$/.test(config.entry) || config.entry.includes('..'))) {
    throw new Error(`${path}: entry must be a path under src/`);
  }
  if (config.buildQuery !== undefined) {
    const query = config.buildQuery;
    if (!query || typeof query !== 'object' || typeof query.from !== 'string' || typeof query.export !== 'string'
      || query.from.includes('..') || !/^[A-Za-z0-9_./-]+\.(?:ts|js|mjs)$/.test(query.from) || !IDENTIFIER.test(query.export)) {
      throw new Error(`${path}: buildQuery must be { from: "<relative module>", export: "<name>" }`);
    }
  }
  if (config.requestContracts !== undefined && typeof config.requestContracts !== 'boolean') throw new Error(`${path}: requestContracts must be true or false`);
  if (config.checks !== undefined && (!config.checks || typeof config.checks !== 'object')) throw new Error(`${path}: checks must be an object`);
  const removal = config.checks?.removal;
  if (removal !== undefined && (!removal || typeof removal !== 'object')) throw new Error(`${path}: checks.removal must be an object`);
  for (const key of ['typecheckCommand', 'testCommand']) {
    if (removal?.[key] !== undefined && (typeof removal[key] !== 'string' || !removal[key].trim())) throw new Error(`${path}: checks.removal.${key} must be a non-empty command string`);
  }
  if (removal?.commands !== undefined && (!Array.isArray(removal.commands) || removal.commands.some(command => typeof command !== 'string'))) throw new Error(`${path}: checks.removal.commands must be an array of command strings`);
  if (config.layout !== undefined) validateLayout(config.layout, path);
  return config;
}

function validateLayout(layout, path) {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new Error(`${path}: layout must be an object`);
  const unknown = Object.keys(layout).filter(key => !LAYOUT_KEYS.has(key));
  if (unknown.length) throw new Error(`${path}: layout has unsupported keys: ${unknown.join(', ')} (allowed: ${[...LAYOUT_KEYS].join(', ')})`);
  for (const key of LAYOUT_KEYS) {
    const value = layout[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !REPO_FOLDER.test(value) || value.split('/').some(segment => segment === '.' || segment === '..')) {
      throw new Error(`${path}: layout.${key} must be a folder relative to the repository root, such as "ui" or "ui/shared" (no "..", no leading or trailing slash)`);
    }
  }
  for (const key of LAYOUT_KEYS) {
    if (layout[key]?.split('/').includes('node_modules')) throw new Error(`${path}: layout.${key} may not be or sit inside node_modules`);
  }
  const folders = Object.entries(layout).filter(([, value]) => value !== undefined);
  for (const [a, first] of folders) {
    for (const [b, second] of folders) {
      if (a === b) continue;
      if (first === second) throw new Error(`${path}: layout.${a} and layout.${b} name the same folder`);
      if (a !== 'toolsDir' && second.startsWith(`${first}/`)) throw new Error(`${path}: layout.${b} is inside layout.${a}`);
    }
  }
  // Tools are <toolsDir>/<tool>/. The contracts folder never sits among
  // them, and the shared folder may sit beside them (ui/shared) but never
  // inside one (ui/quotes/shared).
  const toolsDir = layout.toolsDir ?? DEFAULT_TOOLS_DIR;
  const toolsLabel = layout.toolsDir ? 'layout.toolsDir' : `the default tools folder (${DEFAULT_TOOLS_DIR}/)`;
  if (layout.contractsDir?.startsWith(`${toolsDir}/`)) throw new Error(`${path}: layout.contractsDir is inside ${toolsLabel}; keep contracts outside the tools`);
  if (layout.sharedDir?.startsWith(`${toolsDir}/`) && layout.sharedDir.split('/').length > toolsDir.split('/').length + 1) {
    throw new Error(`${path}: layout.sharedDir is inside a tool folder (${toolsDir}/<tool>/); put it beside the tools, such as ${toolsDir}/shared, or outside ${toolsDir}/`);
  }
  // A tool at the repository root would hold every other folder (pdf/ too),
  // so a repository that sets layout keeps its tools in a folder of their own.
  if (layout.toolsDir === undefined) {
    throw new Error(`${path}: layout needs layout.toolsDir: a repository that sets layout keeps its tools in <toolsDir>/<tool>/ (for example toolsDir: "ui"), never at the repository root`);
  }
}

/**
 * The repository's folder settings with their defaults:
 *   toolsDir      null: a tool at the root, otherwise tools/<tool>/ (as before);
 *                 a folder: every <toolsDir>/<tool>/ holding a manifest
 *   sharedDir     "shared"
 *   contractsDir  null: no contracts zone
 *   configured    whether the root config sets `layout` at all
 */
export function resolveLayout(config = {}) {
  const layout = config.layout ?? {};
  return {
    toolsDir: layout.toolsDir ?? null,
    sharedDir: layout.sharedDir ?? DEFAULT_SHARED_DIR,
    contractsDir: layout.contractsDir ?? null,
    // True when the root config sets `layout`: the folder checks then fail
    // instead of warning (existing repositories without it keep passing).
    configured: config.layout !== undefined,
  };
}

/**
 * Loads the first config file found in `toolDir`, then `rootDir`. Returns an
 * empty config when there is none, which is the calculators repository's case.
 */
export async function loadIllustrataConfig(toolDir, rootDir = toolDir) {
  const path = findConfigFile(toolDir, rootDir);
  if (!path) return { path: null, config: {}, dependencies: [] };
  const { loadConfigFromFile } = await import('vite');
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, path, rootDir, 'silent');
  const config = validateConfig(loaded?.config ?? {}, path);
  if (config.layout !== undefined && resolve(dirname(path)) !== resolve(rootDir)) {
    throw new Error(`${path}: layout is a repository setting; set it in the illustrata.config at the repository root, not in a tool's`);
  }
  // Files the config bundle imported (absolute), for the build-input check.
  // Vite reports them relative to the working directory.
  const dependencies = (loaded?.dependencies ?? []).map(dependency => resolve(dependency));
  return { path, config, dependencies };
}

/**
 * The repository's folder settings (`resolveLayout`), read from the
 * illustrata.config at `rootDir` only: the defaults when there is no config
 * file; a config file that cannot be loaded is an error. Pass an already
 * loaded `{ path, config }` to avoid loading the root config twice.
 */
export async function loadRepoLayout(rootDir, loaded = null) {
  return resolveLayout((await loadRootConfig(rootDir, loaded)).config);
}

/**
 * The root illustrata.config as `{ path, config, dependencies }`; `path` is
 * null and `config` empty when there is none. Reuses `loaded` when it is the
 * root config.
 */
export async function loadRootConfig(rootDir, loaded = null) {
  const root = resolve(rootDir);
  const rootConfigPath = findConfigFile(root);
  if (!rootConfigPath) return { path: null, config: {}, dependencies: [] };
  if (loaded && loaded.path === rootConfigPath) return loaded;
  return loadIllustrataConfig(root, root);
}
