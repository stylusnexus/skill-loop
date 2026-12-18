import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { scrubCredentials } from './run-input.js';

/** Makes the telemetry folder ignore itself, whatever the project's .gitignore says. */
export async function keepOutOfGit(projectRoot: string, telemetryDir: string): Promise<void> {
  // Never write "*" over the project itself or a folder above it.
  const toProject = relative(resolve(telemetryDir), resolve(projectRoot));
  if (!toProject.startsWith('..') && !isAbsolute(toProject)) return;
  await writeFile(join(telemetryDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {});
}

/** Ignoring a folder does not untrack it, so say so if git already has its files. */
export async function trackedTelemetryWarning(projectRoot: string, telemetryDir: string): Promise<string | null> {
  const folder = relative(projectRoot, resolve(projectRoot, telemetryDir));
  const tracked = await promisify(execFile)('git', ['ls-files', '--', folder], { cwd: projectRoot })
    .then(r => r.stdout.trim(), () => '');
  if (!tracked) return null;
  return `git already tracks ${folder}/, which can hold saved requests. Run \`git rm -r --cached ${folder}\` and commit. Older commits still hold the files.`;
}

const RUN = 5;
const HOME_PATH = /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s/\\]+/g;

function runs(text: string): string[] {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.slice(0, Math.max(0, words.length - RUN + 1)).map((_, i) => words.slice(i, i + RUN).join(' '));
}

/**
 * Why new skill text must not be committed, or null. Skill files are shared
 * through git, so they must not carry a saved request, error or token.
 * A paraphrase or a few words can pass: the user still reads the diff.
 */
export function privateTextProblem(added: string, original: string, saved: string[]): string | null {
  if (scrubCredentials(added) !== added) return 'it contains what looks like a secret';
  if ((added.match(HOME_PATH) ?? []).some(path => !original.includes(path))) return "it names someone's home folder";
  const known = new Set(runs(original));
  const fresh = new Set(runs(added).filter(run => !known.has(run)));
  if (saved.some(source => runs(source).some(run => fresh.has(run)))) {
    return 'it quotes a saved request, error or correction. Say it in general words';
  }
  return null;
}
