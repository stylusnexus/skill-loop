import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';

const MAX_SUITE_BYTES = 1024 * 1024;
const MAX_SKILL_BYTES = 256 * 1024;
const MAX_WORKSPACE_BYTES = 10 * 1024 * 1024;
const MAX_WORKSPACE_FILES = 500;
const MAX_WORKSPACE_DIRS = 500;
const MAX_WORKSPACE_DEPTH = 20;
const MAX_RESULT_BYTES = 64 * 1024;
const MAX_FIXTURES = 12;
const MAX_REPETITIONS = 5;
const MAX_TIMEOUT_MS = 120_000;

export interface ReplayOptions {
  fixturesDir: string;
  runnerArgv: string[];
  reportDir: string;
  repetitions?: number;
  timeoutMs?: number;
  requestedModel?: string;
  improvementMin?: number;
}

export interface ReplayInput {
  baselineContent: string;
  candidateContent: string;
  skillPath: string;
  amendmentId?: string;
  amendmentCommit?: string;
}

export interface ReplayResult {
  status: 'accepted' | 'rejected' | 'inconclusive';
  passed: boolean;
  baselineScore: number | null;
  evaluationScore: number | null;
  evaluationRunCount: number;
  reason: string;
  reportPath?: string;
  reportSha256?: string;
}

interface ExactOutputOracle { kind: 'exact-output'; expectedOutput: string }
interface ExactFilesOracle { kind: 'exact-files'; files: Array<{ path: string; content: string }> }
type Oracle = ExactOutputOracle | ExactFilesOracle;
interface Fixture { id: string; task: string; workspace?: string; oracle: Oracle }
interface Suite { schemaVersion: 1; fixtures: Fixture[] }
type Arm = 'baseline' | 'candidate';

interface RunnerResult {
  schemaVersion: 1;
  fixtureId: string;
  arm: Arm;
  repetition: number;
  loadedSkillSha256: string;
  actualModel: string;
  succeeded: boolean;
  output: string;
  interventions: number | null;
  usage: { inputTokens: number | null; outputTokens: number | null; source: string | null } | null;
}

interface RunRecord extends RunnerResult {
  correct: boolean;
  taskPassed: boolean;
  durationMs: number;
  skillSha256: string;
}

export function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function relativePath(value: string, label: string): string {
  if (typeof value !== 'string' || !value || isAbsolute(value) || value.includes('\\') || value.includes('\0')) {
    throw new Error(`${label} must be a relative path`);
  }
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) throw new Error(`${label} escapes its workspace`);
  return parts.join(sep);
}

function integer(value: unknown, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new Error(`${label} must be an integer from ${min} to ${max}`);
  }
  return value as number;
}

function validateOptions(input: ReplayInput, options: ReplayOptions): Required<ReplayOptions> {
  if (!input || typeof input.baselineContent !== 'string' || typeof input.candidateContent !== 'string') throw new Error('Both skill contents are required');
  if (Buffer.byteLength(input.baselineContent) > MAX_SKILL_BYTES || Buffer.byteLength(input.candidateContent) > MAX_SKILL_BYTES) throw new Error('Skill content exceeds 256 KiB');
  relativePath(input.skillPath, 'skillPath');
  if (!options?.fixturesDir || !options.reportDir) throw new Error('fixturesDir and reportDir are required');
  if (!Array.isArray(options.runnerArgv) || options.runnerArgv.length === 0 || options.runnerArgv.length > 32 || options.runnerArgv.some(x => typeof x !== 'string' || !x || x.includes('\0'))) throw new Error('runnerArgv must be a nonempty argv array');
  const repetitions = integer(options.repetitions ?? 2, 1, MAX_REPETITIONS, 'repetitions');
  const timeoutMs = integer(options.timeoutMs ?? 30_000, 100, MAX_TIMEOUT_MS, 'timeoutMs');
  const improvementMin = options.improvementMin ?? 0.1;
  if (!Number.isFinite(improvementMin) || improvementMin < 0 || improvementMin >= 1) throw new Error('improvementMin must be in [0, 1)');
  if (options.requestedModel !== undefined && (typeof options.requestedModel !== 'string' || !options.requestedModel.trim())) throw new Error('requestedModel must be a nonempty string');
  return { ...options, repetitions, timeoutMs, improvementMin, requestedModel: options.requestedModel ?? '' };
}

