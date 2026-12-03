import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildRelease } from '../lib/build.mjs';
import { smokeTestRelease } from '../lib/checks/smoke.mjs';
import { COMMIT, MULTI_TOOL_FIXTURE, SDK, fixtureProducts, tempDir } from './support.mjs';

// One repository, two tools under tools/, a shared/ folder at the root and one
// illustrata.config at the root. Each tool builds as its own release.
const built = {};

beforeAll(async () => {
  for (const tool of ['alpha', 'beta']) {
    built[tool] = await buildRelease({ root: MULTI_TOOL_FIXTURE, dir: `tools/${tool}`, sourceCommit: COMMIT, env: {}, write: false, logLevel: 'silent' });
  }
});

describe('multi-tool repository', () => {
  it('builds each tool as its own release with the root config', () => {
    expect(built.alpha.release.embedType).toBe('fixture--multi-tool-alpha');
    expect(built.beta.release.embedType).toBe('fixture--multi-tool-beta');
    expect(built.alpha.configPath).toBe(join(MULTI_TOOL_FIXTURE, 'illustrata.config.ts'));
    expect(built.alpha.release.releaseId).not.toBe(built.beta.release.releaseId);
  });

  it("compiles Tailwind utilities used only in shared/ into each tool, and only that tool's own", () => {
    const alpha = built.alpha.bytes.toString('utf8');
    const beta = built.beta.bytes.toString('utf8');
    for (const code of [alpha, beta]) expect(code).toContain('.bg-shared-accent');
    expect(alpha).toContain('.rounded-lg');
    expect(beta).not.toContain('.rounded-lg');
    expect(beta).toContain('.gap-7');
    expect(alpha).not.toContain('.gap-7');
  });

  it('mounts both releases', async () => {
    for (const tool of ['alpha', 'beta']) {
      const directory = (await buildRelease({ root: MULTI_TOOL_FIXTURE, dir: `tools/${tool}`, outDir: tempDir(), sourceCommit: COMMIT, env: {}, logLevel: 'silent' })).directory;
      const result = await smokeTestRelease({ directory, products: fixtureProducts });
      expect(result.embedType).toBe(`fixture--multi-tool-${tool}`);
      expect(result.warnings).toEqual([]);
    }
  });

  it('illustrata-check release --dir builds and smoke-tests that tool', () => {
    for (const tool of ['alpha', 'beta']) {
      const result = spawnSync(process.execPath, [join(SDK, 'bin/illustrata-check.mjs'), 'release', '--dir', `tools/${tool}`], { cwd: MULTI_TOOL_FIXTURE, encoding: 'utf8' });
      expect(result.stderr).toBe('');
      expect(result.stdout).toMatch(new RegExp(`Release smoke test passed: fixture--multi-tool-${tool}`));
    }
  });
});
