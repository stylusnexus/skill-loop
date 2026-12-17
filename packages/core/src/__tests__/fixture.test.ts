import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DetectionPipeline, _resetCache } from '../detector.js';
import { createFixture } from '../fixture.js';
import { DEFAULT_CONFIG } from '../config.js';
import { readJsonl } from '../storage.js';
import type { SkillRun } from '../types.js';

describe('failed run to test case', () => {
  let dir: string;
  let telemetry: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString().trim();

  beforeEach(async () => {
    _resetCache();
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-fixture-'));
    telemetry = join(dir, '.skill-telemetry');
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    await writeFile(join(dir, '.gitignore'), '.skill-telemetry/\n');
    await writeFile(join(dir, 'VERSION'), '1\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    await mkdir(telemetry, { recursive: true });
    await writeFile(join(telemetry, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [
      { id: 'k1', name: 'deploy-app', version: 1, filePath: '.claude/skills/deploy-app/SKILL.md', referencedTools: [], referencedFiles: [], triggerPatterns: [] },
    ] }));
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('keeps earlier requests and uncommitted files as they were', async () => {
    const pipeline = new DetectionPipeline(dir, telemetry, DEFAULT_CONFIG.detection);
    await pipeline.handlePromptEvent('s1', 'we will deploy to staging');
    await pipeline.handleStopEvent('s1');
    await writeFile(join(dir, 'VERSION'), '2\n');
    await writeFile(join(dir, 'new.txt'), 'not committed\n');
    const status = git('status', '--porcelain');
    await pipeline.handlePromptEvent('s1', 'do it');
    expect(git('status', '--porcelain')).toBe(status);
    await pipeline.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: 'deploy-app' }, session_id: 's1' });
    await pipeline.handlePostEvent({ tool_name: 'Bash', tool_error: 'Exit code 1', session_id: 's1' });
    await pipeline.handleStopEvent('s1');
    await writeFile(join(dir, 'VERSION'), '3\n');

    const [run] = await readJsonl<SkillRun>(join(telemetry, 'runs.jsonl'));
    expect(run.context).toEqual(['we will deploy to staging']);
    const result = await createFixture(dir, telemetry, run.id.slice(0, 8), '.skill-telemetry/fixtures');
    expect(await readFile(join(result.workspaceDir, 'VERSION'), 'utf8')).toBe('2\n');
    expect(await readFile(join(result.workspaceDir, 'new.txt'), 'utf8')).toBe('not committed\n');
    await expect(access(join(result.workspaceDir, '.skill-telemetry'))).rejects.toThrow();
    expect(result.task).toContain('we will deploy to staging');
    expect(JSON.parse(await readFile(result.suitePath, 'utf8')).fixtures[0].oracle.kind).toBe('fill-in');
  });
});
