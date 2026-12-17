import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { failureNotice } from '../adapters/claude/turn-hooks.js';

describe('notice for a skill that keeps failing', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-notice-'));
    await mkdir(join(dir, '.skill-telemetry'));
    await writeFile(join(dir, '.skill-telemetry/registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 'deploy-app' }] }));
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const failures = (n: number) => writeFile(join(dir, '.skill-telemetry/runs.jsonl'), Array.from({ length: n }, (_, i) => JSON.stringify({ id: `r${i}`, skillId: 'k1', outcome: 'failure' })).join('\n') + '\n');

  it('says nothing below the minimum', async () => {
    await failures(2);
    expect(await failureNotice(dir, ['k1'])).toBeNull();
  });

  it('names the skill and how to ask for a fix', async () => {
    await failures(3);
    expect(await failureNotice(dir, ['k1'])).toBe('skill-loop: deploy-app has 3 failed runs. Want a fix drafted? Say "draft a fix for deploy-app".');
  });
});
