import { join } from 'node:path';
import { readHookInput, hookPipeline, hookRoot } from './read-input.js';
import { loadConfig } from '../../config.js';
import { readJson, readJsonl } from '../../storage.js';
import type { SkillRegistry, SkillRun } from '../../types.js';

// The prompt hook must not print: Claude Code adds its output to the context.

export async function promptHook(): Promise<void> {
  const input = await readHookInput<{ session_id?: string; prompt?: string }>();
  if (!input?.session_id || !input.prompt) return;
  await (await hookPipeline()).handlePromptEvent(input.session_id, input.prompt);
}

export async function stopHook(): Promise<void> {
  const input = await readHookInput<{ session_id?: string }>();
  if (!input?.session_id) return;
  const failed = await (await hookPipeline()).handleStopEvent(input.session_id);
  const notice = await failureNotice(await hookRoot(), failed);
  // systemMessage is shown to the user, not to the model.
  if (notice) process.stdout.write(JSON.stringify({ systemMessage: notice }));
}

/** Tells the user about skills that have enough failures to test a fix. */
export async function failureNotice(projectRoot: string, skillIds: string[]): Promise<string | null> {
  if (skillIds.length === 0) return null;
  const config = await loadConfig(projectRoot);
  const telemetryDir = join(projectRoot, config.telemetryDir);
  const registry = await readJson<SkillRegistry>(join(telemetryDir, 'registry.json'));
  const runs = await readJsonl<SkillRun>(join(telemetryDir, 'runs.jsonl'));
  const lines = [...new Set(skillIds)].flatMap(id => {
    const name = registry?.skills.find(s => s.id === id)?.name;
    const count = runs.filter(r => r.skillId === id && r.outcome === 'failure').length;
    return name && count >= config.thresholds.minFailedRuns
      ? [`skill-loop: ${name} has ${count} failed runs. Want a fix drafted? Say "draft a fix for ${name}".`]
      : [];
  });
  return lines.join('\n') || null;
}
