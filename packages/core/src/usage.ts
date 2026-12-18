import { appendFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { readJson, readJsonl } from './storage.js';
import { readCorrections, isNoiseError } from './corrections.js';
import type { SkillRegistry, SkillRun } from './types.js';
import { basename, dirname, join, sep } from 'node:path';

/** One use of a skill. Nothing about what was asked is kept. */
export interface UsageEvent {
  skill: string;
  at: string;
  project: string;
}

export type UsageStatus = 'used' | 'unused' | 'too-new' | 'not-enough-history';

export interface SkillUsage {
  name: string;
  source: 'personal' | 'project' | 'plugin';
  status: UsageStatus;
  uses: number;
  lastUsed: string | null;
  projects: string[];
  /** Runs in this project that hit a tool error, noise left out. */
  toolErrors: number;
  /** Times the user said the output was wrong, in this project. */
  corrections: number;
}

export interface UsageReport {
  days: number;
  countingSince: string | null;
  skills: SkillUsage[];
}

export type HistorySource = 'claude' | 'codex' | 'gemini' | 'other';

export const HISTORY_FOLDERS: Record<Exclude<HistorySource, 'other'>, string> = {
  claude: join(homedir(), '.claude', 'projects'),
  codex: join(homedir(), '.codex', 'sessions'),
  gemini: join(homedir(), '.gemini', 'tmp'),
};

interface Installed {
  name: string;
  /** Also answers to the name written in the skill file. */
  alias?: string;
  source: SkillUsage['source'];
  installedAt: number;
}

const DAY = 24 * 60 * 60 * 1000;
const usagePath = (home: string) => join(home, '.skill-loop', 'usage.jsonl');

async function append(home: string, record: object): Promise<void> {
  await mkdir(dirname(usagePath(home)), { recursive: true });
  await appendFile(usagePath(home), JSON.stringify(record) + '\n');
}

/** Marks the day counting began, so "no uses" can mean something. */
export async function startTracking(home = homedir(), since = new Date()): Promise<void> {
  if (!(await readUsage(home)).since) await append(home, { started: since.toISOString() });
}

/** Records a skill call, or a typed /command that names an installed skill. */
export async function recordFromHook(
  home: string,
  input: { tool_name?: string; tool_input?: Record<string, unknown>; prompt?: string; cwd?: string },
): Promise<void> {
  // Runs on every prompt in every project: leave early unless it can be a skill.
  if (input.tool_name !== 'Skill' && !input.prompt?.startsWith('/')) return;
  await startTracking(home);
  const cwd = input.cwd ?? process.cwd();
  let skill = input.tool_name === 'Skill' ? input.tool_input?.skill : undefined;
  const command = /^\/([\w.:-]+)/.exec(input.prompt ?? '')?.[1];
  if (command) skill = match(command, await installedSkills(home, cwd))?.name;
  if (typeof skill !== 'string') return;
  await append(home, { skill, at: new Date().toISOString(), project: basename(await projectRootOf(cwd, home)) });
}

async function readUsage(home: string): Promise<{ since: string | null; events: UsageEvent[] }> {
  const raw = await readFile(usagePath(home), 'utf8').catch(() => '');
  let since: string | null = null;
  const events: UsageEvent[] = [];
  for (const line of raw.split('\n')) {
    let record: Partial<UsageEvent> & { started?: string };
    try { record = JSON.parse(line); } catch { continue; }
    const at = record.started ?? record.at;
    if (!at) continue;
    if (!since || at < since) since = at;
    if (record.skill) events.push(record as UsageEvent);
  }
  return { since, events };
}

/** When a plugin skill first appeared, judged from the versions still cached. */
async function firstSeen(installPath: string, name: string, fallback: number): Promise<number> {
  if (!installPath.includes(`${sep}cache${sep}`)) return fallback;
  const versions = await readdir(dirname(installPath)).catch(() => [] as string[]);
  const times = await Promise.all(versions.map(v =>
    stat(join(dirname(installPath), v, 'skills', name, 'SKILL.md')).then(i => i.mtimeMs, () => Infinity)));
  return Math.min(fallback, ...times);
}

async function skillsIn(dir: string, source: Installed['source'], prefix = '', plugin?: { path: string; installedAt: number }): Promise<Installed[]> {
  const found: Installed[] = [];
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = join(dir, name, 'SKILL.md');
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const declared = /^name:\s*["']?([\w.:-]+)/m.exec(await readFile(file, 'utf8').catch(() => ''))?.[1];
    // An update can add a skill to a plugin installed long ago.
    const installedAt = plugin
      ? Math.max(plugin.installedAt || 0, await firstSeen(plugin.path, name, info.mtimeMs))
      : info.mtimeMs;
    found.push({ name: prefix + name, alias: declared && declared !== name ? prefix + declared : undefined, source, installedAt });
  }
  return found;
}

/** The nearest folder up from here that holds project skills or a repository. */
async function projectRootOf(cwd: string, home: string): Promise<string> {
  for (let dir = cwd; dir !== dirname(dir) && dir !== home; dir = dirname(dir)) {
    for (const marker of [join('.claude', 'skills'), join('.agents', 'skills'), '.git']) {
      if (await stat(join(dir, marker)).catch(() => null)) return dir;
    }
  }
  return cwd;
}

/** Personal, project and plugin skills. */
async function installedSkills(home: string, cwd: string): Promise<Installed[]> {
  const projectRoot = await projectRootOf(cwd, home);
  const skills: Installed[] = [];
  // Claude Code's folder comes last, so it wins when two agents hold the same name.
  for (const app of ['.grok', '.gemini', '.codex', '.agents', '.claude']) {
    skills.push(...await skillsIn(join(projectRoot, app, 'skills'), 'project'));
    skills.push(...await skillsIn(join(home, app, 'skills'), 'personal'));
  }
  const raw = await readFile(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8').catch(() => '{}');
  let plugins: Record<string, { installPath?: string; installedAt?: string; projectPath?: string }[]> = {};
  try { plugins = JSON.parse(raw).plugins ?? {}; } catch { /* no plugin skills */ }
  for (const [key, installs] of Object.entries(plugins)) {
    for (const install of installs) {
      // A plugin installed for one project is not loaded in the others.
      if (!install.installPath || (install.projectPath && install.projectPath !== projectRoot)) continue;
      skills.push(...await skillsIn(join(install.installPath, 'skills'), 'plugin', `${key.split('@')[0]}:`,
        { path: install.installPath, installedAt: Date.parse(install.installedAt ?? '') }));
    }
  }
  return [...new Map(skills.map(s => [s.name, s])).values()];
}

/** Exact name, or the only plugin skill with that short name. */
function match(name: string, skills: Installed[]): Installed | undefined {
  const exact = skills.find(s => s.name === name) ?? skills.find(s => s.alias === name);
  if (exact) return exact;
  const short = skills.filter(s => s.name.endsWith(`:${name}`) || s.alias?.endsWith(`:${name}`));
  return short.length === 1 ? short[0] : undefined;
}

/** The installed skill a name refers to, plugin skills included. */
export async function findInstalledSkill(name: string, projectRoot: string, home = homedir()): Promise<string | null> {
  return match(name, await installedSkills(home, projectRoot))?.name ?? null;
}

export async function usageReport(options: {
  projectRoot: string;
  days: 30 | 60 | 90;
  home?: string;
  history?: UsageEvent[];
  telemetryDir?: string;
}): Promise<UsageReport> {
  const home = options.home ?? homedir();
  const installed = await installedSkills(home, options.projectRoot);
  const recorded = await readUsage(home);
  const events = [...recorded.events, ...options.history ?? []];
  const countingSince = [recorded.since, ...(options.history ?? []).map(e => e.at)]
    .filter((v): v is string => !!v).sort()[0] ?? null;
  const cutoff = Date.now() - options.days * DAY;

  const byName = new Map<string, UsageEvent[]>();
  for (const event of events) {
    const skill = match(event.skill, installed);
    if (skill) byName.set(skill.name, [...byName.get(skill.name) ?? [], event]);
  }

  const telemetryDir = options.telemetryDir ?? join(options.projectRoot, '.skill-telemetry');
  const registry = await readJson<SkillRegistry>(join(telemetryDir, 'registry.json')).catch(() => null);
  const idToName = new Map((registry?.skills ?? []).map(s => [s.id, match(s.name, installed)?.name]));
  const countByName = (rows: { skillId: string; at: string }[]) => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const name = idToName.get(row.skillId);
      if (name && Date.parse(row.at) >= cutoff) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  };
  const runs = await readJsonl<SkillRun>(join(telemetryDir, 'runs.jsonl'));
  const errors = countByName(runs
    .filter(r => r.outcome === 'failure' && r.errorDetail && !isNoiseError(r.errorDetail))
    .map(r => ({ skillId: r.skillId, at: r.timestamp })));
  const corrected = new Map<string, number>();
  for (const correction of await readCorrections(telemetryDir)) {
    const name = match(correction.skill, installed)?.name;
    if (name && Date.parse(correction.at) >= cutoff) corrected.set(name, (corrected.get(name) ?? 0) + 1);
  }

  const skills = installed.map((skill): SkillUsage => {
    const uses = byName.get(skill.name) ?? [];
    const recent = uses.filter(u => Date.parse(u.at) >= cutoff).length;
    const status: UsageStatus = recent > 0 ? 'used'
      : skill.installedAt > cutoff ? 'too-new'
      : !countingSince || Date.parse(countingSince) > cutoff ? 'not-enough-history'
      : 'unused';
    return {
      name: skill.name,
      source: skill.source,
      status,
      uses: uses.length,
      lastUsed: uses.map(u => u.at).sort().pop() ?? null,
      projects: [...new Set(uses.map(u => u.project))].sort(),
      toolErrors: errors.get(skill.name) ?? 0,
      corrections: corrected.get(skill.name) ?? 0,
    };
  }).sort((a, b) => a.uses - b.uses || a.name.localeCompare(b.name));

  return { days: options.days, countingSince, skills };
}

const SKILL_FILE = /(?:([\w.-]+)\/[\w.-]+\/)?skills\/([\w.-]+)\/SKILL\.md/g;

/** Skill names from paths. Plugin paths are plugins/cache/market/<plugin>/<version>/skills/<name>. */
function skillsInText(text: string): string[] {
  return [...text.matchAll(SKILL_FILE)].map(m =>
    m[1] && /plugins\/cache\/[\w.-]+\/$/.test(text.slice(0, m.index)) ? `${m[1]}:${m[2]}` : m[2]);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function skillsInRecord(record: any): string[] {
  const found: string[] = [];
  const content = record?.message?.content;
  if (record?.type === 'assistant' && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type !== 'tool_use') continue;
      if (block.name === 'Skill' && typeof block.input?.skill === 'string') found.push(block.input.skill);
      if (block.name === 'Read') found.push(...skillsInText(String(block.input?.file_path ?? '')));
    }
  }
  if (record?.type === 'user' && typeof content === 'string') {
    const command = /<command-name>\/?([\w.:-]+)<\/command-name>/.exec(content)?.[1];
    if (command) found.push(command);
  }
  // Codex and similar: only tool calls, because prompts list every skill's path.
  const call = record?.payload ?? record;
  if (call?.type === 'function_call' || call?.type === 'custom_tool_call') {
    found.push(...skillsInText(String(call.arguments ?? call.input ?? '')));
  }
  return found;
}

