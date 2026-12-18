import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CLAUDE_HOOKS, claudeHookCommand } from '../claude/hook-command.js';
import type { App } from './hook.js';

const command = (app: App) =>
  `if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude app-hook ${app}; else npx --package=@stylusnexus/skill-loop skill-loop-claude app-hook ${app}; fi`;

interface Hook { name: string; matcher?: string; command: string }

export const APP_HOOKS: Record<App, { file: string; hooks: Hook[]; after: string }> = {
  codex: {
    file: '.codex/hooks.json',
    hooks: ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop'].map(name => ({ name, command: command('codex') })),
    after: 'Codex runs them after you trust this project and approve them in /hooks.',
  },
  gemini: {
    file: '.gemini/settings.json',
    hooks: ['BeforeAgent', 'BeforeTool', 'AfterTool', 'AfterAgent'].map(name => ({ name, matcher: '*', command: command('gemini') })),
    after: 'Gemini runs them after you trust this folder.',
  },
  // Grok also runs the Claude Code hooks, and skips a command it has already run.
  grok: {
    file: '.grok/hooks/skill-loop.json',
    hooks: CLAUDE_HOOKS.map(({ name, event, matcher }) => ({ name, matcher, command: claudeHookCommand(event) })),
    after: 'Grok runs them after you approve this project with /hooks-trust.',
  },
};

/** Adds the app's hooks to the project. Returns false if they are already there. */
export async function addAppHooks(projectRoot: string, app: App): Promise<boolean> {
  const path = join(projectRoot, APP_HOOKS[app].file);
  let settings: { hooks?: Record<string, unknown[]> } = {};
  try {
    settings = JSON.parse(await readFile(path, 'utf-8'));
  } catch (e) {
    // Never overwrite a file we cannot read or parse.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Not plain JSON, or unreadable: ${APP_HOOKS[app].file}. Left it unchanged.`);
  }
  if (JSON.stringify(settings.hooks ?? {}).includes('skill-loop-claude')) return false;
  settings.hooks ??= {};
  for (const { name, matcher, command } of APP_HOOKS[app].hooks) {
    (settings.hooks[name] ??= []).push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] });
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(settings, null, 2) + '\n');
  return true;
}
