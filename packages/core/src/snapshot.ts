import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const run = promisify(execFile);

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: { ...process.env, ...env }, timeout: 5000 });
  return stdout.trim();
}

/**
 * Records the working tree, including new files that are not ignored, as a
 * dangling commit. Uses a copy of the index, so nothing the user sees changes.
 * Returns undefined outside a git repository or if git is too slow.
 */
export async function snapshotWorkspace(projectRoot: string): Promise<string | undefined> {
  let temp: string | undefined;
  try {
    temp = await mkdtemp(join(tmpdir(), 'skill-loop-index-'));
    const index = join(temp, 'index');
    await copyFile(resolve(projectRoot, await git(projectRoot, ['rev-parse', '--git-path', 'index'])), index).catch(() => {});
    const env = {
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: 'skill-loop', GIT_AUTHOR_EMAIL: 'skill-loop@localhost',
      GIT_COMMITTER_NAME: 'skill-loop', GIT_COMMITTER_EMAIL: 'skill-loop@localhost',
    };
    await git(projectRoot, ['add', '-A'], env);
    const tree = await git(projectRoot, ['write-tree'], env);
    return await git(projectRoot, ['commit-tree', tree, '-m', 'skill-loop snapshot'], env);
  } catch {
    return undefined;
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}

/** A ref stops git from deleting the snapshot of a failed run. */
export async function keepSnapshot(projectRoot: string, runId: string, commit: string): Promise<void> {
  await git(projectRoot, ['update-ref', `refs/skill-loop/${runId}`, commit]).catch(() => {});
}