async function readBounded(path: string, maxBytes: number): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > maxBytes) throw new Error(`${basename(path)} is not a bounded regular file`);
  return readFile(path);
}

interface TreeBudget { bytes: number; files: number; dirs: number }

async function validateTree(path: string, budget: TreeBudget, digest: ReturnType<typeof createHash>, prefix = '', depth = 0): Promise<void> {
  if (depth > MAX_WORKSPACE_DEPTH || ++budget.dirs > MAX_WORKSPACE_DIRS) throw new Error('Fixture workspace exceeds directory limits');
  const entries = (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(path, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error(`Unsupported fixture entry: ${rel}`);
    digest.update(rel).update('\0').update(String(info.mode & 0o777)).update('\0');
    if (info.isDirectory()) {
      digest.update('D\0');
      await validateTree(full, budget, digest, rel, depth + 1);
    } else {
      budget.files++;
      budget.bytes += info.size;
      if (budget.files > MAX_WORKSPACE_FILES || budget.bytes > MAX_WORKSPACE_BYTES) throw new Error('Fixture workspace exceeds size limits');
      digest.update('F\0').update(await readFile(full));
    }
  }
}

async function copyTree(source: string, dest: string, budget: TreeBudget = { bytes: 0, files: 0, dirs: 0 }, depth = 0): Promise<void> {
  if (depth > MAX_WORKSPACE_DEPTH || ++budget.dirs > MAX_WORKSPACE_DIRS) throw new Error('Fixture workspace exceeds directory limits');
  await mkdir(dest, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const src = join(source, entry.name);
    const dst = join(dest, entry.name);
    const info = await lstat(src);
    if (info.isDirectory()) await copyTree(src, dst, budget, depth + 1);
    else if (info.isFile()) {
      budget.files++;
      budget.bytes += info.size;
      if (budget.files > MAX_WORKSPACE_FILES || budget.bytes > MAX_WORKSPACE_BYTES) throw new Error('Fixture workspace exceeds size limits');
      await copyFile(src, dst);
      await chmod(dst, info.mode & 0o777);
    }
    else throw new Error('Fixture workspace changed during copy');
  }
  await chmod(dest, (await lstat(source)).mode & 0o777);
}

async function safeFixtureDir(root: string, relative: string): Promise<string> {
  let cursor = root;
  for (const part of relativePath(relative, 'fixture workspace').split(sep)) {
    cursor = join(cursor, part);
    const info = await lstat(cursor);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Fixture workspace contains a symlink or non-directory component');
  }
  return cursor;
}

async function loadSuite(fixturesDir: string): Promise<{ suite: Suite; digest: string; workspaceDigests: Map<string, string> }> {
  const suiteBytes = await readBounded(join(fixturesDir, 'suite.json'), MAX_SUITE_BYTES);
  const raw = JSON.parse(suiteBytes.toString('utf8')) as Partial<Suite>;
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.fixtures) || raw.fixtures.length < 1 || raw.fixtures.length > MAX_FIXTURES) throw new Error('Invalid suite schema or fixture count');
  const ids = new Set<string>();
  const digest = createHash('sha256').update(suiteBytes);
  const workspaceDigests = new Map<string, string>();
  for (const fx of raw.fixtures) {
    if (!fx || typeof fx.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(fx.id) || ids.has(fx.id)) throw new Error('Invalid or duplicate fixture id');
    ids.add(fx.id);
    if (typeof fx.task !== 'string' || !fx.task || Buffer.byteLength(fx.task) > MAX_SKILL_BYTES) throw new Error(`Invalid task for ${fx.id}`);
    if (fx.workspace !== undefined) {
      const path = await safeFixtureDir(fixturesDir, fx.workspace);
      const workspaceHash = createHash('sha256');
      await validateTree(path, { bytes: 0, files: 0, dirs: 0 }, workspaceHash);
      const value = workspaceHash.digest('hex');
      workspaceDigests.set(fx.id, value);
      digest.update(fx.id).update(value);
    }
    if (fx.oracle?.kind === 'exact-output') {
      if (typeof fx.oracle.expectedOutput !== 'string' || Buffer.byteLength(fx.oracle.expectedOutput) > MAX_SKILL_BYTES) throw new Error('Invalid expectedOutput');
    } else if (fx.oracle?.kind === 'exact-files') {
      if (!Array.isArray(fx.oracle.files) || fx.oracle.files.length < 1 || fx.oracle.files.length > 50) throw new Error('Invalid exact-files oracle');
      const paths = new Set<string>();
      for (const f of fx.oracle.files) {
        const path = relativePath(f.path, 'oracle file');
        if (paths.has(path) || typeof f.content !== 'string' || Buffer.byteLength(f.content) > MAX_SKILL_BYTES) throw new Error('Invalid exact-files entry');
        paths.add(path);
      }
    } else throw new Error('Unsupported oracle; expected exact-output or exact-files');
  }
  return { suite: raw as Suite, digest: digest.digest('hex'), workspaceDigests };
}

