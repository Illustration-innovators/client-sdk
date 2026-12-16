import { execFileSync } from 'node:child_process';

// git's stderr is captured rather than printed; a failure's message still
// carries it.
const quietGit = (args, directory) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** True when `directory` is in a git repository whose HEAD has no commit yet. */
function hasNoCommits(directory) {
  try {
    quietGit(['rev-parse', '--git-dir'], directory);
  } catch {
    return false;
  }
  try {
    quietGit(['rev-parse', '--verify', '--quiet', 'HEAD'], directory);
    return false;
  } catch {
    return true;
  }
}

function headCommit(directory) {
  try {
    return quietGit(['rev-parse', 'HEAD'], directory).trim();
  } catch (error) {
    if (hasNoCommits(directory)) {
      throw new Error('A release build needs at least one commit: the release records its source commit. Commit first.');
    }
    throw error;
  }
}

export function sourceCommitFor(directory, env = process.env) {
  const commit = env.GITHUB_SHA || headCommit(directory);
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Full source commit required (40 hex characters)');
  return commit;
}

export function commitMessageFor(directory, commit, env = process.env) {
  if (env.GITHUB_ACTIONS !== 'true') return '';
  return execFileSync('git', ['log', '-1', '--format=%B', commit], { cwd: directory, encoding: 'utf8' }).trim();
}

// Merge titles that name the merged branch: GitHub's pull request merge
// ("Merge pull request #12 from <owner>/<branch>") and git's own
// ("Merge branch '<branch>'", optionally " of <remote>" or " into <branch>").
const PULL_REQUEST_MERGE = /^Merge pull request #[1-9][0-9]* from ([^/\s]+)\/(\S+)$/;
const BRANCH_MERGE = /^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into \S+)?$/;

/**
 * The branch a merge commit title names, with the owner of the repository it
 * came from for a pull request merge (`owner` null for git's own titles), or
 * null.
 */
export function mergedBranchFromTitle(title) {
  const subject = String(title ?? '').split(/\r?\n/, 1)[0].trim();
  const pull = PULL_REQUEST_MERGE.exec(subject);
  if (pull) return { owner: pull[1], branch: pull[2] };
  const match = BRANCH_MERGE.exec(subject);
  if (!match) return null;
  // A remote-tracking name (origin/feature) names the branch after the remote.
  return { owner: null, branch: subject.startsWith('Merge remote-tracking branch ') ? match[1].replace(/^[^/]+\//, '') : match[1] };
}

/**
 * For a merge commit: its second parent (the merged branch's commit) and the
 * merge title, read from the raw commit object, so it works in a shallow
 * checkout (actions/checkout fetches one commit). Null for any other commit.
 */
export function mergeCommitParts(directory, commit) {
  const raw = execFileSync('git', ['cat-file', 'commit', commit], { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const split = raw.indexOf('\n\n');
  const header = split === -1 ? raw : raw.slice(0, split);
  const parents = header.split('\n').filter(line => line.startsWith('parent ')).map(line => line.slice('parent '.length).trim());
  if (parents.length !== 2 || !/^[a-f0-9]{40}$/.test(parents[1])) return null;
  return { secondParent: parents[1], title: split === -1 ? '' : raw.slice(split + 2).split('\n', 1)[0] };
}
