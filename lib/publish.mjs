import { ENGINE_PATH } from './engine-contracts.mjs';
import { publicationWriter } from './publication.mjs';
// Publishes one built release to the staging release bucket.
//
// Ported from the calculators repository (scripts/publish-widget-candidate.mjs,
// main 2026-11-04). Every write is conditional (if-none-match), release.json
// goes last as the completion marker, and an existing release is accepted only
// when its bytes and identity match. The AWS role decides which release paths
// this repository may write; nothing here widens that.
//
// Channels (lib/channel.mjs): the channel is derived from the run's ref
// (GITHUB_REF), never from an input. refs/heads/main publishes only plain
// names; refs/heads/preview/<channel> only <clientKey>--<channel>--<tool>;
// any other branch only <clientKey>--dev--<tool> built from that same branch
// (its assets/build-source.json); neither a server module. Tags and pull
// request refs are refused before any upload. This is a guard against a
// mistake; the boundary is the GitHub environment's branch rule and the AWS
// role it unlocks.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createRelease, existingProvenance, verifyExistingRelease } from './release.mjs';
import { SERVER_MODULE_PATH } from './descriptor.mjs';
import { assertPublishableFromRef, BUILD_SOURCE_PATH, buildSourceRef, DEV_CHANNEL, displayBranch } from './channel.mjs';

const listing = (dir, prefix = '') => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? listing(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]);

/** Loads and fully re-verifies the single release under `releasesRoot`. */
export function loadVerifiedRelease(releasesRoot, expectedCommit) {
  const root = resolve(releasesRoot);
  const directories = readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory());
  if (directories.length !== 1) throw new Error('Exactly one calculator artifact required');
  const embedType = directories[0].name;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(embedType)) throw new Error('Invalid embed type');
  const releases = readdirSync(join(root, embedType));
  if (releases.length !== 1 || !/^[a-f0-9]{64}$/.test(releases[0])) throw new Error('Exactly one immutable release required');
  const releaseId = releases[0];
  const directory = join(root, embedType, releaseId);
  const release = JSON.parse(readFileSync(join(directory, 'release.json'), 'utf8'));
  const bytes = readFileSync(join(directory, 'widget.js'));
  const hasCalculator = release.calculator !== undefined;
  const hasServerModule = Array.isArray(release.files) && release.files.some(file => file.path === SERVER_MODULE_PATH);
  const hasBuildSource = Array.isArray(release.files) && release.files.some(file => file.path === BUILD_SOURCE_PATH);
  const hasEngine = release.files?.some(file => file.path === ENGINE_PATH);
  const expectedListing = ['release.json', 'widget.js', ...(hasEngine ? [ENGINE_PATH] : []), ...(hasCalculator ? ['assets/calculator.json'] : []), ...(hasServerModule ? [SERVER_MODULE_PATH] : []), ...(hasBuildSource ? [BUILD_SOURCE_PATH] : [])].sort();
  if (listing(directory).sort().join(',') !== expectedListing.join(',')) throw new Error('Unexpected artifact contents');
  if (hasCalculator && !readFileSync(join(directory, 'assets/calculator.json')).equals(Buffer.from(JSON.stringify(release.calculator)))) throw new Error('Calculator descriptor bytes mismatch');
  const extraFiles = [
    ...(hasServerModule ? [{ path: SERVER_MODULE_PATH, bytes: readFileSync(join(directory, SERVER_MODULE_PATH)), contentType: 'text/javascript' }] : []),
    ...(hasBuildSource ? [{ path: BUILD_SOURCE_PATH, bytes: readFileSync(join(directory, BUILD_SOURCE_PATH)), contentType: 'application/json' }] : []),
    ...(hasEngine ? [{ path: ENGINE_PATH, bytes: readFileSync(join(directory, ENGINE_PATH)), contentType: 'application/json' }] : []),
  ];
  // createRelease re-checks the branch identity file (Dev names only, exactly
  // one) and a Dev build's source against it.
  const expected = createRelease(release, release.sourceCommit, bytes, release.build, extraFiles, existingProvenance(release));
  if (release.releaseId !== releaseId || release.embedType !== embedType || expected.releaseId !== releaseId || expected.integrity !== release.integrity || JSON.stringify(expected.files) !== JSON.stringify(release.files) || JSON.stringify(expected.calculator) !== JSON.stringify(release.calculator)) throw new Error('Artifact digest verification failed');
  if (expectedCommit !== undefined && release.sourceCommit !== expectedCommit) throw new Error('Artifact source does not match workflow');
  const buildSourceFile = extraFiles.find(file => file.path === BUILD_SOURCE_PATH);
  return { embedType, releaseId, directory, release, bytes, extraFiles, devRef: buildSourceFile ? buildSourceRef(buildSourceFile.bytes) : null };
}

