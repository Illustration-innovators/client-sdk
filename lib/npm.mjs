import { execFileSync, execSync } from 'node:child_process';

// Characters that mean nothing to cmd.exe, so an argument needs no quoting.
const PLAIN_ARGUMENT = /^[A-Za-z0-9@/._:=-]+$/;

/**
 * Runs `npm` or `npx` with `args`, like execFileSync. On Windows both are
 * .cmd files, which Node cannot start without a shell; there the command runs
 * through cmd.exe, and only plain arguments are accepted.
 */
export function runNpm(command, args, options = {}, { platform = process.platform } = {}) {
  if (platform !== 'win32') return execFileSync(command, args, options);
  const refused = args.find(arg => !PLAIN_ARGUMENT.test(arg));
  if (refused !== undefined) throw new Error(`${command}: argument ${JSON.stringify(refused)} cannot be passed on Windows`);
  return execSync([command, ...args].join(' '), options);
}
