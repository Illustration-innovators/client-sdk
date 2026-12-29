import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeownersCovers, doctorChecks, gitignoreIgnores, jobsCalling, onlineChecks, previewChannelSetup, triggersOnPreview } from '../lib/checks/doctor.mjs';
import { checkSync, sharedAgentsBlock } from '../lib/checks/sync.mjs';
import { discoverTools, normalizeToolDir, removalMatrix, resolveTools, templateGuard } from '../lib/checks/tools.mjs';
import { CLIENT_CI_WORKFLOW, PUBLISH_WORKFLOW, SDK_VERSION } from '../lib/sdk.mjs';
import { FIXTURE, MULTI_TOOL_FIXTURE, SDK, tempDir } from './support.mjs';

const CHECK = join(SDK, 'bin/illustrata-check.mjs');
const check = (cwd, args, env = {}) => spawnSync(process.execPath, [CHECK, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ILLUSTRATA_IS_TEMPLATE: '', ...env } });

function write(root, path, text) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
}

function editJson(root, path, edit) {
  const file = join(root, path);
  const value = JSON.parse(readFileSync(file, 'utf8'));
  edit(value);
  writeFileSync(file, JSON.stringify(value, null, 2));
}

const ref = `@v${SDK_VERSION}`;
const ciCaller = `name: CI\non:\n  pull_request:\npermissions:\n  contents: read\njobs:\n  ci:\n    uses: ${CLIENT_CI_WORKFLOW}${ref}\n    permissions:\n      contents: read\n`;
const releaseJob = (name, toolDir) => `  ${name}:\n    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'\n    uses: ${PUBLISH_WORKFLOW}${ref}\n    permissions:\n      contents: read\n      id-token: write\n    with:\n      role-arn: \${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}\n${toolDir ? `      tool-dir: ${toolDir}\n` : ''}`;
const codeowners = '# Review for release identity and trust\n/tools/*/calculator.manifest.json  @org/owners\n/illustrata.config.ts  @org/owners\n/package.json  @org/owners\n/.github/  @org/owners\n';

/** A copy of the multi-tool fixture with everything doctor wants. */
function multiToolRepo() {
  const root = tempDir();
  cpSync(MULTI_TOOL_FIXTURE, root, { recursive: true });
  // The fixture's config imports the SDK source by a relative path that does
  // not resolve from a copy; a config that fails to load is an error.
  write(root, 'illustrata.config.ts', 'export default {};\n');
  write(root, 'package.json', '{ "name": "fixture-ui", "private": true }\n');
  write(root, '.github/workflows/ci.yml', ciCaller);
  write(root, '.github/workflows/release.yml', `name: Release\non:\n  push:\njobs:\n${releaseJob('release-alpha', 'tools/alpha')}${releaseJob('release-beta', '"tools/beta"')}`);
  write(root, '.github/CODEOWNERS', codeowners);
  write(root, '.gitignore', 'node_modules/\ndist/\n.env\n.env.*\n!.env.example\n');
  write(root, 'AGENTS.md', `# Fixture\n\n${sharedAgentsBlock()}\n`);
  return root;
}

/** The single-tool fixture at the repository root. */
function rootRepo() {
  const root = tempDir();
  cpSync(FIXTURE, root, { recursive: true });
  write(root, 'illustrata.config.ts', 'export default {};\n');
  write(root, 'package.json', '{ "name": "fixture-ui", "private": true }\n');
  write(root, '.github/workflows/ci.yml', ciCaller);
  write(root, '.github/workflows/release.yml', `jobs:\n${releaseJob('release')}`);
  write(root, '.github/CODEOWNERS', '/calculator.manifest.json @o\n/illustrata.config.ts @o\n/package.json @o\n/.github/ @o\n');
  write(root, '.gitignore', 'dist\n*.local\n');
  write(root, 'AGENTS.md', `# Fixture\n\n${sharedAgentsBlock()}\n`);
  return root;
}

const missingOf = results => results.filter(result => result.status === 'missing').map(result => result.message);
const infoOf = results => results.filter(result => result.status === 'info').map(result => result.message);

