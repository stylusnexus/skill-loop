import { usageReport, readHistory, loadConfig, type HistorySource } from '@stylusnexus/skill-loop';
import { join } from 'node:path';

const SOURCES = ['claude', 'codex', 'gemini', 'other'];

/** Typing --read-history is the user's consent to read those sessions. */
export async function usageCommand(projectRoot: string, args: string[]): Promise<void> {
  const value = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  const days = Number(value('--days') ?? 30);
  if (days !== 30 && days !== 60 && days !== 90) throw new Error('--days must be 30, 60 or 90.');
  const source = value('--read-history');
  if (args.includes('--read-history') && !SOURCES.includes(source ?? '')) {
    throw new Error(`--read-history needs one of: ${SOURCES.join(', ')}`);
  }
  const next = args[args.indexOf('--read-history') + 2];
  const folder = source && next && !next.startsWith('--') ? next : undefined;
  const history = source ? await readHistory(source as HistorySource, folder) : undefined;
  const telemetryDir = join(projectRoot, (await loadConfig(projectRoot)).telemetryDir);
  const report = await usageReport({ projectRoot, days, history, telemetryDir });

  console.log(report.countingSince ? `Counting since ${report.countingSince.slice(0, 10)}.` : 'Nothing has been counted yet.');
  for (const skill of report.skills) {
    const problems = skill.toolErrors || skill.corrections
      ? `  [here: ${skill.toolErrors} tool error(s), ${skill.corrections} correction(s)]` : '';
    console.log(`  ${skill.status.padEnd(18)} ${skill.name}  ${skill.uses} use(s)${skill.lastUsed ? `, last ${skill.lastUsed.slice(0, 10)}` : ''}${problems}`);
  }
}
