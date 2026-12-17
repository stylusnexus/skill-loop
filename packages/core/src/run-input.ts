import type { RunOutcome } from './types.js';

const CREDENTIAL_PATTERN = /\b(TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|AUTH)=[^\s]*/gi;
const MAX_INPUT_CHARS = 16_000;

export function scrubCredentials(text: string): string {
  return text.replace(CREDENTIAL_PATTERN, '$1=[REDACTED]');
}

export function prepareInput(input: string): string {
  return scrubCredentials(input).slice(0, MAX_INPUT_CHARS);
}

/** Only failed and partial runs keep their input. */
export function inputForOutcome(outcome: RunOutcome, input: string | undefined): string | undefined {
  return input && (outcome === 'failure' || outcome === 'partial') ? prepareInput(input) : undefined;
}