describe('tool discovery', () => {
  it('finds the root tool, or every tools/<tool>/ with a manifest, sorted', () => {
    expect(discoverTools(FIXTURE)).toEqual(['.']);
    expect(discoverTools(MULTI_TOOL_FIXTURE)).toEqual(['tools/alpha', 'tools/beta']);
    const root = tempDir();
    write(root, 'tools/zeta/calculator.manifest.json', '{}');
    write(root, 'tools/acme/calculator.manifest.json', '{}');
    write(root, 'tools/notes/README.md', 'no manifest');
    write(root, 'tools/file.json', '{}');
    expect(discoverTools(root)).toEqual(['tools/acme', 'tools/zeta']);
  });

  it('fails clearly when there is no tool', () => {
    expect(() => discoverTools(tempDir())).toThrow(/No tool found .*calculator.manifest.json at the repository root or in tools\/<tool>\//);
    const result = check(tempDir(), ['tools', '--json']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/No tool found/);
  });

  it('uses an explicit JSON list when given, and checks it', () => {
    expect(resolveTools(MULTI_TOOL_FIXTURE, '["./tools/beta/"]')).toEqual(['tools/beta']);
    expect(resolveTools(MULTI_TOOL_FIXTURE, '')).toEqual(['tools/alpha', 'tools/beta']);
    expect(resolveTools(MULTI_TOOL_FIXTURE, '[]')).toEqual(['tools/alpha', 'tools/beta']);
    expect(resolveTools(FIXTURE, '["."]')).toEqual(['.']);
    expect(() => resolveTools(MULTI_TOOL_FIXTURE, 'tools/alpha')).toThrow(/JSON array/);
    expect(() => resolveTools(MULTI_TOOL_FIXTURE, '["tools"]')).toThrow(/No calculator.manifest.json in tool directory tools/);
    expect(() => resolveTools(MULTI_TOOL_FIXTURE, '["../tailwind-client"]')).toThrow(/outside the repository/);
    expect(normalizeToolDir('./')).toBe('.');
  });

  it('prints JSON for both layouts from the CLI', () => {
    expect(JSON.parse(check(FIXTURE, ['tools', '--json']).stdout)).toEqual(['.']);
    expect(JSON.parse(check(MULTI_TOOL_FIXTURE, ['tools', '--json', '--tools', '']).stdout)).toEqual(['tools/alpha', 'tools/beta']);
  });
});

describe('removal matrix', () => {
  it('pairs every tool with its product folders (directories only)', () => {
    const root = tempDir();
    write(root, 'tools/alpha/calculator.manifest.json', '{}');
    write(root, 'tools/alpha/src/products/registry.ts', '');
    write(root, 'tools/alpha/src/products/myga/module.ts', '');
    write(root, 'tools/alpha/src/products/fia/module.ts', '');
    write(root, 'tools/beta/calculator.manifest.json', '{}');
    expect(removalMatrix(root, discoverTools(root))).toEqual([{ tool: 'tools/alpha', product: 'fia' }, { tool: 'tools/alpha', product: 'myga' }]);
    const single = tempDir();
    write(single, 'calculator.manifest.json', '{}');
    write(single, 'src/products/example/module.ts', '');
    expect(JSON.parse(check(single, ['tools', '--json', '--products']).stdout)).toEqual([{ tool: '.', product: 'example' }]);
  });

  it('is an empty list, not an error, when no tool has product folders', () => {
    expect(removalMatrix(MULTI_TOOL_FIXTURE, discoverTools(MULTI_TOOL_FIXTURE))).toEqual([]);
    const result = check(MULTI_TOOL_FIXTURE, ['tools', '--json', '--products']);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('[]');
  });
});

describe('template guard', () => {
  it("fails while a tool keeps the template's clientKey, unless the repository is a template", () => {
    const root = multiToolRepo();
    expect(templateGuard(root, discoverTools(root))).toEqual([]);
    editJson(root, 'tools/beta/calculator.manifest.json', manifest => { manifest.clientKey = 'example'; });
    expect(templateGuard(root, discoverTools(root))).toEqual(['tools/beta/calculator.manifest.json has clientKey "example": this repository was copied from the template and its setup script has not been run.']);
    expect(templateGuard(root, discoverTools(root), { isTemplate: true })).toEqual([]);

    const failed = check(root, ['template-guard']);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/copied from the template and its setup script has not been run/);
    expect(check(root, ['template-guard'], { ILLUSTRATA_IS_TEMPLATE: 'true' }).status).toBe(0);
    expect(check(root, ['template-guard', '--template']).status).toBe(0);
    expect(check(root, ['template-guard', '--tools', '["tools/alpha"]']).status).toBe(0);
    expect(check(FIXTURE, ['template-guard'], { ILLUSTRATA_IS_TEMPLATE: 'false' }).status).toBe(0);
  });
});

