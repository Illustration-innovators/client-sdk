// Import-boundary check for client UI repositories.
//
// Zones (paths relative to the source directory, default `src/`):
//   contract        contract/**            may import: contract
//   template        template/**            may import: template, contract
//   products-root   products/*.ts(x)       may import: products-root, template, contract
//   registry        products/registry.ts   additionally: any product
//   product:<x>     products/<x>/**        may import: itself, products-root (not registry), template, contract
//   root            *.ts(x)                may import: root, registry, products-root, template, contract, the manifest
//   demo            demo/**                may import anything; nothing outside demo imports demo
//
// The template never imports a product, no product imports another product,
// and only the registry names product folders. These rules keep any product
// removable without touching the rest.
//
// Multi-tool repositories (`illustrata-check boundaries --dir tools/<tool>`)
// add one zone outside the tool:
//   shared          <repo>/shared/**       may import: shared (and contracts)
// Every zone of the tool except contract may import shared. Another tool's
// folder is `outside` and stays forbidden, and shared never imports a tool.
// The shared folder is checked too. Without --dir there is no shared zone.
// The shared folder is `layout.sharedDir` in the root illustrata.config
// (default `shared`).
//
// A repository that also holds PDF products may set `layout.contractsDir`
// (for example `contracts`): plain data and types both sides agree on. Off by
// default. When set, it adds one more zone, with or without --dir:
//   contracts       <repo>/<contractsDir>/** may import: contracts
// Every zone (the tool's and shared) may import contracts; contracts imports
// only itself and is checked too. Everything else outside the tool stays
// forbidden, including the PDF products.
//
// For a tool in a subfolder (--dir tools/<tool>), the tool's own folder
// outside src/ (`tool`, for example standalone/index.html?raw) may be
// imported by every zone of the tool.
//
// Comments are removed before scanning. A string that merely contains
// import-like text (`"import x from '../y'"`) is still read as an import: the
// scanner is not a parser. Write such text another way if it trips the check.
//
// Compatibility: the check now reads .js/.jsx/.mjs/.cjs/.mts/.cts, more import
// forms and real paths. A repository whose root config does not set `layout`
// gets the findings the earlier check (.ts/.tsx, static and quoted dynamic
// imports, lexical paths) would not have reported as warnings only
// (`introduced`), so nothing that passed before fails.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Every JavaScript and TypeScript source a bundler would compile. */
export const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

