#!/usr/bin/env node
// illustrata-check boundaries | removal | release | screenshots | tools | template-guard | doctor | sync | drift
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs, runCli } from '../lib/args.mjs';
import { loadIllustrataConfig, loadRepoLayout, resolveLayout } from '../lib/config.mjs';
import { sourceVerifier } from '../lib/checks/sources.mjs';
import { checkStyles } from '../lib/checks/styles.mjs';
import { checkBoundaries } from '../lib/checks/boundaries.mjs';
import { checkRemoval, removalCommandsFor } from '../lib/checks/removal.mjs';
import { smokeTestRelease } from '../lib/checks/smoke.mjs';
import { screenshotRelease, DEFAULT_WIDTHS } from '../lib/checks/screenshots.mjs';
import { checkSync } from '../lib/checks/sync.mjs';
import { checkRuntimeDrift } from '../lib/checks/drift.mjs';
import { requestContractError, requestContractWarnings, toolSourceFiles } from '../lib/checks/contracts.mjs';
import { doctorChecks, groupResults, onlineChecks } from '../lib/checks/doctor.mjs';
import { assertToolOutsideLayout, discoverTools, removalMatrix, resolveTools, templateGuard, truthy } from '../lib/checks/tools.mjs';
import { buildRelease } from '../lib/build.mjs';
import { runNpm } from '../lib/npm.mjs';
import { SDK_VERSION } from '../lib/sdk.mjs';
import { resolveReleaseTarget } from '../lib/channel.mjs';

const USAGE = `illustrata-check ${SDK_VERSION}

Usage:
  illustrata-check boundaries               Import rules between template, products and contract
  illustrata-check removal <product>        The UI still works with src/products/<product> deleted
  illustrata-check release [<release dir>]  Build (unless a dir is given; the build's module graph is
                                            checked) and mount the release in a simulated browser
                                            [--products <file.json>]
                                            [--channel <name> [--branch <name>] | --channel-from-ref]
  illustrata-check styles                   Stylesheets of a tool in a subfolder limit Tailwind's sources
                                            (source(none)) and import nothing from outside the tool,
                                            the shared folder and the contracts folder
  illustrata-check screenshots [<release dir>]
                                            Build (unless a dir is given) and save a PNG per product
                                            and width in Chromium [--products <file.json>]
                                            [--out <dir>, default screenshots] [--widths 390,1280]
                                            [--channel <name> [--branch <name>] | --channel-from-ref]
                                            Needs: npm i -D playwright && npx playwright install chromium
  illustrata-check tools [--json] [--products] [--tools <json array>]
                                            The repository's tool directories ("." for a root tool,
                                            else tools/<tool>, or <layout.toolsDir>/<tool>); --products
                                            lists each tool's product folders as { tool, product }.
                                            --tools uses that list instead
  illustrata-check template-guard [--template] [--tools <json array>]
                                            Fails while a tool keeps the template's clientKey "example"
                                            (setup script not run). --template, or
                                            ILLUSTRATA_IS_TEMPLATE=true, exempts the template itself
  illustrata-check doctor [--online] [--template]
                                            Setup preflight: manifests, workflows, CODEOWNERS,
                                            .gitignore. --online also asks npm and the GitHub CLI
  illustrata-check sync [--strict]          Workflow reference and AGENTS.md match the installed SDK
  illustrata-check drift <runtime dir>      SDK runtime matches another copy (calculators tooling)

boundaries, removal, release, screenshots and styles take --dir <tool dir> for a
repository with several tools (tools/<tool>/, shared/ at the root). The tool's
illustrata.config is used before the root one, and paths under \`checks\`
resolve from the tool directory. Without --dir the tool is the repository root.

release and screenshots build the plain name unless given --channel <name>
(<clientKey>--<channel>--<tool>; --channel dev also needs --branch <name>) or
--channel-from-ref (from GITHUB_REF: none for refs/heads/main, <channel> for
refs/heads/preview/<channel>, dev for any other branch).

The root illustrata.config may move the folders with \`layout\`: toolsDir
(default: the root, else tools/), sharedDir (default shared) and contractsDir
(default none; when set, tools and shared may import it). With \`layout\` set,
the styles check and the release build's module-graph check fail; without it
they only warn.`;

/** Accepts a release dir, an <embedType> dir, or a releases root holding one release. */
function findReleaseDir(dir) {
  if (existsSync(join(dir, 'release.json'))) return dir;
  const children = readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  if (children.length !== 1) throw new Error(`Expected exactly one release under ${dir}; found ${children.length}. Pass the release directory itself.`);
  return findReleaseDir(join(dir, children[0]));
}

