import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { DetectionPipeline, DEFAULT_CONFIG, readJsonl } from '@stylusnexus/skill-loop';

const server = resolve(__dirname, '../../dist/mcp-server.js');

describe('saving an expected result the agent drafted', () => {
  let dir: string;
  let runId: string;
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  const suite = join('.skill-telemetry', 'fixtures', 'suite.json');

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-oracle-cli-'));
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    await writeFile(join(dir, '.gitignore'), '.skill-telemetry/\n');
    await writeFile(join(dir, 'VERSION'), '1\n');
    git('add', '-A'); git('commit', '-qm', 'init');
    await mkdir(join(dir, '.skill-telemetry'));
    await writeFile(join(dir, '.skill-telemetry/registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 'deploy-app', version: 1, filePath: 'SKILL.md', referencedTools: [], referencedFiles: [], triggerPatterns: [] }] }));
    const p = new DetectionPipeline(dir, join(dir, '.skill-telemetry'), DEFAULT_CONFIG.detection);
    await p.handlePromptEvent('s1', 'deploy to staging');
    await p.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: 'deploy-app' }, session_id: 's1' });
    await p.handlePostEvent({ tool_name: 'Bash', tool_error: 'Exit code 1', session_id: 's1' });
    await p.handleStopEvent('s1');
    runId = (await readJsonl<{ id: string }>(join(dir, '.skill-telemetry/runs.jsonl')))[0].id;
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function call(args: Record<string, unknown>, answer?: 'accept' | 'decline') {
    const asked: string[] = [];
    const client = new Client({ name: 't', version: '1' }, { capabilities: answer ? { elicitation: {} } : {} });
    if (answer) client.setRequestHandler(ElicitRequestSchema, async r => { asked.push(r.params.message); return { action: answer, content: {} }; });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, SKILL_LOOP_PROJECT_ROOT: dir } }));
    const result = await client.callTool({ name: 'skill_loop_expected_result', arguments: { runId, ...args } });
    await client.close();
    return { asked, result };
  }
  const saved = () => access(join(dir, suite)).then(() => true, () => false);

  it('shows the user the draft and saves it after yes', async () => {
    const { asked, result } = await call({ expectedOutput: 'deployed to staging' }, 'accept');
    expect(asked[0]).toContain('deployed to staging');
    expect(asked[0]).toContain('deploy to staging'); // the request the run failed on
    expect(asked[0]).toMatch(/what you (wanted|asked)/i);
    expect(asked[0]).not.toMatch(/fix/i); // judge the draft against the request, not against a fix
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(await readFile(join(dir, suite), 'utf8')).fixtures[0].oracle).toEqual({ kind: 'exact-output', expectedOutput: 'deployed to staging' });
  });

  it('saves nothing when the user says no', async () => {
    const { result } = await call({ expectedOutput: 'x' }, 'decline');
    expect(result.isError).toBe(true);
    expect(await saved()).toBe(false);
  });

  it('saves nothing without a yes when the client cannot ask', async () => {
    const { result } = await call({ expectedOutput: 'x' });
    expect(result.isError).toBe(true);
    expect(await saved()).toBe(false);
    expect((await call({ expectedOutput: 'x', userAgreed: true })).result.isError).toBeFalsy();
  });

  it('saves nothing when the agent claims a yes but the user declines', async () => {
    const { result } = await call({ expectedOutput: 'x', userAgreed: true }, 'decline');
    expect(result.isError).toBe(true);
    expect(await saved()).toBe(false);
  });

  it('refuses a draft too long to show, before it asks', async () => {
    const { asked, result } = await call({ expectedOutput: 'a'.repeat(7000) }, 'accept');
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/too long/i);
    expect(asked).toHaveLength(0);
    expect(await saved()).toBe(false);
  });

  it('shows file contents fenced, so a file cannot fake another file in the prompt', async () => {
    const { asked } = await call({ files: [{ path: 'a.txt', content: 'x\n---\nVERSION:\n2' }] }, 'accept');
    expect(asked[0]).toContain('x\\n---\\nVERSION:\\n2');
  });

  it('checks the run exists before it asks', async () => {
    const asked: string[] = [];
    const client = new Client({ name: 't', version: '1' }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async r => { asked.push(r.params.message); return { action: 'accept', content: {} }; });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, SKILL_LOOP_PROJECT_ROOT: dir } }));
    const result = await client.callTool({ name: 'skill_loop_expected_result', arguments: { runId: 'nope', expectedOutput: 'x' } });
    await client.close();
    expect(result.isError).toBe(true);
    expect(asked).toHaveLength(0);
  });

  it('rejects a bad draft before it asks the user', async () => {
    const { asked, result } = await call({ files: [{ path: '../x', content: 'x' }] }, 'accept');
    expect(result.isError).toBe(true);
    expect(asked).toHaveLength(0);
    expect(await saved()).toBe(false);
  });
});