describe('doctor (offline)', () => {
  it('passes a complete multi-tool repository and a complete root repository', () => {
    for (const root of [multiToolRepo(), rootRepo()]) {
      const results = doctorChecks({ root });
      expect(missingOf(results)).toEqual([]);
      expect(infoOf(results).some(message => /publication.independent=true/.test(message))).toBe(true);
      // A complete repository on the installed SDK version is also in sync.
      expect(checkSync({ root, strict: true }).problems).toEqual([]);
    }
    const result = check(multiToolRepo(), ['doctor']);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^OK\n {2}Tools: tools\/alpha, tools\/beta/);
    expect(result.stdout).toMatch(/\nINFO\n/);
    expect(result.stdout).not.toMatch(/MISSING/);
  });

  it('reports no tool, and the placeholder clientKey unless --template', () => {
    expect(missingOf(doctorChecks({ root: tempDir() }))[0]).toMatch(/No tool found/);
    const root = multiToolRepo();
    editJson(root, 'tools/alpha/calculator.manifest.json', manifest => { manifest.clientKey = 'example'; manifest.embedType = 'example--multi-tool-alpha'; });
    editJson(root, 'tools/beta/calculator.manifest.json', manifest => { manifest.clientKey = 'example'; manifest.embedType = 'example--multi-tool-beta'; });
    expect(missingOf(doctorChecks({ root }))).toEqual([
      'tools/alpha/calculator.manifest.json has clientKey "example": this repository was copied from the template and its setup script has not been run.',
      'tools/beta/calculator.manifest.json has clientKey "example": this repository was copied from the template and its setup script has not been run.',
    ]);
    expect(missingOf(doctorChecks({ root, isTemplate: true }))).toEqual([]);
    const cli = check(root, ['doctor']);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toMatch(/\nMISSING\n {2}tools\/alpha\/calculator.manifest.json has clientKey "example"/);
    expect(check(root, ['doctor', '--template']).status).toBe(0);
  });

  it('reports an invalid manifest, a wrong embedType and mixed clientKeys', () => {
    const root = multiToolRepo();
    editJson(root, 'tools/alpha/calculator.manifest.json', manifest => { manifest.embedType = 'fixture--alpha'; });
    editJson(root, 'tools/beta/calculator.manifest.json', manifest => { manifest.clientKey = 'other'; manifest.embedType = 'other--multi-tool-beta'; });
    expect(missingOf(doctorChecks({ root }))).toEqual([
      'tools/alpha/calculator.manifest.json: embedType "fixture--alpha" should be "fixture--multi-tool-alpha" (<clientKey>--<calculatorKey>)',
      'Tools use more than one clientKey (fixture, other); a repository belongs to one client.',
    ]);
    editJson(root, 'tools/beta/calculator.manifest.json', manifest => { delete manifest.description; });
    expect(missingOf(doctorChecks({ root }))).toContain('tools/beta/calculator.manifest.json is invalid: Invalid calculator description');
  });

  it('refuses a workspace tool that is also an embed (the descriptor rule)', () => {
    const root = multiToolRepo();
    editJson(root, 'tools/alpha/calculator.manifest.json', manifest => { manifest.requiredCapabilities = ['workspace-v1']; });
    expect(missingOf(doctorChecks({ root }))).toEqual(['tools/alpha/calculator.manifest.json is invalid: Workspace capabilities require product-backed Hosted Tool-only delivery']);
    editJson(root, 'tools/alpha/calculator.manifest.json', manifest => { manifest.deliveryModes = ['hosted-tool']; });
    expect(missingOf(doctorChecks({ root }))).toEqual([]);
  });

  it('reports a missing CI caller, a tool without a release job and stale SDK references', () => {
    const root = multiToolRepo();
    write(root, '.github/workflows/ci.yml', `jobs:\n  ci:\n    uses: ${CLIENT_CI_WORKFLOW}@v0.0.1\n`);
    write(root, '.github/workflows/release.yml', `jobs:\n${releaseJob('release-alpha', 'tools/alpha')}`);
    const missing = missingOf(doctorChecks({ root }));
    expect(missing).toHaveLength(2);
    expect(missing[0]).toMatch(/client-ci.yml is @v0.0.1/);
    expect(missing[1]).toBe('No release job calls publish-release.yml with tool-dir tools/beta.');
    rmSync(join(root, '.github/workflows/ci.yml'));
    expect(missingOf(doctorChecks({ root }))[0]).toMatch(/No workflow calls client-ci.yml/);
  });

  it('cannot check a tool-dir expression, and says so instead of failing', () => {
    const root = multiToolRepo();
    write(root, '.github/workflows/release.yml', `jobs:\n${releaseJob('release', '${{ matrix.tool }}')}`);
    const results = doctorChecks({ root });
    expect(missingOf(results)).toEqual([]);
    expect(infoOf(results).filter(message => /uses an expression/.test(message))).toHaveLength(2);
  });

  it('reports CODEOWNERS and .gitignore gaps', () => {
    const root = multiToolRepo();
    write(root, '.github/CODEOWNERS', '/tools/alpha/calculator.manifest.json @o\n/.github/ @o\n/package.json\n');
    write(root, '.gitignore', 'node_modules/\n.env.local\n');
    expect(missingOf(doctorChecks({ root }))).toEqual([
      '.github/CODEOWNERS has no owner for tools/beta/calculator.manifest.json',
      '.github/CODEOWNERS has no owner for illustrata.config.ts',
      '.github/CODEOWNERS has no owner for package.json',
      '.gitignore does not cover dist/',
    ]);
    rmSync(join(root, '.github/CODEOWNERS'));
    rmSync(join(root, '.gitignore'));
    expect(missingOf(doctorChecks({ root }))).toEqual([
      'No .github/CODEOWNERS. Require review for the manifest, config, package.json and .github/.',
      'No .gitignore. Ignore .env.local and dist/.',
    ]);
  });

  it('mentions the staging API key in .env.local as INFO, only for the staging bridge, and never prints its value', () => {
    const root = multiToolRepo();
    expect(infoOf(doctorChecks({ root }))).toContain('No .env.local with ILLUSTRATA_STAGING_API_KEY: needed only for live staging results in the local preview (the staging bridge); a preview without the bridge does not use it');
    expect(missingOf(doctorChecks({ root }))).toEqual([]);
    write(root, '.env.local', 'OTHER=1\n');
    expect(infoOf(doctorChecks({ root }))).toContain('.env.local does not set ILLUSTRATA_STAGING_API_KEY: needed only for live staging results in the local preview (the staging bridge); a preview without the bridge does not use it');
    write(root, '.env.local', 'ILLUSTRATA_STAGING_API_KEY=very-secret-value\n');
    const results = doctorChecks({ root });
    expect(infoOf(results)).toContain('.env.local sets ILLUSTRATA_STAGING_API_KEY');
    expect(missingOf(results)).toEqual([]);
    expect(check(root, ['doctor']).stdout).not.toContain('very-secret-value');
  });
});

