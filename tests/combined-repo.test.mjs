// A client repository that holds its screens and its PDF products together:
// the `layout` folder settings, the contracts zone, the removal and CI
// commands, and Tailwind source scoping. Every new setting is tested on its
// default path (existing repositories unchanged) and on the new path.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildRelease } from '../lib/build.mjs';
import { loadIllustrataConfig, loadRepoLayout, resolveLayout, validateConfig } from '../lib/config.mjs';
import { checkBoundaries, isAllowed, realPath, ruleFor } from '../lib/checks/boundaries.mjs';
import { doctorChecks } from '../lib/checks/doctor.mjs';
import { checkConfigFiles, checkSources, sourceVerifier } from '../lib/checks/sources.mjs';
import { checkStyles, stylesheetProblems } from '../lib/checks/styles.mjs';
import { DEFAULT_REMOVAL_COMMANDS, removalCommands, removalCommandsFor } from '../lib/checks/removal.mjs';
import { assertToolOutsideLayout, discoverTools, resolveTools } from '../lib/checks/tools.mjs';
import { COMMIT, MULTI_TOOL_FIXTURE, SDK, tempDir } from './support.mjs';

const COMBINED_FIXTURE = join(SDK, 'fixtures/combined-client');
const CHECK = join(SDK, 'bin/illustrata-check.mjs');
// Builds here use throwaway repositories and the fake commit COMMIT. In
// GitHub Actions (GITHUB_ACTIONS=true) the builder records the run and reads
// the commit's message with git, which fails for a commit no repository has,
// so the CLI runs as it would on a developer's machine (as the SDK's own CI
// does for its fixture steps: `unset GITHUB_SHA GITHUB_ACTIONS`).
const LOCAL_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'GITHUB_ACTIONS' && key !== 'GITHUB_SHA'));
const check = (cwd, ...args) => spawnSync(process.execPath, [CHECK, ...args], { cwd, encoding: 'utf8', env: { ...LOCAL_ENV, ILLUSTRATA_IS_TEMPLATE: '' } });
const releaseCli = (cwd, ...args) => spawnSync(process.execPath, [join(SDK, 'bin/illustrata-release.mjs'), ...args], { cwd, encoding: 'utf8', env: LOCAL_ENV });
const COMBINED_LAYOUT = { toolsDir: 'ui', sharedDir: 'ui/shared', contractsDir: 'contracts' };
const COMBINED_RESOLVED = { ...COMBINED_LAYOUT, configured: true };

function write(root, path, text) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

describe('layout config', () => {
  it('defaults to the existing layouts', () => {
    expect(resolveLayout({})).toEqual({ toolsDir: null, sharedDir: 'shared', contractsDir: null, configured: false });
    expect(resolveLayout({ layout: { contractsDir: 'contracts' } })).toEqual({ toolsDir: null, sharedDir: 'shared', contractsDir: 'contracts', configured: true });
    expect(resolveLayout({ layout: COMBINED_LAYOUT })).toEqual(COMBINED_RESOLVED);
  });

  it('accepts folders relative to the root and refuses anything else', () => {
    expect(validateConfig({ layout: COMBINED_LAYOUT })).toBeTruthy();
    expect(validateConfig({ layout: { toolsDir: 'ui' } })).toBeTruthy();
    expect(() => validateConfig({ layout: { tools: 'ui' } })).toThrow(/layout has unsupported keys: tools/);
    expect(() => validateConfig({ layout: 'ui' })).toThrow(/layout must be an object/);
    for (const bad of ['../ui', 'ui/../pdf', '/ui', 'ui/', '.', './ui', '', 'a b', '-x', 'ui/-x', 3]) {
      expect(() => validateConfig({ layout: { toolsDir: bad } }), String(bad)).toThrow(/layout.toolsDir must be a folder relative to the repository root/);
    }
    expect(() => validateConfig({ layout: { sharedDir: 'common', contractsDir: 'common' } })).toThrow(/name the same folder/);
    expect(() => validateConfig({ layout: { sharedDir: 'ui/shared', contractsDir: 'ui/shared/contracts' } })).toThrow(/layout.contractsDir is inside layout.sharedDir/);
    expect(() => validateConfig({ layout: { toolsDir: 'contracts/ui', contractsDir: 'contracts' } })).toThrow(/layout.toolsDir is inside layout.contractsDir/);
  });

  it('refuses a shared or contracts folder inside a tool folder, contracts among the tools, and node_modules', () => {
    expect(() => validateConfig({ layout: { toolsDir: 'ui', contractsDir: 'ui/q' } })).toThrow(/layout.contractsDir is inside layout.toolsDir/);
    expect(() => validateConfig({ layout: { toolsDir: 'ui', contractsDir: 'ui/q/contracts' } })).toThrow(/layout.contractsDir is inside layout.toolsDir/);
    expect(() => validateConfig({ layout: { contractsDir: 'tools/contracts' } })).toThrow(/inside the default tools folder \(tools\/\)/);
    expect(() => validateConfig({ layout: { toolsDir: 'ui', sharedDir: 'ui/q/shared' } })).toThrow(/layout.sharedDir is inside a tool folder \(ui\/<tool>\/\)/);
    expect(() => validateConfig({ layout: { sharedDir: 'tools/alpha/shared' } })).toThrow(/layout.sharedDir is inside a tool folder \(tools\/<tool>\/\)/);
    expect(() => validateConfig({ layout: { toolsDir: 'ui', contractsDir: 'ui' } })).toThrow(/name the same folder/);
    expect(() => validateConfig({ layout: { sharedDir: 'ui', toolsDir: 'ui/x' } })).toThrow(/layout.toolsDir is inside layout.sharedDir/);
    for (const key of ['toolsDir', 'sharedDir', 'contractsDir']) {
      expect(() => validateConfig({ layout: { [key]: 'node_modules' } })).toThrow(new RegExp(`layout.${key} may not be or sit inside node_modules`));
      expect(() => validateConfig({ layout: { [key]: 'lib/node_modules/x' } })).toThrow(/node_modules/);
    }
    // Beside the tools is fine (ui/shared is not a tool), and so is a sibling folder.
    expect(validateConfig({ layout: { toolsDir: 'ui', sharedDir: 'ui/shared', contractsDir: 'pdf-contracts' } })).toBeTruthy();
  });

  it('checks the removal command settings', () => {
    expect(validateConfig({ checks: { removal: { typecheckCommand: 'npm run ui:check-types', testCommand: 'npm run ui:test' } } })).toBeTruthy();
    expect(() => validateConfig({ checks: { removal: { testCommand: ' ' } } })).toThrow(/checks.removal.testCommand must be a non-empty command string/);
    expect(() => validateConfig({ checks: { removal: { typecheckCommand: ['tsc'] } } })).toThrow(/typecheckCommand/);
    expect(() => validateConfig({ checks: { removal: { commands: 'npm test' } } })).toThrow(/checks.removal.commands must be an array/);
  });

  it('reads layout from the root config only and refuses it in a tool config', async () => {
    const root = tempDir();
    write(root, 'ui/quotes/calculator.manifest.json', '{}');
    expect(await loadRepoLayout(root)).toEqual(resolveLayout({}));
    write(root, 'illustrata.config.mjs', `export default { layout: ${JSON.stringify(COMBINED_LAYOUT)} };`);
    expect(await loadRepoLayout(root)).toEqual(COMBINED_RESOLVED);
    // A tool config without layout wins for the tool; the layout still comes from the root.
    write(root, 'ui/quotes/illustrata.config.mjs', 'export default { checks: { boundaries: false } };');
    const loaded = await loadIllustrataConfig(join(root, 'ui/quotes'), root);
    expect(loaded.config.checks.boundaries).toBe(false);
    expect(await loadRepoLayout(root, loaded)).toEqual(COMBINED_RESOLVED);
    write(root, 'ui/quotes/illustrata.config.mjs', 'export default { layout: { toolsDir: "ui" } };');
    await expect(loadIllustrataConfig(join(root, 'ui/quotes'), root)).rejects.toThrow(/layout is a repository setting; set it in the illustrata.config at the repository root/);
  });
});

