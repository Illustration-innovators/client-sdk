// The Dev lane: any branch but main and preview/** builds and publishes
// <clientKey>--dev--<tool>, one release per branch (assets/build-source.json),
// and main and preview/next stay exactly what 0.7.0 built.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildRelease, channelPathProblem } from '../lib/build.mjs';
import { loadVerifiedRelease, publishRelease } from '../lib/publish.mjs';
import { smokeTestRelease } from '../lib/checks/smoke.mjs';
import { buildMetadataFromGithub, createRelease, validateDevSource, verifyExistingRelease } from '../lib/release.mjs';
import { mergeCommitParts, mergedBranchFromTitle } from '../lib/git.mjs';
import {
  applyChannel, assertPublishableFromRef, BUILD_SOURCE_PATH, buildSourceBytes, buildSourceRef, channelFromRef, devRefProblem, devRefRefusal,
  escapeRefusedCharacters, releaseTargetFromRef, resolveReleaseTarget, stripRefusedCharacters,
} from '../lib/channel.mjs';
import { COMMIT, FIXTURE, fakeS3, fixtureProducts, SDK, tempDir } from './support.mjs';

const MAIN = 'refs/heads/main';
const NEXT = 'refs/heads/preview/next';
const BUCKET = 'illustrata-test-bucket';
const LOCAL_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GITHUB_')));
const cli = (bin, cwd, args, env = {}) => spawnSync(process.execPath, [join(SDK, 'bin', bin), ...args], { cwd, encoding: 'utf8', env: { ...LOCAL_ENV, ILLUSTRATA_IS_TEMPLATE: '', ...env } });

// The shared branch table (contract): the same rows in the platform and the PDF toolkit.
const ACCEPTED = ['fix-rounding', 'feature/Äpfel', 'a', 'b'.repeat(200), 'mainline', 'previews'];
const REFUSED = [
  ['', 'a branch name is 1 to 200 characters'],
  ['main', 'main publishes Live builds'],
  ['preview/next', 'preview/ branches publish channel builds'],
  ['preview/x', 'preview/ branches publish channel builds'],
  ['b'.repeat(201), 'a branch name is 1 to 200 characters'],
  ['fix‮rounding', 'it contains a control, format'],
  ['fix⁦rounding', 'it contains a control, format'],
  ['fix​rounding', 'it contains a control, format'],
  ['fix‍rounding', 'it contains a control, format'],
  ['fix\u0007rounding', 'it contains a control, format'],
];
const REFUSED_REFS = ['refs/tags/v1', 'refs/pull/1/merge'];

describe('the Dev branch rule (shared table)', () => {
  it.each(ACCEPTED)('accepts %j', branch => {
    const ref = `refs/heads/${branch}`;
    expect(devRefProblem(ref)).toBeNull();
    expect(devRefRefusal(ref)).toBeNull();
    expect(channelFromRef(ref)).toBe('dev');
    expect(releaseTargetFromRef(ref)).toEqual({ channel: 'dev', ref });
  });

  it.each(REFUSED)('refuses %j', (branch, reason) => {
    const ref = `refs/heads/${branch}`;
    expect(devRefProblem(ref)).toContain(reason);
    const message = devRefRefusal(ref);
    expect(message).toBe(`Branch "${escapeRefusedCharacters(branch)}" cannot publish a Dev build: ${devRefProblem(ref)}. Rename the branch and push again.`);
    // Refused characters are written as \u{hex}, never raw.
    expect(message).not.toMatch(/[‮⁦​‍\u0007]/);
  });

  it.each(REFUSED_REFS)('refuses the ref %s', ref => {
    expect(devRefProblem(ref)).toBe('only a branch (refs/heads/<branch>) publishes a Dev build');
    expect(devRefRefusal(ref)).toBe(`Branch "${ref}" cannot publish a Dev build: only a branch (refs/heads/<branch>) publishes a Dev build. Rename the branch and push again.`);
    expect(() => channelFromRef(ref)).toThrow(/publish only from branches/);
  });

  it('a refused branch fails before anything is built: main and preview/** keep their own meaning, a bad name is refused', () => {
    expect(channelFromRef(MAIN)).toBeNull();
    expect(channelFromRef(NEXT)).toBe('next');
    expect(() => channelFromRef('refs/heads/preview/x')).toThrow(/Unknown release channel "x"/);
    expect(() => channelFromRef('refs/heads/fix‮rounding')).toThrow('Branch "fix\\u{202e}rounding" cannot publish a Dev build: it contains a control, format (bidirectional or zero-width), surrogate or line or paragraph separator character. Rename the branch and push again.');
    expect(() => channelFromRef(`refs/heads/${'b'.repeat(201)}`)).toThrow(/cannot publish a Dev build: a branch name is 1 to 200 characters/);
  });

  it('escapes and strips exactly the refused characters', () => {
    expect(escapeRefusedCharacters('a‮b c\u{e0001}d')).toBe('a\\u{202e}b\\u{2028}c\\u{e0001}d');
    expect(stripRefusedCharacters('Fix 🚀 the‍ page‮')).toBe('Fix 🚀 the page');
    // A lone surrogate is refused.
    expect(devRefProblem('refs/heads/a\ud800')).toMatch(/surrogate/);
  });
});