describe('pattern helpers', () => {
  it('reads CODEOWNERS with last-match-wins', () => {
    expect(codeownersCovers('* @all', 'tools/a/package.json')).toBe(true);
    expect(codeownersCovers('/tools/*/calculator.manifest.json @o', 'tools/a/calculator.manifest.json')).toBe(true);
    expect(codeownersCovers('/tools/*/calculator.manifest.json @o', 'calculator.manifest.json')).toBe(false);
    expect(codeownersCovers('calculator.manifest.json @o', 'tools/a/calculator.manifest.json')).toBe(true);
    expect(codeownersCovers('/tools/ @o', 'tools/a/calculator.manifest.json')).toBe(true);
    expect(codeownersCovers('**/illustrata.config.* @o', 'tools/a/illustrata.config.ts')).toBe(true);
    expect(codeownersCovers('/.github/ @o', '.github', { isDir: true })).toBe(true);
    expect(codeownersCovers('/.github/workflows/ @o', '.github', { isDir: true })).toBe(false);
    expect(codeownersCovers('* @all\n/package.json', 'package.json')).toBe(false);
  });

  it('reads .gitignore with negation', () => {
    expect(gitignoreIgnores('.env.*\n!.env.example', '.env.local')).toBe(true);
    expect(gitignoreIgnores('*.local', '.env.local')).toBe(true);
    expect(gitignoreIgnores('.env*\n!.env.local', '.env.local')).toBe(false);
    expect(gitignoreIgnores('/dist', 'dist', { isDir: true })).toBe(true);
    expect(gitignoreIgnores('dist/', 'dist', { isDir: true })).toBe(true);
    expect(gitignoreIgnores('dist/', 'dist')).toBe(false);
  });

  it('finds the jobs calling a reusable workflow and their tool-dir', () => {
    const text = `jobs:\n${releaseJob('one', './tools/a/')}${releaseJob('root')}  other:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@abc\n`;
    expect(jobsCalling(text, PUBLISH_WORKFLOW)).toEqual([{ job: 'one', toolDir: 'tools/a', previewRole: false, devRole: false, condition: "vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'" }, { job: 'root', toolDir: '.', previewRole: false, devRole: false, condition: "vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'" }]);
  });
});

describe('CRLF workflows', () => {
  it('reads a trigger and a tool-dir followed by a comment', () => {
    const root = tempDir();
    write(root, '.github/workflows/release.yml', `on:\n  push:\n    branches:\n      - main\n      - preview/** # channels\njobs:\n  release:\n    uses: ${PUBLISH_WORKFLOW}@v1.0.0\n    with:\n      tool-dir: tools/a # quotes\n`.replaceAll('\n', '\r\n'));
    expect(previewChannelSetup(root).files).toMatchObject([{ preview: true, jobs: [{ job: 'release', toolDir: 'tools/a' }] }]);
  });
});

