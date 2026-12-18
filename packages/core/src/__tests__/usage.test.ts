import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readFile, utimes } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { usageReport, recordFromHook, startTracking, readHistory } from '../usage.js';

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe('which skills go unused', () => {
  let base: string;
  let home: string;
  let project: string;

  async function put(path: string, body: string, age = 200) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    await utimes(path, ago(age), ago(age));
  }
  const skill = (dir: string, age?: number) => put(join(dir, 'SKILL.md'), '---\nname: x\n---\n', age);
  const report = (days: 30 | 60 | 90 = 30, events = [] as Awaited<ReturnType<typeof readHistory>>) =>
    usageReport({ home, projectRoot: project, days, history: events });
  const status = async (name: string, days: 30 | 60 | 90 = 30) =>
    (await report(days)).skills.find(s => s.name === name)?.status;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'skill-loop-usage-'));
    home = join(base, 'home');
    project = join(base, 'project-b');
    await mkdir(project, { recursive: true });
    await skill(join(home, '.claude/skills/deploy'));
    await skill(join(home, '.claude/skills/fresh'), 1);
    const plugin = join(base, 'plugins/draw');
    await skill(join(plugin, 'skills/diagram'));
    await put(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'draw@market': [{ scope: 'user', installPath: plugin, installedAt: ago(200).toISOString() }] } }));
  });
  afterEach(async () => { await rm(base, { recursive: true, force: true }); });

  it('calls nothing unused before there is enough history', async () => {
    expect(await status('deploy')).toBe('not-enough-history');
  });

  it('counts a use from another project, and a plugin skill', async () => {
    await startTracking(home, ago(100));
    await recordFromHook(home, { tool_name: 'Skill', tool_input: { skill: 'deploy' }, cwd: join(base, 'project-a') });
    await recordFromHook(home, { prompt: '/draw:diagram please', cwd: join(base, 'project-a') });
    const skills = (await report()).skills;
    expect(skills.find(s => s.name === 'deploy')).toMatchObject({ status: 'used', uses: 1, projects: ['project-a'] });
    expect(skills.find(s => s.name === 'draw:diagram')).toMatchObject({ status: 'used', uses: 1 });
    expect(skills.find(s => s.name === 'fresh')?.status).toBe('too-new');
  });

  it('lists different skills as unused for 30 and 90 days', async () => {
    await startTracking(home, ago(100));
    const history = [{ skill: 'deploy', at: ago(60).toISOString(), project: 'p' }];
    expect((await report(30, history)).skills.find(s => s.name === 'deploy')?.status).toBe('unused');
    expect((await report(90, history)).skills.find(s => s.name === 'deploy')?.status).toBe('used');
  });

  it('stores only the skill, the time and the project name', async () => {
    await recordFromHook(home, { tool_name: 'Skill', tool_input: { skill: 'deploy', args: 'secret plan' }, cwd: '/work/client-a' });
    await recordFromHook(home, { prompt: 'no slash, private words', cwd: '/work/client-a' });
    await recordFromHook(home, { prompt: '/not-installed private', cwd: '/work/client-a' });
    const lines = (await readFile(join(home, '.skill-loop/usage.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l)).filter(l => !l.started);
    expect(lines).toHaveLength(1);
    expect(Object.keys(lines[0]).sort()).toEqual(['at', 'project', 'skill']);
    expect(lines[0].project).toBe('client-a');
  });

  it('treats a skill a plugin update just added as new', async () => {
    const plugin = join(base, 'plugins/cache/market/draw');
    await skill(join(plugin, '1.0/skills/diagram'), 200);
    await skill(join(plugin, '2.0/skills/diagram'), 1);
    await skill(join(plugin, '2.0/skills/added'), 1);
    await put(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'draw@market': [{ installPath: join(plugin, '2.0'), installedAt: ago(200).toISOString() }] } }));
    await startTracking(home, ago(100));
    expect(await status('draw:diagram')).toBe('unused');
    expect(await status('draw:added')).toBe('too-new');
  });

  it('matches the name in the skill file as well as the folder name', async () => {
    await put(join(home, '.claude/skills/video/SKILL.md'), '---\nname: youtube\n---\n');
    await startTracking(home, ago(100));
    await recordFromHook(home, { prompt: '/youtube x', cwd: project });
    expect(await status('video')).toBe('used');
  });

  it('finds project skills from a subfolder', async () => {
    await skill(join(project, '.claude/skills/ship'));
    await mkdir(join(project, 'packages/core'), { recursive: true });
    await recordFromHook(home, { prompt: '/ship', cwd: join(project, 'packages/core') });
    expect((await report()).skills.find(s => s.name === 'ship')).toMatchObject({ uses: 1, projects: ['project-b'] });
  });

  it('turns number times into dates and skips unreadable ones', async () => {
    const use = (timestamp: unknown) => JSON.stringify({ timestamp, type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'deploy' } }] } });
    const at = ago(5).getTime();
    await put(join(base, 'other/s.jsonl'), [use(at), use('soon')].join('\n'));
    expect((await readHistory('other', join(base, 'other'))).map(e => e.at)).toEqual([new Date(at).toISOString()]);
  });

  it('says so instead of finding nothing in a folder it cannot read', async () => {
    await put(join(base, 'gem/logs.json'), '[]');
    await expect(readHistory('other', join(base, 'gem'))).rejects.toThrow(/No session files/);
  });

  it('lists the skills of other agents as installed', async () => {
    await skill(join(project, '.agents/skills/ship'));
    await skill(join(home, '.gemini/skills/review'));
    await startTracking(home, ago(100));
    expect(await status('ship')).toBe('unused');
    expect(await status('review')).toBe('unused');
  });

  it('reads Gemini history: activated skills and skill files read, once each', async () => {
    const at = ago(5).toISOString();
    const message = { id: 'm1', type: 'gemini', timestamp: at, content: '', toolCalls: [
      { id: 't1', name: 'activate_skill', args: { name: 'deploy' } },
      { id: 't2', name: 'read_file', args: { file_path: '/w/one/.gemini/skills/fresh/SKILL.md' } },
    ] };
    await put(join(base, 'gem/one/chats/s.jsonl'), [
      JSON.stringify({ sessionId: 's', startTime: at }),
      JSON.stringify(message),
      JSON.stringify({ $set: { messages: [message] } }),
    ].join('\n'));
    const events = await readHistory('gemini', join(base, 'gem'));
    expect(events.map(e => [e.skill, e.project]).sort()).toEqual([['deploy', 'one'], ['fresh', 'one']]);
  });

  it('reads Claude history: skill calls and typed commands', async () => {
    const at = ago(5).toISOString();
    await put(join(home, '.claude/projects/p/s.jsonl'), [
      JSON.stringify({ type: 'assistant', timestamp: at, cwd: '/w/one', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'deploy' } }] } }),
      JSON.stringify({ type: 'user', timestamp: at, cwd: '/w/one', message: { content: '<command-name>/draw:diagram</command-name>' } }),
      'not json',
    ].join('\n'));
    expect((await readHistory('claude', join(home, '.claude/projects'))).map(e => e.skill).sort()).toEqual(['deploy', 'draw:diagram']);
  });

  it('reads Codex history from tool calls only, not from skill lists', async () => {
    const at = ago(5).toISOString();
    await put(join(base, 'codex/2026/s.jsonl'), [
      JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'message', content: [{ text: 'available: /x/skills/never/SKILL.md' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'custom_tool_call', name: 'exec', input: 'cat /h/.codex/skills/deploy/SKILL.md' } }),
      JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'function_call', arguments: '{"cmd":"cat /h/plugins/cache/market/draw/1.0/skills/diagram/SKILL.md"}' } }),
    ].join('\n'));
    expect((await readHistory('codex', join(base, 'codex'))).map(e => e.skill).sort()).toEqual(['deploy', 'draw:diagram']);
  });
});
