// Release channels: a preview branch, or any other branch for the Dev lane,
// publishes its builds under their own release names, so that work can never
// reach production.
//
//   main                 publishes  <clientKey>--<tool>             (plain, Live)
//   preview/<channel>    publishes  <clientKey>--<channel>--<tool>  (channel name)
//   any other branch     publishes  <clientKey>--dev--<tool>        (Dev build)
//
// The grammar mirrors the platform's `packages/db/src/release-names.ts`
// (Illustrata monorepo): the channel is written right after the client key, so
// the S3 rule `<clientKey>--<channel>--*` covers exactly that channel. A name
// is a channel name if and only if the part after its client key starts with
// a channel-shaped segment followed by `--`. Keep KNOWN_RELEASE_CHANNELS equal
// to the platform's list: staging refuses to register a name whose channel it
// does not know.
//
// `dev` is the branch channel. Every branch except `main` and `preview/**`
// shares the one Dev name per tool; the branch is kept apart by a small hashed
// file in the release (assets/build-source.json), so each branch has its own
// release ID and the portal can switch a Dev tool between branches.
//
// The channel is never read implicitly. A build is plain unless it is given
// `--channel <name>` (with `--branch <name>` for dev), or `--channel-from-ref`,
// which derives both from GITHUB_REF (the publish workflow uses that). The
// publisher always derives the channel from GITHUB_REF and refuses a release
// whose name does not match.

/** The channels the platform registers in staging. One reviewed line per
 * channel, added on the platform first. */
export const KNOWN_RELEASE_CHANNELS = Object.freeze(['next', 'dev']);
/** The branch channel: builds from any branch but main and preview/**. */
export const DEV_CHANNEL = 'dev';
/** The channels published from a `preview/<channel>` branch. */
export const PREVIEW_RELEASE_CHANNELS = Object.freeze(KNOWN_RELEASE_CHANNELS.filter(channel => channel !== DEV_CHANNEL));
/** A channel: a lower-case letter, then up to 15 lower-case letters or digits. */
export const RELEASE_CHANNEL_PATTERN = /^[a-z][a-z0-9]{0,15}$/;
export const MAIN_CHANNEL = 'main';
export const MAIN_REF = 'refs/heads/main';
export const PREVIEW_REF_PREFIX = 'refs/heads/preview/';
export const BRANCH_REF_PREFIX = 'refs/heads/';
/** The file that keeps one branch's Dev build apart from another's. */
export const BUILD_SOURCE_PATH = 'assets/build-source.json';
/** A tool key in a new release name: no `--` inside. */
const KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// The platform's parse (release-names.ts): anything under
// `<clientKey>--<channel>--` belongs to that channel.
const CHANNEL_NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)--([a-z][a-z0-9]{0,15})--(.*)$/s;

const DEV_LEAVE_OUT = ' Leave this tool out of the repository\'s Dev workflow (ui-dev.yml): it cannot have Dev builds.';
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

// The Dev branch rule. The same function, the same messages and the same
// test table are in the platform (release-names.ts) and the PDF toolkit.
const DEV_REFUSED_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const DEV_REFUSED_CHARACTERS_GLOBAL = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;
export const MAX_DEV_BRANCH_LENGTH = 200;

/** `text` with every character the Dev rule refuses written as \u{hex}. */
export function escapeRefusedCharacters(text) {
  return String(text).replace(DEV_REFUSED_CHARACTERS_GLOBAL, char => `\\u{${char.codePointAt(0).toString(16)}}`);
}

/** `text` without the characters the Dev rule refuses (for display text such
 * as a commit title, which must not fail a Dev build). */
export function stripRefusedCharacters(text) {
  return String(text).replace(DEV_REFUSED_CHARACTERS_GLOBAL, '');
}

