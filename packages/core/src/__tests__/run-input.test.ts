import { describe, it, expect } from 'vitest';
import { inputForOutcome } from '../run-input.js';
import { sanitizeRunForSync } from '../sanitizer.js';
import type { SkillRun } from '../types.js';

describe('run input', () => {
  const long = 'x'.repeat(500);

  it('keeps the full input only for failed and partial runs', () => {
    expect(inputForOutcome('failure', long)).toBe(long);
    expect(inputForOutcome('partial', long)).toBe(long);
    expect(inputForOutcome('success', long)).toBeUndefined();
    expect(inputForOutcome('unknown', long)).toBeUndefined();
  });

  it('redacts credentials and caps the size', () => {
    expect(inputForOutcome('failure', 'API TOKEN=abc123 run')).toBe('API TOKEN=[REDACTED] run');
    expect(inputForOutcome('failure', 'y'.repeat(20_000))).toHaveLength(16_000);
  });

  it('redacts prefixed names, bearer headers and known token shapes', () => {
    const text = 'export ANTHROPIC_API_KEY=abc GITHUB_TOKEN="a b" -H "Authorization: Bearer abcdef123456" ghp_abcdefghijkl1234';
    expect(inputForOutcome('failure', text)).toBe(
      'export ANTHROPIC_API_KEY=[REDACTED] GITHUB_TOKEN=[REDACTED] -H "Authorization: Bearer [REDACTED]" [REDACTED]',
    );
  });

  it('never sends the input to sync plugins', () => {
    const run = { id: 'r', input: 'private', taskContext: 't' } as SkillRun;
    expect(sanitizeRunForSync(run, true)).not.toHaveProperty('input');
  });
});
