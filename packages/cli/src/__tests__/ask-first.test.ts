import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = resolve(__dirname, '../../dist/mcp-server.js');

describe('asking before a fix is drafted', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-ask-'));
    await mkdir(join(dir, '.skill-telemetry'));
    await writeFile(join(dir, 'SKILL.md'), '---\nname: deploy-app\n---\nsteps\n');
    await writeFile(join(dir, '.skill-telemetry/registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 'deploy-app', filePath: 'SKILL.md' }] }));
    await writeFile(join(dir, '.skill-telemetry/runs.jsonl'), JSON.stringify({ id: 'r1', skillId: 'k1', outcome: 'failure', timestamp: new Date().toISOString() }) + '\n');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function read(answer: 'accept' | 'decline') {
    const asked: string[] = [];
    const client = new Client({ name: 't', version: '1' }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async request => {
      asked.push(request.params.message);
      return { action: answer, content: {} };
    });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, SKILL_LOOP_PROJECT_ROOT: dir } }));
    const result = await client.callTool({ name: 'skill_loop_failures', arguments: { skillName: 'deploy-app' } });
    await client.close();
    return { asked, result };
  }

  it('gives the failures only after the user says yes', async () => {
    const { asked, result } = await read('accept');
    expect(asked[0]).toContain('deploy-app');
    expect(result.structuredContent).toMatchObject({ skillName: 'deploy-app' });
  });

  it('refuses a proposal the user never agreed to', async () => {
    const client = new Client({ name: 't', version: '1' }, { capabilities: { elicitation: {} } });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, SKILL_LOOP_PROJECT_ROOT: dir } }));
    const result = await client.callTool({ name: 'skill_loop_propose', arguments: { skillName: 'deploy-app', content: 'x', reason: 'x' } });
    await client.close();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('skill_loop_failures');
  });

  it('gives nothing when the user says no', async () => {
    const { result } = await read('decline');
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toContain('steps');
  });
});
