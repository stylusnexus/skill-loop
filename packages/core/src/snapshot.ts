import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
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
  'service-account*.json', '*recovery-codes*', '*.tfvars', '*.tfstate', '*.tfstate.*', 'settings.local.json', 'kubeconfig', '.aws/**', '.ssh/**',
];

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run('git', args, { cwd, env: { ...process.env, ...env }, timeout: 5000 });
  return stdout.trim();
}

/**
 * Each snapshot has its own object folder under the telemetry folder, so file
 * contents never enter the project's .git, which a mirror push would copy.
 */
export function snapshotStore(telemetryDir: string, commit: string): string {
  return join(resolve(telemetryDir), 'snapshots', commit);
}

/**
 * Records the working tree, including new files that are not ignored, as a
 * commit. Uses a copy of the index, so nothing the user sees changes.
 * Returns undefined outside a git repository or if git is too slow.
 */
export async function snapshotWorkspace(projectRoot: string, telemetryDir: string): Promise<string | undefined> {
  let temp: string | undefined;
  try {
    if (await tooMuchChanged(projectRoot)) return undefined;
    const projectObjects = resolve(projectRoot, await git(projectRoot, ['rev-parse', '--git-path', 'objects']));
    await mkdir(join(resolve(telemetryDir), 'snapshots'), { recursive: true });
    const objects = await mkdtemp(join(resolve(telemetryDir), 'snapshots', 'new-'));
    temp = await mkdtemp(join(tmpdir(), 'skill-loop-index-'));
    const index = join(temp, 'index');
    await copyFile(resolve(projectRoot, await git(projectRoot, ['rev-parse', '--git-path', 'index'])), index).catch(() => {});
    const env = {
      GIT_INDEX_FILE: index,
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: projectObjects,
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
    const commit = await git(projectRoot, ['commit-tree', tree, '-m', 'skill-loop snapshot'], env);
    // Fails if the same snapshot is already stored, which is fine.
    await rename(objects, snapshotStore(telemetryDir, commit)).catch(() => rm(objects, { recursive: true, force: true }));
    return commit;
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

/**
 * Keeps the snapshot of a failed run. It is marked so pruning leaves it, and
 * every object it needs is copied in: the project may later delete its own.
 */
export async function keepSnapshot(projectRoot: string, telemetryDir: string, runId: string, commit: string): Promise<void> {
  await copyObjects(projectRoot, snapshotStore(telemetryDir, commit), commit).catch(() => {});
  await writeFile(join(snapshotStore(telemetryDir, commit), `keep-${runId}`), '').catch(() => {});
}

async function copyObjects(projectRoot: string, store: string, commit: string): Promise<void> {
  const projectObjects = resolve(projectRoot, await git(projectRoot, ['rev-parse', '--git-path', 'objects']));
  await mkdir(join(store, 'pack'), { recursive: true });
  const env = { ...process.env, GIT_OBJECT_DIRECTORY: store, GIT_ALTERNATE_OBJECT_DIRECTORIES: projectObjects };
  const packing = run('git', ['pack-objects', '-q', '--revs', join(store, 'pack', 'pack')], { cwd: projectRoot, env, timeout: 60_000 });
  packing.child.stdin?.end(`${commit}\n`);
  await packing;
}

const UNKEPT_MS = 24 * 60 * 60 * 1000;

async function storedSnapshots(telemetryDir: string): Promise<{ path: string; keeps: string[] }[]> {
  const root = join(resolve(telemetryDir), 'snapshots');
  const names = await readdir(root).catch(() => [] as string[]);
  return Promise.all(names.map(async name => {
    const path = join(root, name);
    const files = await readdir(path).catch(() => [] as string[]);
    return { path, keeps: files.filter(f => f.startsWith('keep-')) };
  }));
}

export async function dropSnapshot(telemetryDir: string, runId: string): Promise<void> {
  for (const { path, keeps } of await storedSnapshots(telemetryDir)) {
    if (!keeps.includes(`keep-${runId}`)) continue;
    if (keeps.length === 1) await rm(path, { recursive: true, force: true });
    else await rm(join(path, `keep-${runId}`), { force: true });
  }
}

/** Removes the snapshots of replies that did not fail. */
export async function pruneSnapshots(telemetryDir: string): Promise<void> {
  for (const { path, keeps } of await storedSnapshots(telemetryDir)) {
    if (keeps.length) continue;
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > UNKEPT_MS) await rm(path, { recursive: true, force: true });
  }
}
