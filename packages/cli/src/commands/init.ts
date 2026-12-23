import { RegistryManager, loadConfig, claudeHookCommand, CLAUDE_HOOKS, USAGE_HOOKS, startTracking, type ClaudeHookEvent, trackedTelemetryWarning, APP_HOOKS, addAppHooks, type App } from '@stylusnexus/skill-loop';
import { readFile, writeFile, mkdir, copyFile, stat, rename, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';

export async function initCommand(projectRoot: string): Promise<void> {
  const config = await loadConfig(projectRoot);
  const telemetryDir = join(projectRoot, config.telemetryDir);

  await mkdir(telemetryDir, { recursive: true });
  console.log(`Created ${config.telemetryDir}/`);

  const gitignorePath = join(projectRoot, '.gitignore');
  try {
    const content = await readFile(gitignorePath, 'utf-8');
    if (!content.includes(config.telemetryDir)) {
      await writeFile(gitignorePath, content.trimEnd() + `\n${config.telemetryDir}/\n`);
      console.log(`Added ${config.telemetryDir}/ to .gitignore`);
    }
  } catch {
    await writeFile(gitignorePath, `${config.telemetryDir}/\n`);
    console.log(`Created .gitignore with ${config.telemetryDir}/`);
  }

  const registry = new RegistryManager(projectRoot, telemetryDir);
  const result = await registry.scan(config.skillPaths, config.globalSkillPaths);
  const tracked = await trackedTelemetryWarning(projectRoot, telemetryDir);
  if (tracked) console.log(`WARNING: ${tracked}`);
  const localCount = result.skills.filter(s => s.source === 'local').length;
  const installedCount = result.skills.filter(s => s.source === 'installed').length;
  const globalCount = result.skills.filter(s => s.scope === 'global').length;
  const projectCount = result.skills.filter(s => s.scope === 'project').length;
  console.log(`Registered ${result.skills.length} skills (${localCount} local, ${installedCount} installed | ${projectCount} project, ${globalCount} global)`);

  for (const skill of result.skills) {
    console.log(`  ${skill.type === 'agent' ? 'agent' : 'skill'}: ${skill.name} (${skill.referencedFiles.length} file refs, ${skill.referencedTools.length} tool refs)`);
  }

  // Offer to configure MCP server in .mcp.json
  await offerMcpSetup(projectRoot);

  // Offer to configure Claude Code hooks for auto-detection
  await offerHookSetup(projectRoot);
  await offerAppHooks(projectRoot);
  await offerUsageSetup();

  // Install /sl slash command skill
  await installSlSkill();

  console.log('\nskill-loop initialized. Run `npx skill-loop status` or `/sl status` to check health.');
}

async function offerMcpSetup(projectRoot: string): Promise<void> {
  const mcpPath = join(projectRoot, '.mcp.json');

  // Read package version for pinning
  let version = 'latest';
  try {
    const pkgRaw = await readFile(join(__dirname, '..', '..', 'package.json'), 'utf-8');
    version = JSON.parse(pkgRaw).version || 'latest';
  } catch { /* fallback to latest */ }

  const pkgSpec = version === 'latest'
    ? '@stylusnexus/skill-loop-cli'
    : `@stylusnexus/skill-loop-cli@${version}`;

  let mcpConfig: Record<string, any> = {};
  try {
    const raw = await readFile(mcpPath, 'utf-8');
    mcpConfig = JSON.parse(raw);
  } catch { /* no .mcp.json yet */ }

  const servers = mcpConfig.mcpServers ?? {};
  const existing = servers['skill-loop'];

  if (existing) {
    // Check if version-pinned and up to date
    const args: string[] = existing.args ?? [];
    const currentPkg = args.find((a: string) => a.includes('@stylusnexus/skill-loop-cli'));
    if (currentPkg === pkgSpec) {
      console.log(`\nMCP server already configured (${pkgSpec}).`);
      return;
    }

    // Update to pinned version
    const answer = await ask(`\nUpdate MCP server config to ${pkgSpec}? [Y/n] `);
    if (answer.toLowerCase() === 'n') return;

    servers['skill-loop'] = {
      command: 'npx',
      args: ['-y', '-p', pkgSpec, 'skill-loop-mcp'],
    };
    mcpConfig.mcpServers = servers;
    await writeFile(mcpPath, JSON.stringify(mcpConfig, null, 2) + '\n');
    console.log(`Updated .mcp.json to ${pkgSpec}. Restart Claude Code or run /mcp to reconnect.`);
    return;
  }

  // No MCP server configured — offer to add
  console.log('\nMCP server is not configured for this project.');
  const answer = await ask(`Add skill-loop MCP server to .mcp.json? [Y/n] `);
  if (answer.toLowerCase() === 'n') {
    console.log('Skipped. You can still use the CLI directly.');
    return;
  }

  if (!mcpConfig.mcpServers) mcpConfig.mcpServers = {};
  mcpConfig.mcpServers['skill-loop'] = {
    command: 'npx',
    args: ['-y', '-p', pkgSpec, 'skill-loop-mcp'],
  };
  await writeFile(mcpPath, JSON.stringify(mcpConfig, null, 2) + '\n');
  console.log(`Added skill-loop MCP server to .mcp.json (${pkgSpec}).`);
  console.log('Restart Claude Code or run /mcp to connect.');
}

/** Offers hooks for the other coding agents installed on this machine. */
async function offerAppHooks(projectRoot: string): Promise<void> {
  for (const app of Object.keys(APP_HOOKS) as App[]) {
    if (!(await stat(join(homedir(), `.${app}`)).catch(() => null))) continue;
    const { file, after } = APP_HOOKS[app];
    if ((await readFile(join(projectRoot, file), 'utf-8').catch(() => '')).includes('skill-loop-claude')) continue;
    console.log(`\nFound ${app}. Its hooks log skill runs and failed commands, with your request, stored locally.`);
    if ((await ask(`Add them to ${file}? [y/N] `)).toLowerCase() !== 'y') continue;
    try {
      await addAppHooks(projectRoot, app);
      console.log(`Saved ${file}. ${after}`);
    } catch (e) {
      console.log((e as Error).message);
    }
  }
}

/** Counting across projects needs hooks in the user's own settings. Off unless they say yes. */
async function offerUsageSetup(): Promise<void> {
  const settingsPath = join(homedir(), '.claude', 'settings.json');
  const read = async (): Promise<Record<string, any> | null> => {
    try {
      const settings = JSON.parse(await readFile(settingsPath, 'utf-8'));
      const lists = USAGE_HOOKS.every(({ name }) => Array.isArray(settings.hooks?.[name] ?? []));
      if (lists) return settings;
      console.log(`\nUnexpected hooks in ${settingsPath}. Left it unchanged.`);
    } catch (e: any) {
      if (e.code === 'ENOENT') return {};
      console.log(`\nCannot read ${settingsPath} (${e.message}). Left it unchanged.`);
    }
    return null;
  };
  const before = await read();
  if (!before || JSON.stringify(before.hooks ?? {}).includes('skill-loop-claude usage-hook')) return;

  console.log('\nTo find unused skills, skill-loop can count skill use in all your projects.');
  console.log('It saves the skill name, time and project folder name in ~/.skill-loop/usage.jsonl.');
  const answer = await ask(`Add the counting hooks to ${settingsPath}? [y/N] `);
  if (answer.toLowerCase() !== 'y') return;

  // Read again: Claude Code may have saved the file while we waited.
  const settings = await read();
  if (!settings) return;
  settings.hooks ??= {};
  for (const { name, event, matcher } of USAGE_HOOKS) {
    settings.hooks[name] ??= [];
    settings.hooks[name].push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: claudeHookCommand(event) }] });
  }
  await mkdir(join(homedir(), '.claude'), { recursive: true });
  // Write beside the real file and rename, so a crash cannot cut it short.
  const target = await realpath(settingsPath).catch(() => settingsPath);
  await writeFile(`${target}.skill-loop-tmp`, JSON.stringify(settings, null, 2) + '\n');
  await rename(`${target}.skill-loop-tmp`, target);
  await startTracking();
  console.log(`Saved ${settingsPath}`);
}

