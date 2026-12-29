// Release channels: names, refusals, the publish guard, the built manifests,
// the CLI options and the shape of the publish workflow and its documented
// callers.
import { spawnSync } from 'node:child_process';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildRelease } from '../lib/build.mjs';
import { loadVerifiedRelease, publishRelease } from '../lib/publish.mjs';
import { smokeTestRelease } from '../lib/checks/smoke.mjs';
import {
  applyChannel, assertPublishableFromRef, assertReleaseChannel, channelFromRef, channelReleaseName,
  KNOWN_RELEASE_CHANNELS, parseChannelName, PREVIEW_RELEASE_CHANNELS, releaseNameChannel, resolveChannel, sourceNameProblem,
} from '../lib/channel.mjs';
import { COMMIT, FIXTURE, fakeS3, fixtureProducts, runWorkflowScript, SDK, tempDir } from './support.mjs';

const MAIN = 'refs/heads/main';
const NEXT = 'refs/heads/preview/next';
const manifest = {
  schemaVersion: 1, runtimeContractVersion: 1,
  embedType: 'acme--quotes', clientKey: 'acme', calculatorKey: 'quotes',
  displayName: 'Acme Quotes', description: 'Quotes.',
  integration: { type: 'standalone' }, deliveryModes: ['javascript'],
};
// The CLI runs as on a developer's machine; each test sets GITHUB_REF itself.
const LOCAL_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['GITHUB_ACTIONS', 'GITHUB_SHA', 'GITHUB_REF'].includes(key)));
const cli = (bin, cwd, args, env = {}) => spawnSync(process.execPath, [join(SDK, 'bin', bin), ...args], { cwd, encoding: 'utf8', env: { ...LOCAL_ENV, ILLUSTRATA_IS_TEMPLATE: '', ...env } });

function editManifest(root, edit) {
  const path = join(root, 'calculator.manifest.json');
  writeFileSync(path, JSON.stringify(edit(JSON.parse(readFileSync(path, 'utf8'))), null, 2));
}

describe('channel names', () => {
  it('knows the platform\'s channels: next, and dev for branches', () => {
    expect(KNOWN_RELEASE_CHANNELS).toEqual(['next', 'dev']);
    expect(Object.isFrozen(KNOWN_RELEASE_CHANNELS)).toBe(true);
    expect(PREVIEW_RELEASE_CHANNELS).toEqual(['next']);
    expect(Object.isFrozen(PREVIEW_RELEASE_CHANNELS)).toBe(true);
  });

  it('accepts a known channel and refuses main, unknown and malformed ones, naming the list', () => {
    expect(assertReleaseChannel('next')).toBe('next');
    expect(() => assertReleaseChannel('main')).toThrow(/"main" is not a release channel/);
    expect(() => assertReleaseChannel('beta')).toThrow(/Unknown release channel "beta". Known channels: next, dev/);
    for (const bad of ['Next', '1next', 'ne-xt', 'next--x', '', 'a'.repeat(17), undefined, 7]) {
      expect(() => assertReleaseChannel(bad), String(bad)).toThrow(/Invalid release channel/);
    }
  });

  it('derives the channel from the ref: main none, preview/<channel> that channel, any other branch dev; refuses every other ref', () => {
    expect(channelFromRef(MAIN)).toBeNull();
    expect(channelFromRef(NEXT)).toBe('next');
    for (const branch of ['refs/heads/feature/x', 'refs/heads/mainline', 'refs/heads/next']) expect(channelFromRef(branch), branch).toBe('dev');
    for (const [ref, message] of [
      ['refs/heads/preview/beta', /not a preview channel branch: Unknown release channel "beta"/],
      ['refs/heads/preview/main', /not a preview channel branch: "main" is not a release channel/],
      ['refs/heads/preview/next/x', /not a preview channel branch: Invalid release channel/],
      ['refs/heads/preview/dev', /not a preview channel branch: Dev builds publish from any branch other than main and preview\/\*\*/],
      ['refs/heads/preview/', /not a preview channel branch/],
      ['refs/tags/v1.0.0', /publish only from branches.*this run is on "refs\/tags\/v1.0.0"/],
      ['refs/pull/12/merge', /this run is on "refs\/pull\/12\/merge"/],
      ['main', /this run is on "main"/],
      [undefined, /GITHUB_REF is not set/],
      ['', /GITHUB_REF is not set/],
    ]) expect(() => channelFromRef(ref), String(ref)).toThrow(message);
  });

  it('reads names as the platform does (release-names.ts): a channel prefix right after the client key', () => {
    expect(parseChannelName('avocet--next--illustration')).toEqual({ clientKey: 'avocet', channel: 'next', tool: 'illustration' });
    expect(releaseNameChannel('illustrata-demos--next--sales-pitch')).toBe('next');
    // The old suffix form reads as channel "illustration": the toolkit writes the prefix form only.
    expect(releaseNameChannel('avocet--illustration--next')).toBe('illustration');
    for (const plain of ['avocet--illustration', 'illustrata-demos--illustrata-sales-pitch', 'knighthead--chartline-index-visualizer', 'simple-compound-template', 'acme--a-b']) {
      expect(releaseNameChannel(plain), plain).toBeNull();
    }
  });

  it('names a channel build <clientKey>--<channel>--<tool>', () => {
    expect(channelReleaseName(manifest, 'next')).toBe('acme--next--quotes');
    expect(channelReleaseName({ ...manifest, embedType: 'acme--quotes-v2' }, 'next')).toBe('acme--next--quotes-v2');
  });

  it('refuses a channel build of a grandfathered name, a name with "--" in the tool, a name that is already a channel name, and an overlong one', () => {
    expect(() => channelReleaseName({ ...manifest, embedType: 'quotes-template' }, 'next')).toThrow(/grandfathered name\), so it cannot have channel builds/);
    expect(() => channelReleaseName({ ...manifest, embedType: 'acme--quotes--v2' }, 'next')).toThrow(/reads as a "quotes" channel name/);
    expect(() => channelReleaseName({ ...manifest, embedType: 'acme--next--quotes' }, 'next')).toThrow(/reads as a "next" channel name/);
    expect(() => channelReleaseName({ ...manifest, embedType: 'acme--quotes-' }, 'next')).toThrow(/no "--" inside/);
    expect(() => channelReleaseName({ ...manifest, embedType: `acme--${'q'.repeat(91)}` }, 'next')).toThrow(/longer than 101 characters/);
    expect(() => channelReleaseName(manifest, 'beta')).toThrow(/Unknown release channel/);
  });

  it('a source manifest holds the plain name: a channel-shaped embedType is refused for any build', () => {
    expect(sourceNameProblem(manifest)).toBeNull();
    expect(sourceNameProblem({ ...manifest, embedType: 'quotes-template' })).toBeNull();
    expect(sourceNameProblem({ ...manifest, embedType: 'acme--next--quotes' })).toMatch(/reads as a "next" channel name/);
  });

  it('changes only the embedType, and refuses a server module', () => {
    const channelled = applyChannel(manifest, 'next');
    expect(channelled).toEqual({ ...manifest, embedType: 'acme--next--quotes' });
    expect(applyChannel(manifest, null)).toBe(manifest);
    expect(() => applyChannel({ ...manifest, api: { entry: 'src/api.ts' } }, 'next')).toThrow(/server module.*assets\/server\/\* is refused for channel builds/);
  });

  it('resolves the command options: no option is the plain name, --channel names one, --channel-from-ref reads GITHUB_REF', () => {
    expect(resolveChannel({ env: { GITHUB_REF: NEXT } })).toBeNull();
    expect(resolveChannel({ channel: 'next' })).toBe('next');
    expect(resolveChannel({ fromRef: true, env: { GITHUB_REF: NEXT } })).toBe('next');
    expect(resolveChannel({ fromRef: true, env: { GITHUB_REF: MAIN } })).toBeNull();
    expect(() => resolveChannel({ fromRef: true, env: { GITHUB_REF: 'refs/pull/1/merge' } })).toThrow(/publish only from branches/);
    expect(() => resolveChannel({ fromRef: true, env: {} })).toThrow(/GITHUB_REF is not set/);
    expect(() => resolveChannel({ channel: 'next', fromRef: true, env: { GITHUB_REF: NEXT } })).toThrow(/not both/);
    expect(() => resolveChannel({ channel: 'main' })).toThrow(/"main" is not a release channel/);
  });
});

