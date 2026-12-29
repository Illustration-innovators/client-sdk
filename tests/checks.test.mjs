import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs } from '../lib/args.mjs';
import { checkBoundaries, realPath } from '../lib/checks/boundaries.mjs';
import { DEFAULT_REMOVAL_COMMANDS, registryWithout, removalCommands } from '../lib/checks/removal.mjs';
import { checkSync, SHARED_END, SHARED_START, sharedAgentsBlock } from '../lib/checks/sync.mjs';
import { checkRuntimeDrift, normalizeRuntimeSource } from '../lib/checks/drift.mjs';
import { checkConfigFiles, checkSources } from '../lib/checks/sources.mjs';
import { stylesheetProblems } from '../lib/checks/styles.mjs';
import { validateConfig } from '../lib/config.mjs';
import { runNpm } from '../lib/npm.mjs';
import { PUBLISH_WORKFLOW, SDK_VERSION } from '../lib/sdk.mjs';
import { SDK, tempDir } from './support.mjs';

const CHECK = join(SDK, 'bin/illustrata-check.mjs');
const check = (cwd, ...args) => spawnSync(process.execPath, [CHECK, ...args], { cwd, encoding: 'utf8' });

function write(root, path, text) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

describe('boundaries', () => {
  it('allows the root layout', () => {
    const root = tempDir();
    write(root, 'calculator.manifest.json', '{}');
    write(root, 'src/index.ts', 'import manifest from "../calculator.manifest.json";\nexport * from "./Calculator";');
    write(root, 'src/Calculator.tsx', 'import { PRODUCT_MODULES } from "./products/registry";\nimport { Shell } from "./template/Shell";');
    write(root, 'src/template/Shell.tsx', 'import type { X } from "../contract/index";');
    write(root, 'src/contract/index.ts', 'export type X = 1;');
    write(root, 'src/products/registry.ts', 'import { fia } from "./fia/module"; // products/fia');
    write(root, 'src/products/fia/module.ts', 'import { Shell } from "../../template/Shell";');
    expect(checkBoundaries({ root }).violations).toEqual([]);
  });

  it('refuses template -> product, product -> product and anything -> demo', () => {
    const root = tempDir();
    write(root, 'src/template/Flow.tsx', 'import { fia } from "../products/fia/module";');
    write(root, 'src/products/fia/module.ts', 'import { myga } from "../myga/module";');
    write(root, 'src/products/myga/module.ts', 'export const myga = 1;');
    write(root, 'src/Calculator.tsx', 'import { sample } from "./demo/fixtures";');
    write(root, 'src/demo/fixtures.ts', 'export const sample = 1;');
    const { violations } = checkBoundaries({ root });
    expect(violations).toHaveLength(3);
    expect(violations.join('\n')).toMatch(/template -> product:fia/);
    expect(violations.join('\n')).toMatch(/product:fia -> product:myga/);
    expect(violations.join('\n')).toMatch(/root -> demo/);
  });
});

