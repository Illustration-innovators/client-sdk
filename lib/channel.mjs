// Release channels: a preview branch publishes its builds under their own
// release names, so preview work can never reach production.
//
//   main                 publishes  <clientKey>--<tool>             (plain)
//   preview/<channel>    publishes  <clientKey>--<channel>--<tool>  (channel name)
//
// The grammar mirrors the platform's `packages/db/src/release-names.ts`
// (Illustrata monorepo): the channel is written right after the client key, so
// the S3 rule `<clientKey>--<channel>--*` covers exactly that channel. A name
// is a channel name if and only if the part after its client key starts with
// a channel-shaped segment followed by `--`. Keep KNOWN_RELEASE_CHANNELS equal
// to the platform's list: staging refuses to register a name whose channel it
// does not know.
//
// The channel is never read implicitly. A build is plain unless it is given
// `--channel <name>`, or `--channel-from-ref`, which derives it from
// GITHUB_REF (the publish workflow uses that). The publisher always derives
// the channel from GITHUB_REF and refuses a release whose name does not match.

/** The channels the platform registers in staging. One reviewed line per
 * channel, added on the platform first. */
export const KNOWN_RELEASE_CHANNELS = Object.freeze(['next']);
/** A channel: a lower-case letter, then up to 15 lower-case letters or digits. */
export const RELEASE_CHANNEL_PATTERN = /^[a-z][a-z0-9]{0,15}$/;
export const MAIN_CHANNEL = 'main';
export const MAIN_REF = 'refs/heads/main';
export const PREVIEW_REF_PREFIX = 'refs/heads/preview/';
/** A tool key in a new release name: no `--` inside. */
const KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// The platform's parse (release-names.ts): anything under
// `<clientKey>--<channel>--` belongs to that channel.
const CHANNEL_NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)--([a-z][a-z0-9]{0,15})--(.*)$/s;

const knownList = () => KNOWN_RELEASE_CHANNELS.join(', ');

/** Throws unless `channel` is a channel a build may use. Returns it. */
export function assertReleaseChannel(channel) {
  if (typeof channel !== 'string' || !RELEASE_CHANNEL_PATTERN.test(channel)) {
    throw new Error(`Invalid release channel ${JSON.stringify(channel)}: a channel is a lower-case letter, then up to 15 lower-case letters or digits (known channels: ${knownList()})`);
  }
  if (channel === MAIN_CHANNEL) throw new Error('"main" is not a release channel: main publishes plain names (<clientKey>--<tool>); build without a channel');
  if (!KNOWN_RELEASE_CHANNELS.includes(channel)) {
    throw new Error(`Unknown release channel "${channel}". Known channels: ${knownList()}. A new channel is added on the Illustrata platform first, then in this SDK.`);
  }
  return channel;
}

/**
 * The channel a git ref publishes to: null for `refs/heads/main`, the channel
 * for `refs/heads/preview/<channel>`. Every other ref (another branch, a tag,
 * a pull request ref) is refused.
 */
export function channelFromRef(ref) {
  if (ref === MAIN_REF) return null;
  if (typeof ref === 'string' && ref.startsWith(PREVIEW_REF_PREFIX)) {
    const channel = ref.slice(PREVIEW_REF_PREFIX.length);
    try {
      return assertReleaseChannel(channel);
    } catch (error) {
      throw new Error(`Ref ${ref} is not a preview channel branch: ${error.message}`);
    }
  }
  throw new Error(`Releases publish only from refs/heads/main or refs/heads/preview/<channel> (known channels: ${knownList()}); this run is on ${ref ? JSON.stringify(ref) : 'no ref (GITHUB_REF is not set)'}`);
}

/** The parts of a channel release name, or null for a plain name. */
export function parseChannelName(name) {
  const match = typeof name === 'string' ? CHANNEL_NAME.exec(name) : null;
  return match ? { clientKey: match[1], channel: match[2], tool: match[3] } : null;
}

/** The channel a release name carries, as the platform reads it; null for a plain name. */
export function releaseNameChannel(name) {
  return parseChannelName(name)?.channel ?? null;
}

