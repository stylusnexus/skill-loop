# @stylusnexus/skill-loop

Self-improving skills for AI coding tools.

Skills are static prompt files. Codebases are not. **skill-loop** closes the feedback loop so you can find degraded skills and fix them with evidence.

```
SKILL --> RUN --> OBSERVE --> INSPECT --> FIX
  ^                                       |
  +---------------------------------------+
```

## Set up (for coding agents)

Use skill-loop when `SKILL.md` or agent files go stale: they point at files that moved, stop triggering, or start failing as the code changes.

Run this in the project root:

```bash
npx -y -p @stylusnexus/skill-loop-cli skill-loop init
```

With no terminal to answer, `init` answers **no** to every question. It then registers the skills and changes no agent settings. To connect the MCP server, ask the user, then add this to `.mcp.json`:

```json
{
  "mcpServers": {
    "skill-loop": { "command": "npx", "args": ["-y", "-p", "@stylusnexus/skill-loop-cli", "skill-loop-mcp"] }
  }
}
```

Then:

```bash
npx -y -p @stylusnexus/skill-loop-cli skill-loop status    # health of each skill
npx -y -p @stylusnexus/skill-loop-cli skill-loop inspect   # what is broken and why
npx -y -p @stylusnexus/skill-loop-cli skill-loop amend     # propose fixes
```

`amend` writes simple template changes on a git branch and pushes nothing. For a better fix, read the failures with the `skill_loop_failures` MCP tool and edit the skill.

## What it is

A *skill* is a text file of instructions that an AI coding tool follows, such as
"how we deploy" or "how we review a pull request". In practice it is a written
procedure that an AI carries out.

Procedures go out of date. A script moves, a setting is now required, or a step
stops working. The AI keeps following the old text, and often nobody notices that
the same step fails again and again.

**skill-loop** records how each skill performs, shows which ones are failing or
out of date, proposes a change to the file, and can test that change before you
accept it. It is a command-line tool and an MCP server. Its records stay on your
machine.

## Why it helps: process improvement

skill-loop applies the Plan-Do-Check-Act cycle to the procedures your AI follows.

| Step | What skill-loop does | What you get |
|---|---|---|
| Do | Logs each skill run and any failed tool | A record instead of a memory |
| Check | Flags high failure rates, missing files and unused skills | A short list of what to fix first |
| Plan | Proposes a change, based on the failed runs | A concrete edit to review |
| Act | Tests the old and new skill on the same cases, or applies the change with a backup | A verdict you can trace, and an undo |

It is useful when:

- A team shares skills, and one person's broken step affects everyone.
- The code changes faster than the instructions that describe it.
- You want evidence that an edit to a skill helped, not an impression.

It is less useful for a skill that you run rarely. `evaluate` needs at least 3
failed runs before it gives a verdict.

## How it works, in pictures

![The skill-loop cycle: log, inspect, propose, test, accept or reject](docs/processes/skill-loop-cycle.png)

- [Process diagram and its notes](docs/processes/README.md)
- [Data model: what is stored, and how it relates](docs/erd/README.md)

## What it does

1. **Observe**: Logs skill runs through the hooks of Claude Code, Codex, Gemini or Grok, or when a tool or person reports them. A failed run keeps your request.
2. **Inspect**: Finds failure patterns, missing file references, content drift, routing errors and usage trends.
3. **Amend**: Proposes targeted `SKILL.md` changes based on past runs.
4. **Evaluate**: Runs the old and new skill on fixed test cases, with a runner and model that you choose.
5. **Apply or roll back**: Applies the changes you choose, backs up the original files and restores them on request.

## Other agents

`skill-loop init` offers hooks for Codex, Gemini CLI and Grok if it finds them in
your home folder. It asks before it writes a file.

| App | How runs are logged | Old-versus-new runner | Tested on a real session |
|-----|---------------------|-----------------------|--------------------------|
| Claude Code | Hooks see them | Write your own | Yes |
| Codex | Hooks see them (`.codex/hooks.json`) | [`codex.mjs`](packages/cli/examples/runners/codex.mjs) | Yes, 0.177.4 |
| Gemini CLI | Hooks see them (`.gemini/settings.json`) | [`gemini.mjs`](packages/cli/examples/runners/gemini.mjs) | **No** |
| Grok | Hooks see them (`.grok/hooks/skill-loop.json`) | None yet | **No** |
| Other MCP apps | The agent reports them | None | See below |

