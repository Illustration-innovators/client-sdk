// Module-graph check: every file a release build read must come from the
// tool's own folder, the shared folder, the contracts folder, node_modules or
// the SDK runtime.
//
// The boundaries check reads import statements; this check reads what the
// bundler actually loaded, so it also covers import.meta.glob, template
// literal dynamic imports, require, new URL assets, `#` package imports,
// workspace packages (a node_modules link whose real path is in the
// repository), CSS @import and url(), and the files Tailwind scanned. It also
// checks every illustrata.config the build loaded and what that config
// imported. It runs on the build's own record (`buildRelease` `sources` and
// `configFiles`) and never changes release bytes.
import { dirname, join, relative, resolve, sep } from 'node:path';
import { SDK_ROOT } from '../sdk.mjs';
import { realPath } from './boundaries.mjs';

function within(dir, file) {
  const rel = relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel));
}

/** The folders a release may read, as real paths, with display names. */
export function allowedSourceFolders({ repoRoot, toolDir, layout = {} }) {
  const root = resolve(repoRoot);
  const tool = resolve(toolDir);
  const multiTool = tool !== root;
  const folders = [{ path: realPath(tool), label: multiTool ? `${relative(root, tool).split(sep).join('/')}/` : 'the repository' }];
  if (multiTool && layout.sharedDir) folders.push({ path: realPath(resolve(root, layout.sharedDir)), label: `${layout.sharedDir}/` });
  if (layout.contractsDir) folders.push({ path: realPath(resolve(root, layout.contractsDir)), label: `${layout.contractsDir}/` });
  folders.push({ path: realPath(resolve(SDK_ROOT, 'src/runtime')), label: 'the SDK runtime' });
  folders.push({ path: realPath(resolve(SDK_ROOT, 'src/contract')), label: 'the SDK runtime' });
  return folders;
}

/**
 * A file the build may read: inside an allowed folder, in the repository's
 * own `node_modules/` (by real path, so a workspace package linked from
 * elsewhere in the repository is judged by where it lives, and
 * `pdf/node_modules/` is not the repository's), or outside the repository
 * altogether (an installed or linked SDK, a shared cache).
 */
function readable(real, realRoot, folders) {
  if (folders.some(folder => within(folder.path, real))) return true;
  if (within(join(realRoot, 'node_modules'), real)) return true;
  return !within(realRoot, real);
}

function ruleText(folders) {
  const labels = [...new Set([...folders.map(folder => folder.label).filter(label => label !== 'the SDK runtime'), 'node_modules', 'the SDK runtime'])];
  return `a release reads only ${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

const shownPath = (realRoot, real) => (within(realRoot, real) ? relative(realRoot, real).split(sep).join('/') : real);

/**
 * Files in `sources` (absolute paths the build read) that the release may
 * not include. Each line names the file and the rule.
 */
export function checkSources({ sources, repoRoot, toolDir, layout = {} }) {
  const realRoot = realPath(resolve(repoRoot));
  const folders = allowedSourceFolders({ repoRoot, toolDir, layout });
  const rule = ruleText(folders);
  const violations = [];
  for (const source of sources) {
    const real = realPath(source);
    if (!readable(real, realRoot, folders)) violations.push(`${shownPath(realRoot, real)}  rule: ${rule}`);
  }
  return violations;
}

/**
 * illustrata.config files and the files they import that the build may not
 * depend on. The config files themselves (`configPaths`) and files directly
 * in the repository root are allowed; so is anything `checkSources` allows.
 * A file in another folder of the repository (pdf/, say) is refused: a config
 * runs in every screen's build and could copy it into the release.
 */
export function checkConfigFiles({ configFiles = [], configPaths = [], repoRoot, toolDir, layout = {} }) {
  const realRoot = realPath(resolve(repoRoot));
  const folders = allowedSourceFolders({ repoRoot, toolDir, layout });
  const own = new Set(configPaths.map(path => realPath(path)));
  const rule = `an illustrata.config imports only files in the repository root, ${ruleText(folders).replace(/^a release reads only /, '')}`;
  const violations = [];
  for (const file of configFiles) {
    const real = realPath(file);
    if (own.has(real) || readable(real, realRoot, folders) || dirname(real) === realRoot) continue;
    violations.push(`${shownPath(realRoot, real)}  rule: ${rule}`);
  }
  return violations;
}

/**
 * A `buildRelease` `verifySources` callback. With `layout.configured` (the
 * root config sets `layout`) a file from outside the allowed folders refuses
 * the release; without it (every repository before `layout` existed) each is
 * printed through `warn` and the build goes on, as before.
 */
export function sourceVerifier({ repoRoot, toolDir, layout = {}, warn = message => console.error(`Warning: ${message}`) }) {
  return (sources, { configFiles = [], configPaths = [] } = {}) => {
    const violations = [
      ...checkSources({ sources, repoRoot, toolDir, layout }),
      ...checkConfigFiles({ configFiles, configPaths, repoRoot, toolDir, layout }),
    ];
    if (!violations.length) return;
    const message = `The release build read files from outside its folders:\n\n  ${violations.join('\n  ')}\n\nMove what the tool needs into its own folder, ${layout.sharedDir ?? 'shared'}/${layout.contractsDir ? ` or ${layout.contractsDir}/` : ''}; for Tailwind, use source(none) with @source lines (illustrata-check styles).`;
    if (layout.configured) throw new Error(message);
    warn(`${message}\nThis becomes an error once illustrata.config sets layout.`);
  };
}
