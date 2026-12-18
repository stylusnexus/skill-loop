import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RegistryManager } from '../registry.js';
import { handleAppHook, type App } from '../adapters/apps/hook.js';
import { _resetCache } from '../detector.js';
import { addAppHooks } from '../adapters/apps/config.js';
import type { SkillRun } from '../types.js';

describe('hooks of other coding agents', () => {
  let dir: string;
  const telemetry = () => join(dir, '.skill-telemetry');

  beforeEach(async () => {
    _resetCache();
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-apps-'));
    await mkdir(join(dir, '.agents/skills/deploy-app'), { recursive: true });
    await writeFile(join(dir, '.agents/skills/deploy-app/SKILL.md'), '---\nname: deploy-app\ndescription: Deploy.\n---\n# Deploy\n');
    await mkdir(telemetry());
    await new RegistryManager(dir, telemetry()).scan(['.agents/skills']);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const send = (app: App, event: Record<string, unknown>) => handleAppHook(app, { session_id: 's', cwd: dir, ...event });
  const runs = async (): Promise<SkillRun[]> =>
    (await readFile(join(telemetry(), 'runs.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));

  /** Codex's hooks omit the exit code, so it comes from the session log. */
  async function codexTurn(exitCode: number, prompt = 'deploy it') {
    const transcript = join(dir, 'rollout.jsonl');
    await writeFile(transcript, JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1', item: {
      type: 'CommandExecution', status: exitCode ? 'failed' : 'completed', exit_code: exitCode, aggregated_output: 'bash: scripts/deploy.sh: No such file or directory\n',
    } } }) + '\n');
    const base = { turn_id: 't1', transcript_path: transcript };
    await send('codex', { ...base, hook_event_name: 'UserPromptSubmit', prompt });
    const read = { tool_name: 'Bash', tool_input: { command: 'cat .agents/skills/deploy-app/SKILL.md; ls -la' } };
    await send('codex', { ...base, hook_event_name: 'PreToolUse', ...read });
    await send('codex', { ...base, hook_event_name: 'PostToolUse', ...read, tool_response: 'text' });
    await send('codex', { ...base, hook_event_name: 'Stop' });
  }

  it('codex: logs a failed skill run with its request', async () => {
    await codexTurn(127);
    expect(await runs()).toMatchObject([{ platform: 'codex', outcome: 'failure', input: 'deploy it' }]);
    expect((await runs())[0].errorDetail).toContain('No such file');
  });

  it('codex: logs a clean run as a success', async () => {
    await codexTurn(0);
    expect(await runs()).toMatchObject([{ platform: 'codex', outcome: 'success' }]);
  });

  it('codex: sees a skill named with $ in the request', async () => {
    await send('codex', { turn_id: 't1', hook_event_name: 'UserPromptSubmit', prompt: '$deploy-app to staging' });
    await send('codex', { turn_id: 't1', hook_event_name: 'Stop' });
    expect(await runs()).toMatchObject([{ platform: 'codex', outcome: 'success' }]);
  });

  it('codex: does not blame a skill for what failed before it was read', async () => {
    const transcript = join(dir, 'rollout.jsonl');
    const item = (command: string, exit_code: number, aggregated_output = '') => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', turn_id: 't1',
      item: { type: 'CommandExecution', command: ['/bin/zsh', '-lc', command], exit_code, aggregated_output } } });
    await writeFile(transcript, [
      item('bash scripts/old.sh', 1, 'earlier, unrelated'),
      item('cat .agents/skills/deploy-app/SKILL.md', 0),
      item('grep -n TODO src/a.ts', 1),
      item('test -f .env.local', 1),
    ].join('\n'));
    const base = { turn_id: 't1', transcript_path: transcript };
    await send('codex', { ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat .agents/skills/deploy-app/SKILL.md' } });
    await send('codex', { ...base, hook_event_name: 'Stop' });
    expect(await runs()).toMatchObject([{ outcome: 'success' }]);
  });

  it('grok: finds the project from workspaceRoot, and ignores a stopped tool', async () => {
    const base = { cwd: join(dir, '.agents'), workspaceRoot: dir };
    await send('grok', { ...base, hook_event_name: 'PreToolUse', tool_name: 'skill', tool_input: { skill: 'deploy-app' } });
    await send('grok', { ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'run_terminal_command', tool_input: { command: 'sleep 9' }, error: 'stopped', is_interrupt: true });
    await send('grok', { ...base, hook_event_name: 'Stop' });
    expect(await runs()).toMatchObject([{ outcome: 'success' }]);
  });

  it('gemini: logs a failed shell command against the activated skill', async () => {
    await send('gemini', { hook_event_name: 'BeforeAgent', prompt: 'deploy it' });
    await send('gemini', { hook_event_name: 'BeforeTool', tool_name: 'activate_skill', tool_input: { name: 'deploy-app' } });
    await send('gemini', { hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command: 'x' },
      tool_response: { llmContent: 'Output: boom\nExit Code: 127\n' } });
    await send('gemini', { hook_event_name: 'AfterAgent' });
    expect(await runs()).toMatchObject([{ platform: 'gemini', outcome: 'failure', input: 'deploy it' }]);
  });

  it('grok: logs a failed terminal command after the skill file is read', async () => {
    await send('grok', { hook_event_name: 'UserPromptSubmit', hookEventName: 'user_prompt_submit', prompt: 'deploy it' });
    await send('grok', { hook_event_name: 'PreToolUse', tool_name: 'read_file', tool_input: { path: join(dir, '.agents/skills/deploy-app/SKILL.md') } });
    await send('grok', { hook_event_name: 'PostToolUse', tool_name: 'run_terminal_command', tool_input: { command: 'x' },
      tool_response: { type: 'Bash', exit_code: 2, output_for_prompt: 'boom' } });
    await send('grok', { hook_event_name: 'Stop' });
    expect(await runs()).toMatchObject([{ platform: 'grok', outcome: 'failure' }]);
  });

  it('writes nothing in a project that was not set up', async () => {
    await rm(telemetry(), { recursive: true });
    await codexTurn(127);
    await expect(readFile(join(telemetry(), 'runs.jsonl'))).rejects.toThrow();
  });
});

describe('adding hooks to a project', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'skill-loop-apps-config-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('keeps existing settings and adds the hooks once', async () => {
    await mkdir(join(dir, '.gemini'));
    await writeFile(join(dir, '.gemini/settings.json'), '{"theme":"dark","hooks":{"AfterTool":[{"matcher":"x","hooks":[]}]}}');
    expect(await addAppHooks(dir, 'gemini')).toBe(true);
    expect(await addAppHooks(dir, 'gemini')).toBe(false);
    const settings = JSON.parse(await readFile(join(dir, '.gemini/settings.json'), 'utf8'));
    expect(settings.theme).toBe('dark');
    expect(settings.hooks.AfterTool).toHaveLength(2);
  });

  it('leaves a file it cannot parse alone', async () => {
    await mkdir(join(dir, '.codex'));
    await writeFile(join(dir, '.codex/hooks.json'), 'not json');
    await expect(addAppHooks(dir, 'codex')).rejects.toThrow(/unchanged/);
    expect(await readFile(join(dir, '.codex/hooks.json'), 'utf8')).toBe('not json');
  });
});