- **Codex:** trust the project and approve the hooks in `/hooks`. Codex hooks do
  not say whether a command failed, so skill-loop reads that from the Codex
  session log. A change to that log format would hide failures.
- **Grok:** approve the project with `/hooks-trust`. Grok also runs the Claude
  Code hooks, and those runs are logged as Grok.
- **Gemini and Grok** were built from their source code and documentation.
- **Apps without hooks:** the MCP server asks the agent to report each skill run.
  Reports are marked `reportedBy: agent`. In our test without hooks, Claude Code
  (Haiku) reported 4 of 5 runs and Codex 5 of 5. Codex called both successful
  deploys "partial". Before the instruction was reworded, they reported 0 of 5
  and 3 of 5. Expect missed and wrong reports.
- **Asking first:** an app that cannot show a yes/no prompt gets no failure data,
  and cannot save a fix, until the agent confirms that you agreed. skill-loop
  cannot check that.

## Which skills you never use

`skill_loop_usage` lists every installed skill (personal, project and plugin,
including `.agents`, `.codex`, `.gemini` and `.grok` skill folders) with
how often it was used in the last 30, 60 or 90 days. Ask your agent: "which of my
skills are unused over 90 days?" skill-loop only reports. It removes nothing.

- **Counting:** `skill-loop init` offers two hooks for your own
  `~/.claude/settings.json`, so use is counted in all your projects. They are off
  unless you say yes.
- **Past sessions:** the tool can also read your Claude, Codex, Gemini or other
  session folder. It asks first and saves nothing from them. A large history can
  take most of a minute. In apps that cannot ask you, run
  `skill-loop usage --read-history claude` yourself. Gemini reading is not yet
  tested on real sessions that used a skill.
- **Wrong results:** when you correct what a skill produced, your agent records
  your words with `skill_loop_log`. The report shows tool errors and corrections
  for this project as two numbers. Rate limits, network failures and tools you
  stopped are not counted as skill errors. An agent can miss a correction.
- **Not enough history:** a skill is not called unused until counting covers the
  whole period.
- **Limits:** project skills and project plugins are listed for the current
  project. Without a global install, the counting hooks start through `npx`,
  about 0.35 seconds each time.

## Privacy

When a skill run fails, skill-loop keeps a local copy of your project files so the
failure can be rerun. It skips common secret files. Read [SECURITY.md](SECURITY.md)
for the list and the limits.

## What it does not do

- The changes from `skill-loop amend` are simple templates. In our tests, none
  passed replay. Ask your agent to draft a fix instead: it reads the failures with
  `skill_loop_failures` and saves its version with `skill_loop_propose`, after you
  say yes.
- It does not judge the quality of an answer. Automatic logging sees failed tools, not wrong results.
- It cannot know the right result by itself. Your agent drafts the expected result
  with `skill_loop_expected_result` and shows it to you. Nothing is saved until you
  say yes. `skill-loop fixture` builds a test case from a failed run, and you can
  write the expected result yourself. A wrong draft that you accept gives a wrong
  verdict, so read it.
- It does not include a runner for a real model. See [replay](docs/replay.md).
- It does not merge or publish anything.

See the [test record](docs/testing.md) for what is proven and what is not. The
failure capture and replay described here need version 0.4.0 or later.

## Packages

There are two packages. Most users only need the CLI.

