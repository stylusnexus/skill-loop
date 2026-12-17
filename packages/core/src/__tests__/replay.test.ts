import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replaySkillPair } from '../replay.js';

describe('measured replay', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skill-loop-replay-'));
    await mkdir(join(root, 'fixtures', 'work'), { recursive: true });
    await writeFile(join(root, 'fixtures', 'work', 'input.txt'), 'same input');
    await writeFile(join(root, 'fixtures', 'suite.json'), JSON.stringify({
      schemaVersion: 1,
      fixtures: [{ id: 'task-1', task: 'complete task', workspace: 'work', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } }],
    }));
    await writeFile(join(root, 'runner.cjs'), `
const fs = require('node:fs');
const crypto = require('node:crypto');
const request = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const skill = fs.readFileSync(request.skillFile, 'utf8');
const hash = crypto.createHash('sha256').update(skill).digest('hex');
const output = skill.includes('WIN') ? 'PASS' : 'FAIL';
fs.writeFileSync(process.argv[3], JSON.stringify({schemaVersion:1,fixtureId:request.fixtureId,arm:request.arm,repetition:request.repetition,loadedSkillSha256:hash,actualModel:'deterministic-fixture',succeeded:true,output,interventions:null,usage:null}));
`);
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  const options = (root: string) => ({ fixturesDir: join(root, 'fixtures'), runnerArgv: [process.execPath, join(root, 'runner.cjs')], reportDir: join(root, 'reports'), repetitions: 2 });
  const writeSuite = async (root: string, fixtures: unknown[]) => writeFile(join(root, 'fixtures', 'suite.json'), JSON.stringify({ schemaVersion: 1, fixtures }));
  const writeRunner = async (root: string, body: string) => writeFile(join(root, 'runner.cjs'), `
const fs=require('node:fs'), crypto=require('node:crypto');
const q=JSON.parse(fs.readFileSync(process.argv[2]));
const skill=fs.readFileSync(q.skillFile,'utf8');
const hash=crypto.createHash('sha256').update(skill).digest('hex');
${body}
`);
  const emit = (output: string, succeeded = true) => `fs.writeFileSync(process.argv[3],JSON.stringify({schemaVersion:1,fixtureId:q.fixtureId,arm:q.arm,repetition:q.repetition,loadedSkillSha256:hash,actualModel:'deterministic-fixture',succeeded:${succeeded},output:${output},interventions:null,usage:null}));`;

  it('executes both exact skill versions and accepts a measured improvement', async () => {
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('accepted');
    expect(result.baselineScore).toBe(0);
    expect(result.evaluationScore).toBe(1);
    expect(result.evaluationRunCount).toBe(4);
    const report = JSON.parse(await readFile(result.reportPath!, 'utf8'));
    expect(report.runs).toHaveLength(4);
    expect(report.runs.every((r: any) => r.actualModel === 'deterministic-fixture')).toBe(true);
    expect(report.runs.every((r: any) => r.usage === null && r.interventions === null)).toBe(true);
  });

  it('keeps missing infrastructure inconclusive', async () => {
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, { ...options(root), runnerArgv: ['/definitely/missing'] });
    expect(result.status).toBe('inconclusive');
    expect(result.passed).toBe(false);
  });

  it('cannot accept a replay if its evidence report cannot be saved', async () => {
    await writeFile(join(root, 'report-file'), 'not a directory');
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, { ...options(root), reportDir: join(root, 'report-file') });
    expect(result.status).toBe('inconclusive');
    expect(result.passed).toBe(false);
    expect(result.reportPath).toBeUndefined();
  });

  it('checks exact file edits independently of the runner success claim', async () => {
    await writeSuite(root, [{ id: 'edit', task: 'edit answer', workspace: 'work', oracle: { kind: 'exact-files', files: [{ path: 'answer.txt', content: 'correct\n' }] } }]);
    await writeRunner(root, `if(skill==='WIN') fs.writeFileSync(q.workspaceDir+'/answer.txt','correct\\n'); ${emit("'self-reported success'")}`);
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('accepted');
  });

  it('preserves nondefault fixture directory and file modes when copying each arm', async () => {
    await chmod(join(root, 'fixtures', 'work'), 0o700);
    await chmod(join(root, 'fixtures', 'work', 'input.txt'), 0o600);
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('accepted');
  });

  it('requires independent oracle improvement even if a no-op runner changes its success claim', async () => {
    await writeFile(join(root, 'fixtures', 'work', 'already.txt'), 'expected');
    await writeSuite(root, [{ id: 'already', task: 'preserve', workspace: 'work', oracle: { kind: 'exact-files', files: [{ path: 'already.txt', content: 'expected' }] } }]);
    await writeRunner(root, `const succeeded=skill==='WIN'; fs.writeFileSync(process.argv[3],JSON.stringify({schemaVersion:1,fixtureId:q.fixtureId,arm:q.arm,repetition:q.repetition,loadedSkillSha256:hash,actualModel:'deterministic-fixture',succeeded,output:'',interventions:null,usage:null}));`);
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.baselineScore).toBe(0);
    expect(result.evaluationScore).toBe(1);
    expect(result.status).toBe('rejected');
  });

  it('can accept a real improvement alongside a pre-satisfied preservation fixture', async () => {
    await writeFile(join(root, 'fixtures', 'work', 'already.txt'), 'expected');
    await writeSuite(root, [
      { id: 'already', task: 'preserve', workspace: 'work', oracle: { kind: 'exact-files', files: [{ path: 'already.txt', content: 'expected' }] } },
      { id: 'new', task: 'answer', workspace: 'work', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } },
    ]);
    await writeRunner(root, emit("q.fixtureId==='already' ? '' : skill==='WIN' ? 'PASS' : 'FAIL'"));
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('accepted');
  });

  it('treats an improvement exactly equal to the threshold as insufficient', async () => {
    await writeSuite(root, Array.from({ length: 10 }, (_, i) => ({ id: `f${i}`, task: `task ${i}`, workspace: 'work', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } })));
    await writeRunner(root, emit("Number(q.fixtureId.slice(1)) < (skill==='WIN' ? 3 : 2) ? 'PASS' : 'FAIL'"));
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, { ...options(root), repetitions: 1, improvementMin: 0.1 });
    expect(result.baselineScore).toBe(0.2);
    expect(result.evaluationScore).toBe(0.3);
    expect(result.status).toBe('rejected');
  });

  it('rejects an oracle that targets the injected skill and would reward a no-op runner', async () => {
    await writeSuite(root, [{ id: 'bad', task: 'edit', workspace: 'work', oracle: { kind: 'exact-files', files: [{ path: 'SKILL.md', content: 'WIN' }] } }]);
    await writeRunner(root, emit("'anything'"));
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('inconclusive');
    expect(result.evaluationRunCount).toBe(0);
  });

  it('rejects a paired fixture regression despite aggregate improvement', async () => {
    await writeSuite(root, ['a', 'b', 'c'].map(id => ({ id, task: id, workspace: 'work', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } })));
    await writeRunner(root, emit("(q.fixtureId==='a' ? skill==='A' : skill==='B') ? 'PASS' : 'FAIL'"));
    const result = await replaySkillPair({ baselineContent: 'A', candidateContent: 'B', skillPath: 'SKILL.md' }, options(root));
    expect(result.baselineScore).toBeCloseTo(1 / 3);
    expect(result.evaluationScore).toBeCloseTo(2 / 3);
    expect(result.status).toBe('rejected');
  });

  it('marks unstable repetitions and model mismatch inconclusive', async () => {
    await writeRunner(root, emit("q.arm==='candidate' && q.repetition===1 ? 'PASS' : 'FAIL'"));
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root))).status).toBe('inconclusive');
    await writeRunner(root, emit("skill==='WIN' ? 'PASS' : 'FAIL'"));
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, { ...options(root), requestedModel: 'other-model' })).status).toBe('inconclusive');
  });

  it('marks malformed and timed-out runner responses inconclusive', async () => {
    await writeRunner(root, `fs.writeFileSync(process.argv[3], '{}');`);
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root))).status).toBe('inconclusive');
    await writeRunner(root, 'setInterval(()=>{},1000);');
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, { ...options(root), timeoutMs: 100 })).status).toBe('inconclusive');
  });

  it('rejects a complete replay with no correctness improvement', async () => {
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'ALSO LOSE', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('rejected');
    expect(result.evaluationRunCount).toBe(4);
  });

  it('requires runner completion even when its output matches the oracle', async () => {
    await writeRunner(root, emit("skill==='WIN' ? 'PASS' : 'FAIL'", false));
    const result = await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root));
    expect(result.status).toBe('rejected');
    const report = JSON.parse(await readFile(result.reportPath!, 'utf8'));
    expect(report.runs.some((r: any) => r.correct && !r.taskPassed)).toBe(true);
  });

  it('rejects traversal and symlinks in fixture workspaces', async () => {
    await writeSuite(root, [{ id: 'bad', task: 'x', workspace: '../outside', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } }]);
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root))).status).toBe('inconclusive');
    await symlink(join(root, 'runner.cjs'), join(root, 'fixtures', 'work', 'link'));
    await writeSuite(root, [{ id: 'bad', task: 'x', workspace: 'work', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } }]);
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root))).status).toBe('inconclusive');
    await rm(join(root, 'fixtures', 'work', 'link'));
    await symlink(join(root, 'fixtures', 'work'), join(root, 'fixtures', 'parent'));
    await writeSuite(root, [{ id: 'bad', task: 'x', workspace: 'parent', oracle: { kind: 'exact-output', expectedOutput: 'PASS' } }]);
    expect((await replaySkillPair({ baselineContent: 'LOSE', candidateContent: 'WIN', skillPath: 'SKILL.md' }, options(root))).status).toBe('inconclusive');
  });
});
