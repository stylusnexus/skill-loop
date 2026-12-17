import { readHookInput, hookPipeline } from './read-input.js';

// Neither hook may print: Claude Code adds UserPromptSubmit output to the context.

export async function promptHook(): Promise<void> {
  const input = await readHookInput<{ session_id?: string; prompt?: string }>();
  if (!input?.session_id || !input.prompt) return;
  await (await hookPipeline()).handlePromptEvent(input.session_id, input.prompt);
}

export async function stopHook(): Promise<void> {
  const input = await readHookInput<{ session_id?: string }>();
  if (!input?.session_id) return;
  await (await hookPipeline()).handleStopEvent(input.session_id);
}