/**
 * Problem with a source manifest's embedType for any build, or null. A source
 * manifest always holds the plain name: the build adds the channel. A name the
 * platform would read as a channel name (`<clientKey>--<word>--<rest>`) could
 * never reach production.
 */
export function sourceNameProblem(manifest) {
  const parsed = parseChannelName(manifest.embedType);
  if (!parsed) return null;
  return `embedType "${manifest.embedType}" reads as a "${parsed.channel}" channel name (<clientKey>--<channel>--<tool>), which production refuses. The manifest holds the plain name, <clientKey>--<tool> with no "--" inside <tool>; a preview branch adds its channel at build time.`;
}

/** The release name a channel build of `manifest` publishes under. */
export function channelReleaseName(manifest, channel) {
  assertReleaseChannel(channel);
  const { embedType, clientKey } = manifest;
  const prefix = `${clientKey}--`;
  if (!embedType.startsWith(prefix)) {
    throw new Error(`${embedType} has no "${prefix}" prefix (a grandfathered name), so it cannot have channel builds. A channel build needs a name <clientKey>--<tool>.`);
  }
  const problem = sourceNameProblem(manifest);
  if (problem) throw new Error(problem);
  const tool = embedType.slice(prefix.length);
  if (!KEY_PATTERN.test(tool)) {
    throw new Error(`${embedType}: a channel build needs a name <clientKey>--<tool> where <tool> is lower-case words joined by single hyphens, with no "--" inside`);
  }
  const name = `${clientKey}--${channel}--${tool}`;
  if (name.length > 101) throw new Error(`${name} is longer than 101 characters; the "${channel}" channel cannot be added to ${embedType}`);
  return name;
}

/**
 * The manifest a channel build uses: the same manifest with the channel
 * release name as its embedType. clientKey, calculatorKey, displayName and
 * description are unchanged (the portal labels the channel itself). A server
 * module (`api.entry`) is refused: preview roles may not write one.
 */
export function applyChannel(manifest, channel) {
  if (channel === null || channel === undefined) return manifest;
  const embedType = channelReleaseName(manifest, channel);
  if (manifest.api !== undefined) {
    throw new Error(`${manifest.embedType} has a server module (api.entry); a "${channel}" channel build cannot publish one (assets/server/* is refused for channel builds). Build it from main only.`);
  }
  return { ...manifest, embedType };
}

/**
 * The channel a command builds for, from its options: `channel` names one;
 * `fromRef` derives it from `env.GITHUB_REF`; neither means a plain build.
 */
export function resolveChannel({ channel, fromRef = false, env = process.env } = {}) {
  if (channel !== undefined && fromRef) throw new Error('Give --channel or --channel-from-ref, not both');
  if (fromRef) return channelFromRef(env.GITHUB_REF);
  if (channel === undefined) return null;
  return assertReleaseChannel(channel);
}

/**
 * Throws unless a release named `embedType` (with `clientKey`, and a server
 * module or not) may be published from `ref`: main publishes plain names only;
 * `preview/<channel>` publishes only `<clientKey>--<channel>--<tool>` and no
 * server module. Returns the channel (null for main).
 */
export function assertPublishableFromRef({ ref, embedType, clientKey, hasServerModule }) {
  const refChannel = channelFromRef(ref);
  const parsed = parseChannelName(embedType);
  if (refChannel === null) {
    if (parsed) throw new Error(`${embedType} is a "${parsed.channel}" channel name; main publishes only plain names (<clientKey>--<tool>). Channel builds publish from preview/${parsed.channel}.`);
    return null;
  }
  if (!parsed) throw new Error(`${embedType} is a plain name; ${ref} publishes only "${refChannel}" channel names (<clientKey>--${refChannel}--<tool>). Plain names publish from main.`);
  if (parsed.channel !== refChannel) throw new Error(`${embedType} is a "${parsed.channel}" channel name, but this run is on ${ref}, which publishes only "${refChannel}" names`);
  if (parsed.clientKey !== clientKey || !KEY_PATTERN.test(parsed.tool)) throw new Error(`${embedType} is not ${clientKey}--${refChannel}--<tool>`);
  if (hasServerModule) throw new Error(`${embedType} carries a server module; channel builds may not publish assets/server/*`);
  return refChannel;
}
