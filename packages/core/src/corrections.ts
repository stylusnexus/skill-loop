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
const PREFIX = /^(?:(?:api error|[\w-]*error|fatal|gh|graphql|npm error code|HTTP 403):\s*|npm error code\s+)*/i;
const NOISE = /^(?:(?:API )?rate limit (?:already )?exceeded|(?:you have )?exceeded a secondary rate limit|too many requests|overloaded|bad gateway|service unavailable|gateway time-?out|request failed with status code (?:429|50[234]|529)\b|unable to access .*returned error: (?:429|50[234])\b|HTTP(?:\/[\d.]+)?\s*(?:429|502|503|504|529)\b|529\b.*overloaded|(?:429|502|503|504|529)\s+(?:too many|bad gateway|service unavailable|gateway|status|\{)|(?:(?:getaddrinfo|connect|read) )?(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|socket hang up|The user doesn't want to proceed)/i;
// A local server that times out is usually the thing under test.
const LOCAL = /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b|::1/;

export function isNoiseError(error: string): boolean {
  const first = error.split('\n').map(l => l.trim()).find(l => l && !/^exit code \d+$/i.test(l)) ?? '';
  return !LOCAL.test(first) && NOISE.test(first.replace(PREFIX, ''));
}
