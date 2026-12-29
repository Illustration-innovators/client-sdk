// Stylesheet scope check for a tool in a subfolder (tools/<tool>/, ui/<tool>/).
//
// Tailwind scans the whole repository unless a stylesheet limits it, so a
// class-like word anywhere (another tool, a PDF product) changes the tool's
// release. Rules, for every stylesheet of the tool, the shared folder and the
// contracts folder (comments ignored):
//   - every import of `tailwindcss` or `tailwindcss/*`, and every `@tailwind`
//     directive, carries `source(none)` and no other `source(...)`;
//   - every `@source` path (not `@source not`, not `@source inline(...)`) and
//     every relative `@import`, `@plugin`, `@config` and `@reference` stays
//     inside the tool, the shared folder or the contracts folder.
// The root tool (".") is the whole repository and is not checked.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { realPath } from './boundaries.mjs';

function cssFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) cssFiles(full, out);
    else if (entry.endsWith('.css')) out.push(full);
  }
  return out;
}

/** CSS with comments removed, keeping line breaks so line numbers stay right. */
export function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const STRING = String.raw`(?:url\(\s*)?(['"])([^'"]*)\1\s*\)?`;
const AT_RULE = new RegExp(String.raw`@(import|plugin|config|reference|source|tailwind)\b([^;{}]*);`, 'g');

function within(dir, file) {
  const rel = relative(dir, file);
  // Between two Windows drives `relative` returns an absolute path.
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** `{ file, line, rule, text }` for each problem in one stylesheet's text. */
export function stylesheetProblems(css, file, allowed, repoRoot = null) {
  const text = stripCssComments(css);
  const problems = [];
  const add = (index, rule, snippet) => problems.push({ file, line: lineOf(text, index), rule, text: snippet.trim().replace(/\s+/g, ' ') });
  // "/x" is the Vite root (the repository root) in CSS, not the file system root.
  const target = path => (path.startsWith('/') && repoRoot ? resolve(repoRoot, `.${path}`) : resolve(dirname(file), path));
  const outside = path => {
    const real = realPath(target(path));
    return !allowed.some(folder => within(folder.path, real));
  };
  const allowedNames = allowed.map(folder => folder.label).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const scoped = rest => {
    const sources = [...rest.matchAll(/\bsource\(([^)]*)\)/g)].map(match => match[1].trim());
    return sources.length === 1 && sources[0] === 'none';
  };
  AT_RULE.lastIndex = 0;
  let match;
  while ((match = AT_RULE.exec(text))) {
    const [statement, kind, body] = match;
    if (kind === 'tailwind') {
      if (!scoped(body)) add(match.index, 'every @tailwind directive carries source(none), so Tailwind scans only the @source folders', statement);
      continue;
    }
    if (kind === 'source') {
      if (/^\s*not\b/.test(body) || /^\s*inline\(/.test(body)) continue;
      const path = body.match(new RegExp(STRING));
      if (!path) { add(match.index, '@source takes a quoted path', statement); continue; }
      if (outside(path[2])) add(match.index, `@source paths stay inside ${allowedNames}`, statement);
      continue;
    }
    const quoted = body.match(new RegExp(`^\\s*${STRING}`));
    if (!quoted) continue;
    const spec = quoted[2];
    if (kind === 'import' && /^tailwindcss(?:\/|$)/.test(spec)) {
      if (!scoped(body.slice(quoted[0].length))) add(match.index, 'every import of tailwindcss carries exactly source(none), so Tailwind scans only the @source folders', statement);
      continue;
    }
    if ((spec.startsWith('.') || spec.startsWith('/')) && outside(spec)) add(match.index, `@${kind} paths stay inside ${allowedNames}`, statement);
  }
  // url() and image-set() in declarations: the bundler inlines what they name.
  // @import url(...) was handled above.
  const atRules = [...text.matchAll(AT_RULE)].map(found => [found.index, found.index + found[0].length]);
  const inAtRule = index => atRules.some(([start, end]) => index >= start && index < end);
  const references = [
    ...[...text.matchAll(/\burl\(\s*(['"]?)([^'")]*?)\1\s*\)/g)].map(found => ({ index: found.index, path: found[2].trim(), snippet: found[0] })),
    ...[...text.matchAll(/\bimage-set\(([^;{}]*)\)/g)].flatMap(found => [...found[1].matchAll(/(['"])([^'"]+)\1/g)].map(item => ({ index: found.index, path: item[2], snippet: found[0] }))),
  ];
  for (const { index, path, snippet } of references) {
    if (!path || inAtRule(index) || /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(path) || path.includes('${')) continue;
    if (outside(path.split(/[?#]/)[0])) add(index, `url() and image-set() files stay inside ${allowedNames}`, snippet);
  }
  return problems.sort((a, b) => a.line - b.line);
}

/**
 * Problems in the stylesheets of the tool at `tool` (relative to `root`),
 * its shared folder and its contracts folder. Returns `{ skipped, files,
 * problems }`; each problem is a line naming the file, line and rule.
 */
export function checkStyles({ root = process.cwd(), tool, layout = {} }) {
  const rootDir = resolve(root);
  const toolDir = resolve(rootDir, tool);
  if (toolDir === rootDir) return { skipped: true, files: 0, problems: [] };
  const allowed = [{ path: realPath(toolDir), label: `${relative(rootDir, toolDir).split(sep).join('/')}/` }];
  if (layout.sharedDir) allowed.push({ path: realPath(resolve(rootDir, layout.sharedDir)), label: `${layout.sharedDir}/` });
  if (layout.contractsDir) allowed.push({ path: realPath(resolve(rootDir, layout.contractsDir)), label: `${layout.contractsDir}/` });
  const folders = [toolDir, layout.sharedDir && resolve(rootDir, layout.sharedDir), layout.contractsDir && resolve(rootDir, layout.contractsDir)].filter(Boolean);
  const files = folders.flatMap(dir => cssFiles(dir));
  const problems = [];
  for (const file of [...new Set(files)].sort()) {
    for (const problem of stylesheetProblems(readFileSync(file, 'utf8'), file, allowed, rootDir)) {
      problems.push(`${relative(rootDir, file).split(sep).join('/')}:${problem.line}  ${problem.text}  rule: ${problem.rule}`);
    }
  }
  return { skipped: false, files: files.length, problems };
}
