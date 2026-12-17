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

  it('never sends the input to sync plugins', () => {
    const run = { id: 'r', input: 'private', taskContext: 't' } as SkillRun;
    expect(sanitizeRunForSync(run, true)).not.toHaveProperty('input');
  });
});
