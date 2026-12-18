import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir, symlink, access, lstat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFixture } from '../fixture.js';
import { snapshotWorkspace, keepSnapshot, snapshotStore } from '../snapshot.js';
import { DetectionPipeline, _resetCache } from '../detector.js';
import { gc } from '../gc.js';
import { DEFAULT_CONFIG } from '../config.js';

describe('test case safety', () => {
  let base: string;
  let dir: string;
  let telemetry: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString().trim();

  async function failedRun(projectRoot: string, skillPath: string, timestamp = new Date().toISOString()) {
    const tel = join(projectRoot, '.skill-telemetry');
    await mkdir(tel, { recursive: true });
    const snapshot = await snapshotWorkspace(projectRoot, tel);
    await writeFile(join(tel, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 's', version: 1, filePath: skillPath, referencedTools: [], referencedFiles: [], triggerPatterns: [] }] }));
    await writeFile(join(tel, 'runs.jsonl'), JSON.stringify({ id: 'abcdef12-run', skillId: 'k1', timestamp, outcome: 'failure', input: 'go', snapshot }) + '\n');
    return { tel, snapshot };
  }

  beforeEach(async () => {
    _resetCache();
    base = await mkdtemp(join(tmpdir(), 'skill-loop-safety-'));
    dir = join(base, 'repo');
    telemetry = join(dir, '.skill-telemetry');
    await mkdir(dir);
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    await writeFile(join(dir, 'a.txt'), 'a\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
  });
  afterEach(async () => { await rm(base, { recursive: true, force: true }); });

  it('never deletes a skill reached through a symlink', async () => {
    await mkdir(join(base, 'shared'));
    await writeFile(join(base, 'shared/SKILL.md'), 'real\n');
    await mkdir(join(dir, '.claude/skills'), { recursive: true });
    await symlink(join(base, 'shared'), join(dir, '.claude/skills/s'));
    await failedRun(dir, '.claude/skills/s/SKILL.md');
    const result = await createFixture(dir, telemetry, 'abcdef12', join(base, 'out'));
    expect(await readFile(join(base, 'shared/SKILL.md'), 'utf8')).toBe('real\n');
    await expect(lstat(join(result.workspaceDir, '.claude/skills/s'))).rejects.toThrow();
  });

  it('never deletes a skill stored outside the project', async () => {
    await writeFile(join(base, 'outside.md'), 'real\n');
    await failedRun(dir, '../outside.md');
    await createFixture(dir, telemetry, 'abcdef12', join(base, 'out'));
    expect(await readFile(join(base, 'outside.md'), 'utf8')).toBe('real\n');
  });

  it('copies files as they are, whatever .gitattributes says', async () => {
    await writeFile(join(dir, '.gitattributes'), 'a.txt export-ignore\n');
    await failedRun(dir, 'none.md');
    const result = await createFixture(dir, telemetry, 'abcdef12', join(base, 'out'));
    expect(await readFile(join(result.workspaceDir, 'a.txt'), 'utf8')).toBe('a\n');
    await expect(access(join(result.workspaceDir, '.skill-telemetry'))).rejects.toThrow();
  });

  it('works when the project is a folder inside the repository', async () => {
    await mkdir(join(dir, 'app'));
    await writeFile(join(dir, 'app/b.txt'), 'b\n');
    const { tel } = await failedRun(join(dir, 'app'), 'none.md');
    const result = await createFixture(join(dir, 'app'), tel, 'abcdef12', join(base, 'out'));
    expect(await readFile(join(result.workspaceDir, 'b.txt'), 'utf8')).toBe('b\n');
  });

  it('refuses to write a project copy into the working tree', async () => {
    await failedRun(dir, 'none.md');
    await expect(createFixture(dir, telemetry, 'abcdef12', 'fixtures')).rejects.toThrow(/ignore/);
  });

  it('takes no snapshot when the changed files are very large', async () => {
    await writeFile(join(dir, 'big.bin'), Buffer.alloc(11 * 1024 * 1024));
    expect(await snapshotWorkspace(dir, telemetry)).toBeUndefined();
  });

  it('leaves secret files out of the snapshot, new or tracked', async () => {
    await mkdir(join(dir, 'cfg'));
    await writeFile(join(dir, 'cfg/server.pem'), 'old\n');
    git('add', '-A');
    git('commit', '-qm', 'tracked');
    await writeFile(join(dir, 'cfg/server.pem'), 'new\n');
    for (const name of ['.env', 'cfg/.env.local', 'id_rsa', '.npmrc', 'credentials.json', 'secrets.yaml']) {
      await writeFile(join(dir, name), `TOKEN-${name}\n`);
    }
    await writeFile(join(dir, 'secrets.ts'), 'code\n');
    const snapshot = await snapshotWorkspace(dir, telemetry);
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = snapshotStore(telemetry, snapshot!);
    expect(git('ls-tree', '-r', '--name-only', snapshot!).split('\n').sort()).toEqual(['a.txt', 'secrets.ts']);
    const blob = execFileSync('git', ['hash-object', '--stdin'], { cwd: dir, input: 'TOKEN-.env\n' }).toString().trim();
    expect(() => git('cat-file', '-e', blob)).toThrow();
    delete process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  });

  it('deletes the stored snapshot when the run is pruned', async () => {
    const { tel, snapshot } = await failedRun(dir, 'none.md', '2020-01-01T00:00:00.000Z');
    await keepSnapshot(dir, tel, 'abcdef12-run', snapshot!);
    await gc(tel, DEFAULT_CONFIG);
    await expect(access(snapshotStore(tel, snapshot!))).rejects.toThrow();
  });

  it('accepts a turn file written by the previous version', async () => {
    await mkdir(join(telemetry, '.sessions/turns'), { recursive: true });
    await writeFile(join(telemetry, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [] }));
    await writeFile(join(telemetry, '.sessions/turns/s1.json'), JSON.stringify({ prompt: 'old' }));
    const pipeline = new DetectionPipeline(dir, telemetry, DEFAULT_CONFIG.detection);
    await pipeline.handlePromptEvent('s1', 'new');
    const turn = JSON.parse(await readFile(join(telemetry, '.sessions/turns/s1.json'), 'utf8'));
    expect(turn.prompt).toBe('new');
  });
});
