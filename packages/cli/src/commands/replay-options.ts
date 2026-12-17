import { resolve } from 'node:path';
import type { ReplayOptions } from '@stylusnexus/skill-loop';

/** Explicit runner selection prevents evaluation from silently starting paid work. */
export function parseReplayArgs(projectRoot: string, args: string[], reportDir: string): {
  options?: ReplayOptions; baseline?: string; candidate?: string; skillPath?: string;
} {
  const values = new Map<string, string>();
  const runnerArgs: string[] = [];
  const allowed = new Set(['--fixtures', '--runner', '--runner-arg', '--reps', '--timeout-ms', '--model', '--baseline', '--candidate', '--skill-path']);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!allowed.has(flag) || i + 1 >= args.length) throw new Error(`Unknown option or missing value: ${flag}`);
    const value = args[++i];
    if (flag === '--runner-arg') runnerArgs.push(value);
    else {
      if (values.has(flag)) throw new Error(`Duplicate option: ${flag}`);
      values.set(flag, value);
    }
  }
  const baseline = values.get('--baseline');
  const candidate = values.get('--candidate');
  if (args.length === 0) return {};
  if (!values.get('--fixtures') || !values.get('--runner')) throw new Error('Replay requires --fixtures <dir> and --runner <executable>.');
  const positiveInteger = (flag: string, fallback: number): number => {
    const raw = values.get(flag);
    if (raw !== undefined && !/^\d+$/.test(raw)) throw new Error(`${flag} must be a positive integer`);
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${flag} must be a positive integer`);
    return value;
  };
  const executable = values.get('--runner')!;
  return {
    baseline: baseline ? resolve(projectRoot, baseline) : undefined,
    candidate: candidate ? resolve(projectRoot, candidate) : undefined,
    skillPath: values.get('--skill-path'),
    options: {
      fixturesDir: resolve(projectRoot, values.get('--fixtures')!),
      runnerArgv: [executable.includes('/') || executable.includes('\\') ? resolve(projectRoot, executable) : executable, ...runnerArgs],
      repetitions: positiveInteger('--reps', 2),
      timeoutMs: positiveInteger('--timeout-ms', 60_000),
      requestedModel: values.get('--model'),
      reportDir,
    },
  };
}

export function replayExitCode(status: 'accepted' | 'rejected' | 'inconclusive'): number {
  return status === 'accepted' ? 0 : status === 'rejected' ? 1 : 2;
}
