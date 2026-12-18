import { stat, readdir, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { join, relative, sep, posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  SkillRegistry,
  SkillRecord,
  SkillRun,
  DetectionMethod,
  DetectionSignal,
  DetectedSkillRun,
  DetectionSession,
  Platform,
  DetectionConfig,
  RunOutcome,
} from './types.js';
import { readJson, writeJsonAtomic } from './storage.js';
import { TelemetryWriter } from './telemetry.js';
import { snapshotWorkspace, keepSnapshot, pruneSnapshots } from './snapshot.js';
import { scrubCredentials, prepareInput, inputForOutcome } from './run-input.js';
import { isNoiseError } from './corrections.js';
import { keepOutOfGit } from './private.js';

// ─── Registry Cache ───────────────────────────────────────────────

let cachedRegistry: SkillRegistry | null = null;
let cachedRegistryMtime = 0;
let cachedRegistryPath = '';
let filePathIndex = new Map<string, SkillRecord>();
let toolIndex = new Map<string, SkillRecord[]>();

function normalizePath(p: string): string {
  return p.split(sep).join(posix.sep);
}

async function getRegistry(registryPath: string): Promise<SkillRegistry | null> {
  try {
    const s = await stat(registryPath);
    const mtime = s.mtimeMs;

    if (cachedRegistry && cachedRegistryPath === registryPath && mtime === cachedRegistryMtime) {
      return cachedRegistry;
    }

    const raw = await readFile(registryPath, 'utf-8');
    const registry = JSON.parse(raw) as SkillRegistry;

    filePathIndex = new Map();
    toolIndex = new Map();
    for (const skill of registry.skills) {
      filePathIndex.set(normalizePath(skill.filePath), skill);
      for (const tool of skill.referencedTools) {
        const existing = toolIndex.get(tool) ?? [];
        existing.push(skill);
        toolIndex.set(tool, existing);
      }
    }

    cachedRegistry = registry;
    cachedRegistryMtime = mtime;
    cachedRegistryPath = registryPath;
    return registry;
  } catch {
    return null;
  }
}

/** Exported for testing. */
export function _resetCache(): void {
  cachedRegistry = null;
  cachedRegistryMtime = 0;
  cachedRegistryPath = '';
  filePathIndex = new Map();
  toolIndex = new Map();
}

// ─── Detectors ────────────────────────────────────────────────────

function detectExplicit(
  toolName: string,
  toolInput: Record<string, unknown>,
  registry: SkillRegistry,
): DetectionSignal[] {
  if (toolName !== 'Skill') return [];
  const skillName = toolInput?.skill as string | undefined;
  if (!skillName) return [];
  const skill = registry.skills.find(s => s.name === skillName);
  if (!skill) return [];
  return [{
    method: 'explicit',
    confidence: 1.0,
    skillId: skill.id,
    evidence: `Skill tool invoked with skill="${skillName}"`,
  }];
}

function detectSkillFileRead(
  toolName: string,
  toolInput: Record<string, unknown>,
  projectRoot: string,
): DetectionSignal[] {
  if (toolName !== 'Read') return [];
  const filePath = toolInput?.file_path as string | undefined;
  if (!filePath) return [];

  const rel = normalizePath(relative(projectRoot, filePath));
  const skill = filePathIndex.get(rel);
  if (!skill) return [];

  return [{
    method: 'read_skill_file',
    confidence: 0.9,
    skillId: skill.id,
    evidence: `Read ${rel}`,
  }];
}

function detectToolFingerprint(
  toolName: string,
  toolInput: Record<string, unknown>,
  weights: DetectionConfig['confidenceWeights'],
): DetectionSignal[] {
  const signals: DetectionSignal[] = [];
  const toolMatches = toolIndex.get(toolName) ?? [];

  for (const skill of toolMatches) {
    const hasPatterns = skill.triggerPatterns.length > 0;
    if (!hasPatterns) {
      signals.push({
        method: 'tool_fingerprint',
        confidence: weights.tool_fingerprint * 0.5,
        skillId: skill.id,
        evidence: `Tool "${toolName}" is referenced by skill (no trigger patterns)`,
      });
      continue;
    }

    // Limit input string length to mitigate ReDoS from user-supplied patterns
    const inputStr = JSON.stringify(toolInput ?? '').toLowerCase().slice(0, 1000);
    const matched = skill.triggerPatterns.some(p => {
      // Fall back to literal match if regex is invalid
      try { return new RegExp(p, 'i').test(inputStr); }
      catch { return inputStr.includes(p.toLowerCase()); }
    });

    if (matched) {
      signals.push({
        method: 'tool_fingerprint',
        confidence: weights.tool_fingerprint,
        skillId: skill.id,
        evidence: `Tool "${toolName}" + trigger pattern match`,
      });
    }
  }
  return signals;
}

// ─── Scoring ──────────────────────────────────────────────────────

const METHOD_PRIORITY: DetectionMethod[] = [
  'explicit', 'read_skill_file', 'tool_fingerprint', 'file_overlap',
];

export function scoreDetection(signals: DetectionSignal[]): DetectedSkillRun | null {
  if (signals.length === 0) return null;

  const bySkill = new Map<string, DetectionSignal[]>();
  for (const s of signals) {
    const existing = bySkill.get(s.skillId) ?? [];
    existing.push(s);
    bySkill.set(s.skillId, existing);
  }

  let best: DetectedSkillRun | null = null;

  for (const [, skillSignals] of bySkill) {
    const methodBest = new Map<DetectionMethod, number>();
    for (const sig of skillSignals) {
      const current = methodBest.get(sig.method) ?? 0;
      if (sig.confidence > current) methodBest.set(sig.method, sig.confidence);
    }
    const composite = Math.min(
      [...methodBest.values()].reduce((sum, c) => sum + c, 0),
      1.0,
    );

    const primary = [...skillSignals].sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return METHOD_PRIORITY.indexOf(a.method) - METHOD_PRIORITY.indexOf(b.method);
    })[0];

    if (!best || composite > best.compositeConfidence) {
      best = { signals: skillSignals, primarySignal: primary, compositeConfidence: composite };
    }
  }
  return best;
}

