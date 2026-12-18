import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const MARKER = join('.skill-telemetry', 'registry.json');
const exists = (path: string) => access(path).then(() => true, () => false);

/**
 * The project a hook belongs to. A session can run in a worktree or subfolder,
 * and hooks start in that folder, so look upward for the folder `init` set up.
 */
export async function findProjectRoot(start: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  for (let dir = start; ; dir = dirname(dir)) {
    if (await exists(join(dir, MARKER))) return dir;
    if (dirname(dir) === dir) break;
  }
  const claudeDir = env.CLAUDE_PROJECT_DIR;
  if (claudeDir && await exists(join(claudeDir, MARKER))) return claudeDir;
  return start;
}