// Markdown for the run summary: every ASCII punctuation character escaped.
const markdownText = text => String(text).replace(/[\\`*_{}[\]()#+\-.!|<>~&"'=:;,/?@$%^]/g, char => `\\${char}`);

function summary(env, line) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

function awsCli(args, options) {
  return execFileSync('aws', args, options);
}

/**
 * @param {object} options
 * @param {string} [options.releasesRoot] Default: dist/widget-releases.
 * @param {string} options.bucket
 * @param {string} options.expectedCommit  Usually GITHUB_SHA.
 * @param {string} options.ref  The run's git ref, GITHUB_REF: refs/heads/main or
 *   refs/heads/preview/<channel>. It decides which release names may be published.
 * @param {(args: string[], options: object) => any} [options.aws] Injectable for tests.
 * @param {Record<string, string|undefined>} [options.env] For GITHUB_STEP_SUMMARY. Default: process.env.
 */
export function publishRelease(options) {
  const bucket = options.bucket;
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('Release bucket required');
  if (!options.expectedCommit) throw new Error('Expected source commit required (GITHUB_SHA)');
  const aws = options.aws ?? awsCli;
  const log = options.log ?? console.log;
  const env = options.env ?? process.env;
  const { embedType, releaseId, directory, release, bytes, extraFiles, devRef } = loadVerifiedRelease(options.releasesRoot ?? 'dist/widget-releases', options.expectedCommit);
  const channel = assertPublishableFromRef({ ref: options.ref, embedType, clientKey: release.clientKey, hasServerModule: extraFiles.some(file => file.path === SERVER_MODULE_PATH) });
  if (channel === DEV_CHANNEL) {
    // The build must come from this run's own branch.
    if (devRef !== options.ref) throw new Error(`${embedType}/${releaseId} was built for ${displayBranch(devRef)}, but this run is on ${displayBranch(options.ref)}; a Dev build publishes only from its own branch`);
    if (release.source !== undefined && release.source.ref !== options.ref) throw new Error(`${embedType}/${releaseId}: source.ref does not match this run's branch`);
  }
  log(`Release name: ${embedType} (${channel ? `channel ${channel}, from ${options.ref}` : 'plain name, from main'})`);
  const record = publicationWriter(env, 'screen', options.ref, options.expectedCommit, args => aws(args, { stdio: 'pipe' }));
  let existed = false;
  for (const [name, contentType] of [...release.files.map(file => [file.path, file.contentType]), ['release.json', 'application/json']]) {
    const key = `widget/releases/${embedType}/${releaseId}/${name}`;
    const local = join(directory, name);
    const checksum = createHash('sha256').update(readFileSync(local)).digest('base64');
    // Conditional writes make retry safe without overwriting an existing release.
    try {
      aws(['s3api', 'put-object', '--bucket', bucket, '--key', key, '--body', local, '--content-type', contentType, '--cache-control', 'public,max-age=31536000,immutable', '--checksum-sha256', checksum, '--if-none-match', '*'], { stdio: 'pipe' });
    } catch (error) {
      const details = String(error.stderr ?? '');
      if (!details.includes('PreconditionFailed')) throw error;
      if (name === 'release.json') existed = true;
    }
    const remote = JSON.parse(aws(['s3api', 'head-object', '--bucket', bucket, '--key', key, '--checksum-mode', 'ENABLED'], { encoding: 'utf8' }));
    if (name === 'release.json') {
      if (remote.ContentType !== contentType || !Number.isSafeInteger(remote.ContentLength) || remote.ContentLength < 1 || remote.ContentLength > 1_000_000) throw new Error('Invalid remote release metadata');
      const temporary = mkdtempSync(join(tmpdir(), 'illustrata-release-'));
      try {
        const path = join(temporary, 'release.json');
        aws(['s3api', 'get-object', '--bucket', bucket, '--key', key, '--range', 'bytes=0-999999', path], { stdio: 'pipe' });
        const original = readFileSync(path);
        if (original.length !== remote.ContentLength || createHash('sha256').update(original).digest('base64') !== remote.ChecksumSHA256) throw new Error('Remote metadata checksum mismatch');
        const canonical = verifyExistingRelease(JSON.parse(original.toString('utf8')), release, bytes, extraFiles);
        record?.(embedType, releaseId, existed);
        log(`Canonical release source commit: ${canonical.sourceCommit}`);
        if (options.ref === 'refs/heads/main') {
          const build = Number.isSafeInteger(canonical.build?.number) ? ` (build ${canonical.build.number})` : '';
          const line = `${existed ? 'Reused' : 'Published'} ${embedType} release ${releaseId}${build} on staging. Nothing was activated. Confirm this release ID in the portal.`;
          log(line);
          summary(env, markdownText(line));
          return { embedType, releaseId };
        }
        // The same branch pushed again with the same files: the release is
        // already there (a retry of this same run is not a repeat).
        if (channel === DEV_CHANNEL && existed && !(canonical.build && release.build && canonical.build.runId === release.build.runId)) {
          const number = Number.isSafeInteger(canonical.build?.number) ? canonical.build.number : null;
          // The branch's newest registered build is then not its latest push
          // (undoing work gives an earlier build's files): name that build.
          const repeat = branch => number === null
            ? `Already published: nothing new to publish. In the portal, switch to branch ${branch} and check the commit it shows.`
            : `Same as build ${number}: nothing new to publish. In the portal, switch to branch ${branch} and pick build ${number}.`;
          log(repeat(displayBranch(devRef)));
          summary(env, repeat(markdownText(displayBranch(devRef))));
          return { embedType, releaseId, repeat: true };
        }
      } finally { rmSync(temporary, { recursive: true, force: true }); }
      continue;
    }
    if (remote.ChecksumSHA256 !== checksum || remote.ContentLength !== readFileSync(local).length || remote.ContentType !== contentType) throw new Error(`Remote verification failed: ${key}`);
  }
  log(`Published ${embedType}/${releaseId} to staging. Nothing was activated; select it in the admin portal.`);
  if (channel === DEV_CHANNEL) {
    log(`In the staging portal, open the client's Dev tool, press "Switch to branch…" and pick ${displayBranch(devRef)}.`);
    summary(env, `In the staging portal, open the client's Dev tool, press "Switch to branch…" and pick ${markdownText(displayBranch(devRef))}.`);
  }
  return { embedType, releaseId };
}
