import type { RunOutcome } from './types.js';

// NAME=value where the name mentions a credential, such as ANTHROPIC_API_KEY.
const ASSIGNMENT = /([A-Za-z0-9_-]*(?:TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH)[A-Za-z0-9_-]*)=("[^"]*"|'[^']*'|[^\s]+)/gi;
// "password: value" in prose or YAML. A digit is required, so "token: string" stays.
const COLON = /\b((?:password|passwd|secret|token|api[_ -]?key|credential)s?)(\s*:\s*)(?=[^\s"']*\d)(?!\[REDACTED)[^\s"',]{6,}/gi;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/-]{8,}=*/gi;
const KNOWN_TOKEN = /\b(?:sk-|ghp_|gho_|ghs_|github_pat_|npm_|xoxb-|AKIA)[A-Za-z0-9_-]{12,}/g;
const MAX_INPUT_CHARS = 16_000;

/** Removes common secret forms. It cannot find every secret. */
export function scrubCredentials(text: string): string {
  return text
    .replace(ASSIGNMENT, '$1=[REDACTED]')
    .replace(COLON, '$1$2[REDACTED]')
    .replace(BEARER, '$1 [REDACTED]')
    .replace(KNOWN_TOKEN, '[REDACTED]');
}

export function prepareInput(input: string): string {
  return scrubCredentials(input).slice(0, MAX_INPUT_CHARS);
}

/** Only failed and partial runs keep their input. */
export function inputForOutcome(outcome: RunOutcome, input: string | undefined): string | undefined {
  return input && (outcome === 'failure' || outcome === 'partial') ? prepareInput(input) : undefined;
}
