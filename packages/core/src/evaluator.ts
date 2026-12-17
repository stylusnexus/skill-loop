import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Amendment, SkillLoopConfig } from './types.js';
import { appendJsonl, readJsonl } from './storage.js';
import { replaySkillPair, sha256, type ReplayOptions, type ReplayResult } from './replay.js';

const execFileAsync = promisify(execFile);

export interface EvaluationResult extends ReplayResult {
  amendmentId: string;
}

async function withAmendmentsLock<T>(telemetryDir: string, action: () => Promise<T>): Promise<T> {
  const lockPath = join(telemetryDir, 'amendments.jsonl.lock');
  let handle;
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      handle = await open(lockPath, 'wx');
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }) + '\n'); }
      catch (e) { await handle.close(); await unlink(lockPath); throw e; }
      break;
    }
    catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  if (!handle) throw new Error(`Amendment storage is busy; inspect ${lockPath} and remove it only after confirming its process is no longer running`);
  try { return await action(); }
  finally { await handle.close(); await unlink(lockPath); }
}

/** Serialize amendment appends with evaluation status rewrites. */
export async function appendAmendmentRecord(telemetryDir: string, amendment: Amendment): Promise<void> {
  await withAmendmentsLock(telemetryDir, () => appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment));
}

async function rewriteAmendments(path: string, rows: Amendment[]): Promise<void> {
  const tempPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, rows.map(a => JSON.stringify(a)).join('\n') + '\n', { flag: 'wx' });
    await rename(tempPath, path);
  } catch (e) {
    try { await unlink(tempPath); } catch { /* temp may not exist */ }
    throw e;
  }
}

/** Record a manual branch rollback decision without clobbering evaluation writes. */
export async function markBranchAmendmentRolledBack(telemetryDir: string, amendmentId: string): Promise<Amendment> {
  return withAmendmentsLock(telemetryDir, async () => {
    const path = join(telemetryDir, 'amendments.jsonl');
    const rows = await readJsonl<Amendment>(path);
    const amendment = rows.find(a => a.id === amendmentId);
    if (!amendment) throw new Error(`Amendment ${amendmentId} not found`);
    if (amendment.applyMode === 'in-place') throw new Error('In-place fix requires the skill rollback action to restore its backup');
    if (amendment.status !== 'accepted') throw new Error(`Amendment is ${amendment.status}; only accepted branch amendments can be marked rolled back`);
    const updated: Amendment = { ...amendment, status: 'rolled_back', rollbackAt: new Date().toISOString() };
    await rewriteAmendments(path, rows.map(a => a.id === amendmentId ? updated : a));
    return updated;
  });
}

function inconclusive(amendmentId: string, reason: string, report?: ReplayResult): EvaluationResult {
  return {
    amendmentId, status: 'inconclusive', passed: false,
    baselineScore: report?.baselineScore ?? null,
    evaluationScore: report?.evaluationScore ?? null,
    evaluationRunCount: report?.evaluationRunCount ?? 0,
    reason, reportPath: report?.reportPath, reportSha256: report?.reportSha256,
  };
}

export class Evaluator {
  constructor(private projectRoot: string, private telemetryDir: string, private config: SkillLoopConfig) {}

