import { join } from 'node:path';
import { writeFile, rename, rm } from 'node:fs/promises';
import type { SkillRun, RunsIndex, SkillLoopConfig } from './types.js';
import { dropSnapshot } from './snapshot.js';
import { readCorrections, type Correction } from './corrections.js';
import { readJsonl, writeJsonAtomic, appendJsonl } from './storage.js';

export interface GcResult {
  runsBefore: number;
  runsAfter: number;
  pruned: number;
  oldestRetained: string | null;
}

// Move the file aside first: a correction added meanwhile goes into a new file and is kept.
async function pruneCorrections(telemetryDir: string, maxAgeDays: number): Promise<void> {
  const path = join(telemetryDir, 'corrections.jsonl');
  const oldest = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString();
  const aside = `${path}.gc`;
  // Rows stranded by an interrupted cleanup go back first.
  const present = new Set((await readCorrections(telemetryDir)).map(c => JSON.stringify(c)));
  for (const correction of await readJsonl<Correction>(aside)) {
    if (!present.has(JSON.stringify(correction))) await appendJsonl(path, correction);
  }
  await rm(aside, { force: true });
  if (!(await readCorrections(telemetryDir)).some(c => c.at < oldest)) return;
  await rename(path, aside);
  for (const correction of await readJsonl<Correction>(aside)) {
    if (correction.at >= oldest) await appendJsonl(path, correction);
  }
  await rm(aside);
}

/**
 * Prune runs older than maxRunAgeDays from runs.jsonl and rebuild the index.
 */
export async function gc(telemetryDir: string, config: SkillLoopConfig): Promise<GcResult> {
  const runsPath = join(telemetryDir, 'runs.jsonl');
  const indexPath = join(telemetryDir, 'runs-index.json');

  await pruneCorrections(telemetryDir, config.retention.maxRunAgeDays);

  const allRuns = await readJsonl<SkillRun>(runsPath);
  const runsBefore = allRuns.length;

  if (runsBefore === 0) {
    return { runsBefore: 0, runsAfter: 0, pruned: 0, oldestRetained: null };
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - config.retention.maxRunAgeDays);

  const retained = allRuns.filter(r => new Date(r.timestamp) >= cutoff);
  const pruned = runsBefore - retained.length;

  // Drop the file snapshots of pruned runs, so git can delete them.
  for (const run of allRuns) {
    if (run.snapshot && !retained.includes(run)) await dropSnapshot(telemetryDir, run.id);
  }

  // Rewrite runs.jsonl with only retained runs
  const runsContent = retained.map(r => JSON.stringify(r)).join('\n') + (retained.length > 0 ? '\n' : '');
  await writeFile(runsPath, runsContent, 'utf-8');

  // Rebuild index from retained runs
  const index: RunsIndex = {
    builtAt: new Date().toISOString(),
    entries: retained.map(r => ({
      id: r.id,
      skillId: r.skillId,
      skillVersion: r.skillVersion,
      timestamp: r.timestamp,
      outcome: r.outcome,
      platform: r.platform,
    })),
  };
  await writeJsonAtomic(indexPath, index);

  const oldestRetained = retained.length > 0
    ? retained.reduce((a, b) => new Date(a.timestamp) < new Date(b.timestamp) ? a : b).timestamp
    : null;

  return { runsBefore, runsAfter: retained.length, pruned, oldestRetained };
}
