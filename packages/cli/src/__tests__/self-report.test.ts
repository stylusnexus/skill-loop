import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const server = resolve(__dirname, '../../dist/mcp-server.js');

describe('apps without hooks or prompts', () => {
  let dir: string;
  let client: Client;
  const runs = async () => (await readFile(join(dir, '.skill-telemetry/runs.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-self-'));
    await mkdir(join(dir, '.skill-telemetry'));
    await writeFile(join(dir, 'SKILL.md'), '---\nname: deploy-app\n---\nsteps\n');
    await writeFile(join(dir, '.skill-telemetry/registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 'deploy-app', filePath: 'SKILL.md' }] }));
    client = new Client({ name: 't', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, SKILL_LOOP_PROJECT_ROOT: dir } }));
  });
  afterEach(async () => { await client.close(); await rm(dir, { recursive: true, force: true }); });

  it('asks the agent to report runs, and marks them as reported', async () => {
    expect(client.getInstructions()).toMatch(/outcome/);
    await call('skill_loop_log', { skillName: 'deploy-app', outcome: 'failure', taskContext: 'deploy it' });
    expect(await runs()).toMatchObject([{ reportedBy: 'agent', input: 'deploy it' }]);
  });

  it('does not count a run twice when a hook already logged it', async () => {
    await writeFile(join(dir, '.skill-telemetry/runs.jsonl'), JSON.stringify({ id: 'r1', skillId: 'k1', outcome: 'failure', platform: 'codex', timestamp: new Date().toISOString() }) + '\n');
    const result = await call('skill_loop_log', { skillName: 'deploy-app', outcome: 'failure' });
    expect(JSON.stringify(result.content)).toContain('already');
    expect(await runs()).toHaveLength(1);
  });

  it('drafts nothing until the user agreed', async () => {
    await call('skill_loop_log', { skillName: 'deploy-app', outcome: 'failure' });
    const result = await call('skill_loop_propose', { skillName: 'deploy-app', content: 'x', reason: 'x' });
    expect(JSON.stringify(result.content)).toContain('has not agreed');
  });

  it('is not blocked by a session left behind by a crash', async () => {
    await mkdir(join(dir, '.skill-telemetry/.sessions'));
    const old = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    await writeFile(join(dir, '.skill-telemetry/.sessions/dead--k1.json'), JSON.stringify({ sessionId: 'dead', skillId: 'k1', runId: 'r', openedAt: old, startedAt: old, lastActivityAt: old }));
    await call('skill_loop_log', { skillName: 'deploy-app', outcome: 'success' });
    expect(await runs()).toMatchObject([{ reportedBy: 'agent' }]);
  });

  it('gives failures only after the agent says the user agreed', async () => {
    await call('skill_loop_log', { skillName: 'deploy-app', outcome: 'failure' });
    const first = await call('skill_loop_failures', { skillName: 'deploy-app' });
    expect(first.isError).toBe(true);
    expect(JSON.stringify(first.content)).toContain('userAgreed');
    const second = await call('skill_loop_failures', { skillName: 'deploy-app', userAgreed: true });
    expect(second.structuredContent).toMatchObject({ skillName: 'deploy-app' });
  });
});
