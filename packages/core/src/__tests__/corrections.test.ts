import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { recordCorrection, isNoiseError, readCorrections } from '../corrections.js';
import { usageReport } from '../usage.js';
import { Inspector } from '../inspector.js';
import { gc } from '../gc.js';
import { loadConfig } from '../config.js';

describe('right results', () => {
  let dir: string;
  let telemetry: string;
  const run = (id: string, errorDetail?: string) => JSON.stringify({ id, skillId: 'k1', outcome: errorDetail ? 'failure' : 'success', errorDetail, timestamp: new Date().toISOString() });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-right-'));
    telemetry = join(dir, '.skill-telemetry');
    await mkdir(telemetry);
    await mkdir(join(dir, '.claude/skills/deploy'), { recursive: true });
    await writeFile(join(dir, '.claude/skills/deploy/SKILL.md'), '---\nname: deploy\n---\n');
    await writeFile(join(telemetry, 'registry.json'), JSON.stringify({ schemaVersion: 2, lastScanAt: '', skills: [{ id: 'k1', name: 'deploy', filePath: '.claude/skills/deploy/SKILL.md', brokenReferences: [], referencedFiles: [], lastModified: new Date().toISOString() }] }));
    await writeFile(join(telemetry, 'runs.jsonl'), run('r1') + '\n');
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  const skill = async () => (await usageReport({ home: join(dir, 'home'), projectRoot: dir, days: 30 })).skills.find(s => s.name === 'deploy');

  it('keeps a correction, with secrets removed', async () => {
    await recordCorrection(telemetry, 'deploy', 'wrong region, token=sk-ant-api03-abcdefghijklmnop');
    const [saved] = await readCorrections(telemetry);
    expect(saved.note).toContain('wrong region');
    expect(saved.note).not.toContain('abcdefghijklmnop');
  });

  it('shows a corrected run with no tool error as a problem', async () => {
    await recordCorrection(telemetry, 'deploy', 'wrong region');
    expect(await skill()).toMatchObject({ toolErrors: 0, corrections: 1 });
    const flagged = await new Inspector(dir, telemetry, await loadConfig(dir)).inspect();
    expect(JSON.stringify(flagged)).toContain('corrected');
  });

  it('counts a correction for a plugin skill', async () => {
    const plugin = join(dir, 'plugin');
    await mkdir(join(plugin, 'skills/draw'), { recursive: true });
    await writeFile(join(plugin, 'skills/draw/SKILL.md'), '---\nname: draw\n---\n');
    await mkdir(join(dir, 'home/.claude/plugins'), { recursive: true });
    await writeFile(join(dir, 'home/.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'art@m': [{ installPath: plugin }] } }));
    await recordCorrection(telemetry, 'art:draw', 'wrong colour');
    const report = await usageReport({ home: join(dir, 'home'), projectRoot: dir, days: 30 });
    expect(report.skills.find(s => s.name === 'art:draw')?.corrections).toBe(1);
  });

  it('does not count a failure with no error text as a tool error', async () => {
    await writeFile(join(telemetry, 'runs.jsonl'), JSON.stringify({ id: 'r1', skillId: 'k1', outcome: 'failure', timestamp: new Date().toISOString() }) + '\n');
    expect(await skill()).toMatchObject({ toolErrors: 0 });
  });

  it('recovers corrections left behind by an interrupted cleanup', async () => {
    const row = (note: string) => JSON.stringify({ skill: 'deploy', at: new Date().toISOString(), note }) + '\n';
    const kept = row('kept');
    await writeFile(join(telemetry, 'corrections.jsonl'), kept);
    await writeFile(join(telemetry, 'corrections.jsonl.gc'), kept + row('stranded'));
    await gc(telemetry, await loadConfig(dir));
    expect((await readCorrections(telemetry)).map(c => c.note).sort()).toEqual(['kept', 'stranded']);
  });

  it('lets gc remove old corrections', async () => {
    await writeFile(join(telemetry, 'corrections.jsonl'), JSON.stringify({ skill: 'deploy', at: '2000-01-01T00:00:00.000Z', note: 'old' }) + '\n');
    await gc(telemetry, await loadConfig(dir));
    expect(await readCorrections(telemetry)).toEqual([]);
  });

  it('counts tool errors apart from corrections, without noise', async () => {
    await writeFile(join(telemetry, 'runs.jsonl'), [run('r1', 'exit 1: no such script'), run('r2', 'API rate limit exceeded')].join('\n') + '\n');
    expect(await skill()).toMatchObject({ toolErrors: 1, corrections: 0 });
  });

  it.each(['API rate limit exceeded', 'Request failed with status code 429', 'API Error: 529 {"type":"overloaded_error"}', 'HTTP 403: You have exceeded a secondary rate limit', 'npm error code ETIMEDOUT', "fatal: unable to access 'https://x/r.git/': The requested URL returned error: 503", 'Exit code 1\ngh: API rate limit exceeded for user ID 1.', 'API Error: 429 {"type":"rate_limit_error"}', 'Error: connect ETIMEDOUT 10.0.0.1:443', 'HTTP 503 Service Unavailable', 'getaddrinfo ENOTFOUND api.example.com', "The user doesn't want to proceed with this tool use"])('knows %s is noise', text => {
    expect(isNoiseError(text)).toBe(true);
  });

  it.each(['exit 1: scripts/deploy.sh: No such file', 'TypeError at app.ts:503', 'connect ECONNREFUSED 127.0.0.1:5432',
    'Cannot find module ./rateLimiter.js', 'FAIL src/rate-limit.test.ts', '3 tests failed; 1 ETIMEDOUT waiting for server',
    'status code 503 from my own app under test', 'Exit code 1\nError: connect ETIMEDOUT 127.0.0.1:5432', 'connect ETIMEDOUT localhost:3000', 'error: 504 lines changed', 'Exit code 1\nFAIL a.test.ts\n  Error: ETIMEDOUT'])('keeps %s as an error', text => {
    expect(isNoiseError(text)).toBe(false);
  });
});
