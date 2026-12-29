import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SDK = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE = join(SDK, 'fixtures/tailwind-client');
export const MULTI_TOOL_FIXTURE = join(SDK, 'fixtures/multi-tool-client');
export const COMMIT = 'a'.repeat(40);

export function tempDir(prefix = 'illustrata-sdk-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

const WINDOWS = process.platform === 'win32';

/** Links the folder `path` to `target` (relative to the link). A junction on Windows, where a symbolic link needs extra rights. */
export function linkFolder(target, path) {
  if (WINDOWS) symlinkSync(resolve(dirname(path), target), path, 'junction');
  else symlinkSync(target, path);
}

/** Git's own bash on Windows (it ships with git): a plain `bash` may be WSL's, which sees other paths. */
function findBash() {
  if (!WINDOWS) return 'bash';
  const path = resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe');
  return existsSync(path) ? path : 'bash';
}
let bash;

/** Runs a workflow step's script as Actions does, with only `env`; stand-in commands in `stubDir` come first on PATH. */
export function runWorkflowScript(script, env, stubDir) {
  bash ??= findBash();
  const PATH = [stubDir, process.env.PATH].filter(Boolean).join(delimiter);
  return spawnSync(bash, ['-eo', 'pipefail', '-c', script], { encoding: 'utf8', env: { PATH, ...env } });
}

export const fixtureProducts = [
  { slug: 'fixture-fia', name: 'Fixture FIA', allowedStates: null, variants: [{ id: 'fia-10', displayName: 'FIA 10', sparkProductCode: 'FIA10', kind: 'fia-accum', displayOrder: 1, allowedStates: null }] },
];

/**
 * An in-memory S3 that mimics the parts of `aws s3api` the publisher uses:
 * conditional put (if-none-match), head-object with SHA-256 checksum and
 * get-object to a file.
 */
export function fakeS3() {
  const objects = new Map();
  const calls = [];
  const arg = (args, name) => args[args.indexOf(name) + 1];
  const aws = (args) => {
    const [, op] = args;
    const key = arg(args, '--key');
    calls.push(`${op} ${key}`);
    if (op === 'put-object') {
      if (objects.has(key)) throw Object.assign(new Error('exists'), { stderr: 'An error occurred (PreconditionFailed)' });
      const body = readFileSync(arg(args, '--body'));
      objects.set(key, { body, contentType: arg(args, '--content-type') });
      return '';
    }
    if (op === 'head-object') {
      const object = objects.get(key);
      if (!object) throw new Error(`NoSuchKey ${key}`);
      return JSON.stringify({ ContentType: object.contentType, ContentLength: object.body.length, ChecksumSHA256: createHash('sha256').update(object.body).digest('base64') });
    }
    if (op === 'get-object') {
      const object = objects.get(key);
      const path = args[args.length - 1];
      if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, object.body);
      return '';
    }
    throw new Error(`Unexpected aws call: ${args.join(' ')}`);
  };
  return { aws, objects, calls };
}