// Each pattern captures one specifier as the group `spec`. The static
// scanner is the fast first line; the release builder's module-graph check
// (illustrata-check release, illustrata-release build) is the backstop for
// anything it cannot see.
const PATTERNS = [
  // import x from "...", import "...", export * from "...", across lines and after other code
  /(?:^|[^\w$.])(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?(['"])(?<spec>[^'"]+)\1/g,
  // import("..."), import(`...`)
  /(?:^|[^\w$.])import\(\s*(['"`])(?<spec>[^'"`$]+)\1/g,
  // import(`../folder/${name}`): the static part before the first ${
  /(?:^|[^\w$.])import\(\s*`(?<spec>[^`$]*)\$\{/g,
  // require("...")
  /(?:^|[^\w$.])require\(\s*(['"`])(?<spec>[^'"`$]+)\1/g,
  // new URL("...", import.meta.url)
  /new\s+URL\(\s*(['"`])(?<spec>[^'"`$]+)\1\s*,\s*import\.meta\.url/g,
];
// import.meta.glob("..." | ["...", "..."]): each pattern's static folder.
const GLOB_RE = /import\.meta\.glob(?:<[^>]*>)?\(\s*(\[[^\]]*\]|(['"`])[^'"`]*\2)/g;
const GLOB_CHARS = /[*?{[]/;

/** `[{ spec, index }]`: every module specifier in `text`, with its position. */
export function specifiersIn(text) {
  const found = [];
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text))) {
      const spec = match.groups.spec;
      found.push({ spec, index: match.index + match[0].lastIndexOf(spec) });
    }
  }
  GLOB_RE.lastIndex = 0;
  let match;
  while ((match = GLOB_RE.exec(text))) {
    for (const item of match[1].matchAll(/(['"`])([^'"`]*)\1/g)) {
      const pattern = item[2].replace(/^!/, '');
      const cut = pattern.search(GLOB_CHARS);
      const folder = cut === -1 ? pattern : pattern.slice(0, cut).replace(/[^/]*$/, '') || './';
      found.push({ spec: folder, index: match.index + match[0].indexOf(item[0]) });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

const isPathSpecifier = spec => spec.startsWith('.') || spec.startsWith('/');

/** Source files under `dir`. Symbolic links are not followed: a link is judged by where it points when imported. */
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) walk(full, out);
    else if (SOURCE_EXTENSIONS.has(full.slice(full.lastIndexOf('.')))) out.push(full);
  }
  return out;
}

const realPathOf = process.platform === 'win32' ? realpathSync.native : realpathSync;

/**
 * The real path of `path`, following symbolic links, for a path that may not
 * exist (an import without its extension): the nearest existing ancestor is
 * resolved and the rest appended. On Windows it is also the long name in its
 * stored letter case: a folder reached by its short name (RUNNER~1) or in
 * another case must compare equal to the paths a build reports.
 */
export function realPath(path) {
  let current = resolve(path);
  const rest = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return resolve(path);
    rest.unshift(basename(current));
    current = parent;
  }
  return join(realPathOf(current), ...rest);
}

function inDir(rel, dir) {
  return rel === dir || rel.startsWith(`${dir}/`);
}

function within(dir, file) {
  const rel = relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function zoneOf(file, srcDir, manifestPath, sharedDir = null, contractsDir = null, toolDir = null) {
  if (file === manifestPath) return 'manifest';
  if (contractsDir && within(contractsDir, file)) return 'contracts';
  if (sharedDir && within(sharedDir, file)) return 'shared';
  const rel = relative(srcDir, file).split(sep).join('/');
  if (rel.startsWith('..')) return toolDir && within(toolDir, file) ? 'tool' : 'outside';
  if (inDir(rel, 'contract')) return 'contract';
  if (inDir(rel, 'template')) return 'template';
  if (inDir(rel, 'demo')) return 'demo';
  if (inDir(rel, 'products')) {
    const parts = rel.split('/');
    if (parts.length === 2) return parts[1].replace(/\.[^.]+$/, '') === 'registry' ? 'registry' : 'products-root';
    return `product:${parts[1]}`;
  }
  return 'root';
}

export function isAllowed(from, to) {
  if (from === 'demo') return true;
  if (to === 'demo' || to === 'outside') return false;
  // Only reachable when layout.contractsDir is set.
  if (from === 'contracts') return to === 'contracts';
  if (to === 'contracts') return true;
  // The tool's own folder outside src/: any zone of the tool, never shared.
  if (to === 'tool') return from !== 'shared';
  if (from === 'shared') return to === 'shared';
  if (to === 'shared') return from !== 'contract';
  if (to === 'manifest') return from === 'root';
  if (from.startsWith('product:')) return to === from || to === 'products-root' || to === 'template' || to === 'contract';
  switch (from) {
    case 'contract': return to === 'contract';
    case 'template': return to === 'template' || to === 'contract';
    case 'products-root': return to === 'products-root' || to === 'template' || to === 'contract';
    case 'registry': return to === 'registry' || to === 'products-root' || to === 'template' || to === 'contract' || to.startsWith('product:');
    case 'root': return to === 'root' || to === 'registry' || to === 'products-root' || to === 'template' || to === 'contract';
    default: return false;
  }
}

/**
 * The rule a refused import breaks, in words, naming the configured folders.
 * `folders` is `{ shared, contracts }`: display paths, or null when the zone
 * does not exist in this run.
 */
export function ruleFor(from, to, { shared = null, contracts = null } = {}) {
  const extra = [shared && `${shared}/`, contracts && `${contracts}/`].filter(Boolean);
  const plus = extra.length ? `, ${extra.join(', ')}` : '';
  const ownFolder = ['its own folder', ...extra].join(', ').replace(/, ([^,]*)$/, ' and $1');
  if (to === 'demo') return 'nothing outside src/demo imports src/demo';
  if (from === 'contracts' && to === 'package') return `${contracts}/ is plain data and types: no packages, node: built-ins or # imports`;
  if (from === 'contracts') return `${contracts}/ is plain data and types and imports only ${contracts}/`;
  if (from === 'shared') return `${shared}/ imports only ${shared}/${contracts ? ` and ${contracts}/` : ''}; it never imports a tool`;
  if (to === 'outside') return `a tool imports only ${ownFolder}; never another tool or any other folder of the repository`;
  if (to === 'manifest') return 'only src/*.ts(x) imports the manifest';
  if (from === 'contract') return `src/contract imports only src/contract${contracts ? ` and ${contracts}/` : ''}`;
  if (from === 'template' && to.startsWith('product:')) return 'the template never imports a product';
  if (from.startsWith('product:') && to.startsWith('product:')) return 'no product imports another product';
  if (to === 'registry') return 'only src/*.ts(x) imports src/products/registry.ts';
  if (to.startsWith('product:')) return 'only src/products/registry.ts imports a product folder';
  if (from === 'template') return 'the template imports only src/template and src/contract' + plus;
  return `${from} may not import ${to}`;
}

/**
 * JavaScript or TypeScript with comments replaced by spaces (line breaks
 * kept, so positions and line numbers stay right). Strings and template
 * literals are skipped as a whole; a regular expression literal holding a
 * quote or `//` can confuse it, which only ever hides or shows an import in
 * that file.
 */
export function stripJsComments(text) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '/' && next === '/') {
      const end = text.indexOf('\n', index);
      const stop = end === -1 ? text.length : end;
      out += ' '.repeat(stop - index);
      index = stop;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(index, stop).replace(/[^\n]/g, ' ');
      index = stop;
    } else if (char === '"' || char === "'" || char === '`') {
      let stop = index + 1;
      while (stop < text.length && text[stop] !== char) {
        if (text[stop] === '\\') stop += 1;
        else if (char !== '`' && text[stop] === '\n') break;
        stop += 1;
      }
      stop = Math.min(stop + 1, text.length);
      out += text.slice(index, stop);
      index = stop;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

// The earlier scanner, kept only to tell which findings are new (see the top).
const LEGACY_EXTENSIONS = new Set(['.ts', '.tsx']);
const LEGACY_IMPORT_RE = /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const LEGACY_DYNAMIC_RE = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

function legacyFindings(files, zone) {
  const found = new Set();
  for (const file of files) {
    if (!LEGACY_EXTENSIONS.has(file.slice(file.lastIndexOf('.')))) continue;
    const text = readFileSync(file, 'utf8');
    const from = zone(file);
    for (const re of [LEGACY_IMPORT_RE, LEGACY_DYNAMIC_RE]) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(text))) {
        const spec = match[1];
        if (!spec.startsWith('.')) continue;
        if (!isAllowed(from, zone(resolve(dirname(file), spec.split('?')[0])))) found.add(`${file}\0${spec}`);
      }
    }
  }
  return found;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/**
 * Returns `{ files, imports, violations, introduced }`; violations are
 * human-readable lines ending in the rule they break, and `introduced` holds
 * those the earlier check would not have reported (a warning, not an error,
 * for a repository without `layout`). `root` is the tool directory (holds
 * calculator.manifest.json). Pass `repoRoot` for a tool inside a multi-tool
 * repository: `<repoRoot>/<sharedDir>` (default `shared`) becomes the shared
 * zone and is checked as well, and paths in violations are relative to
 * `repoRoot`. `contractsDir` (relative to `repoRoot`, or to `root` without
 * it) adds the contracts zone; it is off by default.
 */
export function checkBoundaries({ root = process.cwd(), srcDir = 'src', repoRoot, sharedDir = 'shared', contractsDir = null } = {}) {
  const rootDir = resolve(root);
  const src = resolve(rootDir, srcDir);
  if (!existsSync(src)) throw new Error(`No source directory at ${src}`);
  const manifestPath = join(rootDir, 'calculator.manifest.json');
  const displayRoot = repoRoot ? resolve(repoRoot) : rootDir;
  const sharedPath = repoRoot && sharedDir ? resolve(displayRoot, sharedDir) : null;
  const contractsPath = contractsDir ? resolve(displayRoot, contractsDir) : null;
  const folders = {
    shared: sharedPath ? relative(displayRoot, sharedPath).split(sep).join('/') : null,
    contracts: contractsPath ? relative(displayRoot, contractsPath).split(sep).join('/') : null,
  };
  const files = walk(src);
  if (sharedPath && existsSync(sharedPath)) walk(sharedPath, files);
  if (contractsPath && existsSync(contractsPath)) walk(contractsPath, files);
  // Zones are decided on real paths, so a symbolic link cannot relabel a
  // folder (a link in shared/ pointing at pdf/ is still pdf/).
  const real = {
    src: realPath(src),
    manifest: realPath(manifestPath),
    shared: sharedPath && realPath(sharedPath),
    contracts: contractsPath && realPath(contractsPath),
  };
  // The tool's own folder outside src/ is a zone only for a tool in a
  // subfolder; at the repository root the "tool folder" would be everything.
  real.tool = repoRoot && resolve(repoRoot) !== rootDir ? realPath(rootDir) : null;
  const zone = path => zoneOf(realPath(path), real.src, real.manifest, real.shared, real.contracts, real.tool);
  // What the earlier check saw: lexical paths, no `tool` zone, .ts/.tsx only.
  const legacy = legacyFindings(files, path => zoneOf(resolve(path), src, manifestPath, sharedPath, contractsPath));
  const violations = [];
  const introduced = [];
  let imports = 0;
  for (const file of files) {
    const text = stripJsComments(readFileSync(file, 'utf8'));
    const from = zone(file);
    const display = relative(displayRoot, file).split(sep).join('/');
    for (const { spec, index } of specifiersIn(text)) {
      let to;
      if (isPathSpecifier(spec)) to = zone(resolve(dirname(file), spec.split('?')[0]));
      else if (from === 'contracts') to = 'package';
      else continue;
      imports += 1;
      if (isAllowed(from, to)) continue;
      const line = `${display}:${lineOf(text, index)}  ${from} -> ${to}  (${spec})  rule: ${ruleFor(from, to, folders)}`;
      violations.push(line);
      if (!legacy.has(`${file}\0${spec}`)) introduced.push(line);
    }
  }
  return { files: files.length, imports, violations, introduced };
}