describe('boundaries in a multi-tool repository (--dir)', () => {
  function multiTool() {
    const root = tempDir();
    write(root, 'tools/alpha/calculator.manifest.json', '{}');
    write(root, 'tools/beta/calculator.manifest.json', '{}');
    write(root, 'tools/beta/src/template/Shell.tsx', 'export const Shell = 1;');
    write(root, 'shared/ui/Button.tsx', 'import { tokens } from "../theme/tokens";');
    write(root, 'shared/theme/tokens.ts', 'export const tokens = {};');
    return root;
  }

  it('lets every tool zone but contract import shared, and shared import only shared', () => {
    const root = multiTool();
    write(root, 'tools/alpha/src/index.ts', 'import { Button } from "../../../shared/ui/Button";\nimport manifest from "../calculator.manifest.json";');
    write(root, 'tools/alpha/src/template/Shell.tsx', 'import { Button } from "../../../../shared/ui/Button";');
    write(root, 'tools/alpha/src/products/registry.ts', 'import { fia } from "./fia/module"; // products/fia');
    write(root, 'tools/alpha/src/products/fia/module.ts', 'import { tokens } from "../../../../../shared/theme/tokens";');
    write(root, 'tools/alpha/src/contract/index.ts', 'export type X = 1;');
    const result = checkBoundaries({ root: join(root, 'tools/alpha'), repoRoot: root });
    expect(result.violations).toEqual([]);
    expect(result.files).toBe(7); // five in the tool, two in shared/
  });

  it('refuses contract -> shared, tool -> another tool, shared -> a tool', () => {
    const root = multiTool();
    write(root, 'tools/alpha/src/contract/index.ts', 'import { tokens } from "../../../../shared/theme/tokens";');
    write(root, 'tools/alpha/src/template/Flow.tsx', 'import { Shell } from "../../../beta/src/template/Shell";');
    write(root, 'shared/ui/Card.tsx', 'import { Flow } from "../../tools/alpha/src/template/Flow";');
    write(root, 'shared/ui/Panel.tsx', 'import { Shell } from "../../tools/beta/src/template/Shell";');
    const { violations } = checkBoundaries({ root: join(root, 'tools/alpha'), repoRoot: root });
    expect(violations).toEqual([
      'tools/alpha/src/contract/index.ts:1  contract -> shared  (../../../../shared/theme/tokens)  rule: src/contract imports only src/contract',
      'tools/alpha/src/template/Flow.tsx:1  template -> outside  (../../../beta/src/template/Shell)  rule: a tool imports only its own folder and shared/; never another tool or any other folder of the repository',
      'shared/ui/Card.tsx:1  shared -> template  (../../tools/alpha/src/template/Flow)  rule: shared/ imports only shared/; it never imports a tool',
      'shared/ui/Panel.tsx:1  shared -> outside  (../../tools/beta/src/template/Shell)  rule: shared/ imports only shared/; it never imports a tool',
    ]);
  });

  it('has no shared zone without --dir: a root layout is unchanged', () => {
    const root = tempDir();
    write(root, 'src/index.ts', 'import { Button } from "../shared/ui/Button";');
    write(root, 'shared/ui/Button.tsx', 'import { x } from "../../src/index";');
    const { files, violations } = checkBoundaries({ root });
    expect(files).toBe(1);
    expect(violations).toEqual(['src/index.ts:1  root -> outside  (../shared/ui/Button)  rule: a tool imports only its own folder; never another tool or any other folder of the repository']);
  });

  it('runs from the CLI with --dir and refuses a folder without a manifest', () => {
    const root = multiTool();
    write(root, 'tools/alpha/src/index.ts', 'import { Button } from "../../../shared/ui/Button";');
    const ok = check(root, 'boundaries', '--dir', 'tools/alpha');
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/Boundaries OK: 3 files/);
    write(root, 'shared/ui/Bad.tsx', 'import { Shell } from "../../tools/beta/src/template/Shell";');
    const bad = check(root, 'boundaries', '--dir=tools/alpha');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/shared\/ui\/Bad.tsx:1 {2}shared -> outside/);
    expect(bad.stderr).toMatch(/shared\/, which imports only shared\//);
    expect(check(root, 'boundaries', '--dir', 'tools').stderr).toMatch(/No calculator.manifest.json in --dir tools/);
  });
});

describe('args', () => {
  it('reads --dir in both spellings and refuses it where unsupported', () => {
    expect(parseArgs(['fia', '--dir', 'tools/alpha'], { strings: ['dir'] })).toEqual({ flags: { dir: 'tools/alpha' }, positionals: ['fia'] });
    expect(parseArgs(['--dir=tools/alpha'], { strings: ['dir'] }).flags.dir).toBe('tools/alpha');
    expect(() => parseArgs(['--dir'], { strings: ['dir'] })).toThrow(/--dir needs a value/);
    expect(check(tempDir(), 'sync', '--dir', 'tools/alpha').stderr).toMatch(/Unknown option --dir/);
  });
});

