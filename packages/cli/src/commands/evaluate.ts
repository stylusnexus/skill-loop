import { Evaluator, loadConfig } from '@stylusnexus/skill-loop';
import { join } from 'node:path';
import { parseReplayArgs, replayExitCode } from './replay-options.js';

export async function evaluateCommand(projectRoot: string, args: string[]): Promise<void> {
  const amendmentId = args[0];
  if (!amendmentId || amendmentId.startsWith('--')) throw new Error('Usage: skill-loop evaluate <amendment-id> [--fixtures <dir> --runner <executable>]');
  const config = await loadConfig(projectRoot);
  const telemetryDir = join(projectRoot, config.telemetryDir);
  const parsed = parseReplayArgs(projectRoot, args.slice(1), join(telemetryDir, 'evaluations'));
  if (parsed.baseline || parsed.candidate || parsed.skillPath) throw new Error('evaluate uses amendment snapshots; use replay for --baseline, --candidate, and --skill-path.');
  const result = await new Evaluator(projectRoot, telemetryDir, config).evaluate(amendmentId, parsed.options);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = replayExitCode(result.status);
}
