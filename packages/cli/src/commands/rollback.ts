import { loadConfig, markBranchAmendmentRolledBack, readJsonl } from '@stylusnexus/skill-loop';
import type { Amendment } from '@stylusnexus/skill-loop';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';

export async function rollbackCommand(projectRoot: string, args: string[]): Promise<void> {
  const config = await loadConfig(projectRoot);
  const telemetryDir = join(projectRoot, config.telemetryDir);

  try {
    await stat(telemetryDir);
  } catch {
    console.log('skill-loop is not initialized. Run `npx skill-loop init` first.');
    return;
  }

  const amendmentId = args[0];
  if (!amendmentId) {
    console.error('Usage: skill-loop rollback <amendment-id>');
    process.exit(1);
  }

  const amendments = await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl'));
  const amendment = amendments.find(a => a.id === amendmentId);

  if (!amendment) {
    console.error(`Amendment ${amendmentId.slice(0, 8)} not found.`);
    process.exit(1);
  }

  if (amendment.applyMode === 'in-place') {
    console.error('In-place fixes must be rolled back by skill name so the backup is restored. Use /sl rollback <skill-name>.');
    process.exit(1);
  }

  if (amendment.status !== 'accepted') {
    console.error(`Amendment ${amendmentId.slice(0, 8)} is ${amendment.status} — can only mark accepted branch amendments for rollback.`);
    process.exit(1);
  }

  console.log(`Rolling back amendment ${amendmentId.slice(0, 8)}...`);
  console.log(`  Skill: ${amendment.skillId.slice(0, 8)}`);
  console.log(`  Change: ${amendment.changeType}`);
  console.log(`  Reason: ${amendment.reason}\n`);

  await markBranchAmendmentRolledBack(telemetryDir, amendmentId);

  console.log('Rollback metadata recorded. Git content has not been reverted.');
  console.log('To revert the git changes, run: git revert <commit-hash>');
}
