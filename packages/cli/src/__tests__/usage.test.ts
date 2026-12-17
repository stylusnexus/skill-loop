import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile, utimes } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = resolve(__dirname, '../../dist/mcp-server.js');
const hook = resolve(__dirname, '../../../core/dist/adapters/claude/cli.js');

describe('skill usage over MCP', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'skill-loop-home-'));
    const skill = join(home, '.claude/skills/deploy/SKILL.md');
    await mkdir(dirname(skill), { recursive: true });
    await writeFile(skill, '---\nname: deploy\n---\n');
    await utimes(skill, new Date(0), new Date(0));
    const session = join(home, '.claude/projects/p/s.jsonl');
    await mkdir(dirname(session), { recursive: true });
    await writeFile(session, JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), cwd: '/w/old', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'deploy' } }] } }) + '\n');
  });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  const env = () => ({ ...process.env as Record<string, string>, HOME: home, SKILL_LOOP_PROJECT_ROOT: home });

  async function report(args: Record<string, unknown>, answer?: 'accept' | 'decline') {
    const client = new Client({ name: 't', version: '1' }, { capabilities: answer ? { elicitation: {} } : {} });
    const asked: string[] = [];
    if (answer) client.setRequestHandler(ElicitRequestSchema, async request => {
      asked.push(request.params.message);
      return { action: answer, content: {} };
    });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: env() }));
    const result = await client.callTool({ name: 'skill_loop_usage', arguments: args });
    await client.close();
    return { asked, result, text: JSON.stringify(result.content) };
  }

  it('records a skill from the hook and reports it', async () => {
    execFileSync(process.execPath, [hook, 'usage-hook'], { env: env(), input: JSON.stringify({ tool_name: 'Skill', tool_input: { skill: 'deploy' }, cwd: '/w/client' }) });
    const { result } = await report({});
    expect((result.structuredContent as any).skills[0]).toMatchObject({ name: 'deploy', uses: 1, projects: ['client'] });
  });

  it('reads past sessions only after a yes', async () => {
    const no = await report({ readHistory: 'claude' }, 'decline');
    expect(no.asked[0]).toContain(join(home, '.claude', 'projects'));
    expect(no.result.isError).toBe(true);
    const yes = await report({ readHistory: 'claude' }, 'accept');
    expect((yes.result.structuredContent as any).skills[0]).toMatchObject({ uses: 1, projects: ['old'] });
    await expect(readFile(join(home, '.skill-loop/usage.jsonl'))).rejects.toThrow();
  });

  it('never takes the agent\'s word for consent', async () => {
    const { result, text } = await report({ readHistory: 'claude', userConfirmed: true });
    expect(result.isError).toBe(true);
    expect(text).toContain('skill-loop usage --read-history claude');
  });

  it('reads past sessions when the user types the command', () => {
    const out = execFileSync(process.execPath, [resolve(__dirname, '../../dist/index.js'), 'usage', '--days', '90', '--read-history', 'claude'], { env: env(), cwd: home }).toString();
    expect(out).toMatch(/deploy.*1 use/);
  });
});