async function offerHookSetup(projectRoot: string): Promise<void> {
  const settingsPath = join(projectRoot, '.claude', 'settings.json');

  let settings: Record<string, any> = {};

  try {
    const raw = await readFile(settingsPath, 'utf-8');
    settings = JSON.parse(raw);
  } catch (e: any) {
    // Never overwrite a file we cannot read or parse.
    if (e.code !== 'ENOENT') {
      console.log(`\nCannot read .claude/settings.json (${e.message}). Left it unchanged.`);
      return;
    }
  }

  let changed = false;
  const hooks = settings.hooks ?? {};
  const isOurs = (h: any) =>
    h.command?.includes('skill-loop-claude') ||
    h.hooks?.some?.((sub: any) => sub.command?.includes('skill-loop-claude'));
  const missing = CLAUDE_HOOKS.filter(({ name }) => !(hooks[name] ?? []).some(isOurs));

  const upgraded = structuredClone(settings);
  const changes = CLAUDE_HOOKS.flatMap(({ name, event }) => upgradeHookCommands(upgraded.hooks?.[name] ?? [], event));

  if (missing.length === 0 && changes.length === 0) {
    console.log('\nClaude Code hooks already configured for auto-detection.');
    return;
  }

  if (changes.length > 0) {
    console.log('\nThese hook commands differ from the current skill-loop hook command:');
    for (const { from, to } of changes) console.log(`  - ${from}\n  + ${to}`);
    const answer = await ask('Update them to use an installed skill-loop-claude when available? [Y/n] ');
    if (answer.toLowerCase() !== 'n') {
      settings = upgraded;
      changed = true;
    }
  }

  if (missing.length > 0) {
    console.log(`\nMissing auto-detection hooks: ${missing.map((h) => h.name).join(', ')}.`);
    console.log('These hooks log skill runs and failed tools. A failed run keeps your request, stored locally.');
    const answer = await ask('Add them to .claude/settings.json? [Y/n] ');
    if (answer.toLowerCase() !== 'n') {
      changed = true;
      settings.hooks ??= {};
      for (const { name, event, matcher } of missing) {
        settings.hooks[name] ??= [];
        settings.hooks[name].push({
          ...(matcher ? { matcher } : {}),
          hooks: [{ type: 'command', command: claudeHookCommand(event) }],
        });
      }
    }
  }

  if (!changed) {
    console.log('Left .claude/settings.json unchanged.');
    return;
  }
  await mkdir(join(projectRoot, '.claude'), { recursive: true });
  await writeFile(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  console.log('Saved .claude/settings.json');
}

// Rewrites older skill-loop-claude hook commands (bare npx, pinned versions) in
// place, so re-running init moves existing projects off per-call npx startup.
export function upgradeHookCommands(
  entries: any[],
  event: ClaudeHookEvent,
): Array<{ from: string; to: string }> {
  const current = claudeHookCommand(event);
  const changes: Array<{ from: string; to: string }> = [];
  const upgrade = (h: any) => {
    if (typeof h?.command === 'string' && h.command.includes('skill-loop-claude') && h.command !== current) {
      changes.push({ from: h.command, to: current });
      h.command = current;
    }
  };
  for (const entry of entries) {
    upgrade(entry);
    if (Array.isArray(entry?.hooks)) entry.hooks.forEach(upgrade);
  }
  return changes;
}

async function installSlSkill(): Promise<void> {
  const destDir = join(homedir(), '.claude', 'skills', 'sl');
  const destFile = join(destDir, 'SKILL.md');

  // Check if already installed
  try {
    await stat(destFile);
    console.log('\n/sl slash command already installed.');
    return;
  } catch { /* not installed yet */ }

  // Find the bundled SKILL.md relative to this compiled file
  const srcFile = join(__dirname, '..', '..', 'skills', 'sl', 'SKILL.md');

  try {
    await stat(srcFile);
  } catch {
    // Bundled skill not found (running from source or different layout)
    return;
  }

  const answer = await ask('\nInstall /sl slash command for Claude Code? [Y/n] ');
  if (answer.toLowerCase() === 'n') {
    console.log('Skipped. You can use the skill_loop MCP tool directly.');
    return;
  }

  await mkdir(destDir, { recursive: true });
  await copyFile(srcFile, destFile);
  console.log('Installed /sl slash command to ~/.claude/skills/sl/');
}

function ask(question: string): Promise<string> {
  // An agent or script has no one to answer. Without this, setup stops at the first question.
  if (!process.stdin.isTTY) {
    console.log(`${question.trim()} n (no terminal to answer)`);
    return Promise.resolve('n');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}
