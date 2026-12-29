// Builds one release: widget.js (+ optional server module), the canonical
// descriptor and release.json, under <outDir>/<embedType>/<releaseId>/.
//
// Derived from the calculators repository's scripts/build-widget.mjs
// (main 2026-11-04) with three changes:
// 1. The tool is a directory with calculator.manifest.json, not a
//    clients/<client>/calculators/<name> workspace.
// 2. The repository's own Vite plugins and CSS options (illustrata.config)
//    are applied, so Tailwind/PostCSS styles reach the bundle.
// 3. The calculator-specific query builder is a config hook, not a hard-coded
//    special case.
// Everything that must not vary is still enforced here: one self-contained
// IIFE, no environment files or variables, production mode.
import { ENGINE_PATH, engineDeclaration } from './engine-contracts.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { calculatorDescriptor, namespaceWarnings, publicationEnabled, readManifest, SERVER_MODULE_PATH, serverModuleEntry, serverModuleExportProblem } from './descriptor.mjs';
import { buildMetadataFromGithub, createRelease, devSourceFromGithub, verifyExistingRelease } from './release.mjs';
import { loadIllustrataConfig, loadRootConfig } from './config.mjs';
import { commitMessageFor, mergeCommitParts, mergedBranchFromTitle, sourceCommitFor } from './git.mjs';
import { SDK_ROOT, versionStamp } from './sdk.mjs';
import { applyChannel, assertDevRef, assertReleaseChannel, BRANCH_REF_PREFIX, BUILD_SOURCE_PATH, buildSourceBytes, DEV_CHANNEL, devRefProblem, KNOWN_RELEASE_CHANNELS, sourceNameProblem } from './channel.mjs';
import { requestContractError } from './checks/contracts.mjs';

const RUNTIME_ENTRY = resolve(SDK_ROOT, 'src/runtime/mount-calculator.tsx');
// Compiled in only for a tool whose config sets `requestContracts: true`.
const REQUEST_CONTRACTS_ENTRY = resolve(SDK_ROOT, 'src/runtime/request-contracts.ts');
const NO_ENV_PREFIX = '__ILLUSTRATA_NO_BUILD_ENV__';

/** Serves the generated entry. Its path has backslashes on Windows. Exported for tests. */
export function virtualEntry(code) {
  return {
    name: 'illustrata-widget-entry',
    resolveId(id) { if (id.replaceAll('\\', '/').endsWith('/__widget_entry__.js')) return '\0virtual:widget'; },
    load(id) { if (id === '\0virtual:widget') return code; },
  };
}

/**
 * Runs `work` with NODE_ENV=production. Vite and the React plugin derive
 * production mode from NODE_ENV when it is already set, so a shell or test
 * runner with NODE_ENV=development/test would otherwise compile development
 * JSX that production React cannot run. Vite sets the same value itself when
 * NODE_ENV is unset, so forcing it never changes release bytes.
 */
async function inProduction(work) {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    return await work();
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}

/**
 * Records every file the build read: each module in the Rollup graph and
 * every watched file (CSS @import targets, new URL assets, files Tailwind
 * scanned), except package.json and tsconfig files the resolver only read.
 * It only reads build state, so it cannot change the output.
 */
const POSTCSS_CONFIG_FILES = ['postcss.config.js', 'postcss.config.cjs', 'postcss.config.mjs', 'postcss.config.ts', 'postcss.config.cts', 'postcss.config.mts', '.postcssrc', '.postcssrc.json', '.postcssrc.yaml', '.postcssrc.yml', '.postcssrc.js', '.postcssrc.cjs', '.postcssrc.mjs', '.postcssrc.ts'];

const METADATA_FILE = /^(?:package\.json|[jt]sconfig(?:\.[\w-]+)?\.json)$/;

function sourceCollector(into) {
  return {
    name: 'illustrata-source-collector',
    generateBundle() {
      const modules = new Set();
      for (const id of this.getModuleIds()) {
        const path = id.split('?')[0];
        if (!id.startsWith('\0') && isAbsolute(path)) { modules.add(path); into.add(path); }
      }
      for (const id of this.getWatchFiles()) {
        const path = id.split('?')[0];
        // Resolver metadata (package.json, tsconfig) is read, not bundled,
        // unless it is also a module (imported as JSON).
        if (id.startsWith('\0') || !isAbsolute(path) || (!modules.has(path) && METADATA_FILE.test(basename(path)))) continue;
        into.add(path);
      }
    },
  };
}

function singleChunk(result, message) {
  const output = Array.isArray(result) ? result.flatMap(r => r.output) : result.output;
  if (output.length !== 1 || output[0].type !== 'chunk' || output[0].imports.length || output[0].dynamicImports.length) throw new Error(message);
  return { bytes: Buffer.from(output[0].code), exports: output[0].exports };
}

