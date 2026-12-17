import { join } from 'node:path';
import { appendJsonl, readJsonl } from './storage.js';
import { prepareInput } from './run-input.js';

/** The user said a skill's output was wrong. Tool errors cannot show this. */
export interface Correction {
  skill: string;
  at: string;
  note: string;
}

const FILE = 'corrections.jsonl';

export async function recordCorrection(telemetryDir: string, skill: string, note: string): Promise<void> {
  await appendJsonl(join(telemetryDir, FILE), { skill, at: new Date().toISOString(), note: prepareInput(note) });
}

export async function readCorrections(telemetryDir: string): Promise<Correction[]> {
  return readJsonl<Correction>(join(telemetryDir, FILE));
}

// Failures of the network or a service, or a tool the user stopped. No skill edit fixes these.
// The error must start this way: a test log that only mentions a timeout is a real failure.
const PREFIX = /^(?:(?:api error|[\w-]*error|fatal|gh|graphql):\s*)*/i;
const NOISE = /^(?:(?:API )?rate limit (?:already )?exceeded|too many requests|overloaded|bad gateway|service unavailable|gateway time-?out|HTTP(?:\/[\d.]+)?\s*(?:429|502|503|504)\b|(?:429|502|503|504)\s+(?:too many|bad gateway|service unavailable|gateway|status|\{)|(?:(?:getaddrinfo|connect|read) )?(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|socket hang up|The user doesn't want to proceed)/i;

export function isNoiseError(error: string): boolean {
  const first = error.split('\n').map(l => l.trim()).find(l => l && !/^exit code \d+$/i.test(l)) ?? '';
  return NOISE.test(first.replace(PREFIX, ''));
}
