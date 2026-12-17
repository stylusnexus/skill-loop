import { describe, it, expect } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const server = resolve(__dirname, '../../dist/mcp-server.js');

describe('recording a correction over MCP', () => {
  it('saves it without adding a run, and the usage report shows it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'skill-loop-fix-'));
    await mkdir(join(dir, '.claude/skills/deploy'), { recursive: true });
    await writeFile(join(dir, '.claude/skills/deploy/SKILL.md'), '---\nname: deploy\n---\n');
    await mkdir(join(dir, '.skill-telemetry'));
    await writeFile(join(dir, '.skill-telemetry/registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 'deploy', filePath: '.claude/skills/deploy/SKILL.md' }] }));
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, HOME: join(dir, 'home'), SKILL_LOOP_PROJECT_ROOT: dir } }));
    await client.callTool({ name: 'skill_loop_log', arguments: { skillName: 'deploy', correction: 'wrong region' } });
    const report = await client.callTool({ name: 'skill_loop_usage', arguments: {} });
    await client.close();
    expect((report.structuredContent as any).skills[0]).toMatchObject({ name: 'deploy', corrections: 1, toolErrors: 0 });
    await expect(readFile(join(dir, '.skill-telemetry/runs.jsonl'))).rejects.toThrow();
    await rm(dir, { recursive: true, force: true });
  });
});