/**
 * @param {object} options
 * @param {string} [options.dir]        Tool directory (holds calculator.manifest.json). Default: cwd.
 * @param {string} [options.root]       Vite root and dependency root. Default: cwd.
 * @param {string} [options.outDir]     Output root. Default: <root>/dist/widget-releases.
 * @param {string} [options.sourceCommit]
 * @param {boolean} [options.versionStamp]  Prepend the SDK version comment. Default: true.
 * @param {boolean} [options.requirePublication] Fail unless publication.independent is true.
 * @param {boolean} [options.write]     Write the release to disk. Default: true.
 * @param {string|null} [options.channel] Release channel (`next`, `dev`): the
 *   release is named `<clientKey>--<channel>--<tool>`. Default: none, the
 *   manifest's plain name, exactly as before channels existed (lib/channel.mjs).
 * @param {string} [options.ref] For a `dev` build only, and required there: the
 *   branch ref (`refs/heads/<branch>`) it is built from. The release then
 *   carries assets/build-source.json, so each branch has its own release ID.
 * @param {boolean} [options.mergeSource] Plain builds only, off by default:
 *   when the source commit is a merge, record `mergedFrom` (its second parent,
 *   and the merged branch when the merge title names it) in release.json.
 *   Information only; the release ID does not change.
 * @param {(sources: string[], config: { configFiles: string[], configPaths: string[] }) => void} [options.verifySources]
 *   Called with every file the build read (sorted absolute paths) and every
 *   illustrata.config file it loaded with that config's imports, before
 *   anything is written; throw to refuse the release. The returned `sources`
 *   and `configFiles` hold the same lists.
 */
/**
 * A Dev build may not carry a file path containing `--dev--` or `--next--`
 * (the platform refuses them at registration for dev names). Plain and `next`
 * builds get no such refusal: every storage policy is anchored to the
 * release name, so a path cannot widen it. Returns the problem, or null.
 */
export function channelPathProblem(paths, channel) {
  if (channel !== DEV_CHANNEL) return null;
  const path = paths.find(candidate => KNOWN_RELEASE_CHANNELS.some(known => candidate.includes(`--${known}--`)));
  return path === undefined ? null : `Release file path ${path} contains a channel marker (--<channel>--); a Dev build may not carry one`;
}

/**
 * `mergedFrom` for a merge commit, or nothing; never fails the build. The
 * branch is recorded only when it is this repository's own: a pull request
 * from another owner (a fork) names a branch of another repository, so its
 * ref is left out (exact string comparison with GITHUB_REPOSITORY_OWNER;
 * left out too when that is unknown).
 */
function mergeSourceOf(directory, commit, env) {
  let parts;
  try {
    parts = mergeCommitParts(directory, commit);
  } catch (error) {
    return { warning: `Merge source not recorded: could not read commit ${commit} (${String(error.message ?? error).split('\n')[0]})` };
  }
  if (!parts) return {};
  const named = mergedBranchFromTitle(parts.title);
  const own = named !== null && (named.owner === null || named.owner === env.GITHUB_REPOSITORY_OWNER);
  const ref = own ? `${BRANCH_REF_PREFIX}${named.branch}` : null;
  return { mergedFrom: { commit: parts.secondParent, ...(ref !== null && devRefProblem(ref) === null ? { ref } : {}) } };
}