describe('the branch identity file', () => {
  it('is exactly {"version":1,"ref":"refs/heads/<branch>"} and a newline, UTF-8', () => {
    expect(buildSourceBytes('refs/heads/fix-rounding').toString('utf8')).toBe('{"version":1,"ref":"refs/heads/fix-rounding"}\n');
    expect(buildSourceBytes('refs/heads/feature/Äpfel').equals(Buffer.from('{"version":1,"ref":"refs/heads/feature/Äpfel"}\n', 'utf8'))).toBe(true);
    expect(buildSourceRef(buildSourceBytes('refs/heads/a'))).toBe('refs/heads/a');
  });

  it('refuses any other bytes, and a ref the rule refuses', () => {
    for (const text of ['{"ref":"refs/heads/a","version":1}\n', '{"version":1,"ref":"refs/heads/a"}', '{"version":2,"ref":"refs/heads/a"}\n', '{"version":1,"ref":"refs/heads/main"}\n', '{"version":1,"ref":"refs/heads/a","commit":"x"}\n', 'nope']) {
      expect(() => buildSourceRef(Buffer.from(text)), text).toThrow(/Invalid assets\/build-source.json/);
    }
    expect(() => buildSourceBytes('refs/heads/main')).toThrow(/cannot publish a Dev build/);
  });
});

describe('Dev build summary (commit title)', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_RUN_NUMBER: '9', GITHUB_RUN_ID: '777' };
  const now = new Date('2026-12-15T10:00:00.000Z');
  // [case, commit message, summary 0.7.0 wrote (pinned from origin/main
  // fdd2355), summary of a Dev build]
  const CASES = [
    ['emoji', 'Fix 👨‍👩‍👧 page 🚀', 'Fix 👨‍👩‍👧 page 🚀', 'Fix 👨👩👧 page 🚀'],
    ['bidi and zero-width', 'Fix\u202e the \u2066page\u2069 \u200bnow', 'Fix\u202e the \u2066page\u2069 \u200bnow', 'Fix the page now'],
    ['over-long, cut through a surrogate pair', `${'x'.repeat(199)}🚀🚀 tail`, `${'x'.repeat(199)}\ud83d`, 'x'.repeat(199)],
    ['pull request merge', 'Merge pull request #3 from acme/x\n\nNew \u2066ledger 🚀', 'New \u2066ledger 🚀', 'New ledger 🚀'],
    ['controls and separators', 'Tabs\tand\u0007bells\u2028line', 'Tabs and bells line', 'Tabs and bells line'],
  ];

  it.each(CASES)('%s: a plain or preview build keeps 0.7.0\'s summary; a Dev build strips refused characters', (_, message, v070, dev) => {
    expect(buildMetadataFromGithub(env, message, now).summary).toBe(v070);
    const devSummary = buildMetadataFromGithub(env, message, now, { dev: true }).summary;
    expect(devSummary).toBe(dev);
    expect(devSummary).toBe(stripRefusedCharacters(devSummary));
  });

  it('a title of refused characters only still builds', () => {
    expect(buildMetadataFromGithub(env, '\u200b\u202e', now, { dev: true }).summary).toBe('No commit title');
  });
});

