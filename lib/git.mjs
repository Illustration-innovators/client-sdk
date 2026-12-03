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
