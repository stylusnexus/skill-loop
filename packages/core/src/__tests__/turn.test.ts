import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DetectionPipeline, _resetCache } from '../detector.js';
import { DEFAULT_CONFIG } from '../config.js';
import type { SkillRun } from '../types.js';

describe('turn-scoped runs', () => {
  let dir: string;
  let pipeline: DetectionPipeline;
  const request = 'Deploy 4.2.1 to staging. PASSWORD=hunter2. ' + 'detail '.repeat(60);
  const skillCall = { tool_name: 'Skill', tool_input: { skill: 'deploy-app' }, session_id: 's1' };

  beforeEach(async () => {
    _resetCache();
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-turn-'));
    await writeFile(join(dir, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [
      { id: 'k1', name: 'deploy-app', version: 1, filePath: '.claude/skills/deploy-app/SKILL.md', referencedTools: [], referencedFiles: [], triggerPatterns: [] },
    ] }));
    pipeline = new DetectionPipeline(dir, dir, DEFAULT_CONFIG.detection);
    await pipeline.handlePromptEvent('s1', request);
    await pipeline.handlePreEvent(skillCall);
    await pipeline.handlePostEvent(skillCall);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const runs = async (): Promise<SkillRun[]> => {
    const raw = await readFile(join(dir, 'runs.jsonl'), 'utf8').catch(() => '');
    return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as SkillRun);
  };
  const fail = (extra = {}) => pipeline.handlePostEvent({ tool_name: 'Bash', tool_error: 'Exit code 1', session_id: 's1', ...extra });

  it('records a later tool failure and keeps the whole request', async () => {
    expect(await runs()).toEqual([]);
    await fail();
    await pipeline.handleStopEvent('s1');
    const [run] = await runs();
    expect(run.outcome).toBe('failure');
    expect(run.errorDetail).toBe('Exit code 1');
    expect(run.input).toBe(request.replace('hunter2.', '[REDACTED]'));
  });

  it('records success without saving the request', async () => {
    await pipeline.handleStopEvent('s1');
    const [run] = await runs();
    expect(run.outcome).toBe('success');
    expect(run.input).toBeUndefined();
  });

  it('ignores a tool the user interrupted and failures in other sessions', async () => {
    await fail({ is_interrupt: true });
    await fail({ session_id: 's2' });
    await pipeline.handleStopEvent('s1');
    expect((await runs())[0].outcome).toBe('success');
  });

  it('keeps an error when parallel tool results arrive together', async () => {
    const ok = { tool_name: 'Read', session_id: 's1' };
    await Promise.all([pipeline.handlePostEvent(ok), fail(), pipeline.handlePostEvent(ok), pipeline.handlePostEvent(ok)].map((p) => p.catch(() => {})));
    await pipeline.handleStopEvent('s1');
    expect((await runs()).map((r) => r.outcome)).toEqual(['failure']);
  });

  it('opens one run when two hooks detect the same skill at once', async () => {
    await pipeline.handleStopEvent('s1');
    await Promise.all([pipeline.handlePreEvent(skillCall), pipeline.handlePreEvent(skillCall)]);
    await pipeline.handleStopEvent('s1');
    expect(await runs()).toHaveLength(2);
  });

  it('logs an interrupted reply as unknown', async () => {
    await pipeline.handlePromptEvent('s1', 'no, do it differently');
    expect((await runs())[0].outcome).toBe('unknown');
  });

  it('closes an interrupted reply when the next request arrives', async () => {
    await fail();
    await pipeline.handlePromptEvent('s1', 'next request');
    expect((await runs()).map((r) => r.outcome)).toEqual(['failure']);
  });
});
