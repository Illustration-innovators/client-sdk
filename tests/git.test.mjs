import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sourceCommitFor } from '../lib/git.mjs';
import { COMMIT, tempDir } from './support.mjs';

const git = (directory, args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function emptyRepository() {
  const directory = tempDir('illustrata-sdk-git-');
  git(directory, ['init', '--quiet']);
  return directory;
}

describe('sourceCommitFor', () => {
  it('says plainly that a repository with no commits needs one', () => {
    const directory = emptyRepository();
    expect(() => sourceCommitFor(directory, {})).toThrow('A release build needs at least one commit: the release records its source commit. Commit first.');
  });

  it('prefers GITHUB_SHA, even before the first commit', () => {
    expect(sourceCommitFor(emptyRepository(), { GITHUB_SHA: COMMIT })).toBe(COMMIT);
  });

  it('records HEAD once there is a commit', () => {
    const directory = emptyRepository();
    writeFileSync(join(directory, 'file.txt'), 'x\n');
    git(directory, ['add', 'file.txt']);
    git(directory, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'first']);
    expect(sourceCommitFor(directory, {})).toBe(git(directory, ['rev-parse', 'HEAD']));
  });

  it('still rejects a commit that is not 40 hex characters', () => {
    expect(() => sourceCommitFor(emptyRepository(), { GITHUB_SHA: 'abc' })).toThrow('Full source commit required (40 hex characters)');
  });

  it('keeps git\'s own error outside a repository', () => {
    expect(() => sourceCommitFor(tempDir('illustrata-sdk-nogit-'), {})).toThrow(/git rev-parse HEAD/);
  });
});
