// Deterministic protocol demonstration, NOT an LLM or an agent benchmark.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const [requestPath, resultPath] = process.argv.slice(2);
const request = JSON.parse(await readFile(requestPath, 'utf8'));
const content = await readFile(request.skillFile, 'utf8');
const output = content.includes('mode: uppercase') ? request.task.toUpperCase() : request.task;
await writeFile(resultPath, JSON.stringify({
  schemaVersion: 1, fixtureId: request.fixtureId, arm: request.arm,
  repetition: request.repetition,
  loadedSkillSha256: createHash('sha256').update(content).digest('hex'),
  actualModel: 'deterministic-example', succeeded: true, output,
  interventions: 0, usage: null,
}));