| Package | What it is | When to use it |
|---------|-----------|----------------|
| [`@stylusnexus/skill-loop-cli`](https://www.npmjs.com/package/@stylusnexus/skill-loop-cli) | CLI + MCP server | **Most users.** Install this to use skill-loop from the command line or as an MCP server in any AI tool. |
| [`@stylusnexus/skill-loop`](https://www.npmjs.com/package/@stylusnexus/skill-loop) | Core library | Building a custom integration or plugin on top of skill-loop. Not needed if you're using the CLI. |

`skill-loop-cli` depends on `skill-loop` (core), so installing the CLI gives you everything.

## Quick start

```bash
npm install -g @stylusnexus/skill-loop-cli
```

Then **initialize** -- this is required before anything else works:

```bash
skill-loop init
```

This scans for skills, creates `.skill-telemetry/`, offers to configure Claude Code hooks, and installs the `/sl` slash command.

Once initialized:

```bash
/sl status          # Health dashboard (slash command)
/sl review          # Inspect for problems
/sl fix             # Auto-fix degraded skills
```

Or from the CLI:

```bash
skill-loop status   # Health dashboard
skill-loop inspect  # Find problems
skill-loop amend    # Auto-fix degraded skills
```

## Installation by tool

### Claude Code

**Option A: MCP server (recommended)**

Add to `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "skill-loop": {
      "command": "npx",
      "args": ["-y", "-p", "@stylusnexus/skill-loop-cli", "skill-loop-mcp"]
    }
  }
}
```

Then ask Claude: **"Initialize skill-loop"** and you'll see:

```
❯ Run skill-loop init

⏺ skill-loop - skill_loop_init (MCP)

⏺ Skill-loop initialized successfully. 27 skills registered in
  .skill-telemetry/ with file and tool references indexed.

  The output suggests adding pre/post hooks to .claude/settings.json
  for auto-detection. Want me to set those up, or are you just
  initializing the registry for now?
```

Say **"Yes, set those up"** and Claude configures the hooks automatically:

```
❯ Yes, set those up

⏺ Update(.claude/settings.json)
  Added skill-loop hooks:
  - PreToolUse (.*): if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude pre-hook; else npx --package=@stylusnexus/skill-loop skill-loop-claude pre-hook; fi
  - PostToolUse (.*): if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude post-hook; else npx --package=@stylusnexus/skill-loop skill-loop-claude post-hook; fi

⏺ Done. These will run on every tool invocation, enabling
  skill-loop's auto-detection and telemetry collection.
```

From there, Claude can run `skill-loop status`, `skill-loop review`, or `skill-loop fix` conversationally.

**Option B: Hooks (automatic observation)**

For automatic skill run tracking, run init and say yes when it offers to configure hooks:

```bash
npx skill-loop init
# Auto-detection hooks are not configured.
# Add auto-detection hooks to .claude/settings.json? [Y/n]
```

Or configure manually in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": ".*",
      "hooks": [{ "type": "command", "command": "if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude pre-hook; else npx --package=@stylusnexus/skill-loop skill-loop-claude pre-hook; fi" }]
    }],
    "PostToolUse": [{
      "matcher": ".*",
      "hooks": [{ "type": "command", "command": "if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude post-hook; else npx --package=@stylusnexus/skill-loop skill-loop-claude post-hook; fi" }]
    }]
  }
}
```

The hooks auto-detect skill usage via confidence scoring -- no explicit `Skill` tool call required.
A skill you type as a slash command (`/sl review`) is logged by the prompt hook. It must be in the registry, and the name must match exactly.
The hooks find your project from a subfolder or a worktree inside it by looking up the folder tree for `.skill-telemetry/registry.json`, then at `CLAUDE_PROJECT_DIR`. A separate checkout outside the project needs its own `skill-loop init`.

Hooks run on every tool call. Install the core package globally (`npm i -g @stylusnexus/skill-loop`) and the hook runs `skill-loop-claude` directly (~0.05s) instead of resolving it through npx (~0.35s) each time; without a global install it falls back to npx. Re-running `skill-loop init` offers to update older npx-only hook commands.

### Cursor

Add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "skill-loop": {
      "command": "npx",
      "args": ["-y", "-p", "@stylusnexus/skill-loop-cli", "skill-loop-mcp"]
    }
  }
}
```

### Windsurf

Add to your Windsurf MCP config:

```json
{
  "mcpServers": {
    "skill-loop": {
      "command": "npx",
      "args": ["-y", "-p", "@stylusnexus/skill-loop-cli", "skill-loop-mcp"]
    }
  }
}
```

### Any MCP-compatible tool

The MCP server works with any tool that supports the Model Context Protocol. The config is always the same:

```json
{
  "command": "npx",
  "args": ["-y", "-p", "@stylusnexus/skill-loop-cli", "skill-loop-mcp"]
}
```

### Codex / Copilot (programmatic)

