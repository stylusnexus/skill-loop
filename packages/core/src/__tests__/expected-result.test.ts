import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DetectionPipeline, _resetCache } from '../detector.js';
import { createFixtureWithExpectedResult } from '../fixture.js';
import { DEFAULT_CONFIG } from '../config.js';
import { readJsonl } from '../storage.js';
import type { SkillRun } from '../types.js';

describe('agent-drafted expected result', () => {
  let dir: string;
  let telemetry: string;
  let runId: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString().trim();
  const suite = async (path: string) => JSON.parse(await readFile(path, 'utf8')).fixtures;

  beforeEach(async () => {
    _resetCache();
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-oracle-'));
    telemetry = join(dir, '.skill-telemetry');
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    await writeFile(join(dir, '.gitignore'), '.skill-telemetry/\n');
    await writeFile(join(dir, 'VERSION'), '1\n');
    git('add', '-A'); git('commit', '-qm', 'init');
    await mkdir(telemetry, { recursive: true });
    await writeFile(join(telemetry, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [
      { id: 'k1', name: 'deploy-app', version: 1, filePath: '.claude/skills/deploy-app/SKILL.md', referencedTools: [], referencedFiles: [], triggerPatterns: [] },
    ] }));
    const p = new DetectionPipeline(dir, telemetry, DEFAULT_CONFIG.detection);
    await p.handlePromptEvent('s1', 'deploy to staging');
    await p.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: 'deploy-app' }, session_id: 's1' });
    await p.handlePostEvent({ tool_name: 'Bash', tool_error: 'Exit code 1', session_id: 's1' });
    await p.handleStopEvent('s1');
    runId = (await readJsonl<SkillRun>(join(telemetry, 'runs.jsonl')))[0].id;
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const make = (oracle: unknown) => createFixtureWithExpectedResult(dir, telemetry, runId, '.skill-telemetry/fixtures', oracle);

  it('saves an exact-output expected result in the test case', async () => {
    const r = await make({ kind: 'exact-output', expectedOutput: 'deployed to staging' });
    expect((await suite(r.suitePath))[0].oracle).toEqual({ kind: 'exact-output', expectedOutput: 'deployed to staging' });
  });

  it('saves expected files', async () => {
    const r = await make({ kind: 'exact-files', files: [{ path: 'out/VERSION', content: '2\n' }] });
    expect((await suite(r.suitePath))[0].oracle.kind).toBe('exact-files');
  });

  it('rejects an empty, unknown, absolute or escaping expected result and leaves no test case', async () => {
    for (const bad of [
      { kind: 'exact-output', expectedOutput: '   ' },
      { kind: 'fill-in' },
      { kind: 'exact-files', files: [] },
      { kind: 'exact-files', files: [{ path: '/etc/passwd', content: 'x' }] },
      { kind: 'exact-files', files: [{ path: '../x', content: 'x' }] },
      { kind: 'exact-files', files: [{ path: 'a', content: 1 }] },
      { kind: 'exact-files', files: [{ path: './VERSION', content: 'x' }] },
      { kind: 'exact-files', files: [{ path: 'a/./b', content: 'x' }] },
      { kind: 'exact-files', files: [{ path: 'a\\b', content: 'x' }] },
      { kind: 'exact-files', files: [{ path: 'a\0b', content: 'x' }] },
      { kind: 'exact-files', files: [{ path: 'Notes', content: 'x' }, { path: 'notes', content: 'y' }] },
    ]) {
      await expect(make(bad)).rejects.toThrow();
    }
    await expect(readFile(join(telemetry, 'fixtures', 'suite.json'), 'utf8')).rejects.toThrow();
  });
});