describe('removal with --dir', () => {
  it('targets the tool in its follow-up commands with --dir; type checks and tests stay repository-wide', () => {
    expect(removalCommands()).toEqual(DEFAULT_REMOVAL_COMMANDS);
    expect(DEFAULT_REMOVAL_COMMANDS).toEqual(['npm run check-types', 'npx illustrata-check boundaries', 'npm test', 'npx illustrata-release build --out .illustrata-removal-check --no-version-stamp']);
    expect(removalCommands('tools/alpha')).toEqual(['npm run check-types', 'npx illustrata-check boundaries --dir "tools/alpha"', 'npm test', 'npx illustrata-release build --dir "tools/alpha" --out .illustrata-removal-check --no-version-stamp']);
  });

  it('removes a product of one tool with --dir, resolving config paths from the tool, and restores it', () => {
    const root = tempDir();
    write(root, 'tools/alpha/calculator.manifest.json', '{}');
    write(root, 'tools/alpha/src/products/registry.ts', 'import { fia } from "./fia/module"; // products/fia\nimport { myga } from "./myga/module"; // products/myga\n');
    write(root, 'tools/alpha/src/products/fia/module.ts', 'export const fia = 1;');
    write(root, 'tools/alpha/src/products/myga/module.ts', 'export const myga = 1;');
    // The probe runs from the repository root and proves what the check removed.
    const probe = "const fs = require('fs'); if (fs.existsSync('tools/alpha/src/products/fia') || /fia/.test(fs.readFileSync('tools/alpha/src/products/registry.ts', 'utf8'))) process.exit(1);";
    write(root, 'illustrata.config.mjs', `export default { checks: { removal: { commands: [${JSON.stringify(`node -e ${JSON.stringify(probe)}`)}] } } };`);
    const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init');
    const result = check(root, 'removal', 'fia', '--dir', 'tools/alpha');
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/Removal check passed: the UI works without tools\/alpha\/src\/products\/fia/);
    expect(existsSync(join(root, 'tools/alpha/src/products/fia/module.ts'))).toBe(true);
    expect(readFileSync(join(root, 'tools/alpha/src/products/registry.ts'), 'utf8')).toMatch(/fia/);
  });
});

describe('removal', () => {
  it('drops only the lines naming the product', () => {
    const registry = 'import { a } from "./fia/module";\nimport { b } from "./myga/module";\nconst m = [\n  a, // products/fia\n  b, // products/myga\n];';
    const after = registryWithout(registry, 'fia');
    expect(after).not.toMatch(/fia/);
    expect(after).toMatch(/myga\/module/);
    expect(after.split('\n')).toHaveLength(4);
  });
});