describe('publish guard', () => {
  const guard = (ref, embedType, hasServerModule = false) => assertPublishableFromRef({ ref, embedType, clientKey: 'acme', hasServerModule });

  it('main publishes plain names only; preview/<channel> only its own channel names, without a server module', () => {
    expect(guard(MAIN, 'acme--quotes')).toBeNull();
    expect(guard(MAIN, 'quotes-template')).toBeNull();
    expect(guard(NEXT, 'acme--next--quotes')).toBe('next');
    expect(() => guard(MAIN, 'acme--next--quotes')).toThrow(/is a "next" channel name; main publishes only plain names/);
    expect(() => guard(NEXT, 'acme--quotes')).toThrow(/is a plain name; refs\/heads\/preview\/next publishes only "next" channel names/);
    expect(() => guard(NEXT, 'quotes-template')).toThrow(/is a plain name/);
    expect(() => guard(NEXT, 'acme--beta--quotes')).toThrow(/is a "beta" channel name, but this run is on refs\/heads\/preview\/next/);
    expect(() => guard(NEXT, 'other--next--quotes')).toThrow(/is not acme--next--<tool>/);
    expect(() => guard(NEXT, 'acme--next--quotes', true)).toThrow(/may not publish assets\/server/);
    for (const ref of ['refs/heads/feature/x', 'refs/tags/v1', 'refs/pull/3/merge', 'refs/heads/preview/beta', undefined]) {
      expect(() => guard(ref, 'acme--quotes'), String(ref)).toThrow();
      expect(() => guard(ref, 'acme--next--quotes'), String(ref)).toThrow();
    }
  });
});