export async function buildRelease(options = {}) {
  const env = options.env ?? process.env;
  const root = resolve(options.root ?? process.cwd());
  const toolDir = resolve(root, options.dir ?? '.');
  const sourceManifest = readManifest(toolDir);
  const nameProblem = sourceNameProblem(sourceManifest);
  if (nameProblem) throw new Error(nameProblem);
  // Without a channel this is the manifest itself, so a plain build is
  // byte-for-byte what it was before channels existed.
  const channel = options.channel ?? null;
  const manifest = channel === null ? sourceManifest : applyChannel(sourceManifest, assertReleaseChannel(channel));
  const devRef = channel === DEV_CHANNEL ? options.ref : undefined;
  if (channel === DEV_CHANNEL) {
    if (options.ref === undefined) throw new Error('A Dev build needs the branch it is built from (ref: refs/heads/<branch>)');
    assertDevRef(devRef);
  } else if (options.ref !== undefined && options.ref !== null) {
    throw new Error('ref applies only to a Dev build (channel dev)');
  }
  if (options.mergeSource && channel !== null) throw new Error('mergeSource applies only to a plain build (from main)');
  if (options.requirePublication && !publicationEnabled(manifest)) {
    throw new Error(`${manifest.embedType}: publication.independent is not true in calculator.manifest.json`);
  }
  const warnings = namespaceWarnings(manifest);
  const loadedConfig = await loadIllustrataConfig(toolDir, root);
  const { path: configPath, config } = loadedConfig;
  // The root config, when a tool config was used instead, is read only for
  // layout and its imports; a repository whose root config never loaded here
  // before keeps building when it fails to load (the CLI reports that).
  let rootConfig = { path: null, config: {}, dependencies: [] };
  try { rootConfig = await loadRootConfig(root, loadedConfig); } catch { /* reported by the CLI */ }
  const layoutConfigured = rootConfig.config.layout !== undefined;
  // Every illustrata.config file the build loaded, with what it imported.
  const configFiles = [...new Set([configPath, ...loadedConfig.dependencies, rootConfig.path, ...rootConfig.dependencies].filter(Boolean))].sort();
  // With layout, Vite must not search the repository for a PostCSS config
  // file (a root postcss.config.* could read anything): the config's own
  // inline css.postcss, or an empty one. Without layout nothing changes.
  let css = config.css;
  if (layoutConfigured) {
    if (typeof config.css?.postcss === 'string') throw new Error(`${configPath}: with layout set, css.postcss must be an inline PostCSS config, not a path to search`);
    // Ignored with layout; say so rather than build without what it expects.
    const postcssFile = POSTCSS_CONFIG_FILES.find(name => existsSync(join(root, name)));
    let packagePostcss = false;
    try { packagePostcss = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).postcss !== undefined; } catch { /* no package.json */ }
    if (postcssFile || packagePostcss) {
      throw new Error(`${postcssFile ?? 'package.json "postcss"'}: with layout set, the build does not read a PostCSS config file (it could read any folder of the repository). Move its plugins into css.postcss in illustrata.config and delete it.`);
    }
    css = { ...(config.css ?? {}), postcss: config.css?.postcss ?? { plugins: [] } };
  }
  const sourceCommit = options.sourceCommit ?? sourceCommitFor(toolDir, env);

  const entryModule = join(toolDir, config.entry ?? 'src/index.ts');
  const query = config.buildQuery;
  const queryImport = query ? `import { ${query.export} } from ${JSON.stringify(join(toolDir, query.from))};` : '';
  const productBacked = manifest.integration.type === 'illustrata-products';
  if (config.requestContracts === true && !productBacked) {
    throw new Error(`${configPath}: requestContracts needs a tool with integration "illustrata-products"; ${manifest.embedType} is standalone`);
  }
  const support = config.engineContracts === undefined ? null : engineDeclaration(config.engineContracts, manifest.clientKey, channel);
  if (support && !config.requestContracts) throw new Error('engineContracts requires requestContracts: true');
  const supportImport = support ? `import { requireEngineSupport } from ${JSON.stringify(resolve(SDK_ROOT, 'src/runtime/engine-contracts.ts'))};` : '';
  const component = support ? `requireEngineSupport(Calculator, ${JSON.stringify(support.products)})` : 'Calculator';
  // Without requestContracts the entry is exactly what it was before the
  // option existed, so the release bytes are unchanged.
  const entry = config.requestContracts === true
    ? `import { Calculator, CALCULATOR_CSS } from ${JSON.stringify(entryModule)};
import { runCalculator } from ${JSON.stringify(RUNTIME_ENTRY)};
import { requestContractCalculator } from ${JSON.stringify(REQUEST_CONTRACTS_ENTRY)};
${supportImport}${queryImport}
const [ContractCalculator, contractQuery] = requestContractCalculator(${component}${query ? `, ${query.export}` : ''});
runCalculator(${JSON.stringify(manifest.embedType)}, ContractCalculator, CALCULATOR_CSS, true, contractQuery);`
    : `import { Calculator, CALCULATOR_CSS } from ${JSON.stringify(entryModule)};
import { runCalculator } from ${JSON.stringify(RUNTIME_ENTRY)};
${queryImport}
runCalculator(${JSON.stringify(manifest.embedType)}, Calculator, CALCULATOR_CSS, ${productBacked}${query ? `, ${query.export}` : ''});`;

  const { build } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const sourceSet = new Set();
  const result = await inProduction(() => build({
    configFile: false, envFile: false, envPrefix: NO_ENV_PREFIX, root, mode: 'production', logLevel: options.logLevel ?? 'warn',
    plugins: [react(), ...(config.plugins ?? []), virtualEntry(entry), sourceCollector(sourceSet)],
    ...(css ? { css } : {}),
    resolve: { dedupe: ['react', 'react-dom'] },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, sourcemap: false, target: 'es2020', minify: 'esbuild', lib: { entry: resolve(root, '__widget_entry__.js'), name: 'IllustrataCalculator', formats: ['iife'] }, rollupOptions: { output: { inlineDynamicImports: true } } },
  }));
  // CSS must be exported as a string and assets inlined. Never publish an incomplete graph.
  const { bytes: built } = singleChunk(result, 'Widget must be one self-contained JavaScript bundle');
  const bytes = options.versionStamp === false ? built : Buffer.concat([Buffer.from(versionStamp()), built]);

  // Optional server-side Calculator API module: one self-contained ES module with
  // no imports (not even node: built-ins), assets inlined like the widget's.
  const extraFiles = [];
  const apiEntry = serverModuleEntry(manifest);
  if (apiEntry) {
    const server = await inProduction(() => build({
      configFile: false, envFile: false, envPrefix: NO_ENV_PREFIX, root, mode: 'production', logLevel: options.logLevel ?? 'warn',
      plugins: [sourceCollector(sourceSet)],
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: { write: false, sourcemap: false, target: 'node22', minify: 'esbuild', lib: { entry: join(toolDir, apiEntry), formats: ['es'], fileName: 'api' }, rollupOptions: { output: { inlineDynamicImports: true } } },
    }));
    const serverModule = singleChunk(server, 'Calculator API module must be one self-contained ES module with no imports');
    const exportProblem = serverModuleExportProblem(manifest, serverModule.exports);
    if (exportProblem) throw new Error(`${manifest.embedType}: ${exportProblem} (${apiEntry})`);
    extraFiles.push({ path: SERVER_MODULE_PATH, bytes: serverModule.bytes, contentType: 'text/javascript' });
  }

  // A Dev build's branch identity: hashed into the inventory, so two branches
  // with identical files still get two release IDs, and one branch built
  // twice gets the same one.
  if (devRef !== undefined) extraFiles.push({ path: BUILD_SOURCE_PATH, bytes: buildSourceBytes(devRef), contentType: 'application/json' });
  if (support) extraFiles.push({ path: ENGINE_PATH, bytes: Buffer.from(JSON.stringify(support)), contentType: 'application/json' });
  const pathProblem = channelPathProblem(['widget.js', ...extraFiles.map(file => file.path)], channel);
  if (pathProblem) throw new Error(pathProblem);

  const sources = [...sourceSet].sort();
  // Code that declares request contracts needs the runtime that sends them;
  // without it every declared contract would be dropped (lib/checks/contracts.mjs).
  const contractProblem = requestContractError({ files: sources, requestContracts: config.requestContracts === true, productBacked, root });
  if (contractProblem) throw new Error(contractProblem);
  options.verifySources?.(sources, { configFiles, configPaths: [configPath, rootConfig.path].filter(Boolean) });

  const buildMetadata = buildMetadataFromGithub(env, commitMessageFor(toolDir, sourceCommit, env), undefined, { dev: channel === DEV_CHANNEL });
  const provenance = {};
  if (devRef !== undefined) {
    const source = devSourceFromGithub(env, devRef);
    if (source !== undefined) provenance.source = source;
  }
  if (options.mergeSource) {
    const merge = mergeSourceOf(toolDir, sourceCommit, env);
    if (merge.mergedFrom) provenance.mergedFrom = merge.mergedFrom;
    if (merge.warning) warnings.push(merge.warning);
  }
  let release = createRelease(manifest, sourceCommit, bytes, buildMetadata, extraFiles, provenance);
  const directory = resolve(root, options.outDir ?? 'dist/widget-releases', manifest.embedType, release.releaseId);
  if (options.write !== false) {
    mkdirSync(join(directory, 'assets'), { recursive: true });
    if (extraFiles.some(file => file.path === SERVER_MODULE_PATH)) mkdirSync(join(directory, 'assets/server'), { recursive: true });
    const descriptor = release.calculator ? [['assets/calculator.json', Buffer.from(JSON.stringify(release.calculator))]] : [];
    for (const [name, body] of [['widget.js', bytes], ...descriptor, ...extraFiles.map(file => [file.path, file.bytes]), ['release.json', Buffer.from(JSON.stringify(release, null, 2) + '\n')]]) {
      const path = join(directory, name);
      try { writeFileSync(path, body, { flag: 'wx' }); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (name === 'release.json') release = verifyExistingRelease(JSON.parse(readFileSync(path, 'utf8')), release, bytes, extraFiles);
        else if (!readFileSync(path).equals(body)) throw error;
      }
    }
  }
  return { directory, release, bytes, configPath, warnings, sources, configFiles, descriptor: calculatorDescriptor(manifest), channel, ref: devRef ?? null };
}
