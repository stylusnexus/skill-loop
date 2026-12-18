import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RegistryManager } from '../registry.js';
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

  it('never syncs the saved request, context or snapshot', () => {
    const run = { id: 'r', input: PRIVATE, context: [PRIVATE], snapshot: 'abc', taskContext: 'short', taskTags: [] } as unknown as SkillRun;
    expect(JSON.stringify(sanitizeRunForSync(run, true))).not.toContain('Northwind');
    expect(JSON.stringify(sanitizeRunForSync(run, true))).not.toContain('abc');
  });
});
