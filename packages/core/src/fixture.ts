import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { readJson, readJsonl } from './storage.js';
import type { SkillRun, SkillRegistry } from './types.js';

const exec = promisify(execFile);

export interface FixtureResult {
  suitePath: string;
  workspaceDir: string;
  task: string;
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
  const name = `run-${run.id.slice(0, 8)}`;
  const workspaceDir = join(out, name);
  await mkdir(workspaceDir, { recursive: true });
  const archive = join(out, `${name}.tar`);
  try {
    await exec('git', ['archive', '--format=tar', `--output=${archive}`, run.snapshot, '--', ...include], { cwd: projectRoot });
    await exec('tar', ['-xf', archive, '-C', workspaceDir]);
  } finally {
    await rm(archive, { force: true });
  }

  // Replay supplies the skill file itself, and never copies telemetry.
  const registry = await readJson<SkillRegistry>(join(telemetryDir, 'registry.json'));
  const skillPath = registry?.skills.find(s => s.id === run.skillId)?.filePath;
  if (skillPath) await rm(join(workspaceDir, skillPath), { force: true });
  await rm(join(workspaceDir, relative(projectRoot, telemetryDir)), { recursive: true, force: true });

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
