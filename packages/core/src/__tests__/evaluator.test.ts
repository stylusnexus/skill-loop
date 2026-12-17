import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Evaluator, markBranchAmendmentRolledBack } from '../evaluator.js';
import { DEFAULT_CONFIG } from '../config.js';
import { appendJsonl, readJsonl } from '../storage.js';
import { sha256 } from '../replay.js';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Amendment } from '../types.js';

const exec = promisify(execFile);
const skillPath = '.claude/skills/example/SKILL.md';
const baseline = 'LOSE';
const candidate = 'WIN';

describe('Evaluator', () => {
  let dir: string;
  let telemetryDir: string;
  let originalBranch: string;
  let branchCommit: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'skill-loop-evaluator-'));
    telemetryDir = join(dir, '.skill-telemetry');
    await mkdir(telemetryDir, { recursive: true });
    await mkdir(join(dir, '.claude', 'skills', 'example'), { recursive: true });
    await writeFile(join(dir, skillPath), baseline);
    await exec('git', ['init'], { cwd: dir });
    await exec('git', ['config', 'user.email', 'test@test.com'], { cwd: dir });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await exec('git', ['add', '.'], { cwd: dir });
    await exec('git', ['commit', '-m', 'init'], { cwd: dir });
    originalBranch = (await exec('git', ['branch', '--show-current'], { cwd: dir })).stdout.trim();
    await exec('git', ['checkout', '-b', 'skill-loop/amend-example'], { cwd: dir });
    await writeFile(join(dir, skillPath), candidate);
    await exec('git', ['add', skillPath], { cwd: dir });
    await exec('git', ['commit', '-m', 'candidate'], { cwd: dir });
    branchCommit = (await exec('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    await exec('git', ['checkout', originalBranch], { cwd: dir });
    await mkdir(join(dir, 'fixtures', 'work'), { recursive: true });
    await writeFile(join(dir, 'fixtures', 'suite.json'), JSON.stringify({ schemaVersion: 1, fixtures: [{ id: 'one', task: 'answer', workspace: 'work', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } }] }));
    await writeFile(join(dir, 'runner.cjs'), `
const fs=require('node:fs'), crypto=require('node:crypto');
const q=JSON.parse(fs.readFileSync(process.argv[2]));
const content=fs.readFileSync(q.skillFile,'utf8');
const hash=crypto.createHash('sha256').update(content).digest('hex');
fs.writeFileSync(process.argv[3],JSON.stringify({schemaVersion:1,fixtureId:q.fixtureId,arm:q.arm,repetition:q.repetition,loadedSkillSha256:hash,actualModel:'deterministic-fixture',succeeded:true,output:content==='WIN'?'PASS':'FAIL',interventions:null,usage:null}));
`);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  function amendment(overrides: Partial<Amendment> = {}): Amendment {
    return {
      id: 'amend-1', skillId: 'skill-1', skillVersion: 1, proposedAt: new Date().toISOString(),
      reason: 'test', changeType: 'reference', diff: 'diff', evidence: ['r1', 'r2', 'r3'],
      evidenceSummary: { failureRate: 0.5, sampleSize: 10, timeWindowDays: 30 },
      status: 'proposed', applyMode: 'branch', branchName: 'skill-loop/amend-example',
      branchCommit,
      replaySnapshot: { skillPath, baselineContent: baseline, candidateContent: candidate, baselineSha256: sha256(baseline), candidateSha256: sha256(candidate) },
      ...overrides,
    };
  }
  const options = () => ({ fixturesDir: join(dir, 'fixtures'), runnerArgv: [process.execPath, join(dir, 'runner.cjs')], reportDir: join(telemetryDir, 'evaluations') });

  it('keeps missing and already decided amendments inconclusive', async () => {
    const evaluator = new Evaluator(dir, telemetryDir, DEFAULT_CONFIG);
    expect((await evaluator.evaluate('absent')).status).toBe('inconclusive');
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment({ status: 'accepted' }));
    expect((await evaluator.evaluate('amend-1', options())).status).toBe('inconclusive');
  });

  it('never infers old snapshot or scores without replay configuration', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment({ replaySnapshot: undefined }));
    const evaluator = new Evaluator(dir, telemetryDir, DEFAULT_CONFIG);
    expect((await evaluator.evaluate('amend-1', options())).status).toBe('inconclusive');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('proposed');
    await writeFile(join(telemetryDir, 'amendments.jsonl'), JSON.stringify(amendment()) + '\n');
    expect((await evaluator.evaluate('amend-1')).status).toBe('inconclusive');
  });

  it('keeps malformed snapshot records inconclusive', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment({ replaySnapshot: { skillPath, baselineContent: undefined, candidateContent: candidate, baselineSha256: sha256(baseline), candidateSha256: sha256(candidate) } as unknown as Amendment['replaySnapshot'] }));
    const result = await new Evaluator(dir, telemetryDir, DEFAULT_CONFIG).evaluate('amend-1', options());
    expect(result.status).toBe('inconclusive');
    expect(result.reason).toContain('malformed');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('proposed');
  });

  it('reports not enough data below the minimum failed runs', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment({ evidence: ['r1', 'r2'] }));
    const result = await new Evaluator(dir, telemetryDir, DEFAULT_CONFIG).evaluate('amend-1', options());
    expect(result.status).toBe('inconclusive');
    expect(result.reason).toBe('Not enough data: 2 failed runs, need 3');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('proposed');
  });

  it('accepts only measured improvement and stores immutable report link', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment());
    const result = await new Evaluator(dir, telemetryDir, DEFAULT_CONFIG).evaluate('amend-1', options());
    expect(result.status).toBe('accepted');
    expect(result.baselineScore).toBe(0);
    expect(result.evaluationScore).toBe(1);
    const saved = (await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0];
    expect(saved.evaluationReportPath).toBe(result.reportPath);
    expect(saved.evaluationReportSha256).toBe(sha256(await readFile(result.reportPath!, 'utf8')));
    expect(saved.appliedAt).toBeUndefined();
  });

  it('leaves proposal untouched when branch content drifts or runner fails', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment({ replaySnapshot: { skillPath, baselineContent: baseline, candidateContent: 'different', baselineSha256: sha256(baseline), candidateSha256: sha256('different') } }));
    const evaluator = new Evaluator(dir, telemetryDir, DEFAULT_CONFIG);
    expect((await evaluator.evaluate('amend-1', options())).status).toBe('inconclusive');
    await writeFile(join(telemetryDir, 'amendments.jsonl'), JSON.stringify(amendment()) + '\n');
    expect((await evaluator.evaluate('amend-1', { ...options(), runnerArgv: ['/missing'] })).status).toBe('inconclusive');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('proposed');
  });

  it('rejects complete non-improvement while preserving the amendment branch', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment());
    await writeFile(join(dir, 'runner.cjs'), `
const fs=require('node:fs'), crypto=require('node:crypto');
const q=JSON.parse(fs.readFileSync(process.argv[2]));
const content=fs.readFileSync(q.skillFile,'utf8');
fs.writeFileSync(process.argv[3],JSON.stringify({schemaVersion:1,fixtureId:q.fixtureId,arm:q.arm,repetition:q.repetition,loadedSkillSha256:crypto.createHash('sha256').update(content).digest('hex'),actualModel:'deterministic-fixture',succeeded:false,output:'FAIL',interventions:null,usage:null}));
`);
    const result = await new Evaluator(dir, telemetryDir, DEFAULT_CONFIG).evaluate('amend-1', options());
    expect(result.status).toBe('rejected');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('rejected');
    expect((await exec('git', ['rev-parse', '--verify', 'skill-loop/amend-example'], { cwd: dir })).stdout.trim()).toBeTruthy();
  });

  it('does not evaluate a branch that moved after its proposal', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment());
    await exec('git', ['checkout', 'skill-loop/amend-example'], { cwd: dir });
    await writeFile(join(dir, 'README.md'), 'unrelated move');
    await exec('git', ['add', 'README.md'], { cwd: dir });
    await exec('git', ['commit', '-m', 'move'], { cwd: dir });
    await exec('git', ['checkout', originalBranch], { cwd: dir });
    const result = await new Evaluator(dir, telemetryDir, DEFAULT_CONFIG).evaluate('amend-1', options());
    expect(result.status).toBe('inconclusive');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('proposed');
  });

  it('serializes branch rollback metadata and refuses in-place records', async () => {
    await appendJsonl(join(telemetryDir, 'amendments.jsonl'), amendment({ status: 'accepted' }));
    const record = await markBranchAmendmentRolledBack(telemetryDir, 'amend-1');
    expect(record.status).toBe('rolled_back');
    expect((await readJsonl<Amendment>(join(telemetryDir, 'amendments.jsonl')))[0].status).toBe('rolled_back');
    await writeFile(join(telemetryDir, 'amendments.jsonl'), JSON.stringify(amendment({ status: 'applied_unmeasured', applyMode: 'in-place' })) + '\n');
    await expect(markBranchAmendmentRolledBack(telemetryDir, 'amend-1')).rejects.toThrow('restore its backup');
  });
});
