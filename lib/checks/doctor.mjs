// `illustrata-check doctor`: a setup preflight for a client repository.
//
// Every check returns `{ status, message }` with status "ok", "missing" or
// "info". "missing" fails the command. The offline checks read only files;
// the online checks take an injectable command runner so tests need no
// network, and they never fail because a tool or the network is unavailable.
// Never put a variable or secret value in a message.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CONFIG_FILES, resolveLayout } from '../config.mjs';
import { MANIFEST_FILE, publicationEnabled, readManifest } from '../descriptor.mjs';
import { CLIENT_CI_WORKFLOW, PUBLISH_WORKFLOW, SDK_NAME, SDK_VERSION } from '../sdk.mjs';
import { checkSync } from './sync.mjs';
import { PREVIEW_RELEASE_CHANNELS } from '../channel.mjs';
import { checkStyles } from './styles.mjs';
import { discoverTools, normalizeToolDir, TEMPLATE_CLIENT_KEY, templateGuard } from './tools.mjs';

const ok = message => ({ status: 'ok', message });
const missing = message => ({ status: 'missing', message });
const info = message => ({ status: 'info', message });

export const STAGING_ENVIRONMENT = 'staging-candidates';
/** The environment a preview channel's publish job runs in (lib/channel.mjs). */
export const PREVIEW_ENVIRONMENT = 'staging-preview-screens';
export const PREVIEW_ROLE_VARIABLE = 'ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN';
/**
 * Deployment branches each environment may be limited to (selected branches).
 * staging-candidates: exactly `main`. staging-preview-screens: exactly the
 * known channels' branches (`preview/next`, recommended), or exactly
 * `preview/*`, which also lets a branch anyone with write access creates
 * (`preview/x`) deploy. Anything wider is refused.
 */
export const ENVIRONMENT_BRANCHES = {
  [STAGING_ENVIRONMENT]: { recommended: 'main', accepts: names => names.length === 1 && names[0] === 'main' },
  [PREVIEW_ENVIRONMENT]: {
    recommended: PREVIEW_RELEASE_CHANNELS.map(channel => `preview/${channel}`).join(', '),
    accepts: names => (names.length === 1 && names[0] === 'preview/*')
      || (names.length > 0 && new Set(names).size === names.length && names.every(name => PREVIEW_RELEASE_CHANNELS.some(channel => name === `preview/${channel}`))),
    note: names => names.includes('preview/*') ? `Environment ${PREVIEW_ENVIRONMENT} deploys from preview/*: any branch matching it can publish channel names from its own workflow, even when preview/next is protected. Recommended: list exactly ${PREVIEW_RELEASE_CHANNELS.map(channel => `preview/${channel}`).join(', ')}, and a ruleset restricting who may create preview/** branches.` : null,
  },
};
/** The environment a Dev build's publish job runs in, its branch patterns
 * (every branch, never a tag) and the Dev role variable. Until the Dev role
 * exists a Dev run builds without publishing, so a missing Dev set-up is a
 * note; a missing staging-dev fails once the role variable is set, and a
 * staging-dev with other deployment branches always fails. */
export const DEV_ENVIRONMENT = 'staging-dev';
export const DEV_ROLE_VARIABLE = 'ILLUSTRATA_DEV_PUBLISH_ROLE_ARN';
export const DEV_ENVIRONMENT_BRANCHES = {
  recommended: '* and **/* (branches, no tags)',
  accepts: names => names.length === 2 && [...names].sort().join(',') === '*,**/*',
};
export const STAGING_API_KEY = 'ILLUSTRATA_STAGING_API_KEY';
const CODEOWNERS_LOCATIONS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];

// ---------------------------------------------------------------------------
// gitignore-style patterns (CODEOWNERS uses the same syntax, without `!`).

function patternRegex(pattern) {
  let body = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') { body += '(?:.*/)?'; index += 2; } else { body += '.*'; index += 1; }
      } else body += '[^/]*';
    } else if (char === '?') body += '[^/]';
    else body += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return body;
}