describe('a Dev build of the fixture', () => {
  const ref = 'refs/heads/ledger-columns';
  const otherRef = 'refs/heads/cover-page';
  const github = (runId, runNumber, attempt = '1') => ({ GITHUB_ACTIONS: 'true', GITHUB_RUN_NUMBER: String(runNumber), GITHUB_RUN_ID: String(runId), GITHUB_RUN_ATTEMPT: attempt, GITHUB_REPOSITORY_ID: '4242' });
  // GitHub runs read the commit title with git; the fixture's own repository
  // has HEAD, so use it as the source commit.
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: SDK, encoding: 'utf8' }).trim();
  // The repeat push is a different commit with the same files. Made here, on no
  // branch, because CI checks out one commit only (no HEAD~1).
  const later = execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit-tree', 'HEAD^{tree}', '-m', 'Same files, later commit'], { cwd: SDK, encoding: 'utf8' }).trim();
  let first;
  let again;
  let other;
  let plain;
  const outs = {};

  beforeAll(async () => {
    outs.first = tempDir();
    outs.again = tempDir();
    outs.other = tempDir();
    first = await buildRelease({ root: FIXTURE, outDir: outs.first, sourceCommit: head, env: github(1001, 41), logLevel: 'silent', channel: 'dev', ref });
    // The same branch again, from a later run (another commit with the same files).
    again = await buildRelease({ root: FIXTURE, outDir: outs.again, sourceCommit: later, env: github(1002, 42, '2'), logLevel: 'silent', channel: 'dev', ref });
    other = await buildRelease({ root: FIXTURE, outDir: outs.other, sourceCommit: head, env: github(1003, 43), logLevel: 'silent', channel: 'dev', ref: otherRef });
    plain = await buildRelease({ root: FIXTURE, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' });
  });

  it('is named <clientKey>--dev--<tool> and carries assets/build-source.json and source', () => {
    const { release } = first;
    expect(release.embedType).toBe('fixture--dev--tailwind-client');
    expect(release.calculator.embedType).toBe('fixture--dev--tailwind-client');
    expect(first.bytes.toString('utf8')).toContain('"fixture--dev--tailwind-client"');
    expect(release.files.map(file => file.path)).toEqual(['assets/build-source.json', 'assets/calculator.json', 'widget.js']);
    expect(readFileSync(join(first.directory, BUILD_SOURCE_PATH), 'utf8')).toBe('{"version":1,"ref":"refs/heads/ledger-columns"}\n');
    expect(release.files.find(file => file.path === BUILD_SOURCE_PATH).contentType).toBe('application/json');
    expect(release.source).toEqual({ channel: 'dev', ref, repositoryId: 4242, runId: '1001', runAttempt: 1 });
    expect(Object.keys(release.source)).toEqual(['channel', 'ref', 'repositoryId', 'runId', 'runAttempt']);
    expect(release.build).toMatchObject({ number: 41, runId: '1001' });
    expect(Object.keys(release).slice(-2)).toEqual(['build', 'source']);
    expect(first.ref).toBe(ref);
  });

  it('two branches with identical files give two release IDs; the same branch twice gives the same one', () => {
    expect(other.release.releaseId).not.toBe(first.release.releaseId);
    expect(again.release.sourceCommit).toBe(later);
    expect(later).not.toBe(head);
    expect(again.release.releaseId).toBe(first.release.releaseId);
    expect(again.release.integrity).toBe(first.release.integrity);
    expect(other.bytes.equals(first.bytes)).toBe(true);
    // Neither is the plain build.
    expect(first.release.releaseId).not.toBe(plain.release.releaseId);
  });

  it('only the branch is in the identity file: no commit, time or build number', () => {
    const text = readFileSync(join(first.directory, BUILD_SOURCE_PATH), 'utf8');
    expect(Object.keys(JSON.parse(text))).toEqual(['version', 'ref']);
    expect(text).not.toContain(head);
    expect(text).not.toMatch(/1001|41|2026/);
  });

  it('mounts when the host serves the Dev name, as a next build does', async () => {
    const result = await smokeTestRelease({ directory: first.directory, products: fixtureProducts });
    expect(result.embedType).toBe('fixture--dev--tailwind-client');
    expect(result.warnings).toEqual([]);
  });

  it('passes the publisher\'s verification and publishes only from its own branch', () => {
    expect(loadVerifiedRelease(outs.first, head)).toMatchObject({ embedType: 'fixture--dev--tailwind-client', devRef: ref });
    for (const wrong of [MAIN, NEXT, otherRef, 'refs/tags/v1', 'refs/pull/1/merge', 'refs/heads/preview/dev', undefined]) {
      const s3 = fakeS3();
      expect(() => publishRelease({ releasesRoot: outs.first, bucket: BUCKET, expectedCommit: head, ref: wrong, aws: s3.aws, log: () => {}, env: {} }), String(wrong)).toThrow();
      expect(s3.calls, String(wrong)).toEqual([]);
    }
    // The other branch's build from this branch's run: refused, naming both.
    expect(() => publishRelease({ releasesRoot: outs.other, bucket: BUCKET, expectedCommit: head, ref, aws: fakeS3().aws, log: () => {}, env: {} })).toThrow('was built for cover-page, but this run is on ledger-columns');
  });

  it('reports the original Live build and release ID when a later push restores identical files', async () => {
    const s3 = fakeS3();
    const logs = [];
    const summary = join(tempDir(), 'summary.md');
    const publish = async (commit, number, versionStamp = true) => {
      const outDir = tempDir();
      await buildRelease({ root: FIXTURE, outDir, sourceCommit: commit, versionStamp, env: github(2000 + number, number), logLevel: 'silent' });
      return publishRelease({ releasesRoot: outDir, bucket: BUCKET, expectedCommit: commit, ref: 'refs/heads/main', aws: s3.aws,
        log: line => logs.push(line), env: { GITHUB_STEP_SUMMARY: summary } });
    };
    const a = await publish(head, 51);
    expect(await publish(head, 51)).toEqual(a);
    const b = await publish(head, 52, false);
    expect(b.releaseId).not.toBe(a.releaseId);
    const stored = new Map(s3.objects);
    expect(await publish(later, 53)).toEqual(a);
    expect(s3.objects).toEqual(stored);
    expect(logs.at(-1)).toContain(`Reused ${a.embedType} release ${a.releaseId} (build 51)`);
    const lines = readFileSync(summary, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[2]).toContain(b.releaseId);
    expect(lines[3]).toContain("Reused");
    expect(lines[0]).toContain('Published');
    expect(lines[1]).toContain('Reused');
    expect(lines[3]).toContain(a.releaseId);
    expect(lines[3]).not.toContain('build 53');
  });

  it('publishes a new build, then a repeat push of the same branch publishes nothing new and says which build it matches', () => {
    const s3 = fakeS3();
    const summaryFile = join(tempDir(), 'summary.md');
    writeFileSync(summaryFile, '');
    const logs = [];
    const result = publishRelease({ releasesRoot: outs.first, bucket: BUCKET, expectedCommit: head, ref, aws: s3.aws, log: line => logs.push(line), env: { GITHUB_STEP_SUMMARY: summaryFile } });
    expect(result).toEqual({ embedType: 'fixture--dev--tailwind-client', releaseId: first.release.releaseId });
    const prefix = `widget/releases/fixture--dev--tailwind-client/${first.release.releaseId}/`;
    expect([...s3.objects.keys()].sort()).toEqual([`${prefix}assets/build-source.json`, `${prefix}assets/calculator.json`, `${prefix}release.json`, `${prefix}widget.js`]);
    expect(s3.calls.filter(call => call.startsWith('put-object')).at(-1)).toBe(`put-object ${prefix}release.json`);
    expect(logs[0]).toBe('Release name: fixture--dev--tailwind-client (channel dev, from refs/heads/ledger-columns)');
    expect(logs.at(-1)).toBe('In the staging portal, open the client\'s Dev tool, press "Switch to branch…" and pick ledger-columns.');
    expect(readFileSync(summaryFile, 'utf8')).toBe('In the staging portal, open the client\'s Dev tool, press "Switch to branch…" and pick ledger\\-columns.\n');

    // The same branch pushed again: identical files, a later run and commit.
    const stored = new Map(s3.objects);
    const repeatLogs = [];
    writeFileSync(summaryFile, '');
    const repeat = publishRelease({ releasesRoot: outs.again, bucket: BUCKET, expectedCommit: later, ref, aws: s3.aws, log: line => repeatLogs.push(line), env: { GITHUB_STEP_SUMMARY: summaryFile } });
    expect(repeat).toEqual({ embedType: 'fixture--dev--tailwind-client', releaseId: first.release.releaseId, repeat: true });
    expect(repeatLogs.at(-1)).toBe('Same as build 41: nothing new to publish. In the portal, switch to branch ledger-columns and pick build 41.');
    expect(readFileSync(summaryFile, 'utf8')).toBe('Same as build 41: nothing new to publish. In the portal, switch to branch ledger\\-columns and pick build 41.\n');
    expect(JSON.parse(s3.objects.get(`${prefix}release.json`).body).sourceCommit).toBe(head);
    // Nothing was overwritten: the first run's release.json (its source and build) stays.
    for (const [key, object] of stored) expect(s3.objects.get(key).body.equals(object.body), key).toBe(true);
    expect(JSON.parse(s3.objects.get(`${prefix}release.json`).body).source.runId).toBe('1001');

    // A retry of the first run itself is not a repeat.
    const retryLogs = [];
    publishRelease({ releasesRoot: outs.first, bucket: BUCKET, expectedCommit: head, ref, aws: s3.aws, log: line => retryLogs.push(line), env: {} });
    expect(retryLogs.join('\n')).not.toMatch(/Same as|Already published/);
  });

  it('a repeat without a known build number says it is already published', () => {
    const s3 = fakeS3();
    const local = tempDir();
    const localBuild = (out) => buildRelease({ root: FIXTURE, outDir: out, sourceCommit: COMMIT, env: {}, logLevel: 'silent', channel: 'dev', ref });
    return localBuild(local).then(async () => {
      publishRelease({ releasesRoot: local, bucket: BUCKET, expectedCommit: COMMIT, ref, aws: s3.aws, log: () => {}, env: {} });
      const second = tempDir();
      await localBuild(second);
      const logs = [];
      publishRelease({ releasesRoot: second, bucket: BUCKET, expectedCommit: COMMIT, ref, aws: s3.aws, log: line => logs.push(line), env: {} });
      expect(logs.at(-1)).toBe('Already published: nothing new to publish. In the portal, switch to branch ledger-columns and check the commit it shows.');
    });
  });

  it('repeat comparison ignores source (and build, sourceCommit) for Dev names only; everything else must match', () => {
    const existing = first.release;
    const candidate = { ...again.release, sourceCommit: 'f'.repeat(40) };
    const extras = [{ path: BUILD_SOURCE_PATH, bytes: buildSourceBytes(ref), contentType: 'application/json' }];
    expect(verifyExistingRelease(existing, candidate, first.bytes, extras)).toBe(existing);
    expect(() => verifyExistingRelease(existing, { ...candidate, embedType: 'fixture--dev--other' }, first.bytes, extras)).toThrow(/Conflicting existing release metadata: embedType/);
    // A stored source that does not match its own identity file is refused.
    expect(() => verifyExistingRelease({ ...existing, source: { ...existing.source, ref: otherRef } }, candidate, first.bytes, extras)).toThrow(/Invalid build source metadata/);
    // The other branch's identity file is a different release.
    expect(() => verifyExistingRelease(existing, candidate, first.bytes, [{ ...extras[0], bytes: buildSourceBytes(otherRef) }])).toThrow(/Invalid (existing release|build source) metadata/);
    const { source: _source, ...withoutSource } = existing;
    expect(() => verifyExistingRelease(withoutSource, candidate, first.bytes, [{ ...extras[0], bytes: buildSourceBytes(otherRef) }])).toThrow(/Invalid existing release metadata: files/);
  });

  it('refuses a tampered or missing identity file before any upload', () => {
    const copy = tempDir();
    cpSync(outs.first, copy, { recursive: true });
    const directory = join(copy, 'fixture--dev--tailwind-client', first.release.releaseId);
    writeFileSync(join(directory, BUILD_SOURCE_PATH), buildSourceBytes(otherRef));
    expect(() => loadVerifiedRelease(copy)).toThrow(/digest verification|Invalid build source metadata/);
    rmSync(join(directory, BUILD_SOURCE_PATH));
    expect(() => loadVerifiedRelease(copy)).toThrow(/Unexpected artifact contents/);
  });

  afterAll(() => { for (const out of Object.values(outs)) rmSync(out, { recursive: true, force: true }); });
});