describe('a channel build of the fixture', () => {
  let plain;
  let channel;
  let plainOut;
  let channelOut;

  beforeAll(async () => {
    plainOut = tempDir();
    channelOut = tempDir();
    plain = await buildRelease({ root: FIXTURE, outDir: plainOut, sourceCommit: COMMIT, env: {}, logLevel: 'silent' });
    channel = await buildRelease({ root: FIXTURE, outDir: channelOut, sourceCommit: COMMIT, env: {}, logLevel: 'silent', channel: 'next' });
  });

  it('is named <clientKey>--next--<tool> in release.json, the descriptor and the folder; everything else is unchanged', () => {
    expect(plain.release.embedType).toBe('fixture--tailwind-client');
    expect(channel.channel).toBe('next');
    const { release } = channel;
    expect(release.embedType).toBe('fixture--next--tailwind-client');
    expect(release.calculator.embedType).toBe('fixture--next--tailwind-client');
    expect(release.clientKey).toBe('fixture');
    expect(release.calculatorKey).toBe('tailwind-client');
    for (const key of ['displayName', 'description', 'integration', 'deliveryModes', 'clientKey', 'calculatorKey', 'schemaVersion', 'runtimeContractVersion']) {
      expect(release.calculator[key], key).toEqual(plain.release.calculator[key]);
    }
    expect(Object.keys(release)).toEqual(Object.keys(plain.release));
    expect(Object.keys(release.calculator)).toEqual(Object.keys(plain.release.calculator));
    expect(channel.directory).toBe(join(channelOut, 'fixture--next--tailwind-client', release.releaseId));
    const onDisk = readFileSync(join(channel.directory, 'assets/calculator.json'));
    expect(onDisk.equals(Buffer.from(JSON.stringify(release.calculator)))).toBe(true);
    expect(JSON.parse(readFileSync(join(channel.directory, 'release.json'), 'utf8')).embedType).toBe('fixture--next--tailwind-client');
    expect(readdirSync(channel.directory).sort()).toEqual(['assets', 'release.json', 'widget.js']);
  });

  it('has a different release ID from main\'s: the name is inside widget.js and the descriptor', () => {
    expect(channel.release.releaseId).not.toBe(plain.release.releaseId);
    expect(channel.release.integrity).not.toBe(plain.release.integrity);
    const code = channel.bytes.toString('utf8');
    expect(code).toContain('"fixture--next--tailwind-client"');
    expect(code).not.toContain('"fixture--tailwind-client"');
    // Only the name differs: same length difference as the name.
    expect(channel.bytes.length - plain.bytes.length).toBe('next--'.length);
  });

  it('a build without a channel is exactly the plain build', async () => {
    for (const option of [undefined, null]) {
      const again = await buildRelease({ root: FIXTURE, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', channel: option });
      expect(again.release.releaseId).toBe(plain.release.releaseId);
      expect(again.bytes.equals(plain.bytes)).toBe(true);
    }
  });

  it('mounts when the host serves the channel name (the bundle checks the embed\'s embedType)', async () => {
    const result = await smokeTestRelease({ directory: channel.directory, products: fixtureProducts });
    expect(result.embedType).toBe('fixture--next--tailwind-client');
    expect(result.warnings).toEqual([]);
  });

  it('passes the publisher\'s verification and publishes only from preview/next', () => {
    expect(loadVerifiedRelease(channelOut, COMMIT).embedType).toBe('fixture--next--tailwind-client');
    const s3 = fakeS3();
    const logs = [];
    const result = publishRelease({ releasesRoot: channelOut, bucket: 'illustrata-test-bucket', expectedCommit: COMMIT, ref: NEXT, aws: s3.aws, log: line => logs.push(line) });
    expect(result).toEqual({ embedType: 'fixture--next--tailwind-client', releaseId: channel.release.releaseId });
    expect([...s3.objects.keys()].every(key => key.startsWith(`widget/releases/fixture--next--tailwind-client/${channel.release.releaseId}/`))).toBe(true);
    expect(logs[0]).toBe('Release name: fixture--next--tailwind-client (channel next, from refs/heads/preview/next)');
    for (const ref of [MAIN, 'refs/heads/feature/x', 'refs/tags/v1', 'refs/pull/1/merge', undefined]) {
      const refused = fakeS3();
      expect(() => publishRelease({ releasesRoot: channelOut, bucket: 'illustrata-test-bucket', expectedCommit: COMMIT, ref, aws: refused.aws, log: () => {} }), String(ref)).toThrow();
      expect(refused.calls).toEqual([]);
    }
  });

  it('the plain build publishes from main only', () => {
    const s3 = fakeS3();
    expect(publishRelease({ releasesRoot: plainOut, bucket: 'illustrata-test-bucket', expectedCommit: COMMIT, ref: MAIN, aws: s3.aws, log: () => {} }).embedType).toBe('fixture--tailwind-client');
    const refused = fakeS3();
    expect(() => publishRelease({ releasesRoot: plainOut, bucket: 'illustrata-test-bucket', expectedCommit: COMMIT, ref: NEXT, aws: refused.aws, log: () => {} })).toThrow(/is a plain name/);
    expect(refused.calls).toEqual([]);
  });
});

describe('channel builds refused', () => {
  // Copies sit beside the fixture: its config and contract import the SDK
  // source by relative path.
  const copies = [];
  const fixtureCopy = () => {
    const root = join(SDK, 'fixtures', `.channel-copy-${process.pid}-${copies.length}`);
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    copies.push(root);
    return root;
  };
  afterAll(() => { for (const root of copies) rmSync(root, { recursive: true, force: true }); });

  it('a grandfathered name builds plain but not on a channel', async () => {
    const root = fixtureCopy();
    editManifest(root, value => ({ ...value, embedType: 'tailwind-client-template' }));
    const plain = await buildRelease({ root, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' });
    expect(plain.release.embedType).toBe('tailwind-client-template');
    await expect(buildRelease({ root, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', channel: 'next' })).rejects.toThrow(/grandfathered name\), so it cannot have channel builds/);
  });

  it('a tool with a server module cannot build on a channel', async () => {
    const root = fixtureCopy();
    editManifest(root, value => ({ ...value, integration: { type: 'standalone' }, api: { entry: 'src/api.ts' } }));
    await expect(buildRelease({ root, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent', channel: 'next' })).rejects.toThrow(/cannot publish one \(assets\/server\/\* is refused for channel builds\)/);
  });

  it('a manifest whose embedType is already a channel name is refused for every build', async () => {
    const root = fixtureCopy();
    editManifest(root, value => ({ ...value, embedType: 'fixture--next--tailwind-client' }));
    await expect(buildRelease({ root, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' })).rejects.toThrow(/reads as a "next" channel name/);
    const validate = cli('illustrata-release.mjs', root, ['validate']);
    expect(validate.status).toBe(1);
    expect(validate.stderr).toMatch(/reads as a "next" channel name/);
  });
});

describe('commands', () => {
  it('validate shows the release name a channel build uses', () => {
    const plain = cli('illustrata-release.mjs', FIXTURE, ['validate']);
    expect(plain.stdout).toMatch(/^Valid: fixture--tailwind-client \(illustrata-products/);
    const next = cli('illustrata-release.mjs', FIXTURE, ['validate', '--channel', 'next']);
    expect(next.stdout).toMatch(/^Valid: fixture--next--tailwind-client \(channel next of fixture--tailwind-client\)/);
    const fromRef = cli('illustrata-release.mjs', FIXTURE, ['validate', '--channel-from-ref'], { GITHUB_REF: NEXT });
    expect(fromRef.stdout).toMatch(/^Valid: fixture--next--tailwind-client/);
  });

  it('build prints the release name and channel; --channel-from-ref follows GITHUB_REF and refuses other refs', () => {
    const out = tempDir();
    const build = (args, env) => cli('illustrata-release.mjs', FIXTURE, ['build', '--out', out, '--source-commit', COMMIT, ...args], env);
    const next = build(['--channel-from-ref'], { GITHUB_REF: NEXT });
    expect(next.status, next.stderr).toBe(0);
    expect(JSON.parse(next.stdout)).toMatchObject({ embedType: 'fixture--next--tailwind-client', channel: 'next' });
    const main = build(['--channel-from-ref'], { GITHUB_REF: MAIN });
    expect(JSON.parse(main.stdout)).toMatchObject({ embedType: 'fixture--tailwind-client', channel: null });
    // Without an option the build is plain, whatever the ref.
    const implicit = build([], { GITHUB_REF: NEXT });
    expect(JSON.parse(implicit.stdout)).toMatchObject({ embedType: 'fixture--tailwind-client', channel: null, releaseId: JSON.parse(main.stdout).releaseId });
    for (const [args, env, message] of [
      [['--channel-from-ref'], { GITHUB_REF: 'refs/pull/4/merge' }, /publish only from branches: refs\/heads\/main \(plain names\), refs\/heads\/preview\/<channel>/],
      [['--channel-from-ref'], { GITHUB_REF: 'refs/heads/preview/beta' }, /Unknown release channel "beta"/],
      [['--channel', 'main'], {}, /"main" is not a release channel/],
      [['--channel', 'next', '--channel-from-ref'], { GITHUB_REF: NEXT }, /not both/],
    ]) {
      const refused = build(args, env);
      expect(refused.status, args.join(' ')).toBe(1);
      expect(refused.stderr).toMatch(message);
    }
  });

  it('illustrata-check release builds and mounts the channel build and prints its name', () => {
    const result = cli('illustrata-check.mjs', FIXTURE, ['release', '--channel', 'next']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Release name: fixture--next--tailwind-client (channel next)');
    expect(result.stdout).toMatch(/Release smoke test passed: fixture--next--tailwind-client/);
    const dirGiven = cli('illustrata-check.mjs', FIXTURE, ['release', 'some-release-dir', '--channel', 'next']);
    expect(dirGiven.status).toBe(1);
    expect(dirGiven.stderr).toMatch(/apply only when the command builds the release/);
  });
});

describe('publish-release.yml', () => {
  const text = readFileSync(join(SDK, '.github/workflows/publish-release.yml'), 'utf8');
  const workflow = yaml.load(text);
  const { jobs } = workflow;

  it('takes preview-role-arn and dev-role-arn, optional, and no input that names an environment, a channel or a release name', () => {
    const inputs = workflow.on.workflow_call.inputs;
    expect(inputs['preview-role-arn']).toMatchObject({ type: 'string', default: '' });
    expect(inputs['dev-role-arn']).toMatchObject({ type: 'string', default: '' });
    expect(inputs['merge-source']).toMatchObject({ type: 'boolean', default: false });
    expect(inputs['role-arn']).toMatchObject({ type: 'string', required: true });
    expect(Object.keys(inputs).sort()).toEqual(['aws-region', 'bucket', 'ci-command', 'dev-role-arn', 'merge-source', 'node-version', 'preview-role-arn', 'role-arn', 'smoke-products', 'tool-dir']);
    expect(workflow.on.workflow_call.secrets).toBeUndefined();
  });

  it('refuses the ref first: every other job waits for the target job, which runs no repository code', () => {
    expect(Object.keys(jobs)).toEqual(['target', 'verify', 'build', 'publish', 'publish-preview', 'publish-dev']);
    expect(jobs.verify.needs).toBe('target');
    expect(jobs.build.needs).toEqual(['target', 'verify']);
    expect(jobs.target.steps.every(step => !step.uses)).toBe(true);
    expect(jobs.target.permissions).toEqual({ contents: 'read' });
  });

  it('builds with the channel of the run\'s ref; merge-source adds --merge-source on main only', () => {
    const build = jobs.build.steps.find(step => step.name === 'Build');
    expect(build.env).toEqual({ TOOL_DIR: '${{ inputs.tool-dir }}', REF: '${{ github.ref }}', MERGE_SOURCE: '${{ inputs.merge-source }}' });
    const stubDir = tempDir();
    writeFileSync(join(stubDir, 'npx'), '#!/bin/sh\necho "npx $*"\n', { mode: 0o755 });
    const run = (REF, MERGE_SOURCE) => runWorkflowScript(build.run, { TOOL_DIR: 'tools/a', REF, MERGE_SOURCE }, stubDir).stdout.trim();
    const plain = 'npx --no-install illustrata-release build --dir tools/a --require-publication --channel-from-ref';
    // Exactly the 0.7.0 command unless merge-source is on and the run is on main.
    for (const [ref, merge] of [[MAIN, 'false'], [NEXT, 'false'], [NEXT, 'true'], ['refs/heads/fix-x', 'true'], ['refs/heads/fix-x', 'false']]) expect(run(ref, merge), `${ref} ${merge}`).toBe(plain);
    expect(run(MAIN, 'true')).toBe(`${plain} --merge-source`);
  });

  it('has three publish jobs with fixed environments and roles, picked by the ref', () => {
    expect(jobs.publish).toMatchObject({ needs: 'build', if: "github.ref == 'refs/heads/main'", environment: 'staging-candidates', permissions: { contents: 'read', 'id-token': 'write' } });
    expect(jobs['publish-preview']).toMatchObject({ needs: 'build', if: "startsWith(github.ref, 'refs/heads/preview/')", environment: 'staging-preview-screens', permissions: { contents: 'read', 'id-token': 'write' } });
    expect(jobs['publish-dev']).toMatchObject({ needs: ['target', 'build'], if: "needs.target.outputs.channel == 'dev' && needs.target.outputs.publish-dev == 'true'", environment: 'staging-dev', permissions: { contents: 'read', 'id-token': 'write' } });
    const role = job => job.steps.find(step => step.uses?.startsWith('aws-actions/configure-aws-credentials@')).with['role-to-assume'];
    expect(role(jobs.publish)).toBe('${{ inputs.role-arn }}');
    expect(role(jobs['publish-preview'])).toBe('${{ inputs.preview-role-arn }}');
    expect(role(jobs['publish-dev'])).toBe('${{ inputs.dev-role-arn }}');
    for (const job of [jobs.publish, jobs['publish-dev']])
      expect(job.steps.at(-1).env.ILLUSTRATA_PUBLICATION_BUCKET).toBe("${{ github.event_name == 'push' && vars.ILLUSTRATA_PUBLICATION_BUCKET || '' }}");
    expect(JSON.stringify(jobs['publish-preview'])).not.toContain('ILLUSTRATA_PUBLICATION_BUCKET');
    // Otherwise the same steps.
    const withoutRole = job => JSON.stringify(job.steps, (key, value) => key === "ILLUSTRATA_PUBLICATION_BUCKET" ? undefined : value).replace(/inputs\.((preview|dev)-)?role-arn/, 'ROLE');
    expect(withoutRole(jobs['publish-preview'])).toBe(withoutRole(jobs.publish));
    // The Dev job adds the head check, and a condition on it to every step.
    const [, ...devSteps] = jobs['publish-dev'].steps;
    expect(withoutRole({ steps: devSteps.map(({ if: _condition, ...step }) => step) })).toBe(withoutRole(jobs.publish));
    // Only these three jobs hold credentials.
    for (const [name, job] of Object.entries(jobs)) {
      if (!name.startsWith('publish')) expect(job.permissions?.['id-token'], name).toBeUndefined();
    }
    expect(text.match(/role-to-assume:/g)).toHaveLength(3);
  });

  // The target job's script, run with bash for each ref.
  const script = jobs.target.steps[0].run;
  const ROLE = 'arn:aws:iam::000000000000:role/illustrata-dev-publisher-acme';
  const PREVIEW_ROLE = 'arn:aws:iam::000000000000:role/illustrata-dev-screens-publisher-acme-preview';
  const DEV_ROLE = 'arn:aws:iam::000000000000:role/illustrata-dev-screens-publisher-acme-dev';
  const target = (REF, ROLE_ARN = ROLE, PREVIEW_ROLE_ARN = PREVIEW_ROLE, DEV_ROLE_ARN = '', extra = {}) => {
    const GITHUB_OUTPUT = join(tempDir(), 'output');
    writeFileSync(GITHUB_OUTPUT, '');
    const result = runWorkflowScript(script, { REF, ROLE_ARN, PREVIEW_ROLE_ARN, DEV_ROLE_ARN, EVENT: 'push', FORK: 'false', GITHUB_OUTPUT, KNOWN_CHANNELS: jobs.target.steps[0].env.KNOWN_CHANNELS, ...extra });
    return { ...result, outputs: Object.fromEntries(readFileSync(GITHUB_OUTPUT, 'utf8').split('\n').filter(Boolean).map(line => line.split('='))) };
  };

  it('target: its known channels are the preview channels (PREVIEW_RELEASE_CHANNELS)', () => {
    expect(String(jobs.target.steps[0].env.KNOWN_CHANNELS).split(/\s+/)).toEqual([...PREVIEW_RELEASE_CHANNELS]);
    expect(script).toContain('[[ "$channel" =~ ^[a-z][a-z0-9]{0,15}$ ]]');
    expect(script).not.toMatch(/grep/);
  });

  it('target: main and preview/<channel> pass with their own role; tags, pull request refs and a missing or crossed role are refused', () => {
    expect(jobs.target.steps[0].env).toEqual({ REF: '${{ github.ref }}', EVENT: '${{ github.event_name }}', FORK: '${{ github.event.repository.fork }}', ROLE_ARN: '${{ inputs.role-arn }}', PREVIEW_ROLE_ARN: '${{ inputs.preview-role-arn }}', DEV_ROLE_ARN: '${{ inputs.dev-role-arn }}', KNOWN_CHANNELS: 'next' });
    expect(jobs.target.outputs).toEqual({ channel: '${{ steps.target.outputs.channel }}', 'publish-dev': '${{ steps.target.outputs.publish-dev }}' });
    // A main publisher whose own name ends in -preview is not refused.
    expect(target(MAIN, 'arn:aws:iam::000000000000:role/illustrata-dev-publisher-acme-preview', '').status).toBe(0);
    expect(target(MAIN).stdout).toMatch(/plain names from main \(environment staging-candidates\)/);
    expect(target(MAIN).outputs).toEqual({ channel: '', 'publish-dev': 'false' });
    expect(target(MAIN, undefined, '').status).toBe(0);
    // A Dev role set does not change main or preview/next.
    expect(target(MAIN, undefined, undefined, DEV_ROLE).outputs).toEqual({ channel: '', 'publish-dev': 'false' });
    expect(target(NEXT).stdout).toMatch(/channel next names from refs\/heads\/preview\/next \(environment staging-preview-screens\)/);
    expect(target(NEXT, undefined, undefined, DEV_ROLE).outputs).toEqual({ channel: 'next', 'publish-dev': 'false' });
    for (const [args, message] of [
      [['refs/tags/v1.0.0'], /publish only from branches \(main, preview\/<channel> or any other branch for Dev builds\); this run is on refs\/tags\/v1.0.0/],
      [['refs/tags/v1.0.0', ROLE, PREVIEW_ROLE, DEV_ROLE], /this run is on refs\/tags\/v1.0.0/],
      [['refs/pull/9/merge', ROLE, PREVIEW_ROLE, DEV_ROLE], /this run is on refs\/pull\/9\/merge/],
      [['refs/heads/preview/main'], /not a preview channel branch: "main" is not a known release channel/],
      [['refs/heads/preview/beta'], /not a preview channel branch: "beta" is not a known release channel \(next\)/],
      [['refs/heads/preview/dev', ROLE, PREVIEW_ROLE, DEV_ROLE], /"dev" is not a known release channel \(next\)/],
      [['refs/heads/preview/next2'], /"next2" is not a known release channel/],
      [['refs/heads/preview/a'.padEnd(37, 'a')], /lower-case letter, then up to 15/],
      [['refs/heads/preview/next\nx'], /not a preview channel branch/],
      [[NEXT, 'arn:aws:iam::000000000000:role/x-preview', 'arn:aws:iam::000000000000:role/x-preview'], /preview-role-arn is the same as role-arn/],
      [['refs/heads/preview/Next'], /not a preview channel branch/],
      [['refs/heads/preview/next/x'], /not a preview channel branch/],
      [['refs/heads/preview/'], /not a preview channel branch/],
      [[NEXT, undefined, ''], /pass preview-role-arn/],
      [[NEXT, undefined, 'arn:aws:iam::000000000000:role/illustrata-dev-publisher-other'], /does not look like a preview publish role/],
      [[MAIN, ''], /role-arn is empty/],
    ]) {
      const result = target(...args);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stdout).toMatch(message);
    }
  });

  it('target: any other branch is a Dev build; without dev-role-arn it is checked, not published, with a notice', () => {
    for (const ref of ['refs/heads/fix-rounding', 'refs/heads/feature/Äpfel', 'refs/heads/mainline', 'refs/heads/previews', 'refs/heads/next']) {
      const off = target(ref);
      expect(off.status, ref).toBe(0);
      expect(off.stdout).toContain('::notice::This workflow passes no dev-role-arn (or passes ILLUSTRATA_DEV_PUBLISH_ROLE_ARN, which is empty), so the Dev build was checked but not published.');
      expect(off.outputs, ref).toEqual({ channel: 'dev', 'publish-dev': 'false' });
      const on = target(ref, ROLE, PREVIEW_ROLE, DEV_ROLE);
      expect(on.status, ref).toBe(0);
      expect(on.stdout).toMatch(/Publishing a Dev build of this branch \(environment staging-dev\)/);
      // The branch name is never printed by the shell (the SDK prints it escaped).
      expect(on.stdout).not.toContain(ref.slice('refs/heads/'.length));
      expect(on.outputs, ref).toEqual({ channel: 'dev', 'publish-dev': 'true' });
    }
    // A repository with no preview channel.
    expect(target('refs/heads/fix-x', ROLE, '', DEV_ROLE).outputs).toEqual({ channel: 'dev', 'publish-dev': 'true' });
  });

  it('target: a fork never publishes a Dev build; a crossed Dev role and pull_request_target are refused', () => {
    const fork = target('refs/heads/fix-x', ROLE, PREVIEW_ROLE, DEV_ROLE, { FORK: 'true' });
    expect(fork.status).toBe(0);
    expect(fork.stdout).toContain('::notice::Dev publishing is off in a fork');
    expect(fork.outputs).toEqual({ channel: 'dev', 'publish-dev': 'false' });
    for (const [args, message] of [
      [['refs/heads/fix-x', ROLE, PREVIEW_ROLE, ROLE], /dev-role-arn is the same as role-arn or preview-role-arn/],
      [['refs/heads/fix-x', ROLE, PREVIEW_ROLE, PREVIEW_ROLE], /dev-role-arn is the same as role-arn or preview-role-arn/],
      [['refs/heads/fix-x', ROLE, PREVIEW_ROLE, 'arn:aws:iam::000000000000:role/illustrata-dev-screens-publisher-acme'], /does not look like a Dev publish role/],
    ]) {
      const result = target(...args);
      expect(result.status, args.join(' ')).toBe(1);
      expect(result.stdout).toMatch(message);
    }
    for (const ref of [MAIN, NEXT, 'refs/heads/fix-x']) {
      const result = target(ref, ROLE, PREVIEW_ROLE, DEV_ROLE, { EVENT: 'pull_request_target' });
      expect(result.status, ref).toBe(1);
      expect(result.stdout).toMatch(/never publish from a pull_request_target run/);
    }
  });

  it('verify and build may be cancelled by a newer run of the same event on a Dev branch only; no publish job can be', () => {
    for (const name of ['verify', 'build']) {
      expect(jobs[name].concurrency['cancel-in-progress'], name).toBe("${{ needs.target.outputs.channel == 'dev' }}");
      const group = jobs[name].concurrency.group;
      // Dev: one group per event, caller workflow, branch and tool. Elsewhere: this run's own group, so main and preview/next are unchanged.
      expect(group, name).toBe(`\${{ needs.target.outputs.channel == 'dev' && format('illustrata-dev-${name}-{0}-{1}-{2}-{3}', github.event_name, github.workflow, github.ref, inputs.tool-dir) || format('illustrata-${name}-{0}-{1}-{2}', github.run_id, github.run_attempt, inputs.tool-dir) }}`);
    }
    for (const name of ['target', 'publish', 'publish-preview']) expect(jobs[name].concurrency, name).toBeUndefined();
    // Dev publishes queue per workflow, branch and tool; never cancelled.
    expect(jobs['publish-dev'].concurrency).toEqual({ group: 'illustrata-dev-publish-${{ github.workflow }}-${{ github.ref }}-${{ inputs.tool-dir }}', 'cancel-in-progress': false });
    expect(workflow.concurrency).toBeUndefined();
  });

  // A concurrency group as GitHub would name it, for one run.
  const groupOf = (name, { event = 'push', ref = 'refs/heads/fix-x', channel = 'dev', tool = 'tools/a', runId = '1' } = {}) => {
    const format = (template, ...values) => template.replace(/\{(\d+)\}/g, (_match, index) => values[index]);
    const context = {
      github: { event_name: event, workflow: 'Dev', ref, run_id: runId, run_attempt: '1' },
      inputs: { 'tool-dir': tool }, needs: { target: { outputs: { channel } } }, format,
    };
    return jobs[name].concurrency.group.replace(/\$\{\{(.*?)\}\}/g, (_match, expression) =>
      new Function(...Object.keys(context), `return ${expression.replaceAll('inputs.tool-dir', "inputs['tool-dir']")}`)(...Object.values(context)));
  };

  it('a manual run never cancels a push\'s verify or build; both share one publish queue', () => {
    for (const name of ['verify', 'build']) {
      expect(groupOf(name, { event: 'workflow_dispatch' }), name).not.toBe(groupOf(name));
      for (const event of ['push', 'workflow_dispatch']) {
        // A newer run started the same way still cancels the older one.
        expect(groupOf(name, { event, runId: '2' }), name).toBe(groupOf(name, { event }));
        for (const other of [{ ref: 'refs/heads/fix-y' }, { tool: 'tools/b' }]) expect(groupOf(name, { event, ...other }), name).not.toBe(groupOf(name, { event }));
        // main and preview/next: each run has its own group.
        for (const [ref, channel] of [[MAIN, ''], [NEXT, 'next']]) expect(groupOf(name, { event, ref, channel, runId: '2' }), name).not.toBe(groupOf(name, { event, ref, channel }));
      }
    }
    expect(groupOf('publish-dev', { event: 'workflow_dispatch', runId: '2' })).toBe(groupOf('publish-dev'));
  });

  // The Dev publish job's head check, run with a stand-in gh. `repo` answers
  // the repository call and `branch` the branch call: text, or an HTTP status.
  const SHA = 'a'.repeat(40);
  const OTHER = 'b'.repeat(40);
  // The job runs on Linux, whose runners have jq. Windows may have none (Git
  // for Windows ships none) or one that prints CRLF, so there a stand-in
  // answers exactly the one filter the script uses and refuses any other.
  const windowsJq = dir => {
    if (process.platform !== 'win32') return {};
    const JQ = join(dir, 'jq.mjs');
    writeFileSync(JQ, `const [flags, arg, name, value, filter] = process.argv.slice(2);
if (flags !== '-rn' || arg !== '--arg' || name !== 'b' || filter !== '$b | @uri | gsub("%2F"; "/")') { console.error('jq stand-in: unexpected arguments'); process.exit(3); }
console.log(encodeURIComponent(value).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()).replaceAll('%2F', '/'));
`);
    writeFileSync(join(dir, 'jq'), '#!/bin/sh\nMSYS2_ARG_CONV_EXCL="*" exec "$NODE" "$JQ" "$@"\n', { mode: 0o755 });
    return { NODE: process.execPath, JQ };
  };
  const headCheck = (GITHUB_REF, branch = SHA, repo = '12345') => {
    const dir = tempDir();
    const GITHUB_OUTPUT = join(dir, 'output');
    const CALLS = join(dir, 'calls');
    writeFileSync(GITHUB_OUTPUT, '');
    writeFileSync(CALLS, '');
    writeFileSync(join(dir, 'gh'), [
      '#!/bin/bash',
      'printf "%s\\n" "$2" >> "$CALLS"',
      'case "$2" in */git/ref/heads/*) answer="$BRANCH" ;; *) answer="$REPO" ;; esac',
      'case "$answer" in [0-9][0-9][0-9]) echo "gh: Failed (HTTP $answer)" >&2; exit 1 ;; *) echo "$answer" ;; esac',
    ].join('\n') + '\n', { mode: 0o755 });
    const result = runWorkflowScript(jobs['publish-dev'].steps[0].run, { GH_TOKEN: 'a-token', GITHUB_REPOSITORY: 'acme/acme-ui', GITHUB_SHA: SHA, GITHUB_REF, GITHUB_OUTPUT, CALLS, BRANCH: branch, REPO: repo, ...windowsJq(dir) }, dir);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, output: readFileSync(GITHUB_OUTPUT, 'utf8'), calls: readFileSync(CALLS, 'utf8').split('\n').filter(Boolean) };
  };

  it('publish-dev checks its commit is the branch\'s head first; every later step, credentials included, waits for publish=true', () => {
    const [head, ...later] = jobs['publish-dev'].steps;
    expect(head).toMatchObject({ id: 'head', env: { GH_TOKEN: '${{ github.token }}' } });
    expect(head.if).toBeUndefined();
    for (const step of later) expect(step.if, step.name ?? step.uses ?? step.run).toBe("steps.head.outputs.publish == 'true'");
    // The token reaches that one step only, and no failure is hidden.
    expect(text.match(/github\.token/g)).toHaveLength(1);
    expect(text).not.toMatch(/continue-on-error/);
  });

  it('head check: publishes at the branch\'s head only; an overtaken or deleted branch ends green with a notice that never prints the branch', () => {
    expect(headCheck('refs/heads/feature/Äpfel#2')).toEqual({ status: 0, stdout: '', stderr: '', output: 'publish=true\n', calls: ['repos/acme/acme-ui', 'repos/acme/acme-ui/git/ref/heads/feature/%C3%84pfel%232'] });
    const moved = headCheck('refs/heads/fix-x', OTHER);
    expect(moved).toMatchObject({ status: 0, output: 'publish=false\n' });
    expect(moved.stdout).toContain(`::notice title=Dev build not published::This run is for ${SHA}, but its branch is now at ${OTHER}. Nothing was published.\n`);
    const gone = headCheck('refs/heads/fix-x', '404');
    expect(gone).toMatchObject({ status: 0, output: 'publish=false\n' });
    expect(gone.stdout).toContain('no longer exists');
    for (const result of [moved, gone]) expect(result.stdout + result.stderr).not.toContain('fix-x');
  });

  it('head check: any other answer fails the job, and main, preview/** and non-branches are refused before asking GitHub', () => {
    for (const [branch, repo] of [['500', undefined], ['403', undefined], ['', undefined], ['not a commit', undefined], ['404', '404'], [SHA, '500']]) {
      expect(headCheck('refs/heads/fix-x', branch, repo), `${branch} ${repo}`).toMatchObject({ status: 1, output: '' });
    }
    for (const ref of [MAIN, NEXT, 'refs/tags/v1', 'refs/pull/1/merge', '']) expect(headCheck(ref), ref).toMatchObject({ status: 1, output: '', calls: [] });
  });

  it('checks the Dev branch rule first in verify, on Dev branches only', () => {
    const steps = jobs.verify.steps;
    const dev = steps.find(step => step.name === 'Dev branch');
    expect(steps.indexOf(dev)).toBe(steps.findIndex(step => step.run === 'npm ci --ignore-scripts') + 1);
    expect(dev).toEqual({ name: 'Dev branch', if: "needs.target.outputs.channel == 'dev'", env: { TOOL_DIR: '${{ inputs.tool-dir }}' }, run: 'npx --no-install illustrata-release validate --dir "$TOOL_DIR" --channel-from-ref' });
  });
});

describe('workflow rules (every workflow in this repository)', () => {
  const files = readdirSync(join(SDK, '.github/workflows')).filter(name => /\.ya?ml$/.test(name));
  const loaded = files.map(name => ({ name, text: readFileSync(join(SDK, '.github/workflows', name), 'utf8') })).map(file => ({ ...file, doc: yaml.load(file.text) }));

  it('free text reaches shell only through env: no ${{ }} inside any run:', () => {
    for (const { name, doc } of loaded) {
      for (const [jobName, job] of Object.entries(doc.jobs)) {
        for (const step of job.steps ?? []) if (step.run !== undefined) expect(step.run, `${name} ${jobName} ${step.name ?? ''}`).not.toContain('${{');
      }
    }
  });

  it('every action is pinned to a full commit SHA with a version comment', () => {
    for (const { name, text } of loaded) {
      for (const line of text.split('\n')) {
        const match = /^\s*-?\s*uses:\s*(\S+)(.*)$/.exec(line);
        if (!match || line.trimStart().startsWith('#')) continue;
        expect(match[1], `${name}: ${line.trim()}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
        expect(match[2], `${name}: ${line.trim()}`).toMatch(/^\s+# v\d+\.\d+\.\d+$/);
      }
    }
  });

  it('id-token: write only on jobs that assume a role (or publish to npm), never at workflow level; no secrets; never pull_request_target', () => {
    for (const { name, text, doc } of loaded) {
      expect(doc.permissions?.['id-token'], name).toBeUndefined();
      expect(doc.on?.workflow_call?.secrets, name).toBeUndefined();
      expect(text, name).not.toMatch(/pull_request_target:/);
      expect(text, name).not.toMatch(/secrets\./);
      for (const [jobName, job] of Object.entries(doc.jobs)) {
        const assumes = (job.steps ?? []).some(step => step.uses?.startsWith('aws-actions/configure-aws-credentials@'));
        // npm trusted publishing (npm-publish.yml) is the one other OIDC user.
        const npmPublish = (job.steps ?? []).some(step => /^npm publish\b/.test(step.run ?? ''));
        expect(job.permissions?.['id-token'] === 'write', `${name} ${jobName}`).toBe(assumes || npmPublish);
        // No install scripts on a runner that holds credentials.
        if (assumes) for (const step of job.steps) if (/\bnpm (ci|install|i)\b/.test(step.run ?? '')) expect(step.run, `${name} ${jobName}`).toMatch(/--ignore-scripts/);
      }
    }
  });
});

describe('documented callers', () => {
  // What the PDF toolkit's workflow check accepts for a UI publish caller:
  // on push to main and preview/** (or main only) plus optional
  // workflow_dispatch, and every `with` value literal text or exactly
  // ${{ vars.NAME }} with NAME not starting DEFINITION_.
  const snippets = [];
  for (const file of ['README.md', ...readdirSync(join(SDK, 'docs')).map(name => `docs/${name}`)]) {
    const text = readFileSync(join(SDK, file), 'utf8');
    for (const match of text.matchAll(/```ya?ml\n([\s\S]*?)```/g)) snippets.push({ file, yaml: match[1] });
  }
  for (const name of readdirSync(join(SDK, '.github/workflows'))) {
    const header = [];
    for (const line of readFileSync(join(SDK, '.github/workflows', name), 'utf8').split('\n')) {
      if (!line.startsWith('#')) break;
      header.push(line.replace(/^# ?/, ''));
    }
    // The example caller: from its first top-level key to the next blank line, dedented.
    const start = header.findIndex(line => /^\s*(name|on):/.test(line));
    if (start === -1) continue;
    const indent = header[start].length - header[start].trimStart().length;
    const end = header.findIndex((line, index) => index > start && !line.trim());
    snippets.push({ file: name, yaml: header.slice(start, end === -1 ? undefined : end).map(line => line.slice(indent)).join('\n') });
  }
  const parsed = snippets.map(snippet => {
    try { return { ...snippet, doc: yaml.load(snippet.yaml) }; } catch { return { ...snippet, doc: null }; }
  });
  const callers = workflowName => parsed.filter(({ doc }) => doc?.jobs && Object.values(doc.jobs).some(job => typeof job?.uses === 'string' && job.uses.includes(`/client-sdk/.github/workflows/${workflowName}@`)));

  const DEV_BRANCHES = ['**', '!main', '!preview/**', '!gh-readonly-queue/**', '!dependabot/**', '!renovate/**'];

  it('every publish caller with triggers runs only on main and preview/** (or main only), or on the Dev branches, plus optional workflow_dispatch; never with path filters', () => {
    const publish = callers('publish-release.yml').filter(({ doc }) => doc.on);
    expect(publish.map(({ file }) => file).sort()).toEqual(['docs/CLIENT_REPO_SETUP.md', 'docs/CLIENT_REPO_SETUP.md', 'docs/CLIENT_REPO_SETUP.md', 'publish-release.yml']);
    for (const { file, doc } of publish) {
      const { workflow_dispatch: dispatch, ...rest } = doc.on;
      expect(dispatch ?? null, file).toBeNull();
      expect(Object.keys(rest), file).toEqual(['push']);
      expect(Object.keys(rest.push), file).toEqual(['branches']);
      expect([['main', 'preview/**'], ['main'], DEV_BRANCHES], file).toContainEqual(rest.push.branches);
    }
    expect(publish.some(({ doc }) => doc.on.push.branches.includes('preview/**'))).toBe(true);
    expect(publish.some(({ doc }) => JSON.stringify(doc.on.push.branches) === JSON.stringify(DEV_BRANCHES))).toBe(true);
  });

  it('a Dev publish caller passes dev-role-arn from ILLUSTRATA_DEV_PUBLISH_ROLE_ARN and no workflow-level cancel-in-progress; only Dev callers pass it', () => {
    let dev = 0;
    for (const { file, doc } of callers('publish-release.yml')) {
      const onDev = JSON.stringify(doc.on?.push?.branches) === JSON.stringify(DEV_BRANCHES);
      for (const job of Object.values(doc.jobs)) {
        if (!job?.uses?.includes('publish-release.yml')) continue;
        expect(job.with?.['dev-role-arn'] !== undefined, file).toBe(onDev);
        if (!onDev) continue;
        dev += 1;
        expect(job.with['dev-role-arn'], file).toBe('${{ vars.ILLUSTRATA_DEV_PUBLISH_ROLE_ARN }}');
        // A manual run on main or preview/** publishes nothing.
        expect(job.if, file).toBe("vars.ILLUSTRATA_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')");
        expect(job.with['preview-role-arn'], file).toBeUndefined();
        expect(job.uses, file).toMatch(/@v0\.(?:[89]|[1-9]\d+)\.\d+$|@v[1-9]/);
      }
      if (onDev) expect(doc.concurrency?.['cancel-in-progress'] ?? false, file).toBe(false);
    }
    expect(dev).toBeGreaterThanOrEqual(1);
  });

  it('every publish caller passes literal text or exactly ${{ vars.NAME }} (never DEFINITION_*), and preview-role-arn from ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN', () => {
    const publish = callers('publish-release.yml');
    let preview = 0;
    for (const { file, doc } of publish) {
      for (const job of Object.values(doc.jobs)) {
        if (!job?.uses?.includes('publish-release.yml')) continue;
        for (const [key, value] of Object.entries(job.with ?? {})) {
          const variable = typeof value === 'string' ? /^\$\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(value)?.[1] : undefined;
          const literal = typeof value !== 'string' || !value.includes('${{');
          expect(variable !== undefined || literal, `${file}: ${key}`).toBe(true);
          expect(variable ?? '', `${file}: ${key}`).not.toMatch(/^DEFINITION_/i);
        }
        if (job.with?.['preview-role-arn'] !== undefined) {
          preview += 1;
          expect(job.with['preview-role-arn'], file).toBe('${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}');
          expect(job.with['role-arn'], file).toBe('${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}');
        }
      }
    }
    expect(preview).toBeGreaterThanOrEqual(2);
  });

  it('CI callers with triggers run on pushes to main and preview/**', () => {
    const ci = callers('client-ci.yml').filter(({ doc }) => doc.on);
    expect(ci.length).toBeGreaterThanOrEqual(2);
    for (const { file, doc } of ci) expect(doc.on.push.branches, file).toEqual(['main', 'preview/**']);
  });
});

describe('a build never reads the channel implicitly', () => {
  it('a build on a preview branch without a channel option is the plain name', async () => {
    const result = await buildRelease({ root: FIXTURE, sourceCommit: COMMIT, env: { GITHUB_REF: NEXT }, write: false, logLevel: 'silent' });
    expect(result.release.embedType).toBe('fixture--tailwind-client');
  });
});

describe('client-ci.yml preview channel build', () => {
  const workflow = yaml.load(readFileSync(join(SDK, '.github/workflows/client-ci.yml'), 'utf8'));
  const steps = workflow.jobs.tool.steps;
  const step = steps.find(candidate => candidate.name === 'Preview channel build');
  // A stub npx that records its arguments, so the script runs without the SDK.
  const stubDir = tempDir();
  writeFileSync(join(stubDir, 'npx'), '#!/bin/sh\necho "npx $*" >> "$NPX_LOG"\n', { mode: 0o755 });
  const runStep = env => {
    const log = join(tempDir(), 'npx.log');
    writeFileSync(log, '');
    const result = runWorkflowScript(step.run, { NPX_LOG: log, TOOL_DIR: 'ui/illustration', BASE_REF: '', ...env }, stubDir);
    return { ...result, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };

  it('runs after the plain release check and takes the channel only from the ref or the pull request base', () => {
    expect(steps.indexOf(step)).toBe(steps.findIndex(candidate => candidate.name === 'Release build and smoke test') + 1);
    expect(step.env).toEqual({ TOOL_DIR: '${{ matrix.tool }}', EVENT: '${{ github.event_name }}', REF: '${{ github.ref }}', BASE_REF: '${{ github.base_ref }}' });
    expect(step.run).not.toMatch(/inputs\./);
  });

  it('validates and smoke-tests the channel build on a push to preview/<channel> and a pull request into it', () => {
    const expected = ['npx --no-install illustrata-release validate --dir ui/illustration --channel next', 'npx --no-install illustrata-check release --dir ui/illustration --channel next'];
    expect(runStep({ EVENT: 'push', REF: 'refs/heads/preview/next' }).calls).toEqual(expected);
    expect(runStep({ EVENT: 'pull_request', REF: 'refs/pull/5/merge', BASE_REF: 'preview/next' }).calls).toEqual(expected);
    // An unknown channel reaches the SDK, which refuses it.
    expect(runStep({ EVENT: 'push', REF: 'refs/heads/preview/beta' }).calls[0]).toMatch(/--channel beta$/);
  });

  it('does nothing elsewhere', () => {
    for (const env of [
      { EVENT: 'push', REF: 'refs/heads/main' },
      { EVENT: 'pull_request', REF: 'refs/pull/5/merge', BASE_REF: 'main' },
      { EVENT: 'push', REF: 'refs/tags/v1.0.0' },
      { EVENT: 'push', REF: 'refs/heads/feature/preview/next' },
      { EVENT: 'workflow_dispatch', REF: 'refs/heads/fix/x' },
    ]) {
      const result = runStep(env);
      expect(result.status, JSON.stringify(env)).toBe(0);
      expect(result.calls, JSON.stringify(env)).toEqual([]);
    }
  });

  it('the SDK refuses an unknown channel in that step', () => {
    const result = cli('illustrata-release.mjs', FIXTURE, ['validate', '--channel', 'beta']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unknown release channel "beta". Known channels: next/);
  });
});
