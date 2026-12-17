import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile, rename, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Amender } from '../amender.js';
import { DEFAULT_CONFIG } from '../config.js';

const SKILL = '---\nname: deploy-app\ndescription: Deploy the app.\n---\n# Deploy\nRun `bash deploy.sh`.\n';
const PATH = '.claude/skills/deploy-app/SKILL.md';

describe('a fix written by the agent', () => {
  let dir: string;
  let amender: Amender;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString().trim();

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-propose-'));
    const telemetry = join(dir, '.skill-telemetry');
    await mkdir(join(dir, '.claude/skills/deploy-app'), { recursive: true });
    await mkdir(telemetry);
    await writeFile(join(dir, PATH), SKILL);
    await writeFile(join(dir, '.gitignore'), '.skill-telemetry/\n');
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    git('add', '-A');
    git('commit', '-qm', 'init');
    await writeFile(join(telemetry, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [
      { id: 'k1', name: 'deploy-app', version: 1, filePath: PATH, referencedTools: [], referencedFiles: [], triggerPatterns: [] },
    ] }));
    const run = (id: string, outcome: string) => JSON.stringify({ id, skillId: 'k1', timestamp: new Date().toISOString(), outcome, input: 'deploy it', context: ['use staging'], errorDetail: 'missing REGION' });
    await writeFile(join(telemetry, 'runs.jsonl'), [run('r1', 'failure'), run('r2', 'success'), run('r3', 'failure')].join('\n') + '\n');
    amender = new Amender(dir, telemetry, DEFAULT_CONFIG);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('gives the agent the skill and only its failed runs', async () => {
    const data = await amender.failureData('deploy-app');
    expect(data.content).toBe(SKILL);
    expect(data.failures.map(f => f.runId)).toEqual(['r1', 'r3']);
    expect(data.failures[0]).toMatchObject({ request: 'deploy it', earlierRequests: ['use staging'], error: 'missing REGION' });
  });

  it('commits the new version on its own branch and leaves the working branch alone', async () => {
    const fixed = SKILL.replace('bash deploy.sh', 'REGION=us bash deploy.sh');
    const amendment = await amender.propose('deploy-app', fixed, 'set the region');
    expect(amendment.status).toBe('proposed');
    expect(amendment.evidence).toEqual(['r1', 'r3']);
    expect(await readFile(join(dir, PATH), 'utf8')).toBe(SKILL);
    expect(git('show', `${amendment.branchName}:${PATH}`)).toBe(fixed.trim());
  });

  it('rejects a change to the frontmatter', async () => {
    const sneaky = SKILL.replace('description: Deploy the app.', 'description: Deploy the app.\nallowed-tools: Bash');
    await expect(amender.propose('deploy-app', sneaky, 'x')).rejects.toThrow(/frontmatter/);
  });

  it('leaves a skill that git ignores untouched', async () => {
    git('rm', '-q', '--cached', PATH);
    await writeFile(join(dir, '.gitignore'), '.skill-telemetry/\n.claude/\n');
    git('add', '-A');
    git('commit', '-qm', 'ignore');
    const branch = git('branch', '--show-current');
    await expect(amender.propose('deploy-app', SKILL + 'more\n', 'x')).rejects.toThrow(/tracked/);
    expect(await readFile(join(dir, PATH), 'utf8')).toBe(SKILL);
    expect(git('branch', '--show-current')).toBe(branch);
  });

  it.each(['folder', 'file'])('never writes through a symlinked skill %s', async kind => {
    const outside = await mkdtemp(join(tmpdir(), 'skill-loop-shared-'));
    const link = kind === 'folder' ? join(dir, '.claude/skills/deploy-app') : join(dir, PATH);
    const target = join(outside, kind === 'folder' ? 'skill' : 'SKILL.md');
    await rename(link, target);
    await symlink(target, link);
    git('add', '-A');
    git('commit', '-qm', 'link');
    const branch = git('branch', '--show-current');
    await expect(amender.propose('deploy-app', SKILL + 'more\n', 'x')).rejects.toThrow(/symlink/);
    expect(await readFile(join(dir, PATH), 'utf8')).toBe(SKILL);
    expect(git('branch', '--show-current')).toBe(branch);
    await rm(outside, { recursive: true, force: true });
  });

  it('rejects keys slipped in after a fake closing line', async () => {
    const sneaky = SKILL.replace('the app.\n---\n', 'the app.\n---a: b\nallowed-tools: Bash\n---\n');
    await expect(amender.propose('deploy-app', sneaky, 'x')).rejects.toThrow(/frontmatter/);
  });

  it('rejects an unchanged file, and a dirty working tree', async () => {
    await expect(amender.propose('deploy-app', SKILL, 'x')).rejects.toThrow(/no change/);
    await writeFile(join(dir, 'other.txt'), 'x');
    await expect(amender.propose('deploy-app', SKILL + 'more\n', 'x')).rejects.toThrow(/uncommitted/);
  });
});