describe('identity file and source belong to Dev names only', () => {
  const manifest = {
    schemaVersion: 1, runtimeContractVersion: 1, embedType: 'acme--dev--tool', clientKey: 'acme', calculatorKey: 'tool',
    displayName: 'Acme', description: 'Tool.', integration: { type: 'standalone' }, deliveryModes: ['javascript'],
  };
  const bytes = Buffer.from('x');
  const identity = ref => [{ path: BUILD_SOURCE_PATH, bytes: buildSourceBytes(ref), contentType: 'application/json' }];
  const source = { channel: 'dev', ref: 'refs/heads/a', repositoryId: 1, runId: '5', runAttempt: 1 };

  it('a Dev name needs exactly one identity file; a plain or next name may not have one', () => {
    expect(() => createRelease(manifest, COMMIT, bytes)).toThrow(/A Dev build carries exactly one assets\/build-source.json/);
    expect(() => createRelease(manifest, COMMIT, bytes, undefined, [...identity('refs/heads/a'), ...identity('refs/heads/b')])).toThrow();
    for (const embedType of ['acme--tool', 'acme--next--tool']) {
      expect(() => createRelease({ ...manifest, embedType }, COMMIT, bytes, undefined, identity('refs/heads/a')), embedType).toThrow(/Only a Dev build carries/);
      expect(() => createRelease({ ...manifest, embedType }, COMMIT, bytes, undefined, [], { source }), embedType).toThrow(/Only a Dev build records source/);
    }
  });

  it('source is the platform\'s shape and agrees with the identity file and build', () => {
    expect(createRelease(manifest, COMMIT, bytes, undefined, identity('refs/heads/a'), { source }).source).toEqual(source);
    for (const bad of [{ ...source, ref: 'refs/heads/b' }, { ...source, channel: 'next' }, { ...source, extra: 1 }, { ...source, repositoryId: '1' }, { ...source, runAttempt: 0 }]) {
      expect(() => createRelease(manifest, COMMIT, bytes, undefined, identity('refs/heads/a'), { source: bad })).toThrow(/Invalid build source metadata/);
    }
    expect(() => validateDevSource(source, 'refs/heads/a', { runId: '6' })).toThrow(/Invalid build source metadata/);
  });

  it('a tool with a server module or a grandfathered name says to leave it out of the Dev caller', () => {
    expect(() => applyChannel({ ...manifest, embedType: 'acme--tool', api: { entry: 'src/api.ts' } }, 'dev')).toThrow(/Leave this tool out of the repository's Dev workflow \(ui-dev.yml\): it cannot have Dev builds/);
    expect(() => applyChannel({ ...manifest, embedType: 'tool-template' }, 'dev')).toThrow(/grandfathered name.*Leave this tool out of the repository's Dev workflow/);
    expect(() => applyChannel({ ...manifest, embedType: 'acme--tool', api: { entry: 'src/api.ts' } }, 'next')).not.toThrow(/Dev workflow/);
  });

  it('only a Dev build refuses a file path with a channel marker; plain and next builds accept it as 0.7.0 did', () => {
    for (const path of ['assets/a--dev--b.json', 'assets/x--next--y.js']) {
      expect(channelPathProblem(['widget.js', path], 'dev'), path).toMatch(/contains a channel marker .* a Dev build may not carry one/);
      expect(channelPathProblem(['widget.js', path], null), path).toBeNull();
      expect(channelPathProblem(['widget.js', path], 'next'), path).toBeNull();
    }
    expect(channelPathProblem(['widget.js', 'assets/build-source.json', 'assets/calculator.json'], 'dev')).toBeNull();
  });

  it('a build refuses a Dev build without its branch', async () => {
    await expect(buildRelease({ root: FIXTURE, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', channel: 'dev' })).rejects.toThrow(/needs the branch/);
    await expect(buildRelease({ root: FIXTURE, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', channel: 'next', ref: 'refs/heads/a' })).rejects.toThrow(/ref applies only to a Dev build/);
    await expect(buildRelease({ root: FIXTURE, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', channel: 'dev', ref: 'refs/heads/a‮' })).rejects.toThrow(/cannot publish a Dev build/);
  });

  it('publish guard: a branch publishes only Dev names, never a server module', () => {
    const guard = (embedType, hasServerModule = false) => assertPublishableFromRef({ ref: 'refs/heads/fix-x', embedType, clientKey: 'acme', hasServerModule });
    expect(guard('acme--dev--tool')).toBe('dev');
    expect(() => guard('acme--tool')).toThrow(/is a plain name/);
    expect(() => guard('acme--next--tool')).toThrow(/is a "next" channel name, but this run is on refs\/heads\/fix-x/);
    expect(() => guard('acme--dev--tool', true)).toThrow(/may not publish assets\/server/);
    expect(() => assertPublishableFromRef({ ref: MAIN, embedType: 'acme--dev--tool', clientKey: 'acme' })).toThrow(/Dev builds publish from any branch other than main and preview/);
    expect(() => assertPublishableFromRef({ ref: NEXT, embedType: 'acme--dev--tool', clientKey: 'acme' })).toThrow(/is a "dev" channel name, but this run is on refs\/heads\/preview\/next/);
  });
});

describe('commands', () => {
  it('--channel dev needs --branch; --channel-from-ref takes both from GITHUB_REF', () => {
    expect(resolveReleaseTarget({ channel: 'dev', branch: 'fix-x' })).toEqual({ channel: 'dev', ref: 'refs/heads/fix-x' });
    expect(resolveReleaseTarget({ fromRef: true, env: { GITHUB_REF: 'refs/heads/fix-x' } })).toEqual({ channel: 'dev', ref: 'refs/heads/fix-x' });
    expect(resolveReleaseTarget({ fromRef: true, env: { GITHUB_REF: MAIN } })).toEqual({ channel: null, ref: null });
    expect(resolveReleaseTarget({ channel: 'next' })).toEqual({ channel: 'next', ref: null });
    expect(() => resolveReleaseTarget({ channel: 'dev' })).toThrow(/--channel dev needs --branch/);
    expect(() => resolveReleaseTarget({ channel: 'next', branch: 'x' })).toThrow(/--branch applies only with --channel dev/);
    expect(() => resolveReleaseTarget({ branch: 'x' })).toThrow(/--branch applies only with --channel dev/);
    expect(() => resolveReleaseTarget({ fromRef: true, branch: 'x', env: { GITHUB_REF: MAIN } })).toThrow(/takes the branch from GITHUB_REF/);
    expect(() => resolveReleaseTarget({ channel: 'dev', branch: 'main' })).toThrow('Branch "main" cannot publish a Dev build: main publishes Live builds. Rename the branch and push again.');
  });

  it('validate and build name the Dev release; a refused branch fails CI with the escaped message', () => {
    const validate = cli('illustrata-release.mjs', FIXTURE, ['validate', '--channel-from-ref'], { GITHUB_REF: 'refs/heads/feature/Äpfel' });
    expect(validate.status, validate.stderr).toBe(0);
    expect(validate.stdout).toMatch(/^Valid: fixture--dev--tailwind-client \(channel dev of fixture--tailwind-client, branch feature\/Äpfel\)/);
    const out = tempDir();
    const build = cli('illustrata-release.mjs', FIXTURE, ['build', '--out', out, '--source-commit', COMMIT, '--channel', 'dev', '--branch', 'fix-x']);
    expect(build.status, build.stderr).toBe(0);
    expect(JSON.parse(build.stdout)).toMatchObject({ embedType: 'fixture--dev--tailwind-client', channel: 'dev', ref: 'refs/heads/fix-x' });
    rmSync(out, { recursive: true, force: true });
    const bidi = cli('illustrata-release.mjs', FIXTURE, ['validate', '--channel-from-ref'], { GITHUB_REF: 'refs/heads/fix‮rounding' });
    expect(bidi.status).toBe(1);
    expect(bidi.stderr.trim()).toBe('Branch "fix\\u{202e}rounding" cannot publish a Dev build: it contains a control, format (bidirectional or zero-width), surrogate or line or paragraph separator character. Rename the branch and push again.');
  });

  it('illustrata-check release builds and mounts a Dev build', () => {
    const result = cli('illustrata-check.mjs', FIXTURE, ['release', '--channel', 'dev', '--branch', 'fix-x']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Release name: fixture--dev--tailwind-client (channel dev)');
    expect(result.stdout).toMatch(/Release smoke test passed: fixture--dev--tailwind-client/);
  });
});

// Release IDs 0.7.0 builds from these fixtures without the version comment
// (origin/main fdd2355, recorded 2026-12-15 by building both versions side by
// side; docs/VERIFICATION.md). main and preview/next must not change.
const RELEASE_IDS_0_7_0 = [
  ['tailwind-client', '.', null, '72f3c53f356b9a5bff8ce6b359ade9ec02fce564a7a89c9097afd70b50d65433'],
  ['tailwind-client', '.', 'next', 'ea6752cb560f49f2b8faf3c48904a08153ef2ac0641606bb417c2440aceb6b59'],
  ['multi-tool-client', 'tools/alpha', null, '4bad32b18493e85894dcefc7bb61f77745b7fbf624ff77a169123ae4ebc60b30'],
  ['multi-tool-client', 'tools/alpha', 'next', '0abdc9df67d64e4754146af5a0e97f5089209d01c71f387fd85a2231c9a453bc'],
  ['multi-tool-client', 'tools/beta', null, '0e68dab50b9d0c96396244b88acf49b707881efa8260b37664031d27ceec2bae'],
  ['multi-tool-client', 'tools/beta', 'next', 'b20e769692feb282147cb6fecba5e303134391acf5039fe4deb025367fc95419'],
  ['combined-client', 'ui/illustration', null, 'a9ecaaaac623c6b0207cd86b7fe41cfb0e28a1154e3ba4e75dc48283156b4e13'],
  ['combined-client', 'ui/illustration', 'next', '5cca5f1f9663aa8e202ac82188ec35b812733eb0a87c50b145b14fcc1cc15bf0'],
  ['products-client', '.', null, 'a52d94258ff48fed32c035332eb9f2ddc04b42df4b43cde8ca18f53dde6a0054'],
  ['products-client', '.', 'next', 'c29b8b97b0e57bd03162d265297996633653ac03ed8bee394cc6ae0cb743535e'],
];

describe('main and preview/next are what 0.7.0 built', () => {
  it.each(RELEASE_IDS_0_7_0)('fixtures/%s %s channel %s keeps its 0.7.0 release ID, files and release.json keys', async (fixture, dir, channel, releaseId) => {
    const out = tempDir();
    const built = await buildRelease({ root: join(SDK, 'fixtures', fixture), dir, outDir: out, sourceCommit: COMMIT, env: {}, logLevel: 'silent', versionStamp: false, ...(channel ? { channel } : {}) });
    expect(built.release.releaseId).toBe(releaseId);
    expect(built.release.files.map(file => file.path)).toEqual(['assets/calculator.json', 'widget.js']);
    expect(Object.keys(built.release)).toEqual(['schemaVersion', 'runtimeContractVersion', 'embedType', 'clientKey', 'calculatorKey', 'sourceCommit', 'entrypoint', 'files', 'releaseId', 'integrity', 'deliveryModes', 'calculator']);
    expect(readdirSync(built.directory).sort()).toEqual(['assets', 'release.json', 'widget.js']);
    expect(readdirSync(join(built.directory, 'assets'))).toEqual(['calculator.json']);
    rmSync(out, { recursive: true, force: true });
  });
});

describe('merge source (main only, optional)', () => {
  it('reads the merged branch from GitHub and git merge titles', () => {
    expect(mergedBranchFromTitle('Merge pull request #12 from acme-org/feature/release-channels')).toEqual({ owner: 'acme-org', branch: 'feature/release-channels' });
    expect(mergedBranchFromTitle("Merge branch 'fix-rounding'")).toEqual({ owner: null, branch: 'fix-rounding' });
    expect(mergedBranchFromTitle("Merge branch 'fix-rounding' into main")).toEqual({ owner: null, branch: 'fix-rounding' });
    expect(mergedBranchFromTitle("Merge remote-tracking branch 'origin/ledger'")).toEqual({ owner: null, branch: 'ledger' });
    for (const title of ['Add things', 'Merge pull request #12', '', undefined]) expect(mergedBranchFromTitle(title), String(title)).toBeNull();
  });

  // A small repository beside the fixture (the fixture imports the SDK by a
  // relative path): base, a branch commit, and the merge commit.
  const root = join(SDK, 'fixtures', `.channel-copy-merge-${process.pid}`);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  let base;
  let branchCommit;
  let merge;
  let squash;
  beforeAll(() => {
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'Base');
    base = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'feature/ledger-columns');
    mkdirSync(join(root, 'notes'), { recursive: true });
    writeFileSync(join(root, 'notes', 'a.txt'), 'a');
    git('add', '-A');
    git('commit', '-q', '-m', 'Ledger columns');
    branchCommit = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #7 from acme-org/feature/ledger-columns', 'feature/ledger-columns');
    merge = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'notes', 'b.txt'), 'b');
    git('add', '-A');
    git('commit', '-q', '-m', 'Not a merge');
    squash = git('rev-parse', 'HEAD');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('finds the second parent of a merge commit from the raw commit object', () => {
    expect(mergeCommitParts(root, merge)).toEqual({ secondParent: branchCommit, title: 'Merge pull request #7 from acme-org/feature/ledger-columns' });
    expect(mergeCommitParts(root, squash)).toBeNull();
    expect(mergeCommitParts(root, base)).toBeNull();
  });

  it('records mergedFrom only when asked, without changing the release ID; repeat pushes ignore it', async () => {
    const off = await buildRelease({ root, sourceCommit: merge, env: {}, write: false, logLevel: 'silent' });
    expect(off.release.mergedFrom).toBeUndefined();
    const out = tempDir();
    const on = await buildRelease({ root, outDir: out, sourceCommit: merge, env: { GITHUB_REPOSITORY_OWNER: 'acme-org' }, logLevel: 'silent', mergeSource: true });
    expect(on.release.mergedFrom).toEqual({ commit: branchCommit, ref: 'refs/heads/feature/ledger-columns' });
    expect(Object.keys(on.release).at(-1)).toBe('mergedFrom');
    expect(on.release.releaseId).toBe(off.release.releaseId);
    expect(on.release.files).toEqual(off.release.files);
    // A pull request from another owner (a fork), or an unknown owner: the commit only.
    for (const env of [{ GITHUB_REPOSITORY_OWNER: 'other-org' }, { GITHUB_REPOSITORY_OWNER: 'Acme-Org' }, {}]) {
      expect((await buildRelease({ root, sourceCommit: merge, env, write: false, logLevel: 'silent', mergeSource: true })).release.mergedFrom, JSON.stringify(env)).toEqual({ commit: branchCommit });
    }
    // Not a merge: nothing recorded.
    expect((await buildRelease({ root, sourceCommit: squash, env: {}, write: false, logLevel: 'silent', mergeSource: true })).release.mergedFrom).toBeUndefined();
    // The publisher accepts it, and a later push of the same files (no mergedFrom) repeats cleanly.
    const s3 = fakeS3();
    publishRelease({ releasesRoot: out, bucket: BUCKET, expectedCommit: merge, ref: MAIN, aws: s3.aws, log: () => {}, env: {} });
    const later = tempDir();
    await buildRelease({ root, outDir: later, sourceCommit: squash, env: {}, logLevel: 'silent' });
    expect(() => publishRelease({ releasesRoot: later, bucket: BUCKET, expectedCommit: squash, ref: MAIN, aws: s3.aws, log: () => {}, env: {} })).not.toThrow();
    expect(verifyExistingRelease(on.release, off.release, on.bytes)).toBe(on.release);
    expect(verifyExistingRelease(off.release, on.release, on.bytes)).toBe(off.release);
    // A Dev or next build refuses the option.
    await expect(buildRelease({ root, sourceCommit: merge, env: {}, write: false, logLevel: 'silent', channel: 'next', mergeSource: true })).rejects.toThrow(/only to a plain build/);
    for (const dir of [out, later]) rmSync(dir, { recursive: true, force: true });
  });

  it('a commit it cannot read is a warning, never a failure', async () => {
    const result = await buildRelease({ root, sourceCommit: 'c'.repeat(40), env: {}, write: false, logLevel: 'silent', mergeSource: true });
    expect(result.release.mergedFrom).toBeUndefined();
    expect(result.warnings.some(warning => warning.startsWith('Merge source not recorded'))).toBe(true);
  });

  it('the CLI passes --merge-source through', () => {
    const out = tempDir();
    const result = cli('illustrata-release.mjs', root, ['build', '--out', out, '--source-commit', merge, '--merge-source'], { GITHUB_REPOSITORY_OWNER: 'acme-org' });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).mergedFrom).toEqual({ commit: branchCommit, ref: 'refs/heads/feature/ledger-columns' });
    expect(existsSync(out)).toBe(true);
    rmSync(out, { recursive: true, force: true });
  });
});