// ─── Session Store ────────────────────────────────────────────────

const SESSIONS_DIR = '.sessions';

async function sessionsDir(telemetryDir: string): Promise<string> {
  const dir = join(telemetryDir, SESSIONS_DIR);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** One file per session and skill, so parallel hooks open one run, not two. */
function sessionKey(session: Pick<DetectionSession, 'sessionId' | 'skillId'>): string {
  return `${session.sessionId}-${session.skillId}`.replace(/[^A-Za-z0-9_-]/g, '_');
}

interface OpenRun { file: string; session: DetectionSession }

/** Open runs, with the first tool error each one saw. A bad file is skipped. */
async function openRuns(telemetryDir: string, sessionId?: string): Promise<OpenRun[]> {
  const dir = join(telemetryDir, SESSIONS_DIR);
  const names = await readdir(dir).catch(() => [] as string[]);
  const runs: OpenRun[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = join(dir, name);
    const session = await readJson<DetectionSession>(file).catch(() => null);
    if (!session || (sessionId && session.sessionId !== sessionId)) continue;
    const error = await readFile(`${file}.error`, 'utf-8').catch(() => undefined);
    if (error) session.errorDetail = error;
    runs.push({ file, session });
  }
  return runs;
}

async function writeSession(telemetryDir: string, session: DetectionSession): Promise<void> {
  const dir = await sessionsDir(telemetryDir);
  await writeJsonAtomic(join(dir, `${sessionKey(session)}.json`), session);
}

/** False if another hook already opened this run. */
async function createSession(telemetryDir: string, session: DetectionSession): Promise<boolean> {
  const dir = await sessionsDir(telemetryDir);
  try {
    await writeFile(join(dir, `${sessionKey(session)}.json`), JSON.stringify(session), { flag: 'wx' });
    return true;
  } catch (e: any) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

/** Written once and apart from the run, so a parallel hook cannot erase it. */
async function recordError(run: OpenRun, error: string): Promise<void> {
  await writeFile(`${run.file}.error`, error, { flag: 'wx' }).catch(() => {});
}

async function findActiveSession(
  telemetryDir: string,
  skillId: string,
  sessionId?: string,
): Promise<DetectionSession | null> {
  return (await openRuns(telemetryDir, sessionId)).find(r => r.session.skillId === skillId)?.session ?? null;
}

async function findMostRecentRun(telemetryDir: string, sessionId?: string): Promise<OpenRun | null> {
  const runs = await openRuns(telemetryDir, sessionId);
  return runs.sort((a, b) => b.session.lastActivityAt.localeCompare(a.session.lastActivityAt))[0] ?? null;
}

async function deleteRun(run: OpenRun): Promise<void> {
  await rm(run.file, { force: true });
  await rm(`${run.file}.error`, { force: true });
}

async function pruneExpiredSessions(
  projectRoot: string,
  telemetryDir: string,
  windowMs: number,
): Promise<void> {
  const now = Date.now();
  for (const run of await openRuns(telemetryDir)) {
    const { session } = run;
    if (now - new Date(session.lastActivityAt).getTime() <= windowMs) continue;
    await commitSession(projectRoot, telemetryDir, session, session.errorDetail ? 'failure' : 'unknown', session.errorDetail);
    await deleteRun(run);
  }
}

async function commitSession(
  projectRoot: string,
  telemetryDir: string,
  session: DetectionSession,
  outcome: RunOutcome,
  errorDetail: string | undefined,
): Promise<void> {
  const run: SkillRun = {
    id: session.runId,
    skillId: session.skillId,
    skillVersion: session.skillVersion,
    timestamp: session.startedAt,
    platform: session.platform ?? 'claude',
    taskContext: session.taskContext,
    input: inputForOutcome(outcome, session.input),
    ...(outcome === 'failure' || outcome === 'partial' ? { context: session.context, snapshot: session.snapshot } : {}),
    taskTags: [],
    outcome,
    errorType: errorDetail ? 'runtime_error' : undefined,
    errorDetail: errorDetail?.slice(0, 500),
    durationMs: Date.now() - new Date(session.startedAt).getTime(),
    detectionMethod: session.primaryMethod,
    detectionConfidence: session.compositeConfidence,
    detectionSignals: session.signals,
  };

  const writer = new TelemetryWriter(telemetryDir);
  await writer.logRun(run);
  if (run.snapshot) await keepSnapshot(projectRoot, telemetryDir, run.id, run.snapshot);
}

function mergeSignals(
  existing: DetectionSignal[],
  incoming: DetectionSignal[],
): DetectionSignal[] {
  const merged = [...existing];
  for (const sig of incoming) {
    const dup = merged.find(
      s => s.method === sig.method && s.skillId === sig.skillId,
    );
    if (!dup) merged.push(sig);
    else if (sig.confidence > dup.confidence) {
      dup.confidence = sig.confidence;
      dup.evidence = sig.evidence;
    }
  }
  return merged;
}

// ─── Turn Store ───────────────────────────────────────────────────
// The user's request for the reply in progress. Its presence means a Stop hook
// will close this session's runs, so tool results must not close them early.

function turnPath(telemetryDir: string, sessionId: string): string {
  return join(telemetryDir, SESSIONS_DIR, 'turns', `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
}

interface Turn {
  prompt: string;
  /** Earlier requests, oldest first */
  history: string[];
  snapshot?: string;
  /** False once the reply ended */
  active: boolean;
}

const MAX_HISTORY = 5;

async function readTurn(telemetryDir: string, sessionId?: string): Promise<Turn | null> {
  if (!sessionId) return null;
  return readJson<Turn>(turnPath(telemetryDir, sessionId)).catch(() => null);
}

async function activeTurn(telemetryDir: string, sessionId?: string): Promise<Turn | null> {
  const turn = await readTurn(telemetryDir, sessionId);
  return turn?.active ? turn : null;
}

/** Turn files hold requests, so they are removed after a week without use. */
async function pruneTurns(telemetryDir: string): Promise<void> {
  const dir = join(telemetryDir, SESSIONS_DIR, 'turns');
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = join(dir, name);
    const info = await stat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 7 * 24 * 60 * 60 * 1000) await rm(file, { force: true });
  }
}

// ─── Pipeline ─────────────────────────────────────────────────────

export interface PreEvent {
  tool_name: string;
  tool_input: Record<string, unknown>;
  session_id?: string;
}

export interface PostEvent {
  tool_name: string;
  tool_input?: Record<string, unknown>;
  tool_result?: unknown;
  tool_error?: string;
  /** The user stopped the tool. Not a skill failure. */
  is_interrupt?: boolean;
  session_id?: string;
}

// ─── Session Listing (for CLI/MCP) ────────────────────────────────

export async function listSessions(telemetryDir: string): Promise<DetectionSession[]> {
  return (await openRuns(telemetryDir)).map(r => r.session);
}

// ─── Detection Stats (for status command) ─────────────────────────

export interface DetectionStats {
  explicit: number;
  read_skill_file: number;
  tool_fingerprint: number;
  file_overlap: number;
  untracked: number;
}

export function computeDetectionStats(runs: { detectionMethod?: DetectionMethod }[]): DetectionStats {
  const stats: DetectionStats = { explicit: 0, read_skill_file: 0, tool_fingerprint: 0, file_overlap: 0, untracked: 0 };
  for (const run of runs) {
    const method = run.detectionMethod;
    if (method && method in stats) {
      stats[method as keyof Omit<DetectionStats, 'untracked'>]++;
    } else {
      stats.untracked++;
    }
  }
  return stats;
}

// ─── Dry-Run Detector (for testing detection against hypothetical events) ──

export async function dryRunDetect(
  projectRoot: string,
  telemetryDir: string,
  config: DetectionConfig,
  event: PreEvent,
): Promise<DetectedSkillRun | null> {
  const registryPath = join(telemetryDir, 'registry.json');
  const registry = await getRegistry(registryPath);
  if (!registry) return null;

  const enabled = config.enabledMethods;
  const signals: DetectionSignal[] = [];

  if (enabled.includes('explicit')) {
    signals.push(...detectExplicit(event.tool_name, event.tool_input, registry));
  }
  if (enabled.includes('read_skill_file')) {
    signals.push(...detectSkillFileRead(event.tool_name, event.tool_input, projectRoot));
  }
  if (enabled.includes('tool_fingerprint')) {
    signals.push(...detectToolFingerprint(event.tool_name, event.tool_input, config.confidenceWeights));
  }

  return scoreDetection(signals);
}

// ─── Pipeline ─────────────────────────────────────────────────────

export class DetectionPipeline {
  private projectRoot: string;
  private telemetryDir: string;
  private config: DetectionConfig;
  private platform: Platform;

  constructor(projectRoot: string, telemetryDir: string, config: DetectionConfig, platform: Platform = 'claude') {
    this.platform = platform;
    this.projectRoot = projectRoot;
    this.telemetryDir = telemetryDir;
    this.config = config;
  }

  async handlePreEvent(event: PreEvent): Promise<void> {
    if (!this.config.enabled) return;

    const registryPath = join(this.telemetryDir, 'registry.json');
    const registry = await getRegistry(registryPath);
    if (!registry) return;

    const signals = this.collectSignals(event, registry);
    if (signals.length === 0) return;

    const detection = scoreDetection(signals);
    if (!detection) return;
    if (detection.compositeConfidence < this.config.confidenceThreshold) return;

    const skillId = detection.primarySignal.skillId;

    await pruneExpiredSessions(this.projectRoot, this.telemetryDir, this.config.sessionWindowMs);
    const existingSession = await findActiveSession(this.telemetryDir, skillId, event.session_id);

    if (existingSession) {
      const merged = mergeSignals(existingSession.signals, detection.signals);
      const rescored = scoreDetection(merged);
      if (rescored) {
        existingSession.signals = merged;
        existingSession.compositeConfidence = rescored.compositeConfidence;
        existingSession.primaryMethod = rescored.primarySignal.method;
      }
      existingSession.lastActivityAt = new Date().toISOString();
      await writeSession(this.telemetryDir, existingSession);
      return;
    }

    const skill = registry.skills.find(s => s.id === skillId);
    if (!skill) return;

    const turn = await activeTurn(this.telemetryDir, event.session_id);
    const session: DetectionSession = {
      sessionId: event.session_id ?? randomUUID(),
      skillId,
      skillVersion: skill.version,
      openedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      runId: randomUUID(),
      startedAt: new Date().toISOString(),
      platform: this.platform,
      primaryMethod: detection.primarySignal.method,
      compositeConfidence: detection.compositeConfidence,
      taskContext: this.extractTaskContext(event),
      input: prepareInput(turn?.prompt ?? JSON.stringify(event.tool_input)),
      context: turn?.history,
      snapshot: turn?.snapshot,
      signals: detection.signals,
    };
    await createSession(this.telemetryDir, session);
  }

  async handlePostEvent(event: PostEvent): Promise<void> {
    if (!this.config.enabled) return;

    const error = event.tool_error && !event.is_interrupt && !isNoiseError(event.tool_error)
      ? scrubCredentials(event.tool_error).slice(0, 500)
      : undefined;

    if (await activeTurn(this.telemetryDir, event.session_id)) {
      // A failed tool counts against the skill that started last, not every open one.
      const latest = (await openRuns(this.telemetryDir, event.session_id))
        .sort((x, y) => y.session.startedAt.localeCompare(x.session.startedAt))[0];
      if (!latest) return;
      if (error) await recordError(latest, error);
      latest.session.lastActivityAt = new Date().toISOString();
      delete latest.session.errorDetail;
      await writeSession(this.telemetryDir, latest.session);
      return;
    }

    const run = await findMostRecentRun(this.telemetryDir, event.session_id);
    if (!run) return;

    if (!this.shouldCloseSession(run.session, event)) return;

    // A noise error says nothing about the skill: neither a failure nor a pass.
    const outcome: RunOutcome = error ? 'failure' : event.tool_error ? 'unknown' : 'success';
    await commitSession(this.projectRoot, this.telemetryDir, run.session, outcome, error);
    await deleteRun(run);
  }

  /** A new user request. Closes runs left open by an interrupted reply. */
  async handlePromptEvent(sessionId: string, prompt: string): Promise<void> {
    if (!this.config.enabled) return;
    // Do nothing in projects that never ran `skill-loop init`.
    const registry = await getRegistry(join(this.telemetryDir, 'registry.json'));
    if (!registry) return;

    // An interrupted reply never reaches Stop, so its outcome is not known.
    await this.handleStopEvent(sessionId, 'unknown');
    // Projects set up before this existed get it on their next prompt.
    await keepOutOfGit(this.projectRoot, this.telemetryDir);
    await pruneTurns(this.telemetryDir);
    await pruneSnapshots(this.telemetryDir);
    const previous = await readTurn(this.telemetryDir, sessionId);
    const turn: Turn = {
      prompt: prepareInput(prompt),
      history: previous ? [...(previous.history ?? []), previous.prompt].slice(-MAX_HISTORY) : [],
      snapshot: await snapshotWorkspace(this.projectRoot, this.telemetryDir),
      active: true,
    };
    await writeJsonAtomic(turnPath(this.telemetryDir, sessionId), turn);

    // A skill typed as /name never calls the Skill tool, so no tool hook sees it.
    const typed = /^\/([\w.:-]+)(?:\s|$)/.exec(prompt.trimStart())?.[1];
    if (typed && registry.skills.some(s => s.name === typed)) {
      await this.handlePreEvent({ tool_name: 'Skill', tool_input: { skill: typed }, session_id: sessionId });
    }
  }

  /** The reply ended. Commits every run opened in this session. Returns the skills that failed. */
  async handleStopEvent(sessionId: string, cleanOutcome: RunOutcome = 'success'): Promise<string[]> {
    if (!this.config.enabled) return [];
    const failed: string[] = [];

    for (const run of await openRuns(this.telemetryDir, sessionId)) {
      const { errorDetail } = run.session;
      const outcome = errorDetail ? 'failure' : cleanOutcome;
      await commitSession(this.projectRoot, this.telemetryDir, run.session, outcome, errorDetail);
      if (outcome === 'failure') {
        failed.push(run.session.skillId);
      }
      await deleteRun(run);
    }
    const turn = await readTurn(this.telemetryDir, sessionId);
    if (turn) await writeJsonAtomic(turnPath(this.telemetryDir, sessionId), { ...turn, active: false });
    return failed;
  }

  private collectSignals(event: PreEvent, registry: SkillRegistry): DetectionSignal[] {
    const enabled = this.config.enabledMethods;
    const signals: DetectionSignal[] = [];

    if (enabled.includes('explicit')) {
      signals.push(...detectExplicit(event.tool_name, event.tool_input, registry));
    }
    if (enabled.includes('read_skill_file')) {
      signals.push(...detectSkillFileRead(event.tool_name, event.tool_input, this.projectRoot));
    }
    if (enabled.includes('tool_fingerprint')) {
      signals.push(...detectToolFingerprint(event.tool_name, event.tool_input, this.config.confidenceWeights));
    }

    return signals;
  }

  private shouldCloseSession(session: DetectionSession, event: PostEvent): boolean {
    if (event.tool_error) return true;
    if (session.primaryMethod === 'explicit') return true;

    if (session.primaryMethod === 'read_skill_file') {
      const skill = cachedRegistry?.skills.find(s => s.id === session.skillId);
      if (!skill) return true;
      if (skill.referencedTools.includes(event.tool_name)) return false;
      return true;
    }

    // tool_fingerprint sessions close on TTL only
    return false;
  }

  private extractTaskContext(event: PreEvent): string {
    if (event.tool_name === 'Skill') {
      return typeof event.tool_input === 'object'
        ? scrubCredentials(JSON.stringify(event.tool_input)).slice(0, 200)
        : '';
    }
    // For non-Skill tools, only capture safe fields
    if (event.tool_name === 'Read') {
      return `Read ${event.tool_input?.file_path ?? ''}`.slice(0, 200);
    }
    if (event.tool_name === 'Bash') {
      const cmd = String(event.tool_input?.command ?? '');
      return `Bash: ${scrubCredentials(cmd)}`.slice(0, 200);
    }
    return `${event.tool_name} call`.slice(0, 200);
  }
}
