import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readJson, readJsonl } from './storage.js';
import { snapshotStore } from './snapshot.js';
import type { SkillRun, SkillRegistry } from './types.js';

const exec = promisify(execFile);

export interface FixtureResult {
  suitePath: string;
  workspaceDir: string;
  task: string;
}

function isInside(dir: string, path: string): boolean {
  return path === dir || path.startsWith(dir + sep);
}

/** A copy of the project inside the project would be picked up by its own tools. */
async function assertSafeOutDir(projectRoot: string, telemetryDir: string, out: string): Promise<void> {
  const fromRoot = relative(projectRoot, out);
  if (fromRoot.startsWith('..') || isAbsolute(fromRoot) || isInside(resolve(telemetryDir), out)) return;
  try {
    await exec('git', ['check-ignore', '--quiet', '--', `${fromRoot || '.'}/`], { cwd: projectRoot });
  } catch {
    throw new Error(`Add "${fromRoot}" to .gitignore first, or use a folder outside the project.`);
  }
}

/**
 * Writes the snapshot's files without applying .gitattributes export rules.
 * Symlinks and submodules are left out: a link could point at real files.
 */
async function checkoutSnapshot(
  projectRoot: string,
  snapshot: string,
  store: string,
  include: string[],
  workspaceDir: string,
  skip: (path: string) => boolean,
): Promise<void> {
  const temp = await mkdtemp(join(tmpdir(), 'skill-loop-checkout-'));
  const options = { cwd: projectRoot, env: { ...process.env, GIT_INDEX_FILE: join(temp, 'index'), GIT_ALTERNATE_OBJECT_DIRECTORIES: store }, maxBuffer: 64 * 1024 * 1024 };
  try {
    await exec('git', ['read-tree', snapshot], options);
    const { stdout } = await exec('git', ['ls-files', '--stage', '-z', '--', ...include], options);
    const paths = stdout.split('\0').filter(Boolean)
      .filter(line => line.startsWith('100'))
      .map(line => line.slice(line.indexOf('\t') + 1))
      .filter(path => !skip(path));
    const prefix = (await exec('git', ['rev-parse', '--show-prefix'], options)).stdout.trim();
    for (let i = 0; i < paths.length; i += 200) {
      // --prefix gets paths from the repository root, so a project folder keeps its own name out.
      await exec('git', ['checkout-index', '--force', `--prefix=${workspaceDir}${sep}`, '--', ...paths.slice(i, i + 200)], options);
    }
    if (prefix) {
      const nested = join(workspaceDir, prefix);
      for (const entry of await readdir(nested)) await rename(join(nested, entry), join(workspaceDir, entry));
      await rm(join(workspaceDir, prefix.split('/')[0]), { recursive: true, force: true });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/**
 * Turns a failed run into a replay test case: the earlier requests, the request,
 * and the files as they were. The expected result is left for a person.
 */
export async function createFixture(
  projectRoot: string,
  telemetryDir: string,
  runId: string,
  outDir: string,
  include: string[] = [],
): Promise<FixtureResult> {
  const runs = await readJsonl<SkillRun>(join(telemetryDir, 'runs.jsonl'));
  const matches = runs.filter(r => r.id.startsWith(runId));
  if (matches.length !== 1) throw new Error(`${matches.length} runs match "${runId}"`);
  const run = matches[0];
  if (!run.input) throw new Error('This run saved no request. Only failed runs logged by the hooks can become test cases.');
  if (!run.snapshot) throw new Error('This run saved no file snapshot. The project was not a git repository.');

  const out = resolve(projectRoot, outDir);
  await assertSafeOutDir(projectRoot, telemetryDir, out);
  const name = `run-${run.id.slice(0, 8)}`;
  const workspaceDir = join(out, name);
  await mkdir(workspaceDir, { recursive: true });

  // Replay supplies the skill file itself, and never copies telemetry.
  const registry = await readJson<SkillRegistry>(join(telemetryDir, 'registry.json'));
  const skillPath = registry?.skills.find(s => s.id === run.skillId)?.filePath;
  await checkoutSnapshot(projectRoot, run.snapshot, snapshotStore(telemetryDir, run.snapshot), include, workspaceDir, path =>
    path === skillPath || isInside(relative(projectRoot, telemetryDir), path));

  const task = run.context?.length
    ? `Earlier requests in this conversation:\n${run.context.map(c => `- ${c}`).join('\n')}\n\nRequest:\n${run.input}`
    : run.input;

  const suitePath = join(out, 'suite.json');
  const raw = await readFile(suitePath, 'utf8').catch(() => null);
  const suite = raw ? JSON.parse(raw) : { schemaVersion: 1, fixtures: [] };
  suite.fixtures = suite.fixtures.filter((f: { id: string }) => f.id !== name);
  // "fill-in" is not a valid oracle, so replay gives no verdict until it is replaced.
  suite.fixtures.push({ id: name, task, workspace: name, oracle: { kind: 'fill-in' } });
  await writeFile(suitePath, JSON.stringify(suite, null, 2) + '\n');

  return { suitePath, workspaceDir, task };
}
