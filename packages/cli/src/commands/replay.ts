import { loadConfig, replaySkillPair } from '@stylusnexus/skill-loop';
import { basename, join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { parseReplayArgs, replayExitCode } from './replay-options.js';

export async function replayCommand(projectRoot: string, args: string[]): Promise<void> {
  const config = await loadConfig(projectRoot);
  const parsed = parseReplayArgs(projectRoot, args, join(projectRoot, config.telemetryDir, 'evaluations'));
  if (!parsed.options || !parsed.baseline || !parsed.candidate) throw new Error('Usage: skill-loop replay --baseline <file> --candidate <file> --fixtures <dir> --runner <executable>');
  for (const file of [parsed.baseline, parsed.candidate]) {
    const info = await stat(file);
    if (!info.isFile() || info.size > 262_144) throw new Error('Each definition must be a regular file of at most 256 KiB.');
  }
  const [baselineContent, candidateContent] = await Promise.all([
    readFile(parsed.baseline, 'utf8'), readFile(parsed.candidate, 'utf8'),
  ]);
  const result = await replaySkillPair({ baselineContent, candidateContent, skillPath: parsed.skillPath ?? basename(parsed.baseline) }, { ...parsed.options, improvementMin: config.thresholds.amendmentImprovementMin });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = replayExitCode(result.status);
}
