import { join } from 'node:path';
import { createFixture, loadConfig } from '@stylusnexus/skill-loop';

export async function fixtureCommand(projectRoot: string, args: string[]): Promise<void> {
  const include: string[] = [];
  const rest: string[] = [];
  let out = '.skill-telemetry/fixtures';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) out = args[++i];
    else if (args[i] === '--include' && args[i + 1]) include.push(args[++i]);
    else rest.push(args[i]);
  }
  if (!rest[0]) {
    console.error('Usage: skill-loop fixture <run-id> [--out <dir>] [--include <path>]...');
    process.exit(1);
  }
  const config = await loadConfig(projectRoot);
  const result = await createFixture(projectRoot, join(projectRoot, config.telemetryDir), rest[0], out, include);
  console.log(`Test case written to ${result.suitePath}`);
  console.log(`Files copied to ${result.workspaceDir}`);
  console.log('Replace its "oracle" with the expected result before you run replay.');
}