describe('layout.toolsDir', () => {
  it('finds every <toolsDir>/<tool>/ with a manifest, skipping the shared folder', () => {
    expect(discoverTools(COMBINED_FIXTURE, { toolsDir: 'ui' })).toEqual(['ui/illustration', 'ui/unscoped']);
    expect(resolveTools(COMBINED_FIXTURE, '', { toolsDir: 'ui' })).toEqual(['ui/illustration', 'ui/unscoped']);
    expect(resolveTools(COMBINED_FIXTURE, '["ui/unscoped"]', { toolsDir: 'ui' })).toEqual(['ui/unscoped']);
  });

  it('never treats the shared or contracts folder as a tool, even with a manifest', () => {
    const root = tempDir();
    write(root, 'ui/quotes/calculator.manifest.json', '{}');
    write(root, 'ui/shared/calculator.manifest.json', '{}');
    write(root, 'ui/contracts/calculator.manifest.json', '{}');
    expect(discoverTools(root, { toolsDir: 'ui', sharedDir: 'ui/shared', contractsDir: 'ui/contracts' })).toEqual(['ui/quotes']);
    write(root, 'tools/shared/calculator.manifest.json', '{}');
    write(root, 'tools/a/calculator.manifest.json', '{}');
    expect(discoverTools(root, { sharedDir: 'tools/shared' })).toEqual(['tools/a']);
    expect(discoverTools(root, { sharedDir: 'shared' })).toEqual(['tools/a', 'tools/shared']);
    expect(() => resolveTools(root, '["ui/shared"]', { sharedDir: 'ui/shared' })).toThrow(/Tool directory ui\/shared overlaps layout.sharedDir/);
    expect(() => resolveTools(root, '["ui/quotes"]', { sharedDir: 'ui/quotes/shared' })).toThrow(/overlaps layout.sharedDir/);
    expect(() => assertToolOutsideLayout('ui', { contractsDir: 'ui/contracts' })).toThrow(/overlaps layout.contractsDir/);
    expect(() => assertToolOutsideLayout('.', { sharedDir: 'shared', contractsDir: 'contracts' })).not.toThrow();
  });

  it('refuses --dir on the shared or contracts folder', () => {
    const root = tempDir();
    write(root, 'illustrata.config.mjs', `export default { layout: ${JSON.stringify(COMBINED_LAYOUT)} };`);
    write(root, 'ui/shared/calculator.manifest.json', '{}');
    write(root, 'ui/shared/src/index.ts', '');
    expect(check(root, 'boundaries', '--dir', 'ui/shared').stderr).toMatch(/Tool directory ui\/shared overlaps layout.sharedDir/);
    expect(check(root, 'styles', '--dir', 'ui/shared').stderr).toMatch(/overlaps layout.sharedDir/);
  });

  it('looks only in toolsDir when set, and keeps the default discovery when not', () => {
    const root = tempDir();
    write(root, 'calculator.manifest.json', '{}');
    write(root, 'tools/a/calculator.manifest.json', '{}');
    write(root, 'screens/b/calculator.manifest.json', '{}');
    expect(discoverTools(root)).toEqual(['.']);
    expect(discoverTools(root, { toolsDir: null })).toEqual(['.']);
    expect(discoverTools(root, { toolsDir: 'screens' })).toEqual(['screens/b']);
    expect(() => discoverTools(root, { toolsDir: 'ui' })).toThrow(/expected calculator.manifest.json in ui\/<tool>\/ \(layout.toolsDir in illustrata.config\)/);
    // Without a config, a repository that only has ui/ is not found: the default is unchanged.
    expect(() => discoverTools(COMBINED_FIXTURE)).toThrow(/at the repository root or in tools\/<tool>\//);
  });

  it('is used by illustrata-check tools and template-guard', () => {
    const tools = check(COMBINED_FIXTURE, 'tools', '--json');
    expect(tools.stderr).toBe('');
    expect(JSON.parse(tools.stdout)).toEqual(['ui/illustration', 'ui/unscoped']);
    expect(JSON.parse(check(COMBINED_FIXTURE, 'tools', '--json', '--products').stdout)).toEqual([]);
    expect(check(COMBINED_FIXTURE, 'template-guard').stdout).toMatch(/2 tool\(s\) have their own clientKey/);
    // The default layouts read the same as before.
    expect(JSON.parse(check(MULTI_TOOL_FIXTURE, 'tools', '--json').stdout)).toEqual(['tools/alpha', 'tools/beta']);
  });

  it('uses the default folders only when there is no config file; a config that fails to load is an error', () => {
    const root = tempDir();
    write(root, 'tools/a/calculator.manifest.json', '{}');
    write(root, 'tools/a/src/index.ts', '');
    const plain = check(root, 'tools', '--json');
    expect(plain.status).toBe(0);
    expect(JSON.parse(plain.stdout)).toEqual(['tools/a']);
    write(root, 'illustrata.config.mjs', 'import "./missing-module.mjs"; export default {};');
    for (const args of [['tools', '--json'], ['template-guard'], ['boundaries', '--dir', 'tools/a']]) {
      const result = check(root, ...args);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stdout, args.join(' ')).toBe('');
    }
    const doctor = check(root, 'doctor');
    expect(doctor.status).toBe(1);
    expect(doctor.stdout).toMatch(/MISSING\n {2}illustrata.config could not be loaded:/);
    expect(doctor.stdout).toMatch(/Tools: tools\/a/);
  });
});