/** Parses one pattern line into a matcher, or null for blanks and comments. */
export function parsePattern(line, { negation = false } = {}) {
  const trimmed = line.replace(/\s+$/, '');
  if (!trimmed || trimmed.startsWith('#')) return null;
  const [rawPattern, ...owners] = trimmed.split(/\s+/);
  let pattern = rawPattern;
  let negated = false;
  if (negation && pattern.startsWith('!')) { negated = true; pattern = pattern.slice(1); }
  const dirOnly = pattern.endsWith('/');
  if (dirOnly) pattern = pattern.replace(/\/+$/, '');
  const anchored = pattern.startsWith('/') || pattern.includes('/');
  pattern = pattern.replace(/^\/+/, '');
  if (!pattern) return null;
  const regex = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${patternRegex(pattern)}$`);
  return { pattern: rawPattern, owners, negated, dirOnly, regex };
}

/** True when `matcher` matches `path` or one of its parent directories. */
function matches(matcher, path, isDir) {
  const segments = path.split('/');
  for (let length = 1; length <= segments.length; length += 1) {
    const entityIsDir = length < segments.length || isDir;
    if (matcher.dirOnly && !entityIsDir) continue;
    if (matcher.regex.test(segments.slice(0, length).join('/'))) return true;
  }
  return false;
}

/** The last CODEOWNERS line matching `path` has at least one owner. */
export function codeownersCovers(text, path, { isDir = false } = {}) {
  let last = null;
  for (const line of text.split('\n')) {
    const matcher = parsePattern(line);
    if (matcher && matches(matcher, path, isDir)) last = matcher;
  }
  return Boolean(last && last.owners.length);
}

/** True when `.gitignore` text ignores `path` (last matching line wins, `!` re-includes). */
export function gitignoreIgnores(text, path, { isDir = false } = {}) {
  let ignored = false;
  for (const line of text.split('\n')) {
    const matcher = parsePattern(line, { negation: true });
    if (matcher && matches(matcher, path, isDir)) ignored = !matcher.negated;
  }
  return ignored;
}

// ---------------------------------------------------------------------------
// Workflows

function workflowFiles(root) {
  const dir = join(root, '.github/workflows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => /\.ya?ml$/.test(name)).sort().map(name => ({ name: `.github/workflows/${name}`, text: readFileSync(join(dir, name), 'utf8').replaceAll('\r\n', '\n') }));
}

const indentOf = line => line.length - line.trimStart().length;
const unquote = value => value.replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * Jobs in a workflow file that call `workflow` (a reusable workflow path
 * without its @ref). Returns `[{ job, toolDir }]`; `toolDir` is the job's
 * `tool-dir` input ("." when absent), or null when it is an expression.
 * A line-based reader, not a YAML parser: it expects the usual block layout.
 */
export function jobsCalling(text, workflow) {
  const lines = text.split('\n');
  const jobs = [];
  lines.forEach((line, index) => {
    const match = line.match(/^\s*(?:-\s*)?uses:\s*['"]?([^'"\s@]+)@/);
    if (!match || match[1] !== workflow) return;
    const usesIndent = indentOf(line);
    let start = index - 1;
    while (start >= 0 && (lines[start].trim() === '' || lines[start].trim().startsWith('#') || indentOf(lines[start]) >= usesIndent)) start -= 1;
    if (start < 0) return;
    const jobIndent = indentOf(lines[start]);
    const job = lines[start].trim().replace(/:$/, '');
    let end = start + 1;
    while (end < lines.length && (lines[end].trim() === '' || lines[end].trim().startsWith('#') || indentOf(lines[end]) > jobIndent)) end += 1;
    const block = lines.slice(start + 1, end);
    const toolLine = block.find(candidate => /^\s*tool-dir:/.test(candidate));
    const value = toolLine ? unquote(toolLine.replace(/^\s*tool-dir:/, '')) : '.';
    const previewRole = block.some(candidate => /^\s*preview-role-arn:\s*\S/.test(candidate));
    const devRole = block.some(candidate => /^\s*dev-role-arn:\s*\S/.test(candidate));
    // The job's own `if:` (a key at the same depth as `uses:`), or null.
    const ifLine = block.find(candidate => indentOf(candidate) === usesIndent && /^\s*if:/.test(candidate));
    const condition = ifLine ? unquote(ifLine.replace(/^\s*if:/, '')) : null;
    jobs.push({ job, toolDir: value.includes('${{') ? null : normalizeToolDir(value), previewRole, devRole, condition });
  });
  return jobs;
}

/** True when a workflow's push trigger lists the preview branches
 * (`preview/**`). A line reader like jobsCalling. */
export function triggersOnPreview(text) {
  return text.split('\n').some(line => /^\s*-\s*['"]?preview\/\*\*?['"]?\s*(?:#.*)?$/.test(line));
}

/** True when a workflow's push trigger runs on Dev branches (it lists
 * `'!main'`, as the Dev caller's `'**', '!main', ...` does). */
export function triggersOnDevBranches(text) {
  return text.split('\n').some(line => /^\s*-\s*['"]?!main['"]?\s*(?:#.*)?$/.test(line));
}

/** The condition every Dev caller job carries after its enable variable, so
 * a manual run on main or preview/** publishes nothing (CLIENT_REPO_SETUP.md
 * section 4). */
export const DEV_JOB_CONDITION = "github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')";
const hasDevCondition = condition => typeof condition === 'string' && condition.replace(/\s+/g, ' ').includes(DEV_JOB_CONDITION);

/** The release workflow files calling publish-release.yml, each marked as a
 * Dev caller (runs on Dev branches or passes dev-role-arn) or not. */
function releaseFiles(root) {
  return workflowFiles(root)
    .map(file => {
      const jobs = jobsCalling(file.text, PUBLISH_WORKFLOW);
      return { name: file.name, preview: triggersOnPreview(file.text), dev: triggersOnDevBranches(file.text) || jobs.some(job => job.devRole), jobs };
    })
    .filter(file => file.jobs.length);
}

/**
 * The repository's main and preview release workflows (not its Dev callers)
 * and whether they publish a preview channel: `{ files: [{ name, preview,
 * jobs }], configured }`, where `configured` is true when any of them runs on
 * preview branches or passes preview-role-arn.
 */
export function previewChannelSetup(root) {
  const files = releaseFiles(root).filter(file => !file.dev).map(({ name, preview, jobs }) => ({ name, preview, jobs }));
  return { files, configured: files.some(file => file.preview || file.jobs.some(job => job.previewRole)) };
}

/** True when a release workflow publishes Dev builds (passes dev-role-arn). */
export function devBuildsConfigured(root) {
  return releaseFiles(root).some(file => file.jobs.some(job => job.devRole));
}

/** Dev callers: each job passing dev-role-arn carries DEV_JOB_CONDITION; a
 * Dev-branch file's job without dev-role-arn is noted (it never publishes). */
function devChecks(root, tools) {
  const files = releaseFiles(root).filter(file => file.dev);
  if (!files.length) return [];
  const results = [];
  for (const file of files) {
    for (const job of file.jobs) {
      if (job.devRole && !hasDevCondition(job.condition)) {
        results.push(missing(`${file.name} (${job.job}) passes dev-role-arn but its job condition lacks the Dev guard, so a manual run on main or preview/** could publish with the Dev settings. Set: if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true' && ${DEV_JOB_CONDITION}`));
      } else if (job.devRole) {
        results.push(ok(`${file.name} (${job.job}) publishes Dev builds${job.toolDir ? ` of ${job.toolDir}` : ''}`));
      } else {
        results.push(info(`${file.name} (${job.job}) runs on Dev branches but passes no dev-role-arn, so its Dev builds are checked, never published`));
      }
    }
  }
  const devJobs = files.flatMap(file => file.jobs.filter(job => job.devRole));
  for (const tool of tools) {
    if (!devJobs.some(job => job.toolDir === tool || job.toolDir === null)) results.push(info(`No Dev build for ${tool}: no Dev caller job names its tool-dir (right for a tool with a server module or a grandfathered name, which cannot have Dev builds)`));
  }
  return results;
}

function previewChecks(root) {
  const { files, configured } = previewChannelSetup(root);
  if (!configured) return files.length ? [info(`No preview channel: the release workflows publish from main only (a preview/<channel> branch needs the preview/** trigger, preview-role-arn and the ${PREVIEW_ENVIRONMENT} environment; docs/CLIENT_REPO_SETUP.md "Channels")`)] : [];
  const results = [];
  for (const file of files) {
    const withoutRole = file.jobs.filter(job => !job.previewRole).map(job => job.job);
    if (file.preview && withoutRole.length) results.push(missing(`${file.name} runs on preview/** but ${withoutRole.join(', ')} ${withoutRole.length === 1 ? 'does' : 'do'} not pass preview-role-arn: \${{ vars.${PREVIEW_ROLE_VARIABLE} }}; a preview run fails without it`));
    else if (file.preview) results.push(ok(`${file.name} publishes preview channels (preview/**, preview-role-arn)`));
    else if (file.jobs.some(job => job.previewRole)) results.push(info(`${file.name} passes preview-role-arn but does not run on preview/**, so it publishes from main only`));
  }
  return results;
}

function workflowChecks(root, tools) {
  const results = [];
  const { problems, notes } = checkSync({ root });
  for (const problem of problems) results.push(missing(problem));
  for (const note of notes) if (!note.includes(PUBLISH_WORKFLOW)) results.push(info(note));
  if (!problems.length) results.push(ok(`illustrata-check sync: no problems (SDK ${SDK_VERSION})`));

  const files = workflowFiles(root);
  const ciCallers = files.filter(file => jobsCalling(file.text, CLIENT_CI_WORKFLOW).length);
  if (ciCallers.length) results.push(ok(`CI calls client-ci.yml (${ciCallers.map(file => file.name).join(', ')})`));
  else results.push(missing('No workflow calls client-ci.yml. Add .github/workflows/ci.yml calling the SDK CI (docs/CLIENT_REPO_SETUP.md).'));

  // The main and preview release jobs; Dev callers are checked by devChecks.
  const releaseJobs = releaseFiles(root).filter(file => !file.dev).flatMap(file => file.jobs.map(job => ({ ...job, file: file.name })));
  const dynamic = releaseJobs.filter(job => job.toolDir === null);
  for (const tool of tools) {
    const job = releaseJobs.find(candidate => candidate.toolDir === tool);
    if (job) results.push(ok(`Release job for ${tool}: ${job.file} (${job.job})`));
    else if (dynamic.length) results.push(info(`No release job names tool-dir ${tool}; ${dynamic.map(candidate => `${candidate.file} (${candidate.job})`).join(', ')} uses an expression, so it cannot be checked here`));
    else results.push(missing(`No release job calls publish-release.yml with tool-dir ${tool === '.' ? '. (or none)' : tool}.`));
  }
  results.push(...previewChecks(root));
  results.push(...devChecks(root, tools));
  return results;
}

// ---------------------------------------------------------------------------
// Manifests

function manifestChecks(root, tools, isTemplate) {
  const results = [];
  const guard = templateGuard(root, tools, { isTemplate });
  if (guard.length) results.push(...guard.map(missing));
  else if (isTemplate) results.push(info(`Template repository: clientKey "${TEMPLATE_CLIENT_KEY}" allowed`));
  else results.push(ok('Template setup done: no tool has the placeholder clientKey'));

  const clientKeys = new Set();
  for (const tool of tools) {
    const path = tool === '.' ? MANIFEST_FILE : `${tool}/${MANIFEST_FILE}`;
    let manifest;
    try {
      manifest = readManifest(join(root, tool));
    } catch (error) {
      results.push(missing(`${path} is invalid: ${error instanceof Error ? error.message : String(error)}`));
      continue;
    }
    clientKeys.add(manifest.clientKey);
    results.push(ok(`${path} is valid (${manifest.embedType})`));
    const expected = `${manifest.clientKey}--${manifest.calculatorKey}`;
    if (manifest.embedType === expected) results.push(ok(`${path}: embedType is <clientKey>--<calculatorKey>`));
    else results.push(missing(`${path}: embedType "${manifest.embedType}" should be "${expected}" (<clientKey>--<calculatorKey>)`));
    results.push(info(`${path}: publication.independent=${publicationEnabled(manifest)}${publicationEnabled(manifest) ? '' : ' (merges to main do not publish this tool)'}`));
  }
  if (clientKeys.size > 1) results.push(missing(`Tools use more than one clientKey (${[...clientKeys].sort().join(', ')}); a repository belongs to one client.`));
  return results;
}

// ---------------------------------------------------------------------------
// Repository files

function codeownersChecks(root, tools) {
  const location = CODEOWNERS_LOCATIONS.find(candidate => existsSync(join(root, candidate)));
  if (!location) return [missing('No .github/CODEOWNERS. Require review for the manifest, config, package.json and .github/.')];
  const text = readFileSync(join(root, location), 'utf8');
  const required = [];
  for (const tool of tools) {
    const prefix = tool === '.' ? '' : `${tool}/`;
    required.push({ path: `${prefix}${MANIFEST_FILE}` });
    for (const name of CONFIG_FILES) if (existsSync(join(root, tool, name))) required.push({ path: `${prefix}${name}` });
  }
  for (const name of CONFIG_FILES) if (existsSync(join(root, name))) required.push({ path: name });
  required.push({ path: '.github', isDir: true, label: '.github/' }, { path: 'package.json' });
  const seen = new Set();
  const results = [];
  for (const { path, isDir = false, label = path } of required) {
    if (seen.has(path)) continue;
    seen.add(path);
    if (codeownersCovers(text, path, { isDir })) results.push(ok(`${location} covers ${label}`));
    else results.push(missing(`${location} has no owner for ${label}`));
  }
  return results;
}

function gitignoreChecks(root) {
  const path = join(root, '.gitignore');
  if (!existsSync(path)) return [missing('No .gitignore. Ignore .env.local and dist/.')];
  const text = readFileSync(path, 'utf8');
  return [
    gitignoreIgnores(text, '.env.local') ? ok('.gitignore covers .env.local') : missing('.gitignore does not cover .env.local'),
    gitignoreIgnores(text, 'dist', { isDir: true }) ? ok('.gitignore covers dist/') : missing('.gitignore does not cover dist/'),
  ];
}

function envLocalCheck(root) {
  const path = join(root, '.env.local');
  const hint = 'needed only for live staging results in the local preview (the staging bridge); a preview without the bridge does not use it';
  if (!existsSync(path)) return info(`No .env.local with ${STAGING_API_KEY}: ${hint}`);
  const present = readFileSync(path, 'utf8').split('\n').some(line => new RegExp(`^\\s*(?:export\\s+)?${STAGING_API_KEY}\\s*=\\s*\\S`).test(line));
  return present ? info(`.env.local sets ${STAGING_API_KEY}`) : info(`.env.local does not set ${STAGING_API_KEY}: ${hint}`);
}

/**
 * Offline checks of the repository at `root`. `isTemplate` exempts the
 * template repository itself from the placeholder clientKey check. `layout`
 * is the root config's folder settings (`resolveLayout`). Every tool in a
 * subfolder gets the stylesheet scope check (`checkStyles`): missing when
 * `layout.configured`, otherwise INFO.
 */
export function doctorChecks({ root = process.cwd(), isTemplate = false, layout: given = {} } = {}) {
  const rootDir = resolve(root);
  const layout = { ...resolveLayout({}), ...given };
  const results = [];
  let tools = [];
  try {
    tools = discoverTools(rootDir, layout);
    results.push(ok(`Tools: ${tools.join(', ')}`));
  } catch (error) {
    results.push(missing(error instanceof Error ? error.message : String(error)));
  }
  // Stylesheet scope for every tool in a subfolder: an error once the root
  // config sets `layout`, a warning (INFO) for repositories without it.
  const styleProblems = tools.filter(tool => tool !== '.').flatMap(tool => checkStyles({ root: rootDir, tool, layout }).problems);
  for (const problem of [...new Set(styleProblems)]) {
    results.push(layout.configured ? missing(problem) : info(`Warning (an error once illustrata.config sets layout): ${problem}`));
  }
  if (tools.some(tool => tool !== '.') && !styleProblems.length) results.push(ok('Stylesheets limit Tailwind\'s sources (illustrata-check styles)'));
  results.push(...manifestChecks(rootDir, tools, isTemplate));
  results.push(...workflowChecks(rootDir, tools));
  results.push(...codeownersChecks(rootDir, tools));
  results.push(...gitignoreChecks(rootDir));
  results.push(envLocalCheck(rootDir));
  return results;
}

// ---------------------------------------------------------------------------
// Online

/** -1, 0 or 1. Prerelease suffixes are ignored. */
export function compareVersions(a, b) {
  const parts = value => String(value).trim().split('-')[0].split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index += 1) {
    if ((x[index] ?? 0) !== (y[index] ?? 0)) return (x[index] ?? 0) < (y[index] ?? 0) ? -1 : 1;
  }
  return 0;
}

const notInstalled = error => error && (error.code === 'ENOENT' || /ENOENT/.test(String(error.message)));

export const PUBLISH_VARIABLES = [
  { name: 'ILLUSTRATA_PUBLISH_ENABLED', absent: info, hint: 'publishing stays off until it is "true"' },
  { name: 'ILLUSTRATA_PUBLISH_ROLE_ARN', absent: missing, hint: 'each repository has its own publish role' },
  { name: 'ILLUSTRATA_AWS_REGION', absent: info, hint: 'shared by every client repository' },
  { name: 'ILLUSTRATA_RELEASE_BUCKET', absent: info, hint: 'shared by every client repository' },
];

/**
 * Checks that need npm or the GitHub CLI. `run(command, args)` returns stdout
 * or throws (with code ENOENT when the command is not installed).
 */
export function onlineChecks({ root = process.cwd(), run, sdkVersion = SDK_VERSION } = {}) {
  const results = [];
  try {
    const latest = run('npm', ['view', SDK_NAME, 'version'], { cwd: root }).trim();
    if (!/^\d+\.\d+\.\d+/.test(latest)) results.push(info(`npm did not return a version for ${SDK_NAME}; skipped the version check`));
    else if (compareVersions(sdkVersion, latest) < 0) results.push(info(`${SDK_NAME} ${sdkVersion} is installed; ${latest} is the latest. Run: npx illustrata-sdk upgrade ${latest}`));
    else results.push(ok(`${SDK_NAME} ${sdkVersion} is the latest`));
  } catch (error) {
    results.push(info(notInstalled(error) ? 'npm is not available; skipped the SDK version check' : `Could not reach npm; skipped the SDK version check`));
  }

  try {
    run('gh', ['auth', 'status'], { cwd: root });
  } catch (error) {
    results.push(info(notInstalled(error) ? 'The GitHub CLI (gh) is not installed; skipped the repository settings checks' : 'The GitHub CLI is not signed in (gh auth login); skipped the repository settings checks'));
    return results;
  }
  let repo;
  let branch;
  try {
    const view = JSON.parse(run('gh', ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef'], { cwd: root }));
    repo = view.nameWithOwner;
    branch = view.defaultBranchRef?.name;
    if (!repo || !branch) throw new Error('incomplete');
  } catch {
    results.push(info('gh could not identify this repository on GitHub; skipped the repository settings checks'));
    return results;
  }

  try {
    // Only names are requested, so no value is ever read.
    const names = new Set(JSON.parse(run('gh', ['variable', 'list', '--json', 'name'], { cwd: root })).map(variable => variable.name));
    for (const variable of PUBLISH_VARIABLES) {
      if (names.has(variable.name)) results.push(ok(`Repository variable ${variable.name} is set`));
      else results.push(variable.absent(`Repository variable ${variable.name} is not set at repository level (${variable.hint}; it may be an organization variable)`));
    }
  } catch {
    results.push(info('Could not list repository variables (needs admin or write access); skipped'));
  }

  const preview = previewChannelSetup(root).configured;
  const dev = devBuildsConfigured(root);
  // Whether the Dev role variable is set (null: unknown). Once it is, Dev
  // runs publish, and a missing staging-dev is a failure.
  let devRoleSet = null;
  if (dev) {
    try {
      const names = new Set(JSON.parse(run('gh', ['variable', 'list', '--json', 'name'], { cwd: root })).map(variable => variable.name));
      devRoleSet = names.has(DEV_ROLE_VARIABLE);
      if (devRoleSet) results.push(ok(`Repository variable ${DEV_ROLE_VARIABLE} is set`));
      else results.push(info(`Repository variable ${DEV_ROLE_VARIABLE} is not set at repository level, so branch pushes build but publish no Dev build (the runs say so). Set it to the Dev role (illustrata-dev-screens-publisher-<name>-dev) once it exists; it may be an organization variable`));
    } catch {
      results.push(info(`Could not list repository variables; skipped the ${DEV_ROLE_VARIABLE} check`));
    }
  }
  if (preview) {
    try {
      const names = new Set(JSON.parse(run('gh', ['variable', 'list', '--json', 'name'], { cwd: root })).map(variable => variable.name));
      if (names.has(PREVIEW_ROLE_VARIABLE)) results.push(ok(`Repository variable ${PREVIEW_ROLE_VARIABLE} is set`));
      else results.push(missing(`Repository variable ${PREVIEW_ROLE_VARIABLE} is not set at repository level (the preview channel's own publish role, illustrata-dev-screens-publisher-<name>-preview; it may be an organization variable)`));
    } catch {
      results.push(info(`Could not list repository variables; skipped the ${PREVIEW_ROLE_VARIABLE} check`));
    }
  }

  try {
    const environments = JSON.parse(run('gh', ['api', `repos/${repo}/environments`], { cwd: root })).environments ?? [];
    if (environments.some(environment => environment.name === STAGING_ENVIRONMENT)) results.push(ok(`Environment ${STAGING_ENVIRONMENT} exists`));
    else results.push(missing(`Environment ${STAGING_ENVIRONMENT} does not exist; the publish job runs in it`));
    if (preview) {
      // With a preview channel the environments' branch rules are what keep a
      // preview branch from the main role and main from the preview role.
      for (const name of [STAGING_ENVIRONMENT, PREVIEW_ENVIRONMENT]) {
        const environment = environments.find(candidate => candidate.name === name);
        if (!environment) {
          if (name === PREVIEW_ENVIRONMENT) results.push(missing(`Environment ${PREVIEW_ENVIRONMENT} does not exist; a preview channel's publish job runs in it (deployment branches: ${ENVIRONMENT_BRANCHES[name].recommended} only)`));
          continue;
        }
        results.push(...environmentBranchCheck({ run, root, repo, environment, rule: ENVIRONMENT_BRANCHES[name] }));
      }
    }
    if (dev) {
      const environment = environments.find(candidate => candidate.name === DEV_ENVIRONMENT);
      if (!environment && devRoleSet) results.push(missing(`Environment ${DEV_ENVIRONMENT} does not exist, but ${DEV_ROLE_VARIABLE} is set, so Dev publish jobs fail; create it with deployment branches ${DEV_ENVIRONMENT_BRANCHES.recommended} (docs/CLIENT_REPO_SETUP.md section 6)`));
      else if (!environment) results.push(info(`Environment ${DEV_ENVIRONMENT} does not exist, so Dev builds cannot publish yet; create it with deployment branches ${DEV_ENVIRONMENT_BRANCHES.recommended} before setting ${DEV_ROLE_VARIABLE} (docs/CLIENT_REPO_SETUP.md section 6)`));
      else results.push(...environmentBranchCheck({ run, root, repo, environment, rule: DEV_ENVIRONMENT_BRANCHES }));
    }
  } catch {
    results.push(info('Could not list environments; skipped'));
  }

  try {
    const rules = JSON.parse(run('gh', ['api', `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`], { cwd: root }));
    if (Array.isArray(rules) && rules.length) results.push(ok(`An active ruleset applies to ${branch}`));
    else results.push(missing(`No active ruleset applies to the default branch ${branch}`));
  } catch {
    results.push(info('Could not read the default branch rules; skipped'));
  }
  return results;
}

/** The environment's deployment branches are what `rule` accepts (selected branches). */
function environmentBranchCheck({ run, root, repo, environment, rule }) {
  const name = environment.name;
  const policy = environment.deployment_branch_policy;
  const fix = `limit it to the deployment branches ${rule.recommended} (Settings > Environments > ${name} > Deployment branches > Selected branches)`;
  if (!policy) return [missing(`Environment ${name} lets any branch deploy; ${fix}`)];
  if (policy.protected_branches) return [missing(`Environment ${name} lets every protected branch deploy, which includes the other channel's branches; ${fix}`)];
  if (!policy.custom_branch_policies) return [missing(`Environment ${name} has no deployment branch rule; ${fix}`)];
  try {
    const listed = JSON.parse(run('gh', ['api', `repos/${repo}/environments/${encodeURIComponent(name)}/deployment-branch-policies`], { cwd: root })).branch_policies ?? [];
    const names = listed.map(item => `${item.type === 'tag' ? 'tag ' : ''}${item.name}`);
    if (!rule.accepts(names)) return [missing(`Environment ${name} deploys from ${names.length ? names.join(', ') : 'no branch'}; ${fix}`)];
    const note = rule.note?.(names);
    return [ok(`Environment ${name} deploys from ${names.join(', ')} only`), ...(note ? [info(note)] : [])];
  } catch {
    return [info(`Could not read the deployment branches of ${name}; skipped`)];
  }
}

/** Results grouped in print order. */
export function groupResults(results) {
  return {
    ok: results.filter(result => result.status === 'ok'),
    missing: results.filter(result => result.status === 'missing'),
    info: results.filter(result => result.status === 'info'),
  };
}