async function readOracleFile(workspace: string, path: string): Promise<Buffer | null> {
  const rel = relativePath(path, 'oracle file');
  let cursor = workspace;
  const parts = rel.split(sep);
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]);
    let info;
    try { info = await lstat(cursor); } catch (e: any) { if (e.code === 'ENOENT') return null; throw e; }
    if (info.isSymbolicLink() || (i < parts.length - 1 && !info.isDirectory()) || (i === parts.length - 1 && !info.isFile())) throw new Error(`Oracle path is not a regular file: ${path}`);
    if (i === parts.length - 1) {
      if (info.size > MAX_SKILL_BYTES) return null;
      return readFile(cursor);
    }
  }
  return null;
}

async function oraclePass(oracle: Oracle, output: string, workspace: string): Promise<boolean> {
  if (oracle.kind === 'exact-output') return output === oracle.expectedOutput;
  for (const f of oracle.files) {
    const actual = await readOracleFile(workspace, f.path);
    if (!actual || !actual.equals(Buffer.from(f.content))) return false;
  }
  return true;
}

async function runProcess(argv: string[], cwd: string, args: string[], timeoutMs: number): Promise<void> {
  await new Promise<void>((resolveDone, rejectDone) => {
    const child = spawn(argv[0], [...argv.slice(1), ...args], { cwd, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let outputBytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? rejectDone(error) : resolveDone();
    };
    const terminate = () => {
      if (child.pid && process.platform !== 'win32') {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      } else child.kill('SIGKILL');
    };
    const onData = (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_RESULT_BYTES) { terminate(); finish(new Error('Runner output exceeds 64 KiB')); }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', e => finish(e));
    child.on('close', (code, signal) => finish(code === 0 ? undefined : new Error(`Runner exited ${code ?? signal}`)));
    timer = setTimeout(() => { terminate(); finish(new Error('Runner timed out')); }, timeoutMs);
  });
}

function parseRunnerResult(raw: unknown, fixtureId: string, arm: Arm, repetition: number, hash: string, requestedModel: string): RunnerResult {
  const r = raw as Partial<RunnerResult> | null;
  if (!r || r.schemaVersion !== 1 || r.fixtureId !== fixtureId || r.arm !== arm || r.repetition !== repetition || r.loadedSkillSha256 !== hash ||
      typeof r.actualModel !== 'string' || !r.actualModel.trim() || (requestedModel && r.actualModel !== requestedModel) ||
      typeof r.succeeded !== 'boolean' || typeof r.output !== 'string' || Buffer.byteLength(r.output) > MAX_RESULT_BYTES ||
      !(r.interventions === null || (Number.isInteger(r.interventions) && r.interventions! >= 0)) || r.interventions === undefined ||
      r.usage === undefined) throw new Error('Runner result is missing or mismatched');
  if (r.usage !== null) {
    const u = r.usage;
    if (!u || !(u.inputTokens === null || (Number.isInteger(u.inputTokens) && u.inputTokens! >= 0)) ||
        !(u.outputTokens === null || (Number.isInteger(u.outputTokens) && u.outputTokens! >= 0)) ||
        !(u.source === null || (typeof u.source === 'string' && !!u.source.trim())) ||
        u.inputTokens === undefined || u.outputTokens === undefined || u.source === undefined) throw new Error('Runner usage is malformed');
  }
  return r as RunnerResult;
}

async function runOne(fx: Fixture, fixturesDir: string, workspaceDigest: string | undefined, arm: Arm, repetition: number, content: string, skillPath: string, argv: string[], timeoutMs: number, requestedModel: string): Promise<RunRecord> {
  const temp = await mkdtemp(join(tmpdir(), 'skill-loop-arm-'));
  try {
    const workspace = join(temp, 'workspace');
    if (fx.workspace) {
      await copyTree(await safeFixtureDir(fixturesDir, fx.workspace), workspace);
      const copiedHash = createHash('sha256');
      await validateTree(workspace, { bytes: 0, files: 0, dirs: 0 }, copiedHash);
      if (copiedHash.digest('hex') !== workspaceDigest) throw new Error('Fixture workspace changed after manifest digest');
    }
    else await mkdir(workspace);
    const skillFile = join(workspace, relativePath(skillPath, 'skillPath'));
    await mkdir(resolve(skillFile, '..'), { recursive: true });
    // A fixture must not provide the skill file or a symlink at its path.
    try { await access(skillFile, constants.F_OK); throw new Error('Fixture already contains skillFile'); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
    await writeFile(skillFile, content, { flag: 'wx' });
    const hash = sha256(content);
    const requestPath = join(temp, 'request.json');
    const resultPath = join(temp, 'result.json');
    await writeFile(requestPath, JSON.stringify({ schemaVersion: 1, fixtureId: fx.id, arm, repetition, task: fx.task, workspaceDir: workspace, skillFile, expectedSkillSha256: hash, requestedModel: requestedModel || null }));
    const start = performance.now();
    await runProcess(argv, workspace, [requestPath, resultPath], timeoutMs);
    const durationMs = Math.round(performance.now() - start);
    const runner = parseRunnerResult(JSON.parse((await readBounded(resultPath, MAX_RESULT_BYTES)).toString('utf8')), fx.id, arm, repetition, hash, requestedModel);
    const loaded = await readOracleFile(workspace, skillPath);
    if (!loaded || sha256(loaded) !== hash) throw new Error('Runner changed or removed injected skillFile');
    const correct = await oraclePass(fx.oracle, runner.output, workspace);
    return { ...runner, correct, taskPassed: runner.succeeded && correct, durationMs, skillSha256: hash };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** Run the same fixture inputs against exact baseline and candidate skill bytes. */
export async function replaySkillPair(input: ReplayInput, options: ReplayOptions): Promise<ReplayResult> {
  const runs: RunRecord[] = [];
  let fixtureDigest: string | null = null;
  let status: ReplayResult['status'] = 'inconclusive';
  let baselineScore: number | null = null;
  let evaluationScore: number | null = null;
  let reason = '';
  try {
    const valid = validateOptions(input, options);
    const { suite, digest, workspaceDigests } = await loadSuite(valid.fixturesDir);
    fixtureDigest = digest;
    const injectedPath = relativePath(input.skillPath, 'skillPath');
    if (suite.fixtures.some(fx => fx.oracle.kind === 'exact-files' &&
      fx.oracle.files.some(file => relativePath(file.path, 'oracle file') === injectedPath))) {
      throw new Error('Exact-files oracle cannot target the injected skill file');
    }
    for (const fx of suite.fixtures) {
      for (let rep = 1; rep <= valid.repetitions; rep++) {
        for (const arm of ['baseline', 'candidate'] as const) {
          runs.push(await runOne(fx, valid.fixturesDir, workspaceDigests.get(fx.id), arm, rep, arm === 'baseline' ? input.baselineContent : input.candidateContent, input.skillPath, valid.runnerArgv, valid.timeoutMs, valid.requestedModel));
        }
      }
    }
    const models = new Set(runs.map(r => r.actualModel));
    if (models.size !== 1) throw new Error('Actual model differs between replay arms');
    for (const fx of suite.fixtures) {
      for (const arm of ['baseline', 'candidate'] as const) {
        const reps = runs.filter(r => r.fixtureId === fx.id && r.arm === arm);
        if (new Set(reps.map(r => r.correct)).size !== 1 || new Set(reps.map(r => r.succeeded)).size !== 1) throw new Error(`Unstable repetitions for ${fx.id}/${arm}`);
      }
    }
    const baselines = runs.filter(r => r.arm === 'baseline');
    const candidates = runs.filter(r => r.arm === 'candidate');
    const baselinePassCount = baselines.filter(r => r.taskPassed).length;
    const candidatePassCount = candidates.filter(r => r.taskPassed).length;
    const baselineCorrectCount = baselines.filter(r => r.correct).length;
    const candidateCorrectCount = candidates.filter(r => r.correct).length;
    baselineScore = baselinePassCount / baselines.length;
    evaluationScore = candidatePassCount / candidates.length;
    const regression = suite.fixtures.some(fx => {
      const baseline = runs.find(r => r.fixtureId === fx.id && r.arm === 'baseline')!;
      const candidate = runs.find(r => r.fixtureId === fx.id && r.arm === 'candidate')!;
      return (baseline.correct && !candidate.correct) || (baseline.succeeded && !candidate.succeeded);
    });
    const improvementMin = valid.improvementMin;
    const oracleImproved = candidateCorrectCount > baselineCorrectCount;
    const passDelta = (candidatePassCount - baselinePassCount) / baselines.length;
    status = !regression && oracleImproved && passDelta > improvementMin + 1e-12 ? 'accepted' : 'rejected';
    reason = regression ? 'Candidate regressed on at least one fixture' :
      !oracleImproved ? 'Independent oracle correctness did not improve' :
      status === 'accepted' ? 'Measured task pass and oracle correctness improved beyond threshold' :
      'Measured task pass did not improve beyond threshold';
  } catch (e: any) {
    reason = e instanceof Error ? e.message : String(e);
  }

  const result: ReplayResult = { status, passed: status === 'accepted', baselineScore, evaluationScore, evaluationRunCount: runs.length, reason };
  if (!options?.reportDir) return result;
  const report = {
    schemaVersion: 1, id: randomUUID(), amendmentId: input?.amendmentId ?? null, amendmentCommit: input?.amendmentCommit ?? null, createdAt: new Date().toISOString(),
    skillPath: input?.skillPath ?? null,
    baselineSha256: typeof input?.baselineContent === 'string' ? sha256(input.baselineContent) : null,
    candidateSha256: typeof input?.candidateContent === 'string' ? sha256(input.candidateContent) : null,
    fixtureDigest, runnerArgv: options.runnerArgv, requestedModel: options.requestedModel ?? null,
    repetitions: options.repetitions ?? 2, timeoutMs: options.timeoutMs ?? 30_000,
    improvementMin: options.improvementMin ?? 0.1,
    runs, verdict: result,
  };
  const body = JSON.stringify(report, null, 2) + '\n';
  try {
    await mkdir(options.reportDir, { recursive: true });
    const reportPath = join(options.reportDir, `${report.id}.json`);
    await writeFile(reportPath, body, { flag: 'wx' });
    result.reportPath = reportPath;
    result.reportSha256 = sha256(body);
  } catch (e: any) {
    result.status = 'inconclusive';
    result.passed = false;
    result.reason = `Replay report could not be persisted: ${e instanceof Error ? e.message : String(e)}`;
  }
  return result;
}