  /** Accept or reject only from complete paired replay evidence. */
  async evaluate(amendmentId: string, options?: ReplayOptions): Promise<EvaluationResult> {
    const path = join(this.telemetryDir, 'amendments.jsonl');
    const amendments = await readJsonl<Amendment>(path);
    const amendment = amendments.find(a => a.id === amendmentId);
    if (!amendment) return inconclusive(amendmentId, 'Amendment not found');
    if (amendment.status !== 'proposed') return inconclusive(amendmentId, `Amendment is already ${amendment.status}`);
    const failed = amendment.evidence.length;
    const needed = this.config.thresholds.minFailedRuns;
    if (failed < needed) return inconclusive(amendmentId, `Not enough data: ${failed} failed runs, need ${needed}`);
    if (!options) return inconclusive(amendmentId, 'Replay options are required; no heuristic evaluation is available');
    const snapshot = amendment.replaySnapshot;
    if (!snapshot) return inconclusive(amendmentId, 'Amendment has no proposal-time content snapshot');
    if (typeof snapshot.skillPath !== 'string' || !snapshot.skillPath ||
        typeof snapshot.baselineContent !== 'string' || typeof snapshot.candidateContent !== 'string' ||
        typeof snapshot.baselineSha256 !== 'string' || typeof snapshot.candidateSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(snapshot.baselineSha256) || !/^[0-9a-f]{64}$/.test(snapshot.candidateSha256)) {
      return inconclusive(amendmentId, 'Amendment content snapshot is malformed');
    }
    if (sha256(snapshot.baselineContent) !== snapshot.baselineSha256 || sha256(snapshot.candidateContent) !== snapshot.candidateSha256) {
      return inconclusive(amendmentId, 'Amendment content snapshot hash mismatch');
    }
    if (amendment.applyMode !== 'branch' || !amendment.branchName || !amendment.branchCommit) return inconclusive(amendmentId, 'Only pinned proposed branch amendments can be replayed');
    // The report must describe the amendment that still exists on its branch.
    try {
      const { stdout: currentCommit } = await execFileAsync('git', ['rev-parse', '--verify', `${amendment.branchName}^{commit}`], { cwd: this.projectRoot });
      if (currentCommit.trim() !== amendment.branchCommit) return inconclusive(amendmentId, 'Amendment branch moved since proposal');
      const { stdout } = await execFileAsync('git', ['show', `${amendment.branchCommit}:${snapshot.skillPath}`], { cwd: this.projectRoot, maxBuffer: 512 * 1024 });
      if (sha256(stdout) !== snapshot.candidateSha256) return inconclusive(amendmentId, 'Amendment branch skill bytes no longer match snapshot');
    } catch {
      return inconclusive(amendmentId, 'Amendment branch skill file is unavailable');
    }

    let replay: ReplayResult;
    try {
      replay = await replaySkillPair({
        baselineContent: snapshot.baselineContent,
        candidateContent: snapshot.candidateContent,
        skillPath: snapshot.skillPath,
        amendmentId,
        amendmentCommit: amendment.branchCommit,
      }, { ...options, improvementMin: this.config.thresholds.amendmentImprovementMin });
    } catch (e: any) {
      return inconclusive(amendmentId, `Replay report could not be persisted: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (replay.status === 'inconclusive') return { amendmentId, ...replay };
    if (!replay.reportPath || !replay.reportSha256) return inconclusive(amendmentId, 'Replay report is missing', replay);
    const verdict: 'accepted' | 'rejected' = replay.status;

    try {
      await withAmendmentsLock(this.telemetryDir, async () => {
        const current = await readFile(path, 'utf8');
        const rows = current.split('\n').filter(Boolean).map(line => JSON.parse(line) as Amendment);
        const target = rows.find(a => a.id === amendmentId);
        if (!target || target.status !== 'proposed' || JSON.stringify(target.replaySnapshot) !== JSON.stringify(snapshot)) throw new Error('Amendment changed during replay');
        const { stdout: currentCommit } = await execFileAsync('git', ['rev-parse', '--verify', `${amendment.branchName}^{commit}`], { cwd: this.projectRoot });
        if (currentCommit.trim() !== amendment.branchCommit) throw new Error('Amendment branch moved during replay');
        const updated = rows.map(a => a.id === amendmentId ? {
          ...a,
          status: verdict,
          baselineScore: replay.baselineScore ?? undefined,
          evaluationScore: replay.evaluationScore ?? undefined,
          evaluationRunCount: replay.evaluationRunCount,
          evaluationReportPath: replay.reportPath,
          evaluationReportSha256: replay.reportSha256,
        } : a);
        await rewriteAmendments(path, updated);
      });
    } catch (e: any) {
      return inconclusive(amendmentId, e instanceof Error ? e.message : String(e), replay);
    }
    return { amendmentId, ...replay };
  }
}
