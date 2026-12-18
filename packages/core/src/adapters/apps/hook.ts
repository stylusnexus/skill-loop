import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from '../../config.js';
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

/** Why this tool call failed, or undefined. Codex does not say: see codexFailures. */
function toolError(app: App, input: AppHookInput): string | undefined {
  if (input.error) return input.error;
  const response = input.tool_response as { error?: unknown; llmContent?: unknown; exit_code?: number; output_for_prompt?: string } | undefined;
  if (!response || typeof response !== 'object') return undefined;
  if (app === 'gemini') {
    const content = typeof response.llmContent === 'string' ? response.llmContent : JSON.stringify(response.llmContent ?? '');
    if (response.error) return typeof response.error === 'string' ? response.error : JSON.stringify(response.error);
    return SHELL_TOOLS.has(input.tool_name ?? '') && /Exit Code: [1-9]/.test(content) ? content : undefined;
  }
  return response.exit_code ? `Exit code ${response.exit_code}\n${response.output_for_prompt ?? ''}` : undefined;
}

/** Failed commands of this turn, from the Codex session log. */
async function codexFailures(input: AppHookInput): Promise<string[]> {
  if (!input.transcript_path) return [];
  const log = await readFile(input.transcript_path, 'utf-8').catch(() => '');
  return log.split('\n').flatMap(line => {
    if (!line.includes('"CommandExecution"')) return [];
    try {
      const { turn_id, item } = JSON.parse(line).payload;
      if (turn_id !== input.turn_id || item?.type !== 'CommandExecution' || !item.exit_code) return [];
      return [`Exit code ${item.exit_code}\n${item.aggregated_output ?? ''}`];
    } catch {
      return [];
    }
  });
}

/** Handles one hook event and returns what to print for the agent. */
export async function handleAppHook(app: App, input: AppHookInput): Promise<object> {
  const root = input.cwd ?? process.cwd();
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
