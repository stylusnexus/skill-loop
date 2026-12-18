import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RegistryManager } from '../registry.js';
import { trackedTelemetryWarning, keepOutOfGit } from '../private.js';
import { snapshotWorkspace, keepSnapshot, snapshotStore } from '../snapshot.js';
import { DetectionPipeline } from '../detector.js';
import { readdir } from 'node:fs/promises';
import { scrubCredentials } from '../run-input.js';
import { SyncRunner } from '../sync.js';
import { Amender } from '../amender.js';
import { loadConfig } from '../config.js';
import { sanitizeRunForSync } from '../sanitizer.js';
import type { SkillRun } from '../types.js';

const PRIVATE = 'deploy the Northwind Traders payroll export to the staging box';
const ERROR = 'no config for customer Northwind Traders in /Users/sam/payroll';
const SKILL = '---\nname: deploy\ndescription: Deploy.\n---\n# Deploy\n1. Run it.\n';

describe('saved text stays on this machine', () => {
  let dir: string;
  let telemetry: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString();

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-private-'));
    telemetry = join(dir, '.skill-telemetry');
    await mkdir(join(dir, '.claude/skills/deploy'), { recursive: true });
    await writeFile(join(dir, '.claude/skills/deploy/SKILL.md'), SKILL);
    // A comment that mentions the folder fooled the old .gitignore check.
    await writeFile(join(dir, '.gitignore'), '# remember .skill-telemetry\n');
    await mkdir(telemetry);
    await new RegistryManager(dir, telemetry).scan(['.claude/skills']);
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    git('add', '-A');
    git('commit', '-qm', 'init');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function failedRun() {
    const registry = JSON.parse(await readFile(join(telemetry, 'registry.json'), 'utf8'));
    await writeFile(join(telemetry, 'runs.jsonl'), JSON.stringify({ id: 'r1', skillId: registry.skills[0].id, outcome: 'failure', input: PRIVATE, errorDetail: ERROR, timestamp: new Date().toISOString() }) + '\n');
  }

  it('keeps telemetry out of git without help from .gitignore', async () => {
    await failedRun();
    expect(git('status', '--porcelain', '--untracked-files=all')).toBe('');
    expect(git('ls-files')).not.toContain('.skill-telemetry');
  });

  it.each([PRIVATE, ERROR])('refuses a fix that quotes %s', async quoted => {
    await failedRun();
    const amender = new Amender(dir, telemetry, await loadConfig(dir));
    await expect(amender.propose('deploy', SKILL + `Example: ${quoted.toUpperCase()}\n`, 'x')).rejects.toThrow(/quotes/);
    expect(git('branch', '--list', 'skill-loop/*')).toBe('');
  });

  it('refuses a fix that carries a token', async () => {
    await failedRun();
    const amender = new Amender(dir, telemetry, await loadConfig(dir));
    await expect(amender.propose('deploy', SKILL + 'Use sk-ant-api03-abcdefghijklmnop\n', 'x')).rejects.toThrow(/secret/);
  });

  it('refuses a reformatted quote, a home path and a key: value secret', async () => {
    await failedRun();
    const amender = new Amender(dir, telemetry, await loadConfig(dir));
    for (const added of [ERROR.replaceAll(' ', '_'), 'Look in /Users/sam/payroll', 'db password: hunter2-prod-Xy9']) {
      await expect(amender.propose('deploy', SKILL + added + '\n', 'x'), added).rejects.toThrow(/refused/);
    }
  });

  it('compares against correction notes too', async () => {
    await failedRun();
    await writeFile(join(telemetry, 'corrections.jsonl'), JSON.stringify({ skill: 'deploy', note: 'never ship the Contoso ledger on a friday', at: new Date().toISOString() }) + '\n');
    const amender = new Amender(dir, telemetry, await loadConfig(dir));
    await expect(amender.propose('deploy', SKILL + 'Never ship the Contoso ledger on a Friday.\n', 'x')).rejects.toThrow(/refused/);
  });

  it('keeps file snapshots out of the project git store', async () => {
    await writeFile(join(dir, 'customer-notes.txt'), 'Northwind');
    await writeFile(join(dir, 'terraform.tfvars'), 'x = 1');
    const snapshot = await snapshotWorkspace(dir, telemetry);
    expect(snapshot).toBeDefined();
    expect(() => git('cat-file', '-e', snapshot!)).toThrow();
  });

  it('warns about telemetry that git already tracks', async () => {
    await writeFile(join(telemetry, 'runs.jsonl'), '{}\n');
    expect(await trackedTelemetryWarning(dir, telemetry)).toBeNull();
    git('add', '-f', '.skill-telemetry/runs.jsonl');
    expect(await trackedTelemetryWarning(dir, telemetry)).toContain('git rm -r --cached');
  });

  it('ignores a telemetry folder beside the project in the same repository', async () => {
    const outside = join(dir, 'shared-telemetry');
    await mkdir(outside);
    await keepOutOfGit(join(dir, '.claude'), outside);
    await writeFile(join(outside, 'runs.jsonl'), '{}\n');
    expect(git('status', '--porcelain', '--untracked-files=all')).not.toContain('shared-telemetry');
  });

  it('keeps a failed run restorable after the project deletes its history', async () => {
    await writeFile(join(dir, 'work.txt'), 'first');
    git('add', 'work.txt');
    git('commit', '-qm', 'second');
    const snapshot = (await snapshotWorkspace(dir, telemetry))!;
    await keepSnapshot(dir, telemetry, 'r1', snapshot);
    git('reset', '-q', '--hard', 'HEAD~1');
    git('reflog', 'expire', '--expire=now', '--all');
    git('gc', '-q', '--prune=now');
    const env = { ...process.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: snapshotStore(telemetry, snapshot) };
    expect(execFileSync('git', ['show', `${snapshot}:work.txt`], { cwd: dir, env }).toString()).toBe('first');
  });

  it('keeps the snapshot of a failure that is closed because it expired', async () => {
    const pipeline = new DetectionPipeline(dir, telemetry, (await loadConfig(dir)).detection);
    await pipeline.handlePromptEvent('s', 'deploy it');
    await pipeline.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: 'deploy' }, session_id: 's' });
    await pipeline.handlePostEvent({ tool_name: 'Bash', tool_error: 'boom happened', session_id: 's' });
    const sessions = join(telemetry, '.sessions');
    for (const name of await readdir(sessions)) {
      if (!name.endsWith('.json')) continue;
      const data = JSON.parse(await readFile(join(sessions, name), 'utf8'));
      await writeFile(join(sessions, name), JSON.stringify({ ...data, lastActivityAt: '2020-01-01T00:00:00.000Z' }));
    }
    await pipeline.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: 'deploy' }, session_id: 'other' });
    const run = JSON.parse((await readFile(join(telemetry, 'runs.jsonl'), 'utf8')).split('\n')[0]);
    expect(run.outcome).toBe('failure');
    expect(await readdir(snapshotStore(telemetry, run.snapshot))).toContain(`keep-${run.id}`);
  });

  it('sanitizes runs sent as generic events', async () => {
    const sent: unknown[] = [];
    const runner = new SyncRunner(telemetry, await loadConfig(dir));
    runner.addPlugin({ name: 'p', filter: () => true, emit: async (e: unknown) => { sent.push(e); } } as never);
    await runner.emitEvent({ type: 'run_completed', payload: { id: 'r', input: PRIVATE, errorDetail: ERROR, taskTags: [] } } as never);
    expect(JSON.stringify(sent)).not.toContain('Northwind');
  });

  it('never syncs the saved request, context or snapshot', () => {
    const run = { id: 'r', input: PRIVATE, context: [PRIVATE], snapshot: 'abc', taskContext: 'short', taskTags: [] } as unknown as SkillRun;
    expect(JSON.stringify(sanitizeRunForSync(run, true))).not.toContain('Northwind');
    expect(JSON.stringify(sanitizeRunForSync(run, true))).not.toContain('abc');
  });
});
