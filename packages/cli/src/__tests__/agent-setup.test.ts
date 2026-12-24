import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initCommand } from '../commands/init.js';

describe('setup by a coding agent', () => {
  const made: string[] = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const d of made.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it('runs with one npx command: a bin is named after the package', async () => {
    const pkg = JSON.parse(await readFile(join(__dirname, '..', '..', 'package.json'), 'utf-8'));
    expect(pkg.bin['skill-loop-cli']).toBe(pkg.bin['skill-loop']);
  });

  it('finishes without a terminal and says yes to nothing', async () => {
    const project = await mkdtemp(join(tmpdir(), 'sl-project-'));
    const home = await mkdtemp(join(tmpdir(), 'sl-home-'));
    made.push(project, home);
    vi.stubEnv('HOME', home);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await initCommand(project);

    expect(log.mock.calls.flat().join('\n')).toContain('skill-loop initialized');
    await expect(stat(join(project, '.mcp.json'))).rejects.toThrow();
    await expect(stat(join(project, '.claude', 'settings.json'))).rejects.toThrow();
    expect(await readFile(join(project, '.gitignore'), 'utf-8')).toContain('.skill-telemetry');
  }, 5000);
});