For tools without MCP support, use the core library directly:

```bash
npm install @stylusnexus/skill-loop
```

```typescript
import { logSkillRun } from '@stylusnexus/skill-loop';

await logSkillRun({
  skillName: 'my-skill',
  platform: 'codex',  // or 'copilot'
  outcome: 'success',
  taskContext: 'refactor auth module',
});
```

## Commands

Use the `/sl` slash command or talk to skill-loop in natural language:

| Command | What happens |
|---------|-------------|
| `/sl scan` | Scans for SKILL.md files and registers them |
| `/sl status` | Health dashboard: skill count, runs, failure rate |
| `/sl review` | Analyzes skills for failure patterns, staleness, and trends |
| `/sl fix` | Proposes fixes -- shows a summary, you pick which to apply |
| `/sl rollback <name>` | Undo a fix by restoring from backup |
| `/sl list` | Shows all registered skills with source (local/installed) |
| `/sl runs` | Shows recent skill run activity |
| `/sl history` | Lists past amendments and their status |
| `/sl detection` | Shows detection stats and active sessions |
| `/sl gc` | Prunes old run data |

### Fix workflow

The fix command uses a two-phase conversational flow that works across all AI tools:

**Phase 1 -- Diagnose (read-only):**
```
/sl fix

Found 3 skills that need fixes:

  [HIGH] deploy-aws — 2 broken file references (67% failure rate)
  [MED]  test-runner — high failure rate (45%)
  [LOW]  lint-config — 1 broken reference

Apply all, specific ones, or see details first?
```

**Phase 2 -- Apply (you choose):**
- "Apply all" -- fixes all proposed skills in-place
- "Fix deploy-aws and test-runner" -- fixes only those two
- "Show me the deploy-aws diff" -- see full diff before deciding
- "Skip" -- no changes made

Fixes are applied directly to SKILL.md files with automatic backups. No git branches, no commands to remember. To undo any fix:

```
/sl rollback deploy-aws
```

### Individual MCP tools

For programmatic use, individual tools are also available:

| Tool | Description |
|------|-------------|
| `skill_loop_init` | Initialize: scan skills, create registry |
| `skill_loop_status` | Health dashboard: skill count, run totals, failure rates |
| `skill_loop_list` | List all registered skills with metadata and broken references |
| `skill_loop_log` | Record a skill run outcome (success/failure/partial) |
| `skill_loop_runs` | Query run history, filter by skill name or outcome |
| `skill_loop_inspect` | Analyze run patterns, detect staleness, flag degrading skills |
| `skill_loop_amend` | Propose SKILL.md fixes (legacy branch mode) |
| `skill_loop_evaluate` | Measure a snapshotted amendment; absent replay evidence is inconclusive |
| `skill_loop_replay` | Compare selected agent or skill definition files without installing either |
| `skill_loop_expected_result` | Save the expected result your agent drafted for a failed run's test case, after you say yes |
| `skill_loop_amendments` | List amendment history with status filter |

## How it works

### 1. Scan your skills

skill-loop reads SKILL.md files from your configured paths (default: `.claude/skills/`, `.claude/agents/`, and the `skills/` folders under `.agents/`, `.codex/`, `.gemini/` and `.grok/`). It extracts:

- **Name and description** from YAML frontmatter
- **Referenced files** (backtick-quoted paths in the skill body)
- **Referenced tools** (Claude Code tool names like Bash, Grep, Read)

Each skill gets a stable UUID that persists across rescans.

### 2. Detect and log runs automatically

skill-loop auto-detects skill usage via a tiered confidence scoring system. Every tool call is evaluated against multiple signals:

| Signal | Confidence | Description |
|--------|------------|-------------|
| `Skill` tool invoked explicitly | 1.0 | Direct invocation via the Skill tool |
| `Read` of a registered SKILL.md | 0.9 | Agent reads a skill file before executing |
| Tool call matches `triggerPatterns` + `referencedTools` | 0.6 | Tool usage fingerprint matches a registered skill |
| Files touched overlap `referencedFiles` | 0.5 | Reserved for future use |

Runs are only logged when composite confidence exceeds a configurable threshold (default: 0.6).

### 3. Detect problems

