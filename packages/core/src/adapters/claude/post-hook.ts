import { readHookInput, hookPipeline } from './read-input.js';
import type { PostEvent } from '../../detector.js';

/** Handles PostToolUse, and PostToolUseFailure, which reports `error`. */
export async function postHook(): Promise<void> {
  const input = await readHookInput<PostEvent & { error?: string }>();
  if (!input) return;

  await (await hookPipeline()).handlePostEvent({
    tool_name: input.tool_name,
    tool_input: input.tool_input,
    tool_result: input.tool_result,
    tool_error: input.error ?? input.tool_error,
    is_interrupt: input.is_interrupt,
    session_id: input.session_id,
  });
}
