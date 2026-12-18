import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RegistryManager } from '../registry.js';
import { DetectionPipeline, _resetCache } from '../detector.js';
import { loadConfig } from '../config.js';
import { findProjectRoot } from '../project-root.js';
import type { SkillRun } from '../types.js';

describe('skills typed as slash commands, and sessions in subfolders', () => {
  let dir: string;
  const telemetry = () => join(dir, '.skill-telemetry');
  const runs = async (): Promise<SkillRun[]> =>
    (await readFile(join(telemetry(), 'runs.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  const pipeline = async () => new DetectionPipeline(dir, telemetry(), (await loadConfig(dir)).detection);

  beforeEach(async () => {
    _resetCache();
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-slash-'));
    await mkdir(join(dir, '.claude/skills/deploy-app'), { recursive: true });
    await writeFile(join(dir, '.claude/skills/deploy-app/SKILL.md'), '---\nname: deploy-app\ndescription: Deploy.\n---\n# Deploy\n');
    await mkdir(telemetry());
    await new RegistryManager(dir, telemetry()).scan(['.claude/skills']);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('logs a run when the prompt is a registered /skill', async () => {
    const p = await pipeline();
    await p.handlePromptEvent('s', '/deploy-app to staging');
    await p.handleStopEvent('s');
    expect(await runs()).toMatchObject([{ outcome: 'success', detectionMethod: 'explicit' }]);
  });

  it('logs a failure, with the request, when a tool fails after a /skill', async () => {
    const p = await pipeline();
    await p.handlePromptEvent('s', '/deploy-app to staging');
    await p.handlePostEvent({ tool_name: 'Bash', tool_input: {}, tool_error: 'exit 2', session_id: 's' });
    await p.handleStopEvent('s');
    expect(await runs()).toMatchObject([{ outcome: 'failure', input: '/deploy-app to staging' }]);
  });

  it('ignores prompts that only look like commands', async () => {
    const p = await pipeline();
    for (const prompt of ['/nope now', 'deploy-app please', 'see /deploy-app', '/deploy-appx']) {
      await p.handlePromptEvent('s', prompt);
      await p.handleStopEvent('s');
    }
    expect(await runs()).toEqual([]);
  });

  it('finds the project from a subfolder or worktree inside it', async () => {
    const sub = join(dir, '.claude/worktrees/agent-1/src');
    await mkdir(sub, { recursive: true });
    expect(await findProjectRoot(sub, {})).toBe(dir);
    expect(await findProjectRoot(dir, {})).toBe(dir);
  });

  it('falls back to CLAUDE_PROJECT_DIR, then to the folder itself', async () => {
    const other = await mkdtemp(join(tmpdir(), 'skill-loop-other-'));
    expect(await findProjectRoot(other, { CLAUDE_PROJECT_DIR: dir })).toBe(dir);
    expect(await findProjectRoot(other, {})).toBe(other);
    await rm(other, { recursive: true, force: true });
  });
});
