import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const run = promisify(execFile);

// The replay limits. A larger change set would slow every prompt and fill .git.
const MAX_CHANGED_FILES = 500;
const MAX_CHANGED_BYTES = 10 * 1024 * 1024;

// Files that usually hold secrets. Matching is by name only. See SECURITY.md.
const SECRET_FILES = [
  '.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore',
  'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.npmrc', '.netrc', '.pypirc', '.git-credentials',
  'credentials', 'credentials.*', 'secrets.json', 'secrets.yml', 'secrets.yaml', 'secrets.toml', 'secrets.env',
  'service-account*.json', '*recovery-codes*', '.aws/**', '.ssh/**',
];

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: { ...process.env, ...env }, timeout: 5000 });
  return stdout.trim();
}

/**
 * Records the working tree, including new files that are not ignored, as a
 * dangling commit. Uses a copy of the index, so nothing the user sees changes.
 * Returns undefined outside a git repository or if git is too slow.
 */
export async function snapshotWorkspace(projectRoot: string, telemetryDir: string): Promise<string | undefined> {
  let temp: string | undefined;
  try {
    if (await tooMuchChanged(projectRoot)) return undefined;
    temp = await mkdtemp(join(tmpdir(), 'skill-loop-index-'));
    const index = join(temp, 'index');
    await copyFile(resolve(projectRoot, await git(projectRoot, ['rev-parse', '--git-path', 'index'])), index).catch(() => {});
    const env = {
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: 'skill-loop', GIT_AUTHOR_EMAIL: 'skill-loop@localhost',
      GIT_COMMITTER_NAME: 'skill-loop', GIT_COMMITTER_EMAIL: 'skill-loop@localhost',
    };
    // Excluded from `add` so new secrets are never written to .git, then removed
    // from the copied index because git may already track some.
    await git(projectRoot, ['add', '-A', '--', '.', ...SECRET_FILES.map(f => `:(exclude,icase,glob)**/${f}`)], env);
    await git(projectRoot, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--',
      ...SECRET_FILES.map(f => `:(icase,glob)**/${f}`)], env);
    await git(projectRoot, ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', relative(projectRoot, telemetryDir)], env);
    const tree = await git(projectRoot, ['write-tree'], env);
    return await git(projectRoot, ['commit-tree', tree, '-m', 'skill-loop snapshot'], env);
  } catch {
    return undefined;
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}

async function tooMuchChanged(projectRoot: string): Promise<boolean> {
  const top = await git(projectRoot, ['rev-parse', '--show-toplevel']);
  const { stdout } = await run('git', ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], {
    cwd: projectRoot, timeout: 5000,
  });
  const changed = stdout.split('\0').filter(Boolean).map(entry => entry.slice(3));
  if (changed.length > MAX_CHANGED_FILES) return true;
  let bytes = 0;
  for (const file of changed) bytes += (await lstat(join(top, file)).catch(() => null))?.size ?? 0;
  return bytes > MAX_CHANGED_BYTES;
}

/** A ref stops git from deleting the snapshot of a failed run. */
export async function keepSnapshot(projectRoot: string, runId: string, commit: string): Promise<void> {
  await git(projectRoot, ['update-ref', `refs/skill-loop/${runId}`, commit]).catch(() => {});
}

export async function dropSnapshot(cwd: string, runId: string): Promise<void> {
  await git(cwd, ['update-ref', '-d', `refs/skill-loop/${runId}`]).catch(() => {});
}
