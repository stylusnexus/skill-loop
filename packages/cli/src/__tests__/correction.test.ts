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
    // Tool descriptions may be hidden until a tool is loaded. These are always shown.
    expect(client.getInstructions()).toContain('skill_loop_log');
    const unknown = await client.callTool({ name: 'skill_loop_log', arguments: { skillName: 'nope', correction: 'x' } });
    expect(unknown.isError).toBe(true);
    await mkdir(join(dir, '.claude/skills/extra'), { recursive: true });
    await writeFile(join(dir, '.claude/skills/extra/SKILL.md'), '---\nname: extra\n---\n');
    const unregistered = await client.callTool({ name: 'skill_loop_log', arguments: { skillName: 'extra', correction: 'x', outcome: 'failure' } });
    expect(unregistered.isError).toBeFalsy();
    const report = await client.callTool({ name: 'skill_loop_usage', arguments: {} });
    await client.close();
    expect((report.structuredContent as any).skills.find((s: any) => s.name === 'deploy')).toMatchObject({ name: 'deploy', corrections: 1, toolErrors: 0 });
    await expect(readFile(join(dir, '.skill-telemetry/runs.jsonl'))).rejects.toThrow();
    const again = new Client({ name: 't', version: '1' });
    await again.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env as Record<string, string>, HOME: join(dir, 'home'), SKILL_LOOP_PROJECT_ROOT: dir } }));
    await again.callTool({ name: 'skill_loop_log', arguments: { skillName: 'deploy', correction: 'still wrong', outcome: 'failure', errorDetail: 'exit 1' } });
    await again.close();
    expect(await readFile(join(dir, '.skill-telemetry/runs.jsonl'), 'utf8')).toContain('exit 1');
    await rm(dir, { recursive: true, force: true });
  });
});