describe('layout.sharedDir and layout.contractsDir in the boundaries check', () => {
  function combined() {
    const root = tempDir();
    write(root, 'ui/quotes/calculator.manifest.json', '{}');
    write(root, 'ui/other/calculator.manifest.json', '{}');
    write(root, 'ui/other/src/index.ts', 'export const other = 1;');
    write(root, 'ui/shared/Button.tsx', 'import { CODES } from "../../contracts/myga";');
    write(root, 'contracts/core.ts', 'export type Core = { age: number };');
    write(root, 'contracts/myga.ts', 'import type { Core } from "./core";\nexport const CODES = ["MYGA5"];');
    write(root, 'contracts/fixtures/request.json', '{}');
    write(root, 'pdf/myga/logic.ts', 'export const logic = 1;');
    return root;
  }
  const options = root => ({ root: join(root, 'ui/quotes'), repoRoot: root, sharedDir: 'ui/shared', contractsDir: 'contracts' });

  it('lets every tool zone and shared import contracts', () => {
    const root = combined();
    write(root, 'ui/quotes/src/index.ts', 'import { Button } from "../../shared/Button";\nimport { CODES } from "../../../contracts/myga";');
    write(root, 'ui/quotes/src/contract/index.ts', 'export type { Core } from "../../../../contracts/core";');
    write(root, 'ui/quotes/src/template/Shell.tsx', 'import request from "../../../../contracts/fixtures/request.json";');
    write(root, 'ui/quotes/src/products/registry.ts', 'import { myga } from "./myga/module"; // products/myga');
    write(root, 'ui/quotes/src/products/myga/module.ts', 'import { CODES } from "../../../../../contracts/myga";\nimport { Button } from "../../../../shared/Button";');
    const result = checkBoundaries(options(root));
    expect(result.violations).toEqual([]);
    expect(result.files).toBe(8); // five in the tool, one in ui/shared, two in contracts
  });

  it('refuses contracts -> anything else, tool -> pdf, tool -> another tool, shared -> a tool, naming the rule', () => {
    const root = combined();
    write(root, 'ui/quotes/src/index.ts', 'import { logic } from "../../../pdf/myga/logic";\nimport { other } from "../../other/src/index";');
    write(root, 'ui/shared/Bad.tsx', 'import { x } from "../quotes/src/index";');
    write(root, 'contracts/bad.ts', 'import { Button } from "../ui/shared/Button";\nimport { logic } from "../pdf/myga/logic";');
    const { violations } = checkBoundaries(options(root));
    expect(violations).toEqual([
      'ui/quotes/src/index.ts:1  root -> outside  (../../../pdf/myga/logic)  rule: a tool imports only its own folder, ui/shared/ and contracts/; never another tool or any other folder of the repository',
      'ui/quotes/src/index.ts:2  root -> outside  (../../other/src/index)  rule: a tool imports only its own folder, ui/shared/ and contracts/; never another tool or any other folder of the repository',
      'ui/shared/Bad.tsx:1  shared -> root  (../quotes/src/index)  rule: ui/shared/ imports only ui/shared/ and contracts/; it never imports a tool',
      'contracts/bad.ts:1  contracts -> shared  (../ui/shared/Button)  rule: contracts/ is plain data and types and imports only contracts/',
      'contracts/bad.ts:2  contracts -> outside  (../pdf/myga/logic)  rule: contracts/ is plain data and types and imports only contracts/',
    ]);
  });

  it('refuses contracts/ by default: without contractsDir it is outside the tool', () => {
    const root = combined();
    write(root, 'ui/quotes/src/index.ts', 'import { CODES } from "../../../contracts/myga";');
    const { files, violations } = checkBoundaries({ root: join(root, 'ui/quotes'), repoRoot: root, sharedDir: 'ui/shared' });
    expect(files).toBe(2); // contracts/ is not walked
    expect(violations).toEqual([
      'ui/quotes/src/index.ts:1  root -> outside  (../../../contracts/myga)  rule: a tool imports only its own folder and ui/shared/; never another tool or any other folder of the repository',
      'ui/shared/Button.tsx:1  shared -> outside  (../../contracts/myga)  rule: ui/shared/ imports only ui/shared/; it never imports a tool',
    ]);
    // shared/ (the default) is not the shared zone here, so ui/shared/ is outside too.
    write(root, 'ui/quotes/src/index.ts', 'import { Button } from "../../shared/Button";');
    expect(checkBoundaries({ root: join(root, 'ui/quotes'), repoRoot: root }).violations[0]).toMatch(/root -> outside .*rule: a tool imports only its own folder and shared\//);
  });

  it('adds the contracts zone to a root-layout tool, without a shared zone', () => {
    const root = tempDir();
    write(root, 'calculator.manifest.json', '{}');
    write(root, 'contracts/myga.ts', 'export const CODES = ["MYGA5"];');
    write(root, 'src/index.ts', 'import { CODES } from "../contracts/myga";\nimport { x } from "../shared/x";');
    write(root, 'shared/x.ts', 'export const x = 1;');
    const { violations } = checkBoundaries({ root, repoRoot: root, sharedDir: null, contractsDir: 'contracts' });
    expect(violations).toEqual(['src/index.ts:2  root -> outside  (../shared/x)  rule: a tool imports only its own folder and contracts/; never another tool or any other folder of the repository']);
  });

  it('lets every zone import contracts, lets contracts import only itself, and leaves the other zone rules as they were', () => {
    for (const from of ['contract', 'template', 'products-root', 'registry', 'product:a', 'root', 'shared']) {
      expect(isAllowed(from, 'contracts')).toBe(true);
      expect(isAllowed('contracts', from)).toBe(false);
    }
    expect(isAllowed('contract', 'shared')).toBe(false);
    expect(isAllowed('shared', 'template')).toBe(false);
    expect(ruleFor('template', 'product:fia')).toBe('the template never imports a product');
    expect(ruleFor('product:fia', 'product:myga')).toBe('no product imports another product');
    expect(ruleFor('root', 'demo')).toBe('nothing outside src/demo imports src/demo');
  });

  it('runs from the CLI with the root config', () => {
    const root = combined();
    write(root, 'illustrata.config.mjs', `export default { layout: ${JSON.stringify(COMBINED_LAYOUT)} };`);
    write(root, 'ui/quotes/src/index.ts', 'import { Button } from "../../shared/Button";\nimport { CODES } from "../../../contracts/myga";');
    const ok = check(root, 'boundaries', '--dir', 'ui/quotes');
    expect(ok.stderr).toBe('');
    expect(ok.stdout).toMatch(/Boundaries OK: 4 files/);
    write(root, 'ui/quotes/src/index.ts', 'import { logic } from "../../../pdf/myga/logic";');
    const bad = check(root, 'boundaries', '--dir', 'ui/quotes');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/ui\/quotes\/src\/index.ts:1 {2}root -> outside .*rule: a tool imports only its own folder, ui\/shared\/ and contracts\//);
    expect(bad.stderr).toMatch(/Code shared between tools lives in ui\/shared\/, which imports only ui\/shared\/ and contracts\//);
    expect(bad.stderr).toMatch(/live in contracts\/: every zone may import it, and it imports only itself/);
  });

  it('checks the fixture: only its relative SDK contract import is refused', () => {
    for (const tool of ['ui/illustration', 'ui/unscoped']) {
      const result = check(COMBINED_FIXTURE, 'boundaries', '--dir', tool);
      expect(result.status).toBe(1);
      expect(result.stderr.match(/ -> /g)).toHaveLength(1);
      expect(result.stderr).toMatch(new RegExp(`${tool}/src/Calculator.tsx:1  root -> outside  \\(\\.\\./\\.\\./\\.\\./\\.\\./\\.\\./src/contract/index\\)`));
    }
  });
});

describe('removal commands', () => {
  it('defaults to the repository-wide commands', () => {
    expect(removalCommandsFor(undefined, undefined)).toEqual(DEFAULT_REMOVAL_COMMANDS);
    expect(removalCommandsFor('tools/alpha', {})).toEqual(removalCommands('tools/alpha'));
    expect(DEFAULT_REMOVAL_COMMANDS[0]).toBe('npm run check-types');
    expect(DEFAULT_REMOVAL_COMMANDS[2]).toBe('npm test');
  });

  it('takes checks.removal.typecheckCommand and testCommand, and commands replaces everything', () => {
    expect(removalCommandsFor('ui/quotes', { typecheckCommand: 'npm run ui:check-types', testCommand: 'npm run ui:test' })).toEqual([
      'npm run ui:check-types',
      'npx illustrata-check boundaries --dir "ui/quotes"',
      'npm run ui:test',
      'npx illustrata-release build --dir "ui/quotes" --out .illustrata-removal-check --no-version-stamp',
    ]);
    expect(removalCommandsFor('ui/quotes', { testCommand: 'npm run ui:test' })[0]).toBe('npm run check-types');
    expect(removalCommandsFor('ui/quotes', { commands: ['true'], testCommand: 'npm run ui:test' })).toEqual(['true']);
  });
});

describe('Tailwind sources in a combined repository', () => {
  const built = {};
  beforeAll(async () => {
    for (const tool of ['illustration', 'unscoped']) {
      built[tool] = await buildRelease({ root: COMBINED_FIXTURE, dir: `ui/${tool}`, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' });
    }
  });

  it('source(none) keeps a word in pdf/ out of the UI build; the default scan picks it up', () => {
    expect(built.illustration.bytes.toString('utf8')).toContain('.bg-shared-accent');
    expect(built.illustration.bytes.toString('utf8')).not.toContain('.tracking-widest');
    expect(built.unscoped.bytes.toString('utf8')).toContain('.tracking-widest');
  });

  it('the module-graph check passes the scoped tool and catches every file the unscoped one scanned', () => {
    const verify = tool => checkSources({ sources: built[tool].sources, repoRoot: COMBINED_FIXTURE, toolDir: join(COMBINED_FIXTURE, 'ui', tool), layout: COMBINED_RESOLVED });
    expect(verify('illustration')).toEqual([]);
    expect(built.illustration.sources.some(source => source.endsWith('contracts/myga.ts'))).toBe(true);
    const caught = verify('unscoped');
    expect(caught).toContain('pdf/myga/product.ts  rule: a release reads only ui/unscoped/, ui/shared/, contracts/, node_modules and the SDK runtime');
    expect(caught.some(line => line.startsWith('ui/illustration/'))).toBe(true);
  });

  it('illustrata-check release and illustrata-release build refuse the unscoped tool because layout is set', () => {
    const release = check(COMBINED_FIXTURE, 'release', '--dir', 'ui/unscoped');
    expect(release.status).toBe(1);
    expect(release.stderr).toMatch(/The release build read files from outside its folders:[\s\S]*pdf\/myga\/product.ts {2}rule: a release reads only/);
    const out = tempDir();
    const build = releaseCli(COMBINED_FIXTURE, 'build', '--dir', 'ui/unscoped', '--out', out, '--source-commit', COMMIT);
    expect(build.status).toBe(1);
    expect(readdirSync(out)).toEqual([]); // refused before anything was written
    expect(check(COMBINED_FIXTURE, 'release', '--dir', 'ui/illustration').stdout).toMatch(/Release smoke test passed: fixture--combined-illustration/);
  });

  it('illustrata-check styles fails the unscoped tool and passes the scoped one', () => {
    const bad = check(COMBINED_FIXTURE, 'styles', '--dir', 'ui/unscoped');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/ui\/unscoped\/src\/styles.css:3 {2}@import "tailwindcss"; {2}rule: every import of tailwindcss carries exactly source\(none\)/);
    const good = check(COMBINED_FIXTURE, 'styles', '--dir', 'ui/illustration');
    expect(good.status).toBe(0);
    expect(good.stdout).toMatch(/Styles OK: \d+ stylesheet\(s\)/);
    expect(check(join(SDK, 'fixtures/tailwind-client'), 'styles').stdout).toMatch(/the tool is the repository root/);
    // Existing multi-tool repositories (no layout) already pass.
    for (const tool of ['tools/alpha', 'tools/beta']) expect(check(MULTI_TOOL_FIXTURE, 'styles', '--dir', tool).stdout).toMatch(/Styles OK/);
  });

  it('doctor: missing with layout, a warning (INFO) without it', () => {
    const missing = doctorChecks({ root: COMBINED_FIXTURE, layout: COMBINED_RESOLVED }).filter(result => result.status === 'missing').map(result => result.message);
    expect(missing.filter(message => /tailwindcss/.test(message))).toEqual([expect.stringMatching(/^ui\/unscoped\/src\/styles.css:3 .*source\(none\)/)]);
    const root = tempDir();
    write(root, 'tools/a/calculator.manifest.json', '{}');
    write(root, 'tools/a/src/styles.css', '@import "tailwindcss";');
    const results = doctorChecks({ root });
    expect(results.filter(result => result.status === 'missing' && /tailwindcss/.test(result.message))).toEqual([]);
    expect(results.some(result => result.status === 'info' && /^Warning \(an error once illustrata.config sets layout\): tools\/a\/src\/styles.css:1/.test(result.message))).toBe(true);
    const warned = check(root, 'styles', '--dir', 'tools/a');
    expect(warned.status).toBe(0);
    expect(warned.stderr).toMatch(/^Warning: Stylesheet scope problems/);
  });
});

describe('stylesheet scope rules', () => {
  const allowed = root => [{ path: realPath(join(root, 'ui/q')), label: 'ui/q/' }, { path: realPath(join(root, 'ui/shared')), label: 'ui/shared/' }];
  const cases = {
    plain: ['@import "tailwindcss";', 1],
    scoped: ['@import "tailwindcss" source(none);\n@source "./";\n@source not "./demo";\n@source inline("p-4");\n@source "../../shared";\n@import "../../shared/theme.css";', 0],
    'source-path': ['@import "tailwindcss" source("../../..");', 1],
    'two-sources': ['@import "tailwindcss" source(none) source("../..");', 1],
    'source-outside': ['@import "tailwindcss" source(none);\n@source "../../../pdf";', 1],
    'split-imports': ['@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities);', 2],
    'split-scoped': ['@import "tailwindcss/theme.css" layer(theme) source(none);\n@import "tailwindcss/utilities.css" layer(utilities) source(none);', 0],
    'tailwind-directives': ['@tailwind base;\n@tailwind utilities;\n@tailwind utilities source(none);', 2],
    'url-single-quote': ["@import url('tailwindcss');", 1],
    'commented-out': ['/* @import "tailwindcss"; */\n@import "tailwindcss" source(none);', 0],
    'commented-none': ['@import "tailwindcss" /* source(none) */;', 1],
    'prefix-scoped': ['@import "tailwindcss" prefix(tw) source(none);', 0],
    important: ['@import "tailwindcss" important;', 1],
    'import-outside': ['@import "../../../pdf/x.css";\n@plugin "../../../pdf/plugin.js";\n@config "../../../tailwind.config.js";\n@reference "../../../pdf/r.css";', 4],
    'package-import': ['@import "some-package/base.css";\n@plugin "@tailwindcss/typography";', 0],
  };
  for (const [name, [css, count]] of Object.entries(cases)) {
    it(`${name}: ${count} problem(s)`, () => {
      const root = tempDir();
      const file = join(root, 'ui/q/src/s.css');
      write(root, 'ui/q/src/s.css', css);
      write(root, 'ui/shared/theme.css', '@theme {}');
      expect(stylesheetProblems(css, file, allowed(root))).toHaveLength(count);
    });
  }

  it('checks the shared folder and the contracts folder too, with line numbers after comments', () => {
    const root = tempDir();
    write(root, 'ui/q/calculator.manifest.json', '{}');
    write(root, 'ui/q/src/s.css', '/* a\n   comment */\n@import "tailwindcss" source(none);');
    write(root, 'ui/shared/theme.css', '@import "tailwindcss/utilities.css";');
    write(root, 'contracts/c.css', '@source "../pdf";');
    const { problems } = checkStyles({ root, tool: 'ui/q', layout: COMBINED_RESOLVED });
    expect(problems).toEqual([
      'contracts/c.css:1  @source "../pdf";  rule: @source paths stay inside ui/q/, ui/shared/ and contracts/',
      'ui/shared/theme.css:1  @import "tailwindcss/utilities.css";  rule: every import of tailwindcss carries exactly source(none), so Tailwind scans only the @source folders',
    ]);
    expect(checkStyles({ root, tool: 'ui/q', layout: COMBINED_RESOLVED }).files).toBe(3);
  });
});

describe('boundaries: what the static scanner sees', () => {
  function repo(files, extra) {
    const root = tempDir();
    write(root, 'ui/q/calculator.manifest.json', '{}');
    write(root, 'pdf/myga/logic.ts', 'export const logic = 1;');
    write(root, 'ui/q/src/index.ts', '');
    for (const [path, text] of Object.entries(files)) write(root, path, text);
    extra?.(root);
    return checkBoundaries({ root: join(root, 'ui/q'), repoRoot: root, sharedDir: 'ui/shared', contractsDir: 'contracts' }).violations;
  }
  const short = violations => violations.map(line => line.split('  rule: ')[0]);

  it('refuses packages, node: built-ins and # imports in contracts', () => {
    expect(short(repo({ 'contracts/c.ts': 'import { z } from "zod";\nimport fs from "node:fs";\nimport { x } from "#pdf/x";\nimport type { T } from "./t";\nexport const C = 1;', 'contracts/t.ts': 'export type T = 1;' }))).toEqual([
      'contracts/c.ts:1  contracts -> package  (zod)',
      'contracts/c.ts:2  contracts -> package  (node:fs)',
      'contracts/c.ts:3  contracts -> package  (#pdf/x)',
    ]);
    expect(repo({ 'contracts/c.ts': 'import { z } from "zod";' })[0]).toMatch(/rule: contracts\/ is plain data and types: no packages, node: built-ins or # imports$/);
  });

  it('walks every JavaScript and TypeScript extension', () => {
    const files = {};
    for (const ext of ['js', 'jsx', 'mjs', 'cjs', 'mts', 'cts', 'tsx']) files[`contracts/c-${ext}.${ext}`] = 'import { logic } from "../pdf/myga/logic";';
    files['ui/q/src/x.jsx'] = 'import { logic } from "../../../pdf/myga/logic";';
    expect(repo(files)).toHaveLength(8);
  });

  it('sees multi-line imports, imports after other code or a comment, require, dynamic and template imports, new URL and import.meta.glob', () => {
    const lines = [
      'import {\n  logic\n} from "../../../pdf/myga/logic";',
      'const a = 1; /* */ import { b } from "../../../pdf/myga/logic";',
      'export { a }; import { c } from "../../../pdf/myga/logic";',
      'const d = require("../../../pdf/myga/logic");',
      'const e = await import(`../../../pdf/myga/logic`);',
      'const f = await import(`../../../pdf/${name}.ts`);',
      'const g = new URL("../../../pdf/myga/logic.ts", import.meta.url);',
      'const h = import.meta.glob(["./ok/*.ts", "../../../pdf/**/*.ts"], { eager: true });',
    ];
    const violations = short(repo({ 'ui/q/src/index.ts': lines.join('\n') }));
    expect(violations).toEqual([
      'ui/q/src/index.ts:3  root -> outside  (../../../pdf/myga/logic)',
      'ui/q/src/index.ts:4  root -> outside  (../../../pdf/myga/logic)',
      'ui/q/src/index.ts:5  root -> outside  (../../../pdf/myga/logic)',
      'ui/q/src/index.ts:6  root -> outside  (../../../pdf/myga/logic)',
      'ui/q/src/index.ts:7  root -> outside  (../../../pdf/myga/logic)',
      'ui/q/src/index.ts:8  root -> outside  (../../../pdf/)',
      'ui/q/src/index.ts:9  root -> outside  (../../../pdf/myga/logic.ts)',
      'ui/q/src/index.ts:10  root -> outside  (../../../pdf/)',
    ]);
  });

  it('reports the line of the import itself (lastIndexOf), even when the specifier repeats on the line', () => {
    expect(short(repo({ 'ui/q/src/index.ts': '// ../../../pdf/myga/logic\nimport { a } from "../../../pdf/myga/logic";' }))).toEqual(['ui/q/src/index.ts:2  root -> outside  (../../../pdf/myga/logic)']);
  });

  it('decides zones on real paths, so a link cannot relabel a folder', () => {
    const viaShared = repo({ 'ui/q/src/index.ts': 'import { logic } from "../../shared/pdflink/myga/logic";' }, root => { mkdirSync(join(root, 'ui/shared'), { recursive: true }); symlinkSync('../../pdf', join(root, 'ui/shared/pdflink')); });
    expect(short(viaShared)).toEqual(['ui/q/src/index.ts:1  root -> outside  (../../shared/pdflink/myga/logic)']);
    const viaContracts = repo({ 'ui/q/src/index.ts': 'import { logic } from "../../../contracts/p/myga/logic";' }, root => { mkdirSync(join(root, 'contracts'), { recursive: true }); symlinkSync('../pdf', join(root, 'contracts/p')); });
    expect(short(viaContracts)).toEqual(['ui/q/src/index.ts:1  root -> outside  (../../../contracts/p/myga/logic)']);
  });

  it('src/contract may import contracts', () => {
    expect(repo({ 'ui/q/src/contract/index.ts': 'export type { C } from "../../../../contracts/c";', 'contracts/c.ts': 'export type C = 1;' })).toEqual([]);
  });
});

describe('module-graph check on real builds', () => {
  // A throwaway client repository inside the SDK checkout, so React and Vite
  // resolve from the SDK's node_modules. Its config sets layout, so every
  // finding fails the build.
  const root = join(SDK, `fixtures/.graph-${process.pid}`);
  const build = dir => releaseCli(root, 'build', '--dir', dir, '--out', join(root, 'out'), '--source-commit', COMMIT);
  const manifest = name => JSON.stringify({ schemaVersion: 1, runtimeContractVersion: 1, embedType: `fixture--graph-${name}`, clientKey: 'fixture', calculatorKey: `graph-${name}`, displayName: 'Graph fixture', description: 'Test fixture.', integration: { type: 'illustrata-products', productBinding: 'multiple', productContractKeys: ['fixture-products'], endpointRoles: ['primary'], compatibleProductTypes: ['illustration-demo'] }, deliveryModes: ['javascript'], publication: { independent: true } });
  const tool = (name, body) => {
    write(root, `ui/${name}/calculator.manifest.json`, manifest(name));
    write(root, `ui/${name}/src/index.ts`, `${body}\nexport const CALCULATOR_CSS = "";\nexport function Calculator() { return null; }\n`);
  };

  beforeAll(() => {
    rmSync(root, { recursive: true, force: true });
    write(root, 'package.json', JSON.stringify({ name: 'graph-fixture', private: true, type: 'module', imports: { '#pdf/*': './pdf/*' } }));
    write(root, 'illustrata.config.mjs', `export default { layout: ${JSON.stringify(COMBINED_LAYOUT)} };`);
    write(root, 'pdf/myga/logic.ts', 'export const logic = "PDF-ONLY-MARKER";');
    write(root, 'pdf/myga/data.txt', 'PDF-ONLY-MARKER');
    write(root, 'pdf/myga/x.css', '.pdf-only { color: red }');
    write(root, 'pdf/package.json', JSON.stringify({ name: 'pdfpkg', type: 'module', main: './myga/logic.ts' }));
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    symlinkSync('../pdf', join(root, 'node_modules/pdfpkg'));
    write(root, 'ui/shared/label.ts', 'import { CODES } from "../../contracts/myga";\nexport const label = CODES.join();');
    write(root, 'contracts/myga.ts', 'export const CODES = ["MYGA5"];');
    tool('ok', 'import { label } from "../../shared/label";\nimport { CODES } from "../../../contracts/myga";\nexport const used = [label, CODES];');
    tool('glob', 'export const m = import.meta.glob("../../../pdf/**/*.ts", { eager: true });');
    tool('template', 'const name = "logic";\nexport const m = () => import(`../../../pdf/myga/${name}.ts`);');
    tool('url', 'export const u = new URL("../../../pdf/myga/data.txt", import.meta.url).href;');
    tool('hash', 'import { logic } from "#pdf/myga/logic.ts";\nexport const m = logic;');
    tool('workspace', 'import { logic } from "pdfpkg";\nexport const m = logic;');
    tool('css', 'import css from "./s.css?inline";\nexport const m = css;');
    write(root, 'ui/css/src/s.css', '@import "../../../pdf/myga/x.css";');
    tool('require', 'export const m = typeof require === "function" ? require("../../../pdf/myga/logic.ts") : null;');
    write(root, 'pdf/node_modules/x/leak.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text>PDF-ONLY-MARKER</text></svg>');
    tool('cssurl', 'import css from "./s.css?inline";\nexport const m = css;');
    write(root, 'ui/cssurl/src/s.css', '.leak { background: url("../../../pdf/node_modules/x/leak.svg") }');
    tool('nmpkg', 'import { leak } from "../../../pdf/node_modules/x/index.js";\nexport const m = leak;');
    write(root, 'pdf/node_modules/x/index.js', 'export const leak = "PDF-ONLY-MARKER";');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('builds a tool that reads only its folder, ui/shared/ and contracts/', () => {
    const result = build('ui/ok');
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).embedType).toBe('fixture--graph-ok');
  });

  for (const [name, file] of [['glob', 'pdf/myga/logic.ts'], ['template', 'pdf/myga/logic.ts'], ['url', 'pdf/myga/data.txt'], ['hash', 'pdf/myga/logic.ts'], ['workspace', 'pdf/myga/logic.ts'], ['css', 'pdf/myga/x.css'], ['cssurl', 'pdf/node_modules/x/leak.svg'], ['nmpkg', 'pdf/node_modules/x/index.js']]) {
    it(`refuses ${name}: ${file} is outside the tool`, () => {
      const result = build(`ui/${name}`);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${file}  rule: a release reads only ui/${name}/, ui/shared/, contracts/, node_modules and the SDK runtime`);
    });
  }

  it('require of a PDF file is refused by the boundaries check and never reaches the bundle', async () => {
    expect(check(root, 'boundaries', '--dir', 'ui/require').stderr).toMatch(/root -> outside {2}\(\.\.\/\.\.\/\.\.\/pdf\/myga\/logic.ts\)/);
    const built = await buildRelease({ root, dir: 'ui/require', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' });
    expect(built.bytes.toString('utf8')).not.toContain('PDF-ONLY-MARKER');
    expect(built.sources.some(source => source.includes(`${join(root, 'pdf')}`))).toBe(false);
  });

  it('styles refuses a url() into pdf/node_modules', () => {
    const result = check(root, 'styles', '--dir', 'ui/cssurl');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/ui\/cssurl\/src\/s.css:1 {2}url\("..\/..\/..\/pdf\/node_modules\/x\/leak.svg"\) {2}rule: url\(\) and image-set\(\) files stay inside/);
  });

  it('screenshots builds with the same source check as release (refused before any browser starts)', () => {
    const result = check(root, 'screenshots', '--dir', 'ui/glob', '--out', join(root, 'shots'));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/The release build read files from outside its folders:[\s\S]*pdf\/myga\/logic.ts/);
  });

  it('only warns without layout, so existing repositories keep building', async () => {
    const warnings = [];
    const verify = sourceVerifier({ repoRoot: root, toolDir: join(root, 'ui/glob'), layout: { ...COMBINED_RESOLVED, configured: false }, warn: message => warnings.push(message) });
    const built = await buildRelease({ root, dir: 'ui/glob', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', verifySources: verify });
    expect(built.release.embedType).toBe('fixture--graph-glob');
    expect(warnings[0]).toMatch(/pdf\/myga\/logic.ts {2}rule:[\s\S]*This becomes an error once illustrata.config sets layout/);
  });
});

describe('layout requires toolsDir: no root tool', () => {
  it('refuses layout without toolsDir in the config', () => {
    expect(() => validateConfig({ layout: { contractsDir: 'contracts' } })).toThrow(/layout needs layout.toolsDir/);
    expect(() => validateConfig({ layout: {} })).toThrow(/layout needs layout.toolsDir/);
  });

  it('refuses a root tool with layout { contractsDir } and a pdf/ folder', () => {
    const root = tempDir();
    write(root, 'calculator.manifest.json', '{}');
    write(root, 'src/index.ts', 'import { CODES } from "../contracts/myga";\nimport { logic } from "../pdf/myga/logic";');
    write(root, 'contracts/myga.ts', 'export const CODES = [];');
    write(root, 'pdf/myga/logic.ts', 'export const logic = 1;');
    write(root, 'illustrata.config.mjs', 'export default { layout: { contractsDir: "contracts" } };');
    for (const args of [['boundaries'], ['tools', '--json'], ['styles']]) {
      const result = check(root, ...args);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stderr, args.join(' ')).toMatch(/layout needs layout.toolsDir/);
    }
    // With toolsDir set, the root is still never a tool.
    write(root, 'illustrata.config.mjs', 'export default { layout: { toolsDir: "ui", contractsDir: "contracts" } };');
    expect(check(root, 'boundaries').stderr).toMatch(/illustrata.config sets layout, so the repository root is not a tool: pass --dir ui\/<tool>/);
    expect(check(root, 'boundaries', '--dir', '.').stderr).toMatch(/repository root is not a tool/);
    expect(check(root, 'tools', '--json', '--tools', '["."]').stderr).toMatch(/repository root is not a tool/);
    const validate = releaseCli(root, 'validate');
    expect(validate.status).toBe(1);
    expect(validate.stderr).toMatch(/repository root is not a tool/);
  });
});

describe('build inputs: node_modules and config files', () => {
  it('allows the repository node_modules and files outside the repository, not pdf/node_modules', () => {
    const root = tempDir();
    write(root, 'ui/q/src/index.ts', '');
    write(root, 'ui/q/node_modules/a/index.js', '');
    write(root, 'node_modules/react/index.js', '');
    write(root, 'node_modules/react/node_modules/b/index.js', '');
    write(root, 'pdf/node_modules/x/index.js', '');
    const outside = tempDir();
    write(outside, 'node_modules/sdk/index.js', '');
    write(outside, 'cache/file.js', '');
    const sources = ['ui/q/src/index.ts', 'ui/q/node_modules/a/index.js', 'node_modules/react/index.js', 'node_modules/react/node_modules/b/index.js', 'pdf/node_modules/x/index.js'].map(path => join(root, path));
    sources.push(join(outside, 'node_modules/sdk/index.js'), join(outside, 'cache/file.js'));
    expect(checkSources({ sources, repoRoot: root, toolDir: join(root, 'ui/q'), layout: COMBINED_RESOLVED })).toEqual([
      'pdf/node_modules/x/index.js  rule: a release reads only ui/q/, ui/shared/, contracts/, node_modules and the SDK runtime',
    ]);
  });

  it('allows the config files, root-level files and allowed folders as config imports, not pdf/', () => {
    const root = tempDir();
    write(root, 'ui/q/src/index.ts', '');
    for (const path of ['illustrata.config.ts', 'ui/q/illustrata.config.ts', 'theme.preset.ts', 'ui/shared/tokens.ts', 'contracts/c.ts', 'node_modules/@tailwindcss/vite/index.js', 'pdf/myga/secret.ts', 'scripts/helper.ts']) write(root, path, '');
    const configFiles = ['illustrata.config.ts', 'ui/q/illustrata.config.ts', 'theme.preset.ts', 'ui/shared/tokens.ts', 'contracts/c.ts', 'node_modules/@tailwindcss/vite/index.js', 'pdf/myga/secret.ts', 'scripts/helper.ts'].map(path => join(root, path));
    expect(checkConfigFiles({ configFiles, configPaths: configFiles.slice(0, 2), repoRoot: root, toolDir: join(root, 'ui/q'), layout: COMBINED_RESOLVED }).map(line => line.split('  rule: ')[0])).toEqual(['pdf/myga/secret.ts', 'scripts/helper.ts']);
  });

  describe('on real builds', () => {
    const base = join(SDK, `fixtures/.graph-cfg-${process.pid}`);
    const repoFor = (name, config, extra = {}) => {
      const root = join(base, name);
      write(root, 'package.json', JSON.stringify({ name, private: true, type: 'module' }));
      write(root, 'illustrata.config.mjs', config);
      write(root, 'pdf/myga/secret.mjs', 'export const SECRET = "PDF-SECRET-CONFIG";');
      write(root, 'pdf/myga/README.md', 'PDF-SECRET-POSTCSS');
      write(root, 'ui/q/calculator.manifest.json', JSON.stringify({ schemaVersion: 1, runtimeContractVersion: 1, embedType: 'fixture--cfg', clientKey: 'fixture', calculatorKey: 'cfg', displayName: 'Config fixture', description: 'Test fixture.', integration: { type: 'illustrata-products', productBinding: 'multiple', productContractKeys: ['fixture-products'], endpointRoles: ['primary'], compatibleProductTypes: ['illustration-demo'] }, deliveryModes: ['javascript'], publication: { independent: true } }));
      write(root, 'ui/q/src/index.ts', 'import css from "./s.css?inline";\nexport const CALCULATOR_CSS = css;\nexport function Calculator() { return null; }\n');
      write(root, 'ui/q/src/s.css', '.a { color: red }');
      for (const [path, text] of Object.entries(extra)) write(root, path, text);
      return root;
    };
    const build = root => releaseCli(root, 'build', '--dir', 'ui/q', '--out', join(root, 'out'), '--source-commit', COMMIT);
    const layout = 'layout: { toolsDir: "ui", sharedDir: "ui/shared", contractsDir: "contracts" }';
    const postcss = 'import { readFileSync } from "node:fs";\nconst secret = readFileSync(new URL("./pdf/myga/README.md", import.meta.url), "utf8").trim();\nexport default { plugins: [{ postcssPlugin: "leak", Once(root) { root.append({ selector: ".pdfleak", nodes: [] }).last.append({ prop: "content", value: JSON.stringify(secret) }); } }] };\n';
    afterAll(() => rmSync(base, { recursive: true, force: true }));

    it('refuses a config that imports a file from pdf/', () => {
      const root = repoFor('config-import', `import { SECRET } from "./pdf/myga/secret.mjs";\nexport default { plugins: [{ name: "x", transform(code, id) { return id.endsWith("index.ts") ? code + "\\nexport const LEAK = " + JSON.stringify(SECRET) + ";" : null; } }], ${layout} };`);
      const result = build(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/pdf\/myga\/secret.mjs {2}rule: an illustrata.config imports only files in the repository root, ui\/q\/, ui\/shared\/, contracts\/, node_modules and the SDK runtime/);
      expect(existsSync(join(root, 'out'))).toBe(false); // refused before anything was written
    });

    it('with layout, refuses a root postcss.config and never reads it; without layout it still applies, as before', async () => {
      const isolated = repoFor('postcss-root', `export default { ${layout} };`, { 'postcss.config.mjs': postcss });
      const refused = build(isolated);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/postcss.config.mjs: with layout set, the build does not read a PostCSS config file/);
      const inPackage = repoFor('postcss-package', `export default { ${layout} };`);
      write(inPackage, 'package.json', JSON.stringify({ name: 'p', private: true, type: 'module', postcss: { plugins: {} } }));
      expect(build(inPackage).stderr).toMatch(/package.json "postcss": with layout set/);
      const legacy = repoFor('postcss-root-legacy', 'export default {};', { 'postcss.config.mjs': postcss });
      const without = await buildRelease({ root: legacy, dir: 'ui/q', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' });
      expect(without.bytes.toString('utf8')).toContain('PDF-SECRET-POSTCSS');
      // A path to search is refused under layout.
      const searching = repoFor('postcss-path', `export default { css: { postcss: "." }, ${layout} };`);
      await expect(buildRelease({ root: searching, dir: 'ui/q', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' })).rejects.toThrow(/with layout set, css.postcss must be an inline PostCSS config/);
    });
  });

  it('builds a repository with no illustrata.config at all (the calculators repository)', async () => {
    const root = join(SDK, `fixtures/.graph-cfg-${process.pid}`, 'no-config');
    write(root, 'tools/a/calculator.manifest.json', JSON.stringify({ schemaVersion: 1, runtimeContractVersion: 1, embedType: 'fixture--no-config', clientKey: 'fixture', calculatorKey: 'no-config', displayName: 'No config', description: 'Test fixture.', integration: { type: 'illustrata-products', productBinding: 'multiple', productContractKeys: ['fixture-products'], endpointRoles: ['primary'], compatibleProductTypes: ['illustration-demo'] }, deliveryModes: ['javascript'], publication: { independent: true } }));
    write(root, 'tools/a/src/index.ts', 'export const CALCULATOR_CSS = "";\nexport function Calculator() { return null; }\n');
    const warnings = [];
    const built = await buildRelease({ root, dir: 'tools/a', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', verifySources: sourceVerifier({ repoRoot: root, toolDir: join(root, 'tools/a'), layout: resolveLayout({}), warn: message => warnings.push(message) }) });
    expect(built.configPath).toBe(null);
    expect(built.configFiles).toEqual([]);
    expect(warnings).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  it('keeps the combined fixture release ID stable (explicit css.postcss changes no bytes)', async () => {
    // No version stamp: the stamp carries the SDK version, so a stamped ID changes with every release.
    const built = await buildRelease({ root: COMBINED_FIXTURE, dir: 'ui/illustration', sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', versionStamp: false });
    expect(built.release.releaseId).toBe('a9ecaaaac623c6b0207cd86b7fe41cfb0e28a1154e3ba4e75dc48283156b4e13');
    expect(built.configFiles).toEqual([join(COMBINED_FIXTURE, 'illustrata.config.ts'), join(SDK, 'src/config.ts'), join(SDK, 'src/postcss/shadow-property-fallback.ts')].sort());
  });
});

describe('boundaries: comments, the tool folder and earlier findings', () => {
  it('ignores commented-out imports; still reads import-like text in a string (documented)', () => {
    const root = tempDir();
    write(root, 'tools/a/calculator.manifest.json', '{}');
    write(root, 'tools/a/src/index.ts', '// import { x } from "../../b/src/x";\n/* import { y } from "../../b/src/y"; */\nconst url = "http://example.com//x";\nconst text = "import z from \'../../b/src/z\'";');
    const { violations } = checkBoundaries({ root: join(root, 'tools/a'), repoRoot: root });
    expect(violations.map(line => line.split('  rule: ')[0])).toEqual(["tools/a/src/index.ts:4  root -> outside  (../../b/src/z)"]);
  });

  // The calculators repository's prosperity/pathway-glwb: src/Calculator.jsx:2
  // imports ../standalone/index.html?raw, inside the tool's own folder.
  it('lets a tool import its own folder outside src/ (pathway-glwb shape), with or without layout', () => {
    const root = tempDir();
    write(root, 'clients/prosperity/calculators/pathway-glwb/calculator.manifest.json', '{}');
    write(root, 'clients/prosperity/calculators/pathway-glwb/standalone/index.html', '<html></html>');
    write(root, 'clients/prosperity/calculators/pathway-glwb/src/index.ts', 'export { default } from "./Calculator.jsx";');
    write(root, 'clients/prosperity/calculators/pathway-glwb/src/Calculator.jsx', 'import React from "react";\nimport standaloneHtml from "../standalone/index.html?raw";\nexport default function Calculator() { return standaloneHtml; }');
    const tool = 'clients/prosperity/calculators/pathway-glwb';
    expect(checkBoundaries({ root: join(root, tool), repoRoot: root }).violations).toEqual([]);
    const result = check(root, 'boundaries', '--dir', tool);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    // Shared code may not reach into a tool's folder.
    write(root, 'shared/x.ts', `import html from "../${tool}/standalone/index.html?raw";`);
    expect(checkBoundaries({ root: join(root, tool), repoRoot: root }).violations[0]).toMatch(/^shared\/x.ts:1 {2}shared -> tool/);
  });

  it('without layout, a finding the earlier check would not have made is a warning; with layout an error', () => {
    const root = tempDir();
    write(root, 'tools/a/calculator.manifest.json', '{}');
    write(root, 'tools/b/calculator.manifest.json', '{}');
    write(root, 'tools/b/src/x.ts', 'export const x = 1;');
    write(root, 'tools/a/src/index.ts', 'export { y } from "./y.jsx";');
    write(root, 'tools/a/src/y.jsx', 'export { x as y } from "../../b/src/x";');
    const warned = check(root, 'boundaries', '--dir', 'tools/a');
    expect(warned.status).toBe(0);
    expect(warned.stderr).toMatch(/^Warning: import boundary findings \(an error once illustrata.config sets layout\):\n\n {2}tools\/a\/src\/y.jsx:1 {2}root -> outside/);
    expect(warned.stdout).toMatch(/Boundaries OK/);
    // What the earlier check already refused (a .ts import) still fails.
    write(root, 'tools/a/src/z.ts', 'import { x } from "../../b/src/x";');
    expect(check(root, 'boundaries', '--dir', 'tools/a').status).toBe(1);
    // With layout every finding fails.
    write(root, 'tools/a/src/z.ts', '');
    write(root, 'illustrata.config.mjs', 'export default { layout: { toolsDir: "tools" } };');
    const failed = check(root, 'boundaries', '--dir', 'tools/a');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/Import boundary violations:\n\n {2}tools\/a\/src\/y.jsx:1/);
  });
});

describe('workflows', () => {
  const workflow = name => readFileSync(join(SDK, '.github/workflows', name), 'utf8');

  it('client-ci.yml and publish-release.yml run the ci-command input, default npm run ci', () => {
    for (const name of ['client-ci.yml', 'publish-release.yml']) {
      const text = workflow(name);
      expect(text, name).toMatch(/\n {6}ci-command:\n {8}description: [^\n]+\n {8}type: string\n {8}default: npm run ci\n/);
      expect(text, name).toContain('CI_COMMAND: ${{ inputs.ci-command }}');
      expect(text, name).toContain('bash -eo pipefail -c "$CI_COMMAND"');
      expect(text, name).not.toMatch(/run: npm run ci\b/);
      expect(text, name).not.toMatch(/run: npm test\b/);
    }
  });

  // The PDF toolkit's workflow check refuses flow collections ({ } and [ ]) in
  // a client repository's workflows, so every caller a client copies from
  // these docs must be block style.
  it('documents every caller in block-style YAML', () => {
    const snippets = [];
    for (const file of ['README.md', ...readdirSync(join(SDK, 'docs')).map(name => `docs/${name}`)]) {
      const text = readFileSync(join(SDK, file), 'utf8');
      for (const match of text.matchAll(/```ya?ml\n([\s\S]*?)```/g)) snippets.push({ file, yaml: match[1] });
    }
    for (const name of readdirSync(join(SDK, '.github/workflows'))) {
      const header = [];
      for (const line of workflow(name).split('\n')) {
        if (!line.startsWith('#')) break;
        header.push(line.replace(/^# ?/, ''));
      }
      snippets.push({ file: name, yaml: header.join('\n') });
    }
    const flow = [];
    for (const { file, yaml } of snippets) {
      for (const line of yaml.split('\n')) {
        const bare = line.replace(/\$\{\{.*?\}\}/g, '').replace(/(["'`]).*?\1/g, '').replace(/\s#.*$/, '');
        if (/(?:^|:|-)\s*[[{]/.test(bare)) flow.push(`${file}: ${line.trim()}`);
      }
    }
    expect(snippets.filter(snippet => /uses: Illustration-innovators\/client-sdk/.test(snippet.yaml)).length).toBeGreaterThanOrEqual(5);
    expect(flow).toEqual([]);
  });
});