The inspector analyzes run history to find:
- Skills with high failure rates
- Skills that get selected for wrong tasks (negative feedback)
- Stale references to files/tools that no longer exist
- **Content drift** -- referenced directories have changed significantly since the skill was last modified, suggesting the skill's domain knowledge may be outdated
- Dead skills with zero recent invocations

### 4. Fix conversationally

When problems are detected, `/sl fix` shows you what's wrong and proposes fixes:
1. Shows a summary of flagged skills with severity and proposed changes
2. You pick which to apply (all, specific ones, or none)
3. Approved fixes are written directly to SKILL.md files with automatic backups
4. You can undo any fix with `/sl rollback <name>`

No git branches, no commands to memorize. Works in Claude Code, Claude.ai, Cursor, Codex, Copilot -- anywhere skill-loop's MCP server runs.

## Configuration

Create `skill-loop.config.json` in your project root (all fields optional):

```json
{
  "skillPaths": [".claude/skills", ".claude/agents"],
  "telemetryDir": ".skill-telemetry",
  "thresholds": {
    "failureRateAlert": 0.2,
    "deadSkillDays": 30
  },
  "retention": {
    "maxRunAgeDays": 90
  },
  "detection": {
    "enabled": true,
    "confidenceThreshold": 0.6,
    "sessionWindowMs": 300000,
    "enabledMethods": ["explicit", "read_skill_file", "tool_fingerprint"]
  }
}
```

### Detection tuning

| Option | Default | Description |
|--------|---------|-------------|
| `detection.enabled` | `true` | Master switch for auto-detection |
| `detection.confidenceThreshold` | `0.6` | Minimum composite score to log a run |
| `detection.sessionWindowMs` | `300000` | How long (ms) a detection session stays open |
| `detection.enabledMethods` | `["explicit", "read_skill_file", "tool_fingerprint"]` | Which detection methods are active |
| `detection.confidenceWeights` | `{ explicit: 1.0, read_skill_file: 0.9, tool_fingerprint: 0.6, file_overlap: 0.5 }` | Confidence per method |
| `detection.logBelowThreshold` | `false` | Log sub-threshold detections to `runs-debug.jsonl` for tuning |

`thresholds.minFailedRuns` (default `3`) sets how many failed runs `evaluate` needs before it gives a verdict.

## CLI reference

```bash
npx skill-loop --help
```

| Command | Description |
|---------|-------------|
| `init` | Scan for skills, create `.skill-telemetry/`, update `.gitignore` |
| `status` | Health dashboard (skill count, run totals, failure rate, storage) |
| `log <skill> <outcome>` | Manually log a skill run |
| `inspect` | Full analysis with pattern detection and staleness scoring |
| `amend` | Generate amendments for flagged skills |
| `evaluate <id>` | Measure a snapshotted amendment using explicit paired replay |
| `replay` | Compare baseline/candidate files on frozen fixtures |
| `rollback <id>` | Revert a merged amendment via `git revert` |
| `gc` | Prune runs older than `maxRunAgeDays` |
| `sessions` | Show active detection sessions |
| `detect <tool> [k=v]` | Dry-run detection against a hypothetical tool call |
| `doctor` | Audit cross-file referential integrity |
| `sync` | Push buffered events to external services |
| `serve` | Start MCP server (stdio) |

## Data storage

All data lives in `.skill-telemetry/` (gitignored):

| File | Format | Purpose |
|------|--------|---------|
| `registry.json` | JSON | Skill definitions with stable UUIDs |
| `runs.jsonl` | JSONL (append-only) | Every skill run with outcome, context, and detection metadata |
| `runs-index.json` | JSON (derived) | Compact index for fast queries |
| `amendments.jsonl` | JSONL (append-only) | Proposed and applied skill changes |
| `.sessions/` | JSON (ephemeral) | Active detection sessions, auto-pruned on TTL expiry |

Safe to delete: cache files, sync queue. Loses history: runs, amendments.

## Architecture

```
@stylusnexus/skill-loop        (core engine + adapters - pure TS, zero runtime deps)
└── @stylusnexus/skill-loop-cli (CLI + MCP server - the "install and go" package)
```

## Security

### Everything is local

skill-loop runs entirely on your machine. There are no network calls, no telemetry, no analytics, and no cloud dependencies.

