import { join } from 'node:path';
import { appendJsonl, readJsonl } from './storage.js';
import { prepareInput } from './run-input.js';

/** The user said a skill's output was wrong. Tool errors cannot show this. */
export interface Correction {
  skillId: string;
  at: string;
  note: string;
}

const FILE = 'corrections.jsonl';

export async function recordCorrection(telemetryDir: string, skillId: string, note: string): Promise<void> {
  await appendJsonl(join(telemetryDir, FILE), { skillId, at: new Date().toISOString(), note: prepareInput(note) });
}

export async function readCorrections(telemetryDir: string): Promise<Correction[]> {
  return readJsonl<Correction>(join(telemetryDir, FILE));
}

// Failures of the network or a service, or a tool the user stopped. No skill edit fixes these.
// Status codes need a word before them, so a line number such as app.ts:503 does not match.
const NOISE = /rate.?limit|too many requests|overloaded|bad gateway|service unavailable|gateway time.?out|\b(?:HTTP|status|error)\b\D{0,10}\b(?:429|502|503|504)\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|doesn't want to proceed/i;

export function isNoiseError(error: string): boolean {
  return NOISE.test(error);
}
