import { writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { scrubCredentials } from './run-input.js';

/** Makes the telemetry folder ignore itself, whatever the project's .gitignore says. */
export async function keepOutOfGit(projectRoot: string, telemetryDir: string): Promise<void> {
  // Never write "*" over the project itself or a folder above it.
  const inside = relative(resolve(projectRoot), resolve(telemetryDir));
  if (!inside || inside.startsWith('..')) return;
  await writeFile(join(telemetryDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {});
}

const QUOTE = 40;
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');

/**
 * Why new skill text must not be committed, or null. Skill files are shared
 * through git, so they must not carry a saved request, error or token.
 * A paraphrase passes: the user still reads the diff before merging.
 */
export function privateTextProblem(added: string, saved: string[]): string | null {
  if (scrubCredentials(added) !== added) return 'it contains what looks like a secret';
  const text = flat(added);
  const seen = new Set<string>();
  for (let i = 0; i + QUOTE <= text.length; i++) seen.add(text.slice(i, i + QUOTE));
  for (const source of saved) {
    const flattened = flat(source);
    for (let i = 0; i + QUOTE <= flattened.length; i++) {
      if (seen.has(flattened.slice(i, i + QUOTE))) return 'it quotes a saved request or error. Say it in general words';
    }
  }
  return null;
}
