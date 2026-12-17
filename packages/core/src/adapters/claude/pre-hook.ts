import { readHookInput, hookPipeline } from './read-input.js';
import type { PreEvent } from '../../detector.js';

export async function preHook(): Promise<void> {
  const input = await readHookInput<PreEvent>();
  if (!input) return;

  await (await hookPipeline()).handlePreEvent({
    tool_name: input.tool_name,
    tool_input: input.tool_input ?? {},
    session_id: input.session_id,
  });
}
