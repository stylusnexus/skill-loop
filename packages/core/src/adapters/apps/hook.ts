import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { loadConfig } from '../../config.js';
import { findProjectRoot } from '../../project-root.js';
import { DetectionPipeline } from '../../detector.js';
import { readJson } from '../../storage.js';
import type { SkillRegistry } from '../../types.js';
import { failureNotice } from '../claude/turn-hooks.js';

/** Coding agents besides Claude Code whose hooks skill-loop understands. */
export type App = 'codex' | 'gemini' | 'grok';

export interface AppHookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  workspaceRoot?: string;
  is_interrupt?: boolean;
  prompt?: string;
  turn_id?: string;
  transcript_path?: string | null;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  error?: string;
}

const SHELL_TOOLS = new Set(['Bash', 'run_shell_command', 'run_terminal_command']);
const SKILL_TOOLS = new Set(['activate_skill', 'skill', 'Skill']);
const READS = /\b(cat|sed|head|tail|nl|less|more|bat)\b/;

const expand = (cwd: string, path: string) => resolve(cwd, path.replace(/^~(?=\/)/, homedir()));

/** The names of the skills whose files this tool call reads or activates. */
function skillsUsed(input: AppHookInput, registry: SkillRegistry, root: string): string[] {
  const tool = input.tool_name ?? '';
  const args = input.tool_input ?? {};
  if (SKILL_TOOLS.has(tool)) {
    const name = args.name ?? args.skill;
    return typeof name === 'string' ? [name] : [];
  }
  let paths: string[] = [];
  if (tool === 'read_file') paths = Object.values(args).filter((v): v is string => typeof v === 'string');
  else if (SHELL_TOOLS.has(tool) && typeof args.command === 'string' && READS.test(args.command)) {
    paths = args.command.split(/[\s;|&"'<>()]+/);
  }
  const read = new Set(paths.filter(p => p.endsWith('SKILL.md')).map(p => expand(root, p)));
  return registry.skills.filter(s => read.has(expand(root, s.filePath))).map(s => s.name);
}

/** grep, test and diff exit 1 to answer "no". That is not a failure. */
function answersNo(command: unknown, exitCode: number): boolean {
  if (exitCode !== 1 || typeof command !== 'string') return false;
  const last = command.split(/&&|\|\||[;|\n]/).filter(part => part.trim()).pop() ?? '';
  return /^\s*(grep|rg|test|diff|\[)(\s|$)/.test(last);
}

/** Why this tool call failed, or undefined. Codex does not say: see codexFailures. */
function toolError(app: App, input: AppHookInput): string | undefined {
  if (input.is_interrupt) return undefined;
  if (input.error) return input.error;
  const response = input.tool_response as { error?: unknown; llmContent?: unknown; exit_code?: number; output_for_prompt?: string } | undefined;
  if (!response || typeof response !== 'object') return undefined;
  if (app === 'gemini') {
    const content = typeof response.llmContent === 'string' ? response.llmContent : JSON.stringify(response.llmContent ?? '');
    if (response.error) return typeof response.error === 'string' ? response.error : JSON.stringify(response.error);
    const code = Number(/Exit Code: (\d+)/.exec(content)?.[1] ?? 0);
    return SHELL_TOOLS.has(input.tool_name ?? '') && code && !answersNo(input.tool_input?.command, code) ? content : undefined;
  }
  return response.exit_code && !answersNo(input.tool_input?.command, response.exit_code) ? `Exit code ${response.exit_code}\n${response.output_for_prompt ?? ''}` : undefined;
}

/**
 * Failed commands of this turn, from the Codex session log. Commands that ran
 * before the first skill file was read are not the skill's.
 */
async function codexFailures(input: AppHookInput): Promise<string[]> {
  if (!input.transcript_path) return [];
  const all: string[] = [];
  let afterSkill: string[] | undefined;
  try {
    // Session logs grow large, so read one line at a time.
    for await (const line of createInterface({ input: createReadStream(input.transcript_path), crlfDelay: Infinity })) {
      if (!line.includes('"CommandExecution"')) continue;
      try {
        const { turn_id, item } = JSON.parse(line).payload;
        if (turn_id !== input.turn_id || item?.type !== 'CommandExecution') continue;
        const command = Array.isArray(item.command) ? item.command[item.command.length - 1] : item.command;
        if (String(command).includes('SKILL.md')) afterSkill ??= [];
        if (!item.exit_code || answersNo(command, item.exit_code)) continue;
        const error = `Exit code ${item.exit_code}\n${item.aggregated_output ?? ''}`;
        all.push(error);
        afterSkill?.push(error);
      } catch { /* not a line we know */ }
    }
  } catch {
    return [];
  }
  // A skill named with $ is never read, so the whole turn is its own.
  return afterSkill ?? all;
}

/** Handles one hook event and returns what to print for the agent. */
export async function handleAppHook(app: App, input: AppHookInput): Promise<object> {
  // Grok's cwd can be a subfolder; its workspaceRoot is the project.
  const root = await findProjectRoot(input.workspaceRoot ?? input.cwd ?? process.cwd());
  const config = await loadConfig(root);
  const telemetryDir = join(root, config.telemetryDir);
  const session = input.session_id;
  // Global hooks run everywhere: only projects that were set up are logged.
  if (!session || !(await access(join(telemetryDir, 'registry.json')).then(() => true, () => false))) return {};
  const registry = await readJson<SkillRegistry>(join(telemetryDir, 'registry.json'));
  if (!registry) return {};
  const pipeline = new DetectionPipeline(root, telemetryDir, config.detection, app);
  const start = (name: string) => pipeline.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: name }, session_id: session });

  switch (input.hook_event_name) {
    case 'UserPromptSubmit':
    case 'BeforeAgent':
      if (!input.prompt) break;
      await pipeline.handlePromptEvent(session, input.prompt);
      // Codex loads a skill named as $name without a tool call.
      for (const skill of registry.skills) {
        if (app === 'codex' && new RegExp(`\\$${skill.name.replace(/[^\w-]/g, '\\$&')}(?![\\w-])`).test(input.prompt)) await start(skill.name);
      }
      break;
    case 'PreToolUse':
    case 'BeforeTool':
      for (const name of skillsUsed(input, registry, root)) await start(name);
      break;
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'AfterTool': {
      const error = toolError(app, input);
      if (error) await pipeline.handlePostEvent({ tool_name: input.tool_name ?? '', tool_error: error, session_id: session });
      break;
    }
    case 'Stop':
    case 'AfterAgent': {
      if (app === 'codex') {
        for (const error of await codexFailures(input)) {
          await pipeline.handlePostEvent({ tool_name: 'Bash', tool_error: error, session_id: session });
        }
      }
      const notice = await failureNotice(root, await pipeline.handleStopEvent(session));
      if (notice) return { systemMessage: notice };
    }
  }
  return {};
}
