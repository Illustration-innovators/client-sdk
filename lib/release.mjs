// Release metadata: inventory, release ID, integrity and build provenance.
//
// Ported unchanged in behaviour from the calculators repository
// (scripts/widget-release.mjs, main 2026-11-04). The platform registrar and the
// production maintenance task validate `release.json` strictly; keep its shape
// and key order identical.
import { ENGINE_PATH, engineDeclaration } from './engine-contracts.mjs';
import { createHash } from 'node:crypto';
import { calculatorDescriptor, SERVER_MODULE_PATH } from './descriptor.mjs';
import { BUILD_SOURCE_PATH, buildSourceRef, DEV_CHANNEL, devRefProblem, releaseNameChannel, stripRefusedCharacters } from './channel.mjs';

/** Optional build outputs beyond widget.js and the descriptor: the server
 * Calculator API module, and a Dev build's branch identity file. */
function artifactExtras(extraFiles) {
  if (!Array.isArray(extraFiles)) throw new Error('Invalid artifact extras');
  return extraFiles.map(({ path, bytes, contentType }) => {
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('Invalid artifact extra');
    if (path === SERVER_MODULE_PATH && contentType === 'text/javascript') return { path, bytes, contentType };
    if (path === ENGINE_PATH && contentType === 'application/json') return { path, bytes, contentType };
    if (path === BUILD_SOURCE_PATH && contentType === 'application/json') {
      buildSourceRef(bytes);
      return { path, bytes, contentType };
    }
    throw new Error('Invalid artifact extra');
  });
}

const SOURCE_KEYS = ['channel', 'ref', 'repositoryId', 'runId', 'runAttempt'];

/**
 * A Dev build's `source` (the platform's `validateReleaseSource` in
 * release-names.ts): where it was built, in canonical key order. Its ref must
 * be the ref the branch identity file holds, and its runId the build's.
 */
export function validateDevSource(source, ref, build) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
    || Object.keys(source).sort().join(',') !== [...SOURCE_KEYS].sort().join(',')
    || source.channel !== DEV_CHANNEL || source.ref !== ref || devRefProblem(source.ref) !== null
    || !Number.isSafeInteger(source.repositoryId) || source.repositoryId < 1
    || typeof source.runId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(source.runId)
    || (build !== undefined && build.runId !== source.runId)
    || !Number.isSafeInteger(source.runAttempt) || source.runAttempt < 1 || source.runAttempt > 1000) {
    throw new Error('Invalid build source metadata');
  }
  return { channel: source.channel, ref: source.ref, repositoryId: source.repositoryId, runId: source.runId, runAttempt: source.runAttempt };
}

/** A Dev build's `source` from the GitHub Actions run, or undefined outside it. */
export function devSourceFromGithub(env, ref) {
  if (env.GITHUB_ACTIONS !== 'true') return undefined;
  if (!/^[1-9][0-9]{0,19}$/.test(env.GITHUB_REPOSITORY_ID ?? '') || !/^[1-9][0-9]{0,3}$/.test(env.GITHUB_RUN_ATTEMPT ?? '')) throw new Error('Invalid GitHub repository ID or run attempt');
  return validateDevSource({ channel: DEV_CHANNEL, ref, repositoryId: Number(env.GITHUB_REPOSITORY_ID), runId: env.GITHUB_RUN_ID, runAttempt: Number(env.GITHUB_RUN_ATTEMPT) }, ref);
}

/**
 * Optional, information only: on a plain build of a merge commit, the merged
 * branch's commit (the second parent) and, when the merge title names it, its
 * ref (the repository's own branches only). Not part of the inventory, so it never changes the release ID; the
 * platform ignores fields it does not know.
 */