| What | Where | Who can access |
|------|-------|----------------|
| Skill registry | `.skill-telemetry/registry.json` (local, gitignored) | You |
| Run logs | `.skill-telemetry/runs.jsonl` (local, gitignored) | You |
| Amendments | `.skill-telemetry/amendments.jsonl` (local, gitignored) | You |
| Pattern cache | `.skill-telemetry/cache/` (local, gitignored) | You |

No data leaves your machine unless you explicitly configure a sync plugin.

### What skill-loop can read

- SKILL.md files in your configured `skillPaths` (see [Scan your skills](#1-scan-your-skills))
- File existence checks for referenced paths (to detect staleness)
- With the Codex hooks, the session log Codex names, to find failed commands
- Your `skill-loop.config.json` (if it exists)
- Git branch and commit state (for amendments)

It does **not** read your source code, environment variables, secrets, or any files outside the skill paths and telemetry directory.

### What skill-loop can write

- Files in `.skill-telemetry/` (run logs, registry, cache, reports)
- SKILL.md files **only during amendments** (on a new git branch, never on your working branch)
- `.gitignore` (adds `.skill-telemetry/` entry during `init`)

### Git safety

- skill-loop **never pushes** to a remote. All git operations are local.
- skill-loop **never force-pushes** or runs `git reset --hard`.
- Rollback uses `git revert` (creates a new commit) instead of destructive operations.
- Amendment branches use a predictable naming convention (`skill-loop/amend-*`) so they're easy to identify and clean up.

## Troubleshooting

### "could not determine executable to run"

npx can't resolve binaries from scoped package names directly. Use the `-p` flag:

```bash
# Wrong
npx @stylusnexus/skill-loop-cli skill-loop init

# Right
npx -y -p @stylusnexus/skill-loop-cli skill-loop init
```

### MCP server not picking up new version

npx caches packages aggressively. Pin the version to force a re-fetch:

```bash
npx -y -p @stylusnexus/skill-loop-cli@0.2.3 skill-loop init
```

Or re-run `skill-loop init` after updating -- it detects version mismatches in `.mcp.json` and offers to update.

### "Invalid Settings" / hook format errors

Claude Code hooks require the `{ matcher, hooks: [{ type, command }] }` format. If you configured hooks manually with the old format, update to:

```json
{
  "hooks": {
    "PreToolUse": [{
      "matcher": ".*",
      "hooks": [{ "type": "command", "command": "if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude pre-hook; else npx --package=@stylusnexus/skill-loop skill-loop-claude pre-hook; fi" }]
    }],
    "PostToolUse": [{
      "matcher": ".*",
      "hooks": [{ "type": "command", "command": "if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude post-hook; else npx --package=@stylusnexus/skill-loop skill-loop-claude post-hook; fi" }]
    }]
  }
}
```

Or re-run `skill-loop init` to have it set up hooks correctly.

### Only finding some skills (not all)

skill-loop scans both project-local (`.claude/skills/`) and global (`~/.claude/skills/`, `~/.claude/agents/`) paths. If skills are missing:

- Re-run `skill-loop init` or `/sl scan` to rescan
- Check that the MCP server is running the latest version (see above)
- Skills need either a `dir/SKILL.md` structure or a standalone `.md` file with YAML frontmatter

### Hook errors on every tool call

`PreToolUse:* hook error` messages usually mean the hooks are running but `.skill-telemetry/` hasn't been initialized. Run `skill-loop init` first.

### `/skill-loop` triggers the wrong skill

If you have a skill named `loop`, Claude may match `skill-loop` as `Skill(loop)`. Use `/sl` instead -- it's the official slash command and avoids this collision.

## License

MIT

## Paired replay

`evaluate` no longer assigns estimated bonuses to proposed changes. It needs exact
proposal-time snapshots, frozen fixtures, and an explicit trusted runner. Missing
evidence is inconclusive; branches remain intact. Standalone `replay` also compares
agent definitions. See [the protocol and runnable example](docs/replay.md).

Run `npm test`, `npm run lint`, and `npm run test:cli` for core checks, typechecking,
and the real subprocess CLI smoke. In-place fixes remain applied but unevaluated.
