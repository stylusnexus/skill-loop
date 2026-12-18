#!/usr/bin/env node
import { preHook } from './pre-hook.js';
import { postHook } from './post-hook.js';
import { promptHook, stopHook } from './turn-hooks.js';
import { usageHook } from './usage-hook.js';
import { readHookInput } from './read-input.js';
import { handleAppHook, type App, type AppHookInput } from '../apps/hook.js';

const command = process.argv[2];

const APPS = ['codex', 'gemini', 'grok'];
const CLAUDE_COMMANDS = ['pre-hook', 'post-hook', 'prompt-hook', 'stop-hook'];

async function main() {
  if (command === 'app-hook') {
    const app = process.argv[3];
    const input = APPS.includes(app) ? await readHookInput<AppHookInput>() : null;
    process.stdout.write(JSON.stringify(input ? await handleAppHook(app as App, input) : {}));
    return;
  }
  // Grok also runs the hooks in .claude/settings.json, with its own tool names.
  if (CLAUDE_COMMANDS.includes(command)) {
    const input = await readHookInput<AppHookInput & { workspaceRoot?: string; hookEventName?: string }>();
    if (input?.hookEventName && input.workspaceRoot) {
      process.stdout.write(JSON.stringify(await handleAppHook('grok', input)));
      return;
    }
  }
  switch (command) {
    case 'pre-hook':
      await preHook();
      break;
    case 'post-hook':
      await postHook();
      break;
    case 'prompt-hook':
      await promptHook();
      break;
    case 'stop-hook':
      await stopHook();
      break;
    case 'usage-hook':
      await usageHook();
      break;
    default:
      console.error(`skill-loop-claude: unknown command "${command}"`);
      console.error('Usage: skill-loop-claude <pre-hook|post-hook|prompt-hook|stop-hook|usage-hook>');
      process.exit(1);
  }
}

main().catch(() => {
  // Hooks must never crash Claude Code -- swallow all errors
  process.exit(0);
});