export function validateMergedFrom(mergedFrom) {
  if (!mergedFrom || typeof mergedFrom !== 'object' || Array.isArray(mergedFrom)) throw new Error('Invalid merge source metadata');
  const keys = Object.keys(mergedFrom).sort().join(',');
  if ((keys !== 'commit' && keys !== 'commit,ref') || typeof mergedFrom.commit !== 'string' || !/^[a-f0-9]{40}$/.test(mergedFrom.commit)
    || (mergedFrom.ref !== undefined && (typeof mergedFrom.ref !== 'string' || devRefProblem(mergedFrom.ref) !== null))) {
    throw new Error('Invalid merge source metadata');
  }
  return { commit: mergedFrom.commit, ...(mergedFrom.ref === undefined ? {} : { ref: mergedFrom.ref }) };
}

export function describeFiles(entries) {
  return entries.map(({ path, bytes, contentType }) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(path) || path.split('/').some(part => part === '..' || part === '.' || !part) || path === 'release.json') throw new Error('Invalid artifact path');
    return { path, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, contentType };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function releaseIdFor(files) {
  if (new Set(files.map(file => file.path)).size !== files.length) throw new Error('Duplicate artifact path');
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

export function validateBuildMetadata(build) {
  if (build === undefined) return undefined;
  if (!build || typeof build !== 'object' || Array.isArray(build)
    || Object.keys(build).sort().join(',') !== 'builtAt,number,runId,summary'
    || !Number.isSafeInteger(build.number) || build.number <= 0
    || typeof build.runId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(build.runId)
    || typeof build.builtAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(build.builtAt)
    || !Number.isFinite(Date.parse(build.builtAt)) || new Date(build.builtAt).toISOString() !== build.builtAt
    || typeof build.summary !== 'string' || build.summary.length < 1 || build.summary.length > 200
    || build.summary.trim() !== build.summary || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(build.summary)) {
    throw new Error('Invalid build metadata');
  }
  return { number: build.number, runId: build.runId, builtAt: build.builtAt, summary: build.summary };
}

/**
 * Build metadata from the GitHub Actions run. `dev` (a Dev build) also strips
 * the characters the platform refuses in a Dev build's summary (control,
 * format, surrogate, line and paragraph separators), so an emoji or a
 * bidirectional mark in a commit title never fails the build; a plain or
 * preview channel build is exactly as before.
 */
export function buildMetadataFromGithub(env, commitMessage, now = new Date(), { dev = false } = {}) {
  if (env.GITHUB_ACTIONS !== 'true') return undefined;
  if (!/^\d+$/.test(env.GITHUB_RUN_NUMBER ?? '')) throw new Error('Invalid GitHub build number');
  const [subject = '', ...body] = commitMessage.split(/\r?\n/);
  const title = /^Merge pull request #[1-9][0-9]* from .+$/.test(subject.trim())
    ? body.find(line => line.trim()) ?? subject
    : subject;
  // GitHub merge bodies begin with the PR title. All titles remain display text.
  let summary = title.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 200).trimEnd();
  if (dev) {
    // Stripped before and after the cut: a cut can split a surrogate pair.
    summary = stripRefusedCharacters(stripRefusedCharacters(title.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ')).replace(/ {2,}/g, ' ').trim().slice(0, 200)).trimEnd();
    if (!summary) summary = 'No commit title';
  }
  return validateBuildMetadata({ number: Number(env.GITHUB_RUN_NUMBER), runId: env.GITHUB_RUN_ID, builtAt: now.toISOString(), summary });
}

/**
 * @param {object} [provenance] Optional metadata outside the inventory:
 *   `source` (Dev builds only: where the build ran) and `mergedFrom` (plain
 *   names only: the merged branch of a merge commit). Neither changes the
 *   release ID. A plain or preview channel release without them is exactly
 *   what earlier versions wrote.
 */
export function createRelease(manifest, sourceCommit, bytes, buildMetadata, extraFiles = [], provenance = {}) {
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error('Full source commit required');
  if (manifest.schemaVersion !== 1 || manifest.runtimeContractVersion !== 1) throw new Error('Unsupported calculator contract');
  const calculator = manifest.calculator !== undefined ? calculatorDescriptor(manifest.calculator) : manifest.integration !== undefined ? calculatorDescriptor(manifest) : undefined;
  if (calculator && ['embedType', 'clientKey', 'calculatorKey', 'deliveryModes'].some(key => JSON.stringify(calculator[key]) !== JSON.stringify(manifest[key]))) throw new Error('Calculator descriptor identity mismatch');
  const extras = artifactExtras(extraFiles);
  const channel = releaseNameChannel(manifest.embedType);
  const contracts = extras.filter(file => file.path === ENGINE_PATH);
  if (contracts.length) {
    const bytes = contracts[0].bytes;
    const expected = engineDeclaration(JSON.parse(bytes.toString('utf8')).products, manifest.clientKey, channel, true);
    if (contracts.length !== 1 || !Buffer.from(JSON.stringify(expected)).equals(bytes)) throw new Error('Invalid engine declaration');
  }
  const identity = extras.filter(file => file.path === BUILD_SOURCE_PATH);
  if (channel === DEV_CHANNEL ? identity.length !== 1 : identity.length !== 0) throw new Error(channel === DEV_CHANNEL ? `A Dev build carries exactly one ${BUILD_SOURCE_PATH}` : `Only a Dev build carries ${BUILD_SOURCE_PATH}`);
  const files = describeFiles([{ path: 'widget.js', bytes, contentType: 'application/javascript' }, ...(calculator ? [{ path: 'assets/calculator.json', bytes: Buffer.from(JSON.stringify(calculator)), contentType: 'application/json' }] : []), ...extras]);
  const build = validateBuildMetadata(buildMetadata);
  if (provenance.source !== undefined && channel !== DEV_CHANNEL) throw new Error('Only a Dev build records source metadata');
  if (provenance.mergedFrom !== undefined && channel !== null) throw new Error('Only a plain build records merge source metadata');
  const source = provenance.source === undefined ? undefined : validateDevSource(provenance.source, buildSourceRef(identity[0].bytes), build);
  const mergedFrom = provenance.mergedFrom === undefined ? undefined : validateMergedFrom(provenance.mergedFrom);
  return {
    schemaVersion: 1, runtimeContractVersion: 1,
    embedType: manifest.embedType, clientKey: manifest.clientKey, calculatorKey: manifest.calculatorKey,
    sourceCommit, entrypoint: 'widget.js', files, releaseId: releaseIdFor(files),
    integrity: 'sha384-' + createHash('sha384').update(bytes).digest('base64'),
    deliveryModes: manifest.deliveryModes,
    ...(calculator ? { calculator } : {}),
    ...(build === undefined ? {} : { build }),
    ...(source === undefined ? {} : { source }),
    ...(mergedFrom === undefined ? {} : { mergedFrom }),
  };
}

/** The optional metadata of an existing release.json that createRelease
 * re-checks: `source` on a Dev name, `mergedFrom` on a plain name. Anything
 * else stays ignored, as before. */
export function existingProvenance(existing) {
  const channel = releaseNameChannel(existing.embedType);
  return {
    ...(channel === DEV_CHANNEL && existing.source !== undefined ? { source: existing.source } : {}),
    ...(channel === null && existing.mergedFrom !== undefined ? { mergedFrom: existing.mergedFrom } : {}),
  };
}

/**
 * Accept identical bytes from a later commit while retaining first publication
 * provenance: `sourceCommit`, `build`, and on a Dev name `source` (the run),
 * and on a plain name `mergedFrom`, may differ; everything else must match.
 */
export function verifyExistingRelease(existing, candidate, bytes, extraFiles = []) {
  if (!existing || typeof existing !== 'object') throw new Error('Invalid existing release metadata');
  const verified = createRelease(existing, existing.sourceCommit, bytes, existing.build, extraFiles, existingProvenance(existing));
  validateBuildMetadata(candidate.build);
  for (const key of Object.keys(verified)) {
    if (JSON.stringify(existing[key]) !== JSON.stringify(verified[key])) throw new Error(`Invalid existing release metadata: ${key}`);
    if (!['sourceCommit', 'build', 'source', 'mergedFrom'].includes(key) && JSON.stringify(existing[key]) !== JSON.stringify(candidate[key])) throw new Error(`Conflicting existing release metadata: ${key}`);
  }
  return existing;
}