/** Why `ref` cannot publish a Dev build, or null when it can. */
export function devRefProblem(ref) {
  if (typeof ref !== 'string' || !ref.startsWith(BRANCH_REF_PREFIX)) return 'only a branch (refs/heads/<branch>) publishes a Dev build';
  const branch = ref.slice(BRANCH_REF_PREFIX.length);
  if (branch.length < 1 || branch.length > MAX_DEV_BRANCH_LENGTH) return `a branch name is 1 to ${MAX_DEV_BRANCH_LENGTH} characters`;
  if (branch === 'main') return 'main publishes Live builds';
  if (branch.startsWith('preview/')) return 'preview/ branches publish channel builds';
  if (DEV_REFUSED_CHARACTERS.test(branch)) return 'it contains a control, format (bidirectional or zero-width), surrogate or line or paragraph separator character';
  return null;
}

/** The message for a ref the Dev rule refuses, or null. */
export function devRefRefusal(ref) {
  const problem = devRefProblem(ref);
  if (problem === null) return null;
  const branch = typeof ref === 'string' && ref.startsWith(BRANCH_REF_PREFIX) ? ref.slice(BRANCH_REF_PREFIX.length) : String(ref ?? '');
  return `Branch "${escapeRefusedCharacters(branch)}" cannot publish a Dev build: ${problem}. Rename the branch and push again.`;
}

/** Throws unless `ref` may publish a Dev build. Returns the branch name. */
export function assertDevRef(ref) {
  const refusal = devRefRefusal(ref);
  if (refusal) throw new Error(refusal);
  return ref.slice(BRANCH_REF_PREFIX.length);
}

/** The branch of a Dev ref, for messages: refused characters escaped. */
export function displayBranch(ref) {
  return escapeRefusedCharacters(String(ref).startsWith(BRANCH_REF_PREFIX) ? String(ref).slice(BRANCH_REF_PREFIX.length) : String(ref));
}

/** The exact bytes of a Dev build's branch identity file. */
export function buildSourceBytes(ref) {
  assertDevRef(ref);
  return Buffer.from(`${JSON.stringify({ version: 1, ref })}\n`, 'utf8');
}

/** The ref a branch identity file holds; throws unless its bytes are exactly
 * what buildSourceBytes writes for a ref the Dev rule accepts. */
export function buildSourceRef(bytes) {
  let value;
  try { value = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new Error(`Invalid ${BUILD_SOURCE_PATH}`); }
  if (!value || typeof value !== 'object' || typeof value.ref !== 'string' || devRefProblem(value.ref) !== null || !buildSourceBytes(value.ref).equals(Buffer.from(bytes))) {
    throw new Error(`Invalid ${BUILD_SOURCE_PATH}: it must be exactly {"version":1,"ref":"refs/heads/<branch>"} and a newline, for a branch that may publish Dev builds`);
  }
  return value.ref;
}

/**
 * What a git ref publishes: `{ channel: null }` for `refs/heads/main`,
 * `{ channel }` for `refs/heads/preview/<channel>`, `{ channel: 'dev', ref }`
 * for any other branch the Dev rule accepts. Tags, pull request refs and a
 * missing ref are refused.
 */
export function releaseTargetFromRef(ref) {
  if (ref === MAIN_REF) return { channel: null, ref: null };
  if (typeof ref === 'string' && ref.startsWith(PREVIEW_REF_PREFIX)) {
    const channel = ref.slice(PREVIEW_REF_PREFIX.length);
    if (channel === DEV_CHANNEL) throw new Error(`Ref ${ref} is not a preview channel branch: Dev builds publish from any branch other than main and preview/** (rename the branch, for example to dev-<topic>)`);
    try {
      return { channel: assertReleaseChannel(channel), ref: null };
    } catch (error) {
      throw new Error(`Ref ${ref} is not a preview channel branch: ${error.message}`);
    }
  }
  if (typeof ref === 'string' && ref.startsWith(BRANCH_REF_PREFIX)) {
    assertDevRef(ref);
    return { channel: DEV_CHANNEL, ref };
  }
  throw new Error(`Releases publish only from branches: refs/heads/main (plain names), refs/heads/preview/<channel> (known channels: ${PREVIEW_RELEASE_CHANNELS.join(', ')}) or any other branch (Dev builds); this run is on ${ref ? JSON.stringify(escapeRefusedCharacters(ref)) : 'no ref (GITHUB_REF is not set)'}`);
}