describe('npm commands', () => {
  it('starts npm, which is a .cmd file on Windows', () => {
    expect(runNpm('npm', ['--version'], { encoding: 'utf8' }).trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('refuses an argument cmd.exe would interpret', () => {
    for (const arg of ['1.0.0 & echo x', 'a|b', '%PATH%', 'a^b', '"a"', '']) expect(() => runNpm('npm', ['view', arg], {}, { platform: 'win32' }), arg).toThrow(/cannot be passed on Windows/);
  });
});

describe('Windows paths', () => {
  const layout = { sharedDir: 'ui/shared', contractsDir: 'contracts', configured: true };

  it.runIf(process.platform === 'win32')('judges files by their long name in its stored case, however the repository was reached', () => {
    const root = realPath(tempDir('illustrata-sdk-long-name-'));
    for (const file of ['pdf/a.ts', 'helper.mjs', 'illustrata.config.mjs', 'ui/q/src/index.ts']) write(root, file, '');
    const short = execSync(`for %I in ("${root}") do @echo %~sI`, { encoding: 'utf8' }).trim();
    // Equal to `root` on a drive that keeps no short names; the other two still count.
    for (const repoRoot of [root, root.toLowerCase(), short]) {
      const options = { repoRoot, toolDir: join(repoRoot, 'ui/q'), layout };
      expect(checkSources({ sources: [join(root, 'pdf/a.ts'), join(root, 'ui/q/src/index.ts')], ...options }), repoRoot).toEqual([expect.stringMatching(/^pdf\/a.ts {2}rule: /)]);
      expect(checkConfigFiles({ configFiles: [join(root, 'helper.mjs'), join(root, 'illustrata.config.mjs')], configPaths: [join(repoRoot, 'illustrata.config.mjs')], ...options }), repoRoot).toEqual([]);
    }
  });

  it.runIf(process.platform === 'win32')('refuses a stylesheet path on another drive', () => {
    const allowed = [{ path: 'C:\\repo\\ui\\q', label: 'ui/q/' }];
    const problems = path => stylesheetProblems(`@source "${path}";`, 'C:\\repo\\ui\\q\\src\\a.css', allowed, 'C:\\repo');
    expect(problems('Q:/other')).toHaveLength(1);
    expect(problems('./parts')).toEqual([]);
  });
});

describe('sync', () => {
  it('accepts a CRLF checkout of AGENTS.md and keeps its line endings when it rewrites the section', () => {
    const root = tempDir();
    const crlf = text => text.replaceAll('\n', '\r\n');
    const path = join(root, 'AGENTS.md');
    write(root, 'AGENTS.md', crlf(`# Repo\n\n${sharedAgentsBlock()}\n`));
    expect(checkSync({ root }).problems).toEqual([]);
    const current = readFileSync(path, 'utf8');
    for (const old of [`# Repo\n\n${SHARED_START}\nold text\n${SHARED_END}\n`, '# Repo\n']) {
      write(root, 'AGENTS.md', crlf(old));
      checkSync({ root, fix: true });
      expect(readFileSync(path, 'utf8')).toBe(current);
    }
  });

  it('flags a workflow pinned to another SDK version and fixes it', () => {
    const root = tempDir();
    write(root, '.github/workflows/release.yml', `jobs:\n  release:\n    uses: ${PUBLISH_WORKFLOW}@v0.0.1\n`);
    write(root, 'AGENTS.md', `# Repo\n\n${sharedAgentsBlock()}\n`);
    expect(checkSync({ root }).problems.join('\n')).toMatch(/@v0.0.1/);
    checkSync({ root, fix: true });
    expect(readFileSync(join(root, '.github/workflows/release.yml'), 'utf8')).toContain(`${PUBLISH_WORKFLOW}@v${SDK_VERSION}`);
    expect(checkSync({ root, strict: true }).problems).toEqual([]);
  });

  it('keeps the screenshots workflow on the installed SDK version too', () => {
    const root = tempDir();
    const screenshots = 'Illustration-innovators/client-sdk/.github/workflows/pr-screenshots.yml';
    write(root, '.github/workflows/release.yml', `jobs:\n  release:\n    uses: ${PUBLISH_WORKFLOW}@v${SDK_VERSION}\n`);
    write(root, '.github/workflows/ci.yml', `jobs:\n  screenshots:\n    uses: ${screenshots}@v0.0.1\n`);
    write(root, 'AGENTS.md', `# Repo\n\n${sharedAgentsBlock()}\n`);
    expect(checkSync({ root }).problems.join('\n')).toMatch(/pr-screenshots.yml is @v0.0.1/);
    checkSync({ root, fix: true });
    expect(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')).toContain(`${screenshots}@v${SDK_VERSION}`);
    expect(checkSync({ root, strict: true }).problems).toEqual([]);
  });

  it('adds or refreshes the shared AGENTS.md section', () => {
    const root = tempDir();
    write(root, 'AGENTS.md', `# Repo\n\nLocal rules.\n\n${SHARED_START}\nold text\n${SHARED_END}\n\nMore local rules.\n`);
    expect(checkSync({ root }).problems.join('\n')).toMatch(/does not match/);
    checkSync({ root, fix: true });
    const text = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    expect(text).toContain('Local rules.');
    expect(text).toContain('More local rules.');
    expect(text).not.toContain('old text');
    expect(checkSync({ root }).problems).toEqual([]);
  });
});

describe('drift normalization', () => {
  it('does not report a CRLF checkout as drift', () => {
    const copy = tempDir();
    cpSync(join(SDK, 'src/runtime'), copy, { recursive: true });
    for (const name of ['types.ts', 'mount.ts']) writeFileSync(join(copy, name), readFileSync(join(copy, name), 'utf8').replace(/\r?\n/g, '\r\n'));
    expect(checkRuntimeDrift(copy).differences).toEqual([]);
    writeFileSync(join(copy, 'types.ts'), 'changed');
    expect(checkRuntimeDrift(copy).differences).toEqual(['differs: types.ts']);
  });

  it('treats the two contract import locations as the same', () => {
    expect(normalizeRuntimeSource('import type { X } from "../../packages/calculator-contract/src/index";'))
      .toBe(normalizeRuntimeSource('import type { X } from "../contract/index";'));
  });
});

describe('config', () => {
  it('rejects unknown keys and a second React plugin', () => {
    expect(() => validateConfig({ plugin: [] })).toThrow(/unsupported keys/);
    expect(() => validateConfig({ plugins: [{ name: 'vite:react-babel' }] })).toThrow(/plugin-react/);
    expect(() => validateConfig({ buildQuery: { from: '../x.mjs', export: 'q' } })).toThrow(/buildQuery/);
    expect(validateConfig({ plugins: [], css: {}, buildQuery: { from: 'widget/query.mjs', export: 'buildQuery' } })).toBeTruthy();
  });
});
