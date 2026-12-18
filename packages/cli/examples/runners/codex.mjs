// Replay runner for Codex. Use: --runner node --runner-arg /path/to/codex.mjs
// It calls your Codex account. Codex may write only inside the trial folder.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [requestPath, resultPath] = process.argv.slice(-2);
const request = JSON.parse(readFileSync(requestPath, 'utf8'));
const skill = readFileSync(request.skillFile);
const last = join(mkdtempSync(join(tmpdir(), 'skill-loop-codex-')), 'last.txt');
// A repository of its own, so Codex treats the trial folder as the project.
execFileSync('git', ['init', '-q'], { cwd: request.workspaceDir });
const run = spawnSync('codex', [
  'exec', '-s', 'workspace-write', '-o', last,
  ...(request.requestedModel ? ['-m', request.requestedModel] : []),
  `Follow the skill in ${request.skillFile}.\n\n${request.task}`,
], { cwd: request.workspaceDir, input: '', encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const model = /^model: (\S+)/m.exec(run.stderr ?? '')?.[1];
if (!model) throw new Error('Could not see which model Codex used');
writeFileSync(resultPath, JSON.stringify({
  schemaVersion: 1, fixtureId: request.fixtureId, arm: request.arm, repetition: request.repetition,
  loadedSkillSha256: createHash('sha256').update(skill).digest('hex'),
  actualModel: model, succeeded: run.status === 0, output: readFileSync(last, 'utf8'),
  interventions: null, usage: null,
}));
