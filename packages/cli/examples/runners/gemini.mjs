// Replay runner for Gemini CLI. NOT YET RUN against a real account.
// It calls your Gemini account. Gemini edits files and runs commands without
// asking, inside its sandbox. Use only test cases you trust.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [requestPath, resultPath] = process.argv.slice(-2);
const request = JSON.parse(readFileSync(requestPath, 'utf8'));
const skill = readFileSync(request.skillFile);
const run = spawnSync('gemini', [
  '--skip-trust', '--sandbox', '--approval-mode', 'yolo', '--output-format', 'json',
  ...(request.requestedModel ? ['-m', request.requestedModel] : []),
  '-p', `Follow the skill in ${request.skillFile}.\n\n${request.task}`,
], { cwd: request.workspaceDir, input: '', encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const out = JSON.parse(run.stdout);
// Gemini also calls helper models. Only the one in the main role did the task.
const models = Object.entries(out.stats?.models ?? {});
const model = (models.find(([, m]) => m.roles?.main) ?? (models.length === 1 ? models[0] : []))[0];
if (!model) throw new Error('Could not see which model Gemini used');
writeFileSync(resultPath, JSON.stringify({
  schemaVersion: 1, fixtureId: request.fixtureId, arm: request.arm, repetition: request.repetition,
  loadedSkillSha256: createHash('sha256').update(skill).digest('hex'),
  actualModel: model, succeeded: run.status === 0 && !out.error, output: out.response ?? '',
  interventions: null, usage: null,
}));