/**
 * The channel a git ref publishes to: null for `refs/heads/main`, the channel
 * for `refs/heads/preview/<channel>`, `dev` for any other branch the Dev rule
 * accepts. Every other ref (a tag, a pull request ref) is refused.
 */
export function channelFromRef(ref) {
  return releaseTargetFromRef(ref).channel;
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
    throw new Error(`${embedType} has no "${prefix}" prefix (a grandfathered name), so it cannot have channel builds. A channel build needs a name <clientKey>--<tool>.${channel === DEV_CHANNEL ? DEV_LEAVE_OUT : ''}`);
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
    throw new Error(`${manifest.embedType} has a server module (api.entry); a "${channel}" channel build cannot publish one (assets/server/* is refused for channel builds). Build it from main only.${channel === DEV_CHANNEL ? DEV_LEAVE_OUT : ''}`);
  }
  return { ...manifest, embedType };
}

/**
 * What a command builds, from its options: `{ channel, ref }`. `channel`
 * names one (`dev` also needs `branch`, the branch its identity file holds);
 * `fromRef` derives both from `env.GITHUB_REF`; neither means a plain build.
 * `ref` is `refs/heads/<branch>` for a Dev build and null otherwise.
 */
export function resolveReleaseTarget({ channel, branch, fromRef = false, env = process.env } = {}) {
  if (channel !== undefined && fromRef) throw new Error('Give --channel or --channel-from-ref, not both');
  if (branch !== undefined && fromRef) throw new Error('--branch applies only with --channel dev; --channel-from-ref takes the branch from GITHUB_REF');
  if (fromRef) return releaseTargetFromRef(env.GITHUB_REF);
  if (channel === undefined) {
    if (branch !== undefined) throw new Error('--branch applies only with --channel dev');
    return { channel: null, ref: null };
  }
  assertReleaseChannel(channel);
  if (channel !== DEV_CHANNEL) {
    if (branch !== undefined) throw new Error('--branch applies only with --channel dev');
    return { channel, ref: null };
  }
  if (branch === undefined) throw new Error('--channel dev needs --branch <name>: a Dev build records the branch it was built from');
  const ref = `${BRANCH_REF_PREFIX}${branch}`;
  assertDevRef(ref);
  return { channel, ref };
}

/**
 * The channel a command builds for, from its options: `channel` names one;
 * `fromRef` derives it from `env.GITHUB_REF`; neither means a plain build.
 * A Dev build also needs its branch: use resolveReleaseTarget.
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
 * `preview/<channel>` publishes only `<clientKey>--<channel>--<tool>`, any
 * other branch only `<clientKey>--dev--<tool>`, and neither a server module.
 * Returns the channel (null for main).
 */
export function assertPublishableFromRef({ ref, embedType, clientKey, hasServerModule }) {
  const refChannel = channelFromRef(ref);
  const parsed = parseChannelName(embedType);
  if (refChannel === null) {
    if (parsed) throw new Error(`${embedType} is a "${parsed.channel}" channel name; main publishes only plain names (<clientKey>--<tool>). ${parsed.channel === DEV_CHANNEL ? 'Dev builds publish from any branch other than main and preview/**.' : `Channel builds publish from preview/${parsed.channel}.`}`);
    return null;
  }
  if (!parsed) throw new Error(`${embedType} is a plain name; ${ref} publishes only "${refChannel}" channel names (<clientKey>--${refChannel}--<tool>). Plain names publish from main.`);
  if (parsed.channel !== refChannel) throw new Error(`${embedType} is a "${parsed.channel}" channel name, but this run is on ${ref}, which publishes only "${refChannel}" names`);
  if (parsed.clientKey !== clientKey || !KEY_PATTERN.test(parsed.tool)) throw new Error(`${embedType} is not ${clientKey}--${refChannel}--<tool>`);
  if (hasServerModule) throw new Error(`${embedType} carries a server module; channel builds may not publish assets/server/*`);
  return refChannel;
}