/**
 * The tool a check runs on. Without --dir it is the repository root, exactly
 * as before. With --dir the config is looked up in the tool directory, then
 * the root, and `fromTool` turns a config path into one relative to the root.
 */
async function toolContext(root, dir) {
  const toolDir = resolve(root, dir ?? '.');
  if (dir !== undefined && !existsSync(join(toolDir, 'calculator.manifest.json'))) throw new Error(`No calculator.manifest.json in --dir ${dir}`);
  const loaded = await loadIllustrataConfig(toolDir, root);
  const layout = await loadRepoLayout(root, loaded);
  if (dir !== undefined || layout.configured) assertToolOutsideLayout(relative(root, toolDir) || '.', layout);
  const fromTool = (path, fallback) => {
    if (dir === undefined) return path;
    return relative(root, resolve(toolDir, path ?? fallback)).split(sep).join('/') || '.';
  };
  return { toolDir, checks: loaded.config.checks ?? {}, layout, fromTool };
}

/**
 * doctor: per product-backed tool, MISSING when its code declares request
 * contracts but its config does not set requestContracts (the build refuses
 * it), a warning for the reverse.
 */
async function requestContractChecks(root, layout) {
  let tools = [];
  try { tools = discoverTools(root, layout); } catch { return []; /* reported by doctorChecks */ }
  const results = [];
  for (const tool of tools) {
    let manifest;
    let config;
    try {
      manifest = JSON.parse(readFileSync(join(root, tool, 'calculator.manifest.json'), 'utf8'));
      config = (await loadIllustrataConfig(resolve(root, tool), root)).config;
    } catch { continue; /* reported by doctorChecks */ }
    const productBacked = manifest?.integration?.type === 'illustrata-products';
    const options = { files: toolSourceFiles(root, tool, layout), requestContracts: config.requestContracts === true, productBacked, root };
    const problem = requestContractError(options);
    if (problem) results.push({ status: 'missing', message: `${tool}: ${problem}` });
    const warnings = requestContractWarnings(options);
    for (const warning of warnings) results.push({ status: 'info', message: `Warning: ${tool}: ${warning}` });
    if (productBacked && !warnings.length && config.requestContracts === true) results.push({ status: 'ok', message: `${tool}: requestContracts is on and its code declares contracts` });
  }
  return results;
}