/** Gemini keeps tool calls on a message, alone or inside a rewrite of the message list. */
function geminiSkills(record: any): { skill: string; timestamp: string; id: string }[] {
  return (record?.$set?.messages ?? [record]).flatMap((message: any) =>
    (message?.toolCalls ?? []).flatMap((call: any) => {
      const skills = call?.name === 'activate_skill' && typeof call.args?.name === 'string' ? [call.args.name]
        : call?.name === 'read_file' ? skillsInText(String(call.args?.file_path ?? '')) : [];
      return skills.map((skill: string) => ({ skill, timestamp: message.timestamp, id: String(call.id) }));
    }));
}

async function sessionFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(e =>
    e.isDirectory() ? sessionFiles(join(dir, e.name))
      : e.isFile() && e.name.endsWith('.jsonl') ? Promise.resolve([join(dir, e.name)]) : Promise.resolve([])));
  return nested.flat();
}

/** Reads past sessions. Call only when the user chose to. */
export async function readHistory(source: HistorySource, folder?: string): Promise<UsageEvent[]> {
  const dir = folder ?? (source === 'other' ? undefined : HISTORY_FOLDERS[source]);
  if (!dir) throw new Error('Give the folder to read.');
  const events: UsageEvent[] = [];
  const files = await sessionFiles(dir);
  if (files.length === 0) throw new Error(`No session files (.jsonl) in ${dir}.`);
  // Gemini writes a message again each time it changes.
  const seen = new Set<string>();
  for (const file of files) {
    let project = basename(dirname(file));
    if (project === 'chats') project = basename(dirname(dirname(file)));
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (!line.includes('SKILL.md') && !line.includes('"activate_skill"') && !line.includes('"Skill"') && !line.includes('<command-name>') && !line.includes('"session_meta"') && !line.includes('"turn_context"')) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      const cwd = record?.cwd ?? record?.payload?.cwd;
      if (typeof cwd === 'string') project = basename(cwd);
      for (const { skill, timestamp, id } of [...skillsInRecord(record).map(skill => ({ skill, timestamp: record.timestamp, id: undefined })), ...geminiSkills(record)]) {
        const at = new Date(timestamp ?? NaN);
        if (Number.isNaN(at.getTime()) || (id && seen.has(id))) continue;
        if (id) seen.add(id);
        events.push({ skill, at: at.toISOString(), project });
      }
    }
  }
  return events;
}
