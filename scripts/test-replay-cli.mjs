// Exercise the built CLI through real subprocesses, not a mock core import.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const repo = fileURLToPath(new URL('..', import.meta.url));
const packageRoot = process.env.SKILL_LOOP_TEST_ROOT ?? join(repo, 'packages/cli');
const cli = join(packageRoot, 'dist/index.js');
const example = join(packageRoot, 'examples/replay');
const cwd = await mkdtemp(join(tmpdir(), 'skill-loop-cli-test-'));
function run(args, expected) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, expected, result.stderr + result.stdout);
  return JSON.parse(result.stdout);
}
try {
  const common = ['--baseline', join(example, 'baseline.md'), '--fixtures', join(example, 'fixtures'),
    '--runner', process.execPath, '--runner-arg', join(example, 'runner.mjs'), '--model', 'deterministic-example',
    '--skill-path', '.claude/agents/example.md'];
  const accepted = run(['replay', ...common, '--candidate', join(example, 'candidate.md')], 0);
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.baselineScore, 0.5);
  assert.equal(accepted.evaluationScore, 1);
  assert.equal(accepted.evaluationRunCount, 8);
  assert.ok(accepted.reportSha256);
  const report = JSON.parse(await readFile(accepted.reportPath, 'utf8'));
  assert.ok(report.runs.every(run => run.usage === null));
  const rejected = run(['replay', ...common, '--candidate', join(example, 'baseline.md')], 1);
  assert.equal(rejected.status, 'rejected');
  const incomplete = run(['evaluate', 'missing-amendment'], 2);
  assert.equal(incomplete.status, 'inconclusive');
  assert.equal(incomplete.baselineScore, null);
  const invalid = spawnSync(process.execPath, [cli, 'replay', ...common, '--candidate', join(example, 'candidate.md'), '--reps', '0'], { cwd, encoding: 'utf8', timeout: 15000 });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /positive integer/);
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [join(packageRoot, 'dist/mcp-server.js')], cwd,
    env: { ...Object.fromEntries(Object.entries(process.env).filter((entry) => entry[1] !== undefined)), SKILL_LOOP_PROJECT_ROOT: cwd },
  });
  const client = new Client({ name: 'replay-smoke', version: '1.0.0' });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.ok(tools.tools.some(tool => tool.name === 'skill_loop_replay'));
    const missing = await client.callTool({ name: 'skill_loop_evaluate', arguments: { amendmentId: 'missing' } });
    assert.equal(missing.isError, true);
    assert.equal(JSON.parse(missing.content[0].text).status, 'inconclusive');
    const measured = await client.callTool({ name: 'skill_loop_replay', arguments: {
      baseline: join(example, 'baseline.md'), candidate: join(example, 'candidate.md'),
      skillPath: '.claude/agents/example.md', replay: {
        fixturesDir: join(example, 'fixtures'), runnerArgv: [process.execPath, join(example, 'runner.mjs')],
        requestedModel: 'deterministic-example',
      },
    } });
    assert.equal(measured.isError, false);
    assert.equal(JSON.parse(measured.content[0].text).status, 'accepted');
  } finally { await client.close(); }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
console.log('CLI and MCP paired replay: accepted, rejected, inconclusive, and provenance verified');