describe('sync covers client-ci.yml', () => {
  it('flags and rewrites a stale client-ci.yml reference', () => {
    const root = multiToolRepo();
    write(root, '.github/workflows/ci.yml', `jobs:\n  ci:\n    uses: ${CLIENT_CI_WORKFLOW}@v0.0.1\n`);
    expect(checkSync({ root }).problems.join('\n')).toMatch(/client-ci.yml is @v0.0.1/);
    checkSync({ root, fix: true });
    expect(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')).toContain(`${CLIENT_CI_WORKFLOW}${ref}`);
  });
});

describe('doctor (online)', () => {
  const fakeRunner = (overrides = {}) => {
    const calls = [];
    const responses = {
      'npm view @illustrata/client-sdk version': `${SDK_VERSION}\n`,
      'gh auth status': '',
      'gh repo view --json nameWithOwner,defaultBranchRef': JSON.stringify({ nameWithOwner: 'acme/acme-ui', defaultBranchRef: { name: 'main' } }),
      'gh variable list --json name': JSON.stringify(['ILLUSTRATA_PUBLISH_ENABLED', 'ILLUSTRATA_PUBLISH_ROLE_ARN', 'ILLUSTRATA_AWS_REGION', 'ILLUSTRATA_RELEASE_BUCKET'].map(name => ({ name }))),
      'gh api repos/acme/acme-ui/environments': JSON.stringify({ total_count: 1, environments: [{ name: 'staging-candidates' }] }),
      'gh api repos/acme/acme-ui/rules/branches/main': JSON.stringify([{ type: 'pull_request', ruleset_id: 1 }]),
      ...overrides,
    };
    const run = (command, args) => {
      const key = [command, ...args].join(' ');
      calls.push(key);
      const response = responses[key];
      if (response instanceof Error) throw response;
      if (response === undefined) throw new Error(`unexpected ${key}`);
      return response;
    };
    return { run, calls };
  };
  const enoent = () => Object.assign(new Error('spawnSync gh ENOENT'), { code: 'ENOENT' });

  it('is all OK when everything is in place, reading variable names only', () => {
    const { run, calls } = fakeRunner();
    const results = onlineChecks({ root: tempDir(), run });
    expect(results.every(result => result.status === 'ok')).toBe(true);
    expect(results).toHaveLength(7); // npm, four variables, environment, ruleset
    expect(calls).toContain('gh variable list --json name');
  });

  it('reports a newer SDK as INFO', () => {
    const { run } = fakeRunner({ 'npm view @illustrata/client-sdk version': '99.0.0\n' });
    expect(onlineChecks({ root: tempDir(), run, sdkVersion: '0.4.0' })[0]).toEqual({ status: 'info', message: '@illustrata/client-sdk 0.4.0 is installed; 99.0.0 is the latest. Run: npx illustrata-sdk upgrade 99.0.0' });
  });

  it('never fails when npm or gh is unavailable or signed out', () => {
    for (const overrides of [
      { 'npm view @illustrata/client-sdk version': new Error('network'), 'gh auth status': enoent() },
      { 'npm view @illustrata/client-sdk version': enoent(), 'gh auth status': new Error('not logged in') },
      { 'gh repo view --json nameWithOwner,defaultBranchRef': new Error('no remote') },
    ]) {
      const results = onlineChecks({ root: tempDir(), run: fakeRunner(overrides).run });
      expect(missingOf(results)).toEqual([]);
    }
    const signedOut = onlineChecks({ root: tempDir(), run: fakeRunner({ 'gh auth status': new Error('x') }).run });
    expect(infoOf(signedOut)).toContain('The GitHub CLI is not signed in (gh auth login); skipped the repository settings checks');
    const noGh = onlineChecks({ root: tempDir(), run: fakeRunner({ 'gh auth status': enoent() }).run });
    expect(infoOf(noGh)).toContain('The GitHub CLI (gh) is not installed; skipped the repository settings checks');
  });

  it('reports missing variables, environment and ruleset', () => {
    const { run } = fakeRunner({
      'gh variable list --json name': '[]',
      'gh api repos/acme/acme-ui/environments': JSON.stringify({ total_count: 0, environments: [] }),
      'gh api repos/acme/acme-ui/rules/branches/main': '[]',
    });
    const results = onlineChecks({ root: tempDir(), run });
    expect(missingOf(results)).toEqual([
      'Repository variable ILLUSTRATA_PUBLISH_ROLE_ARN is not set at repository level (each repository has its own publish role; it may be an organization variable)',
      'Environment staging-candidates does not exist; the publish job runs in it',
      'No active ruleset applies to the default branch main',
    ]);
    expect(infoOf(results).filter(message => /^Repository variable/.test(message))).toHaveLength(3);
  });

  it('skips a check it cannot read with INFO', () => {
    const { run } = fakeRunner({ 'gh variable list --json name': new Error('HTTP 403'), 'gh api repos/acme/acme-ui/environments': new Error('HTTP 404') });
    const results = onlineChecks({ root: tempDir(), run });
    expect(missingOf(results)).toEqual([]);
    expect(infoOf(results)).toEqual(['Could not list repository variables (needs admin or write access); skipped', 'Could not list environments; skipped']);
  });
});

describe('--dir . is the root layout', () => {
  it('checks boundaries exactly as without --dir (no shared zone)', () => {
    const root = tempDir();
    write(root, 'calculator.manifest.json', '{}');
    write(root, 'src/index.ts', 'import { Button } from "../shared/Button";');
    write(root, 'shared/Button.tsx', 'export const Button = 1;');
    for (const args of [['boundaries'], ['boundaries', '--dir', '.']]) {
      const result = check(root, args);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/src\/index.ts:1 {2}root -> outside/);
      expect(result.stderr).not.toMatch(/shared\/, which imports only shared/);
    }
  });

  it('builds and smoke-tests the root tool with release --dir .', () => {
    const result = check(FIXTURE, ['release', '--dir', '.']);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/Release smoke test passed: fixture--tailwind-client/);
  });
});