runCli(async (argv) => {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === 'help') { console.log(USAGE); return 0; }
  const root = process.cwd();

  if (command === 'boundaries') {
    const { flags } = parseArgs(rest, { strings: ['dir'] });
    const { toolDir, checks, layout } = await toolContext(root, flags.dir);
    if (checks.boundaries === false) { console.log('Boundaries check turned off in illustrata.config.'); return 0; }
    // `--dir .` is the root layout, so the same CI step serves both layouts.
    const multiTool = flags.dir !== undefined && toolDir !== root;
    const result = checkBoundaries({
      root: toolDir,
      srcDir: checks.boundaries?.srcDir,
      ...(multiTool || layout.contractsDir ? { repoRoot: multiTool ? root : toolDir } : {}),
      ...(multiTool ? { sharedDir: layout.sharedDir } : { sharedDir: null }),
      contractsDir: layout.contractsDir,
    });
    // Without layout, findings the earlier check would not have made only warn.
    const errors = layout.configured ? result.violations : result.violations.filter(line => !result.introduced.includes(line));
    const warnings = result.violations.filter(line => !errors.includes(line));
    if (warnings.length) console.error(`Warning: import boundary findings (an error once illustrata.config sets layout):\n\n  ${warnings.join('\n  ')}\n`);
    if (errors.length) {
      const contractsHint = layout.contractsDir ? ` Plain data and types the UI and the PDF products agree on live in ${layout.contractsDir}/: every zone may import it, and it imports only itself.` : '';
      const sharedHint = multiTool ? ` Code shared between tools lives in ${layout.sharedDir}/, which imports only ${layout.sharedDir}/${layout.contractsDir ? ` and ${layout.contractsDir}/` : ''}; a tool never imports another tool.` : '';
      console.error(`Import boundary violations:\n\n  ${errors.join('\n  ')}\n\nShared code moves up into src/template; products never import each other; only src/products/registry.ts lists products.${sharedHint}${contractsHint}`);
      return 1;
    }
    console.log(`Boundaries OK: ${result.files} files, ${result.imports} relative imports checked.`);
    return 0;
  }

  if (command === 'removal') {
    const { flags, positionals } = parseArgs(rest, { strings: ['dir'] });
    const { checks, fromTool } = await toolContext(root, flags.dir);
    checkRemoval({
      root,
      product: positionals[0],
      productsDir: fromTool(checks.removal?.productsDir, 'src/products'),
      registry: fromTool(checks.removal?.registry, 'src/products/registry.ts'),
      commands: removalCommandsFor(flags.dir, checks.removal),
      allowDirty: process.env.ILLUSTRATA_ALLOW_DIRTY === '1',
    });
    return 0;
  }

  if (command === 'release') {
    const { flags, positionals } = parseArgs(rest, { strings: ['products', 'dir', 'channel', 'branch'], booleans: ['channel-from-ref'] });
    const { toolDir, checks, layout, fromTool } = await toolContext(root, flags.dir);
    const productsFile = flags.products ?? (checks.smoke?.products && fromTool(checks.smoke.products));
    const products = productsFile ? JSON.parse(readFileSync(resolve(productsFile), 'utf8')) : [];
    if (positionals[0] && (flags.channel !== undefined || flags.branch !== undefined || flags.channelFromRef)) throw new Error('--channel, --branch and --channel-from-ref apply only when the command builds the release; a release directory already has its name');
    let directory = positionals[0] ? findReleaseDir(resolve(positionals[0])) : null;
    let temporary = null;
    if (!directory) {
      const { channel, ref } = resolveReleaseTarget({ channel: flags.channel, branch: flags.branch, fromRef: flags.channelFromRef });
      temporary = join(tmpdir(), `illustrata-smoke-${process.pid}`);
      const built = await buildRelease({ dir: flags.dir, outDir: temporary, versionStamp: true, verifySources: sourceVerifier({ repoRoot: root, toolDir, layout }), channel, ...(ref ? { ref } : {}) });
      directory = built.directory;
      console.log(`Release name: ${built.release.embedType} (${channel ? `channel ${channel}` : 'plain name, main'})`);
      const loaded = await loadIllustrataConfig(toolDir, root);
      for (const warning of requestContractWarnings({ files: built.sources, requestContracts: loaded.config.requestContracts === true, productBacked: built.release.calculator?.integration?.type === 'illustrata-products', root })) console.warn(`Warning: ${warning}`);
    }
    try {
      const result = await smokeTestRelease({ directory, products });
      for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
      console.log(`Release smoke test passed: ${result.embedType} mounted ${result.elements} elements with a ${result.styleBytes}-byte stylesheet.`);
    } finally {
      if (temporary) rmSync(temporary, { recursive: true, force: true });
    }
    return 0;
  }

  if (command === 'screenshots') {
    const { flags, positionals } = parseArgs(rest, { strings: ['products', 'out', 'widths', 'dir', 'channel', 'branch'], booleans: ['channel-from-ref'] });
    const { toolDir, checks, layout, fromTool } = await toolContext(root, flags.dir);
    const productsFile = flags.products ?? (checks.smoke?.products && fromTool(checks.smoke.products));
    const products = productsFile ? JSON.parse(readFileSync(resolve(productsFile), 'utf8')) : [];
    const widths = flags.widths
      ? flags.widths.split(',').map(value => Number(value.trim()))
      : DEFAULT_WIDTHS;
    if (!widths.length || widths.some(width => !Number.isInteger(width) || width < 280 || width > 2560)) throw new Error('--widths takes comma-separated pixel widths between 280 and 2560');
    if (positionals[0] && (flags.channel !== undefined || flags.branch !== undefined || flags.channelFromRef)) throw new Error('--channel, --branch and --channel-from-ref apply only when the command builds the release; a release directory already has its name');
    let directory = positionals[0] ? findReleaseDir(resolve(positionals[0])) : null;
    let temporary = null;
    if (!directory) {
      const { channel, ref } = resolveReleaseTarget({ channel: flags.channel, branch: flags.branch, fromRef: flags.channelFromRef });
      temporary = join(tmpdir(), `illustrata-screenshots-${process.pid}`);
      directory = (await buildRelease({ dir: flags.dir, outDir: temporary, versionStamp: true, verifySources: sourceVerifier({ repoRoot: root, toolDir, layout }), channel, ...(ref ? { ref } : {}) })).directory;
    }
    try {
      const result = await screenshotRelease({ directory, outDir: resolve(flags.out ?? 'screenshots'), products, widths });
      console.log(`Saved ${result.files.length} screenshot(s) of ${result.embedType}:\n  ${result.files.join('\n  ')}`);
    } finally {
      if (temporary) rmSync(temporary, { recursive: true, force: true });
    }
    return 0;
  }

  if (command === 'styles') {
    const { flags } = parseArgs(rest, { strings: ['dir'] });
    const { toolDir, layout } = await toolContext(root, flags.dir);
    const result = checkStyles({ root, tool: relative(root, toolDir) || '.', layout });
    if (result.skipped) { console.log('Styles: the tool is the repository root, so there is nothing outside it to scope.'); return 0; }
    if (result.problems.length) {
      const message = `Stylesheet scope problems:\n\n  ${result.problems.join('\n  ')}\n\nUse @import "tailwindcss" source(none); with @source lines for the tool's src/ and ${layout.sharedDir}/ (docs/CLIENT_REPO_SETUP.md section 3).`;
      if (layout.configured) { console.error(message); return 1; }
      console.error(`Warning: ${message}\nThis becomes an error once illustrata.config sets layout.`);
      return 0;
    }
    console.log(`Styles OK: ${result.files} stylesheet(s) limit Tailwind's sources.`);
    return 0;
  }

  if (command === 'tools') {
    const { flags } = parseArgs(rest, { booleans: ['json', 'products'], strings: ['tools'] });
    const tools = resolveTools(root, flags.tools, await loadRepoLayout(root));
    const list = flags.products ? removalMatrix(root, tools) : tools;
    if (flags.json) console.log(JSON.stringify(list));
    else for (const item of list) console.log(typeof item === 'string' ? item : `${item.tool} ${item.product}`);
    return 0;
  }

  if (command === 'template-guard') {
    const { flags } = parseArgs(rest, { booleans: ['template'], strings: ['tools'] });
    const isTemplate = flags.template ?? truthy(process.env.ILLUSTRATA_IS_TEMPLATE);
    const tools = resolveTools(root, flags.tools, await loadRepoLayout(root));
    const problems = templateGuard(root, tools, { isTemplate });
    if (problems.length) { console.error(`${problems.join('\n')}\nRun the setup script (see README.md), or mark the repository as a template if it is one.`); return 1; }
    console.log(isTemplate ? 'Template repository: the placeholder clientKey is allowed.' : `Template setup done: ${tools.length} tool(s) have their own clientKey.`);
    return 0;
  }

  if (command === 'doctor') {
    const { flags } = parseArgs(rest, { booleans: ['online', 'template'] });
    const isTemplate = flags.template ?? truthy(process.env.ILLUSTRATA_IS_TEMPLATE);
    // A config file that cannot be loaded is reported (and fails doctor); the
    // other checks still run with the default folders.
    let layout = resolveLayout({});
    let configProblem = null;
    try { layout = await loadRepoLayout(root); } catch (error) { configProblem = error instanceof Error ? error.message.split('\n')[0] : String(error); }
    const results = doctorChecks({ root, isTemplate, layout });
    results.push(...await requestContractChecks(root, layout));
    if (configProblem) results.unshift({ status: 'missing', message: `illustrata.config could not be loaded: ${configProblem}` });
    if (flags.online) {
      const run = (command, args, options = {}) => (command === 'npm' ? runNpm : execFileSync)(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, ...options });
      results.push(...onlineChecks({ root, run }));
    }
    const groups = groupResults(results);
    for (const [label, items] of [['OK', groups.ok], ['MISSING', groups.missing], ['INFO', groups.info]]) {
      if (!items.length) continue;
      console.log(`${label}`);
      for (const item of items) console.log(`  ${item.message}`);
    }
    if (!flags.online) console.log('\nRun with --online to also check the SDK version on npm and the GitHub repository settings.');
    if (groups.missing.length) { console.log(`\n${groups.missing.length} missing.`); return 1; }
    return 0;
  }

  // sync and drift do not use the config; loading it still reports a broken one.
  await loadIllustrataConfig(root, root);

  if (command === 'sync') {
    const { flags } = parseArgs(rest, { booleans: ['strict'] });
    const { problems, notes } = checkSync({ root, strict: flags.strict });
    for (const note of notes) console.log(`Note: ${note}`);
    if (problems.length) { console.error(problems.join('\n')); return 1; }
    console.log(`In sync with @illustrata/client-sdk ${SDK_VERSION}.`);
    return 0;
  }

  if (command === 'drift') {
    const { positionals } = parseArgs(rest);
    if (!positionals[0]) throw new Error('Name the runtime directory to compare, e.g. ../calculators/tooling/widget-runtime');
    const { files, differences, notes } = checkRuntimeDrift(positionals[0]);
    for (const note of notes) console.log(`Note: ${note}`);
    if (differences.length) { console.error(`Runtime drift (${differences.length}):\n  ${differences.join('\n  ')}`); return 1; }
    console.log(`No runtime drift: ${files} files match.`);
    return 0;
  }

  console.error(`Unknown command "${command}".\n\n${USAGE}`);
  return 1;
});
