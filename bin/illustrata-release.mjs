#!/usr/bin/env node
// illustrata-release validate | build | publish
import { resolve } from 'node:path';
import { parseArgs, runCli } from '../lib/args.mjs';
import { calculatorDescriptor, namespaceWarnings, publicationEnabled, readManifest } from '../lib/descriptor.mjs';
import { loadIllustrataConfig, loadRepoLayout } from '../lib/config.mjs';
import { sourceVerifier } from '../lib/checks/sources.mjs';
import { assertToolOutsideLayout } from '../lib/checks/tools.mjs';
import { buildRelease } from '../lib/build.mjs';
import { publishRelease } from '../lib/publish.mjs';
import { SDK_VERSION } from '../lib/sdk.mjs';
import { applyChannel, displayBranch, KNOWN_RELEASE_CHANNELS, resolveReleaseTarget, sourceNameProblem } from '../lib/channel.mjs';

const USAGE = `illustrata-release ${SDK_VERSION}

Usage:
  illustrata-release validate [--dir <tool dir>] [--channel <name> [--branch <name>] | --channel-from-ref]
  illustrata-release build    [--dir <tool dir>] [--out <dir>] [--source-commit <sha>]
                              [--require-publication] [--no-version-stamp]
                              [--channel <name> [--branch <name>] | --channel-from-ref]
                              [--merge-source]
  illustrata-release publish  [<releases dir>] [--bucket <name>]

validate  Checks calculator.manifest.json and illustrata.config against the platform's rules.
build     Builds widget.js, assets/calculator.json and release.json under
          <out>/<embedType>/<releaseId>/ (default out: dist/widget-releases).
          Every file the build read must come from the tool, the shared and
          contracts folders, node_modules or the SDK runtime: an error when
          illustrata.config sets layout, a warning otherwise.
publish   Uploads one built release to the staging bucket with write-once requests.
          Needs AWS credentials for this repository's publish role, GITHUB_SHA,
          GITHUB_REF and the bucket from --bucket or ILLUSTRATA_RELEASE_BUCKET.
          From refs/heads/main it publishes only plain names; from
          refs/heads/preview/<channel> only <clientKey>--<channel>--<tool>;
          from any other branch only that branch's <clientKey>--dev--<tool>.

Channels: without an option a build is the manifest's plain name
(<clientKey>--<tool>), whatever branch it runs on. --channel next builds
<clientKey>--next--<tool>; --channel dev --branch <name> builds
<clientKey>--dev--<tool> for that branch (assets/build-source.json names it,
so each branch has its own release ID); --channel-from-ref takes both from
GITHUB_REF (refs/heads/main: none; refs/heads/preview/<channel>: that channel;
any other branch: dev; tags and pull request refs are refused).
Known channels: ${KNOWN_RELEASE_CHANNELS.join(', ')}.

--merge-source (plain builds only): when the source commit is a merge, record
its second parent, and the merged branch when the merge title names one of
this repository's own branches (GITHUB_REPOSITORY_OWNER), as
mergedFrom in release.json. Information only; the release ID is unchanged.`;

runCli(async (argv) => {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === 'help') { console.log(USAGE); return 0; }

  if (command === 'validate') {
    const { flags } = parseArgs(rest, { strings: ['dir', 'channel', 'branch'], booleans: ['channel-from-ref'] });
    const dir = resolve(flags.dir ?? '.');
    assertToolOutsideLayout(flags.dir ?? '.', await loadRepoLayout(process.cwd()));
    const { channel, ref } = resolveReleaseTarget({ channel: flags.channel, branch: flags.branch, fromRef: flags.channelFromRef });
    const source = readManifest(dir);
    const nameProblem = sourceNameProblem(source);
    if (nameProblem) throw new Error(nameProblem);
    const manifest = applyChannel(source, channel);
    const descriptor = calculatorDescriptor(manifest);
    const { path } = await loadIllustrataConfig(dir, process.cwd());
    for (const warning of namespaceWarnings(manifest)) console.warn(`Warning: ${warning}`);
    console.log(`Valid: ${descriptor.embedType}${channel ? ` (channel ${channel} of ${source.embedType}${ref ? `, branch ${displayBranch(ref)}` : ''})` : ''} (${descriptor.integration.type}; ${descriptor.deliveryModes.join(', ')}; publication.independent=${publicationEnabled(manifest)})${path ? `; config ${path}` : '; no illustrata.config'}`);
    return 0;
  }

  if (command === 'build') {
    const { flags } = parseArgs(rest, { strings: ['dir', 'out', 'source-commit', 'channel', 'branch'], booleans: ['require-publication', 'version-stamp', 'channel-from-ref', 'merge-source'] });
    const root = process.cwd();
    const { channel, ref } = resolveReleaseTarget({ channel: flags.channel, branch: flags.branch, fromRef: flags.channelFromRef });
    const layout = await loadRepoLayout(root);
    assertToolOutsideLayout(flags.dir ?? '.', layout);
    const verifySources = sourceVerifier({ repoRoot: root, toolDir: resolve(root, flags.dir ?? '.'), layout });
    const result = await buildRelease({ dir: flags.dir, outDir: flags.out, sourceCommit: flags.sourceCommit, requirePublication: flags.requirePublication, versionStamp: flags.versionStamp, verifySources, channel, ...(ref ? { ref } : {}), ...(flags.mergeSource ? { mergeSource: true } : {}) });
    for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
    console.log(JSON.stringify({ directory: result.directory, embedType: result.release.embedType, channel, ...(ref ? { ref } : {}), releaseId: result.release.releaseId, integrity: result.release.integrity, sizeBytes: result.bytes.length, ...(result.release.mergedFrom ? { mergedFrom: result.release.mergedFrom } : {}) }, null, 2));
    return 0;
  }

  if (command === 'publish') {
    const { flags, positionals } = parseArgs(rest, { strings: ['bucket'] });
    publishRelease({
      releasesRoot: positionals[0] ?? 'dist/widget-releases',
      bucket: flags.bucket ?? process.env.ILLUSTRATA_RELEASE_BUCKET ?? process.env.CALCULATOR_CANDIDATE_BUCKET,
      expectedCommit: process.env.GITHUB_SHA,
      ref: process.env.GITHUB_REF,
    });
    return 0;
  }

  console.error(`Unknown command "${command}".\n\n${USAGE}`);
  return 1;
});