describe('doctor: preview channels', () => {
  const previewJob = (name, toolDir) => releaseJob(name, toolDir).replace("      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}\n", "      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}\n      preview-role-arn: ${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}\n");
  const releaseFile = (branches, jobs) => `name: Release\non:\n  push:\n    branches:\n${branches.map(branch => `      - ${branch}\n`).join('')}  workflow_dispatch:\npermissions:\n  contents: read\njobs:\n${jobs}`;
  const previewRepo = (branches = ['main', "'preview/**'"], jobs = previewJob('release-alpha', 'tools/alpha') + previewJob('release-beta', 'tools/beta')) => {
    const root = multiToolRepo();
    write(root, '.github/workflows/release.yml', releaseFile(branches, jobs));
    return root;
  };
  const messages = (results, status) => results.filter(result => result.status === status).map(result => result.message);
  const DEV_CONDITION = "vars.ILLUSTRATA_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')";
  const devJob = (name, toolDir, condition = DEV_CONDITION) => releaseJob(name, toolDir)
    .replace("    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'\n", `    if: ${condition}\n`)
    .replace("      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}\n", "      role-arn: ${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}\n      dev-role-arn: ${{ vars.ILLUSTRATA_DEV_PUBLISH_ROLE_ARN }}\n");
  const devFile = jobs => releaseFile(["'**'", "'!main'", "'!preview/**'", "'!gh-readonly-queue/**'", "'!dependabot/**'", "'!renovate/**'"], jobs);

  describe('Dev callers (offline)', () => {
    const nextAndDev = (devJobs = devJob('dev-alpha', 'tools/alpha') + devJob('dev-beta', 'tools/beta')) => {
      const root = previewRepo();
      write(root, '.github/workflows/ui-dev.yml', devFile(devJobs));
      return root;
    };

    it('a repository with Next and Dev: the Dev caller is neither a preview file nor the tools\' release job', () => {
      const results = doctorChecks({ root: nextAndDev() });
      expect(messages(results, 'missing')).toEqual([]);
      const all = results.map(result => result.message);
      expect(all.filter(message => /ui-dev\.yml passes preview-role-arn|ui-dev\.yml runs on preview/.test(message))).toEqual([]);
      expect(messages(results, 'ok')).toEqual(expect.arrayContaining([
        'Release job for tools/alpha: .github/workflows/release.yml (release-alpha)',
        'Release job for tools/beta: .github/workflows/release.yml (release-beta)',
        '.github/workflows/release.yml publishes preview channels (preview/**, preview-role-arn)',
        '.github/workflows/ui-dev.yml (dev-alpha) publishes Dev builds of tools/alpha',
        '.github/workflows/ui-dev.yml (dev-beta) publishes Dev builds of tools/beta',
      ]));
    });

    it('fails a Dev caller job that passes dev-role-arn without the main and preview guard, naming the fix', () => {
      const results = doctorChecks({ root: nextAndDev(devJob('dev-alpha', 'tools/alpha', "vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'") + devJob('dev-beta', 'tools/beta')) });
      expect(messages(results, 'missing')).toEqual([`.github/workflows/ui-dev.yml (dev-alpha) passes dev-role-arn but its job condition lacks the Dev guard, so a manual run on main or preview/** could publish with the Dev settings. Set: if: ${DEV_CONDITION}`]);
    });

    it('notes a Dev-branch job without dev-role-arn and a tool with no Dev job', () => {
      const results = doctorChecks({ root: nextAndDev(devJob('dev-alpha', 'tools/alpha') + releaseJob('dev-beta', 'tools/beta')) });
      expect(messages(results, 'missing')).toEqual([]);
      expect(messages(results, 'info')).toEqual(expect.arrayContaining([
        '.github/workflows/ui-dev.yml (dev-beta) runs on Dev branches but passes no dev-role-arn, so its Dev builds are checked, never published',
        expect.stringMatching(/^No Dev build for tools\/beta: .*server module or a grandfathered name/),
      ]));
    });
  });

  it('reads the preview trigger and preview-role-arn from the release workflows', () => {
    expect(triggersOnPreview(releaseFile(['main', "'preview/**'"], ''))).toBe(true);
    expect(triggersOnPreview(releaseFile(['main', '"preview/**"'], ''))).toBe(true);
    expect(triggersOnPreview(releaseFile(['main', 'preview/**'], ''))).toBe(true);
    expect(triggersOnPreview(releaseFile(['main'], ''))).toBe(false);
    expect(jobsCalling(`jobs:\n${previewJob('one', 'tools/a')}`, PUBLISH_WORKFLOW)).toEqual([{ job: 'one', toolDir: 'tools/a', previewRole: true, devRole: false, condition: "vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'" }]);
    expect(previewChannelSetup(previewRepo()).configured).toBe(true);
    expect(previewChannelSetup(multiToolRepo()).configured).toBe(false);
  });

  it('OK with the trigger and preview-role-arn on every job; INFO for a main-only repository', () => {
    const results = doctorChecks({ root: previewRepo() });
    expect(messages(results, 'missing')).toEqual([]);
    expect(messages(results, 'ok')).toContain('.github/workflows/release.yml publishes preview channels (preview/**, preview-role-arn)');
    const mainOnly = doctorChecks({ root: multiToolRepo() });
    expect(messages(mainOnly, 'missing')).toEqual([]);
    expect(messages(mainOnly, 'info').some(message => /^No preview channel: the release workflows publish from main only/.test(message))).toBe(true);
  });

  it('MISSING when a preview-triggered file has a job without preview-role-arn; INFO for the role without the trigger', () => {
    const missingRole = doctorChecks({ root: previewRepo(undefined, previewJob('release-alpha', 'tools/alpha') + releaseJob('release-beta', 'tools/beta')) });
    expect(messages(missingRole, 'missing')).toEqual(['.github/workflows/release.yml runs on preview/** but release-beta does not pass preview-role-arn: ${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}; a preview run fails without it']);
    const noTrigger = doctorChecks({ root: previewRepo(['main']) });
    expect(messages(noTrigger, 'missing')).toEqual([]);
    expect(messages(noTrigger, 'info')).toContain('.github/workflows/release.yml passes preview-role-arn but does not run on preview/**, so it publishes from main only');
  });

  describe('online', () => {
    const environments = (overrides = {}) => JSON.stringify({ environments: [
      { name: 'staging-candidates', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, ...overrides['staging-candidates'] },
      { name: 'staging-preview-screens', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, ...overrides['staging-preview-screens'] },
    ].filter(environment => overrides[environment.name] !== null) });
    const run = (overrides = {}) => (command, args) => {
      const key = [command, ...args].join(' ');
      const responses = {
        'npm view @illustrata/client-sdk version': `${SDK_VERSION}\n`,
        'gh auth status': '',
        'gh repo view --json nameWithOwner,defaultBranchRef': JSON.stringify({ nameWithOwner: 'acme/acme-ui', defaultBranchRef: { name: 'main' } }),
        'gh variable list --json name': JSON.stringify(['ILLUSTRATA_PUBLISH_ENABLED', 'ILLUSTRATA_PUBLISH_ROLE_ARN', 'ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN', 'ILLUSTRATA_AWS_REGION', 'ILLUSTRATA_RELEASE_BUCKET'].map(name => ({ name }))),
        'gh api repos/acme/acme-ui/environments': environments(),
        'gh api repos/acme/acme-ui/environments/staging-candidates/deployment-branch-policies': JSON.stringify({ branch_policies: [{ name: 'main', type: 'branch' }] }),
        'gh api repos/acme/acme-ui/environments/staging-preview-screens/deployment-branch-policies': JSON.stringify({ branch_policies: [{ name: 'preview/next', type: 'branch' }] }),
        'gh api repos/acme/acme-ui/rules/branches/main': JSON.stringify([{ type: 'pull_request', ruleset_id: 1 }]),
        ...overrides,
      };
      if (!(key in responses)) throw new Error(`unexpected ${key}`);
      if (responses[key] instanceof Error) throw responses[key];
      return responses[key];
    };

    it('is all OK with the variable and both environments limited to their branches', () => {
      const results = onlineChecks({ root: previewRepo(), run: run() });
      expect(messages(results, 'missing')).toEqual([]);
      expect(messages(results, 'ok')).toEqual(expect.arrayContaining([
        'Repository variable ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN is set',
        'Environment staging-candidates deploys from main only',
        'Environment staging-preview-screens deploys from preview/next only',
      ]));
      expect(messages(results, 'info').filter(message => /preview\/\*/.test(message))).toEqual([]);
    });

    it('reports a missing variable or environment and any wider deployment branches', () => {
      const results = onlineChecks({ root: previewRepo(), run: run({
        'gh variable list --json name': JSON.stringify([{ name: 'ILLUSTRATA_PUBLISH_ROLE_ARN' }]),
        'gh api repos/acme/acme-ui/environments': environments({ 'staging-candidates': { deployment_branch_policy: null }, 'staging-preview-screens': null }),
      }) });
      expect(messages(results, 'missing')).toEqual([
        'Repository variable ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN is not set at repository level (the preview channel\'s own publish role, illustrata-dev-screens-publisher-<name>-preview; it may be an organization variable)',
        'Environment staging-candidates lets any branch deploy; limit it to the deployment branches main (Settings > Environments > staging-candidates > Deployment branches > Selected branches)',
        'Environment staging-preview-screens does not exist; a preview channel\'s publish job runs in it (deployment branches: preview/next only)',
      ]);
      const wide = onlineChecks({ root: previewRepo(), run: run({
        'gh api repos/acme/acme-ui/environments': environments({ 'staging-candidates': { deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } } }),
        'gh api repos/acme/acme-ui/environments/staging-preview-screens/deployment-branch-policies': JSON.stringify({ branch_policies: [{ name: 'preview/*', type: 'branch' }, { name: 'main', type: 'branch' }] }),
      }) });
      expect(messages(wide, 'missing')).toEqual([
        expect.stringMatching(/^Environment staging-candidates lets every protected branch deploy, which includes the other channel's branches/),
        expect.stringMatching(/^Environment staging-preview-screens deploys from preview\/\*, main; limit it to the deployment branches preview\/next/),
      ]);
    });

    const previewPolicies = (policies, policy = { protected_branches: false, custom_branch_policies: true }) => onlineChecks({ root: previewRepo(), run: run({
      'gh api repos/acme/acme-ui/environments': environments({ 'staging-preview-screens': { deployment_branch_policy: policy } }),
      'gh api repos/acme/acme-ui/environments/staging-preview-screens/deployment-branch-policies': JSON.stringify({ branch_policies: policies }),
    }) });
    const branch = name => ({ name, type: 'branch' });

    it('accepts exactly the known channels\' branches, or exactly preview/* with a recommendation', () => {
      const exact = previewPolicies([branch('preview/next')]);
      expect(messages(exact, 'missing')).toEqual([]);
      expect(messages(exact, 'ok')).toContain('Environment staging-preview-screens deploys from preview/next only');
      const wildcard = previewPolicies([branch('preview/*')]);
      expect(messages(wildcard, 'missing')).toEqual([]);
      expect(messages(wildcard, 'ok')).toContain('Environment staging-preview-screens deploys from preview/* only');
      expect(messages(wildcard, 'info')).toContainEqual(expect.stringMatching(/deploys from preview\/\*: any branch matching it can publish channel names .* even when preview\/next is protected\. Recommended: list exactly preview\/next, and a ruleset restricting who may create preview\/\*\* branches/));
    });

    it('refuses any branch, protected branches, preview/**, unknown channels, tags and extra branches', () => {
      const refused = (policies, policy) => messages(previewPolicies(policies, policy), 'missing').filter(message => message.startsWith('Environment staging-preview-screens'));
      expect(refused([], null)).toEqual([expect.stringMatching(/lets any branch deploy/)]);
      expect(refused([], { protected_branches: true, custom_branch_policies: false })).toEqual([expect.stringMatching(/lets every protected branch deploy/)]);
      for (const policies of [
        [branch('preview/**')],
        [branch('preview/beta')],
        [branch('preview/next'), branch('preview/beta')],
        [branch('preview/next'), branch('preview/next')],
        [branch('preview/*'), branch('preview/next')],
        [branch('preview/next'), branch('main')],
        [{ name: 'preview/next', type: 'tag' }],
        [],
      ]) expect(refused(policies), JSON.stringify(policies)).toEqual([expect.stringMatching(/deploys from .*; limit it to the deployment branches preview\/next/)]);
    });

    describe('Dev builds', () => {
      const devRepo = () => {
        const root = multiToolRepo();
        write(root, '.github/workflows/ui-dev.yml', devFile(devJob('dev-alpha', 'tools/alpha') + devJob('dev-beta', 'tools/beta')));
        return root;
      };
      const devEnvironments = devPolicy => JSON.stringify({ environments: [
        { name: 'staging-candidates', deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } },
        ...(devPolicy === null ? [] : [{ name: 'staging-dev', deployment_branch_policy: devPolicy }]),
      ] });
      const allVariables = JSON.stringify(['ILLUSTRATA_PUBLISH_ENABLED', 'ILLUSTRATA_PUBLISH_ROLE_ARN', 'ILLUSTRATA_DEV_PUBLISH_ROLE_ARN', 'ILLUSTRATA_AWS_REGION', 'ILLUSTRATA_RELEASE_BUCKET'].map(name => ({ name })));
      const devPolicies = policies => ({ 'gh api repos/acme/acme-ui/environments/staging-dev/deployment-branch-policies': JSON.stringify({ branch_policies: policies }) });

      it('is OK with the Dev role variable and staging-dev on branches * and **/*', () => {
        const results = onlineChecks({ root: devRepo(), run: run({ 'gh variable list --json name': allVariables, 'gh api repos/acme/acme-ui/environments': devEnvironments({ protected_branches: false, custom_branch_policies: true }), ...devPolicies([branch('*'), branch('**/*')]) }) });
        expect(messages(results, 'missing')).toEqual([]);
        expect(messages(results, 'ok')).toEqual(expect.arrayContaining(['Repository variable ILLUSTRATA_DEV_PUBLISH_ROLE_ARN is set', 'Environment staging-dev deploys from *, **/* only']));
      });

      it('a missing staging-dev fails once the Dev role variable is set', () => {
        const results = onlineChecks({ root: devRepo(), run: run({ 'gh variable list --json name': allVariables, 'gh api repos/acme/acme-ui/environments': devEnvironments(null) }) });
        expect(messages(results, 'missing')).toEqual([expect.stringMatching(/^Environment staging-dev does not exist, but ILLUSTRATA_DEV_PUBLISH_ROLE_ARN is set, so Dev publish jobs fail/)]);
      });

      it('a missing Dev set-up (no role variable, no environment) is a note, never a failure', () => {
        const results = onlineChecks({ root: devRepo(), run: run({ 'gh api repos/acme/acme-ui/environments': devEnvironments(null) }) });
        expect(messages(results, 'missing')).toEqual([]);
        expect(messages(results, 'info')).toEqual(expect.arrayContaining([
          expect.stringMatching(/^Repository variable ILLUSTRATA_DEV_PUBLISH_ROLE_ARN is not set at repository level, so branch pushes build but publish no Dev build/),
          expect.stringMatching(/^Environment staging-dev does not exist, so Dev builds cannot publish yet/),
        ]));
      });

      it('refuses a staging-dev that lets tags or other patterns deploy', () => {
        for (const policies of [[branch('*')], [branch('*'), branch('**/*'), { name: 'v*', type: 'tag' }], [branch('**')]]) {
          const results = onlineChecks({ root: devRepo(), run: run({ 'gh variable list --json name': allVariables, 'gh api repos/acme/acme-ui/environments': devEnvironments({ protected_branches: false, custom_branch_policies: true }), ...devPolicies(policies) }) });
          expect(messages(results, 'missing'), JSON.stringify(policies)).toEqual([expect.stringMatching(/^Environment staging-dev deploys from .*; limit it to the deployment branches \* and \*\*\/\* \(branches, no tags\)/)]);
        }
      });
    });

    it('adds nothing for a repository without a preview channel', () => {
      const results = onlineChecks({ root: multiToolRepo(), run: run({ 'gh api repos/acme/acme-ui/environments': JSON.stringify({ environments: [{ name: 'staging-candidates' }] }) }) });
      expect(results.filter(result => /PREVIEW|preview|deploys from|DEV_PUBLISH|staging-dev/.test(result.message))).toEqual([]);
    });
  });
});
